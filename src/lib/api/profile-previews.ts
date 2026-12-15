import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { profileLines, type profilePreviewSchema, type ProfileView } from '@/lib/agent-personalization';
import { runtimeModelSchema } from '@/lib/schemas/agent-workspaces';
import { uuid } from '@/lib/schemas/shared';
import { resolveMemberAccess } from './access';
import { afterResponseOrNow } from './after-response';
import { checkBudgetAfterUsage, enforceRunStart } from './agent-limits';
import type { AgentCaller } from './agent-owners';
import { requireProfileTarget } from './agent-profile-access';
import { loadAgentStatus } from './agent-status';
import { evaluateAiBudgets } from './ai-budgets';
import { requireAiServerKey } from './ai-server';
import { ApiError, conflict, forbidden, notFound, tooManyRequests } from './errors';
import { checkLiveKey } from './middleware';

export type PreviewInput = z.infer<typeof profilePreviewSchema>;
const tokens = z.number().int().min(0).max(10_000_000);
export const previewCompletionSchema = z.object({
  answer: z.string().trim().min(1).max(4000).nullable(),
  usage: z.object({
    model: runtimeModelSchema, provider: z.enum(['openai', 'anthropic']),
    input_tokens: tokens, output_tokens: tokens, cached_tokens: tokens,
  }).strict().refine((u) => u.input_tokens + u.output_tokens + u.cached_tokens > 0).nullable(),
}).strict().refine((v) => !v.answer || v.usage !== null, 'Include usage with the sample.');
export type PreviewCompletion = z.infer<typeof previewCompletionSchema>;

const unavailable = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Live preview is unavailable. Refresh and try again.');
const missing = () => notFound('Profile preview');

// Database errors on these calls may contain a rejected row. Keep them out
// of both request logs and response details.
async function previewRpc(service: SupabaseClient, name: string, args: Record<string, unknown>) {
  const { data, error } = await service.rpc(name, args);
  if (error) throw unavailable();
  return data;
}

export async function profilePreviewAvailability(service: SupabaseClient, agentId: string): Promise<ProfileView['preview']> {
  const { data: host, error } = await service.rpc('profile_preview_host', { p_agent: agentId });
  const delivery = host?.live && host.supported
    ? 'Saved changes reach the AI server within a minute.'
    : host?.live && !host.supported
      ? 'Your AI server receives these preferences as context. Update it to use them as writing instructions.'
      : 'Update or reconnect the AI server to apply your writing preferences.';
  let reason: string | null = null;
  if (error) reason = 'Live preview is unavailable. Refresh and try again.';
  else if (!host) reason = 'Live preview needs an agent connected to the AI server.';
  else if (!host.live) reason = 'Reconnect the AI server and refresh to try a sample.';
  else if (!host.supported) reason = 'Update the AI server and refresh to try a sample.';
  else if (host.paused) reason = 'Live preview is on hold while AI is paused.';
  else if (!host.ready) reason = 'The AI provider is offline. Refresh when it reconnects.';
  if (!reason) {
    try {
      const status = await loadAgentStatus(service, agentId, { notify: false });
      if (!status.agent || status.paused) reason = 'Live preview is on hold while AI is paused.';
      else if (!status.can_start_work) reason = 'There is no AI budget left for a sample.';
    } catch {
      reason = 'Could not check AI usage. Refresh before trying a sample.';
    }
  }
  return { available: !reason, reason, delivery };
}

async function editor(service: SupabaseClient, caller: AgentCaller, agentId: string) {
  const target = await requireProfileTarget(service, caller, agentId, true);
  if (!target.canEdit || !target.canEditStyle) throw forbidden('Only someone who can edit this profile can try a sample.');
  return target;
}

async function checkStart(service: SupabaseClient, agentId: string) {
  const status = await loadAgentStatus(service, agentId);
  if (!status.agent || status.paused) throw conflict('Live preview is on hold while AI is paused.');
  if (!status.can_start_work) throw new ApiError(402, 'BUDGET_EXCEEDED', 'There is no AI budget left for a sample.');
  if (status.limits?.max_concurrent_runs != null) await enforceRunStart(service, agentId);
}

export async function startPreview(service: SupabaseClient, caller: AgentCaller, agentId: string, input: PreviewInput, keyId: string | null) {
  const target = await editor(service, caller, agentId);
  if (target.personal && input.draft.name.length > 60) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'Keep the name within 60 characters.');
  }
  await checkStart(service, agentId);
  const job = await previewRpc(service, 'queue_profile_preview', {
    p_agent: agentId, p_member: caller.memberId, p_key: keyId,
    p_prompt: { profile: { says: profileLines(input.draft) }, question: input.question, mode: input.mode },
  });
  if (job?.error === 'rate') throw tooManyRequests('You can try five samples a minute. Wait a minute and try again.');
  if (job?.error === 'busy') throw conflict('A sample is already running. Wait for it to finish.');
  if (!job?.id) throw unavailable();
  return { id: job.id, state: 'pending', answer: null };
}

export async function readPreview(service: SupabaseClient, caller: AgentCaller, agentId: string, id: string) {
  if (!uuid.safeParse(id).success) throw missing();
  await editor(service, caller, agentId);
  const { data, error } = await service.from('profile_previews').select('id,deadline,completed_at,answer')
    .eq('member_id', caller.memberId).eq('agent_id', agentId).eq('id', id)
    .gt('created_at', new Date(Date.now() - 180_000).toISOString()).maybeSingle();
  if (error) throw unavailable();
  if (!data) throw missing();
  const state = data.completed_at ? (data.answer ? 'ready' : 'failed') : Date.parse(data.deadline) > Date.now() ? 'pending' : 'failed';
  return { id: data.id, state, answer: state === 'ready' ? data.answer : null };
}

// Hints are optional, including during rolling upgrades. Never break the
// normal feed or roster if this migration has yet to reach an installation.
export async function pendingPreviews(service: SupabaseClient, keyId: string, instance: string | null): Promise<{ id: string; agent_id: string }[]> {
  if (!instance || instance.length > 100) return [];
  const { data, error } = await service.rpc('pending_profile_previews', { p_key: keyId, p_instance: instance });
  return error || !Array.isArray(data) ? [] : data.map(({ id, agent_id }) => ({ id, agent_id }));
}

async function runtimeArgs(service: SupabaseClient, key: string, instance: string | null, id: string) {
  if (!uuid.safeParse(id).success) throw missing();
  await requireAiServerKey(service, key);
  if (!instance || instance.length > 100) throw new ApiError(409, 'CONFLICT', 'Send X-Runtime-Instance.', { reason: 'instance_required' });
  return { p_id: id, p_key: key, p_instance: instance };
}

// Recheck the original member and the same channel and key immediately before
// handoff. A manager may have lost access or disconnected their tool.
async function currentEditor(service: SupabaseClient, memberId: string, key: string | null): Promise<AgentCaller> {
  if (key) {
    const { data, error } = await service.from('api_keys')
      .select('id,permissions,team_member_id,scopes,expires_at,disabled_at,paused_at')
      .eq('id', key).eq('team_member_id', memberId).is('revoked_at', null).maybeSingle();
    if (error || !data || data.permissions === 'read_only') throw missing();
    return { memberId, scopes: data.scopes ?? [], access: await checkLiveKey(service, data) };
  }
  const access = await resolveMemberAccess(service, memberId);
  if (!access || access.status !== 'active') throw missing();
  return { memberId, scopes: null, access };
}

export async function claimPreview(service: SupabaseClient, key: string, instance: string | null, id: string) {
  const args = await runtimeArgs(service, key, instance, id);
  const { data: job, error } = await service.from('profile_previews').select('member_id,request_key_id,agent_id')
    .eq('id', id).eq('server_key_id', key).eq('instance_id', args.p_instance)
    .is('claimed_at', null).gt('deadline', new Date().toISOString()).maybeSingle();
  if (error) throw unavailable();
  if (!job) throw missing();
  try {
    await Promise.all([
      currentEditor(service, job.member_id, job.request_key_id).then((caller) => editor(service, caller, job.agent_id)),
      checkStart(service, job.agent_id),
    ]);
  } catch {
    // Do not disclose the requester's identity, permissions or budget to a host.
    throw missing();
  }
  const request = await previewRpc(service, 'claim_profile_preview', args);
  if (!request) throw missing();
  return request;
}

export async function completePreview(service: SupabaseClient, key: string, instance: string | null, id: string, input: PreviewCompletion) {
  const args = await runtimeArgs(service, key, instance, id);
  const receipt = await previewRpc(service, 'complete_profile_preview', { ...args, p_answer: input.answer, p_usage: input.usage });
  if (!receipt) throw missing();
  if (receipt.metered) {
    await afterResponseOrNow('preview budgets', () => Promise.all([
      checkBudgetAfterUsage(service, receipt.metered), evaluateAiBudgets(service, receipt.metered),
    ]));
  }
  return { completed: true };
}
