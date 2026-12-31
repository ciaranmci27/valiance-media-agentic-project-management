import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { agentDetail, patchAgent } from '@/lib/api/agent-workspace';
import { logAudit } from '@/lib/api/audit';
import { patchAgentSchema, type PatchAgent } from '@/lib/schemas';
import { assertPersonCaller } from '@/lib/api/people-only';
import { deleteAgent } from '@/lib/api/agent-retire';

/**
 * One agent as the calling key may see it: who it is (role label,
 * description), rules, health, current run, its assignments on projects the
 * key's member reaches, owners, keys (never a secret; with
 * api_keys.manage_all), webhooks (with webhooks.manage), template_key,
 * can_manage and omitted.
 *
 * Permission: team.read (or team.manage), with the AI agents module on.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  return success(await agentDetail(supabase, { memberId: teamMemberId, access, scopes }, params.id));
}, { permission: 'team.read' });

/**
 * Changes an agent: name, title, description, avatar_url, agent_role and
 * rules for an Owner, a key with team.manage or one of the agent's owners
 * (403 not_agent_owner otherwise); owner_ids (people, never agents) for an
 * Owner or one of its owners, and owner_group_ids (groups) likewise. Keys stay
 * the setup API's (create_api_key). limits (max_concurrent_runs,
 * rate_per_minute, budget_usd, budget_tokens, budget_period; null clears one)
 * for a workspace Owner's key; paused (true or false) for whoever may manage
 * it; chat (true or false: people can chat with it, on the agent and its key
 * together) for a workspace Owner's key. Answers { agent, rules, owners, owner_groups } (and limits when sent;
 * revoked_key_ids when moving it off the AI server revoked the keys it collected).
 *
 * Permission: team.read (or team.manage), with the AI agents module on.
 */
export const PATCH = withApi<PatchAgent, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId }) => {
  const { before, agent, rules, owners, owner_groups, limits, revoked_key_ids, chat } = await patchAgent(supabase, { memberId: teamMemberId, access, scopes }, params.id, body);
  const changedLimits = { ...(limits !== undefined ? { limits } : {}), ...(revoked_key_ids ? { revoked_key_ids } : {}), ...(chat !== undefined ? { chat } : {}) };
  logAudit(supabase, { method: 'PATCH', endpoint: `/api/v1/agents/${params.id}`, entityType: 'team_member', entityId: params.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: { agent, rules, owners, owner_groups, ...changedLimits }, statusCode: 200 });
  return success({ agent, rules, owners, owner_groups, ...changedLimits });
}, { schema: patchAgentSchema, permission: 'team.read' });

/**
 * Deletes an agent for good, only when it has no history at all (no time,
 * comments, runs, activity, questions, audit entries, task assignments,
 * notifications or chat it sent; its own setup such as limits, owners,
 * keys and project membership goes with it). 409 has_history otherwise,
 * with history (each { schema, table, column, label }): retire it instead.
 * 409 orchestrates_agents while it directs agents. Its keys are revoked
 * first. Answers { deleted: true, agent: { id, name } }.
 *
 * Permission: team.manage, an Owner's own key or connected AI tool (403
 * owner_only for anyone else, 403 people_only for an agent key), with the
 * AI agents module on.
 */
export const DELETE = withApi<unknown, { id: string }>(async ({ supabase, params, access, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const { before, answer } = await deleteAgent(supabase, { access, memberId: teamMemberId }, params.id);
  logAudit(supabase, { method: 'DELETE', endpoint: `/api/v1/agents/${params.id}`, entityType: 'team_member', entityId: params.id, apiKeyId, teamMemberId, beforeSnapshot: before, afterSnapshot: null, statusCode: 200 });
  return success(answer);
}, { permission: 'team.manage' });
