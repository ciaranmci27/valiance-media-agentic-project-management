import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, type AccessContext } from '@/lib/access-control';
import { classifyFailure, FAILING_AFTER, troubleFix, troubleHolds, troubleLine, type AgentTrouble } from '@/lib/agent-trouble';
import { notifyAgentManagers } from './agent-access';
import { accountSchema, keyServes, runtimeAgentRows, servesAgent } from './ai-server';

/**
 * What is wrong with agents that are connected (lib/agent-trouble.ts has the
 * words). One decision for every screen:
 *
 * - The AI account: what the AI server said on its last heartbeat. A runtime
 *   too old to say it is read from its agents' own jobs instead: the newest
 *   one failed on the account, and none has worked since.
 * - Failing: an agent whose last FAILING_AFTER jobs all failed.
 *
 * Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const DAY_MS = 86_400_000;
/** How far back a failed job still says how an agent is. */
const LOOK_BACK_MS = 7 * DAY_MS;
const DETAIL_MAX = 200;

/** A heartbeat row's own word on its account: undefined when that runtime never said. */
export function reportedAccount(row: Row | null | undefined): AgentTrouble | null | undefined {
  const sample = row?.capacity;
  if (!sample || !('account' in sample) || sample.instance_id !== row?.instance_id) return undefined;
  const said = accountSchema.safeParse(sample.account).data;
  if (!said) return null;
  const trouble: AgentTrouble = { kind: said.kind, since: said.since, resets_at: said.resets_at ?? null, detail: null };
  return troubleHolds(trouble) ? trouble : null;
}

const detailOf = (row: Row): string | null => {
  const error = row.metadata?.error;
  return typeof error === 'string' && error.trim() ? error.trim().slice(0, DETAIL_MAX) : null;
};

async function failedJobs(service: SupabaseClient, ids: string[]): Promise<Row[]> {
  if (ids.length === 0) return [];
  const { data, error } = await service.from('agent_activities').select('agent_id, created_at, metadata').in('agent_id', ids).eq('activity_type', 'turn.failed')
    .gte('created_at', new Date(Date.now() - LOOK_BACK_MS).toISOString()).order('created_at', { ascending: false }).limit(200);
  if (error) throw error;
  return (data ?? []) as Row[];
}

async function lastWorked(service: SupabaseClient, ids: string[]): Promise<string | null> {
  const { data, error } = await service.from('agent_activities').select('created_at').in('agent_id', ids).eq('activity_type', 'turn.completed')
    .order('created_at', { ascending: false }).limit(1);
  if (error) throw error;
  return ((data ?? []) as Row[])[0]?.created_at ?? null;
}

/** For a runtime too old to report its account: what its agents' jobs show. */
async function inferredAccount(service: SupabaseClient, ids: string[]): Promise<AgentTrouble | null> {
  const failed = (await failedJobs(service, ids)).map((row) => ({ row, kind: classifyFailure(row.metadata?.error) })).filter((entry) => entry.kind);
  if (failed.length === 0) return null;
  const worked = await lastWorked(service, ids);
  const since = failed.filter((entry) => !worked || Date.parse(entry.row.created_at) > Date.parse(worked));
  if (since.length === 0) return null;
  return { kind: since[0].kind!, since: since[since.length - 1].row.created_at, resets_at: null, detail: detailOf(since[0].row) };
}

/** Each AI server key's account trouble, with which agents it runs. Empty while every account works. */
async function accountTroubles(service: SupabaseClient): Promise<{ keyId: string; trouble: AgentTrouble; serves: (agent: Row) => boolean }[]> {
  const { data, error } = await service.from('api_keys').select('id').eq('ai_server', true).is('revoked_at', null).is('paused_at', null);
  if (error || !data?.length) return [];
  const { data: beats, error: beatError } = await service.from('ai_server_heartbeats').select('*').in('api_key_id', (data as Row[]).map((key) => key.id));
  if (beatError) return [];
  const found = await Promise.all(((beats ?? []) as Row[]).map(async (beat) => {
    const said = reportedAccount(beat);
    if (said === null) return null;
    const serves = await keyServes(service, [beat.api_key_id]);
    const trouble = said ?? await inferredAccount(service, (await runtimeAgentRows(service, serves)).filter((row) => !row.retired_at).map((row) => row.id as string));
    return trouble && { keyId: beat.api_key_id as string, trouble: { ...trouble, provider: beat.provider as string | null }, serves: (agent: Row) => (!!agent.delegate_of || agent.runtime_hosted === true) && servesAgent(serves, agent) };
  }));
  return found.filter((entry) => !!entry);
}

/** One key's account trouble, for its card in Setup. */
export async function accountTroubleByKey(service: SupabaseClient): Promise<Map<string, AgentTrouble>> {
  return new Map((await accountTroubles(service)).map((entry) => [entry.keyId, entry.trouble]));
}

/** Of these agents, the ones that cannot answer because of their AI account. Chat reads this: it never waits on job history. */
export async function accountTroubleByAgent(service: SupabaseClient, ids: string[]): Promise<Map<string, AgentTrouble>> {
  const out = new Map<string, AgentTrouble>();
  if (ids.length === 0) return out;
  const troubles = await accountTroubles(service);
  if (troubles.length === 0) return out;
  const { data, error } = await service.from('team_members').select('id, delegate_of, runtime_hosted').in('id', ids);
  if (error) throw error;
  for (const agent of (data ?? []) as Row[]) {
    const hit = troubles.find((entry) => entry.serves(agent));
    if (hit) out.set(agent.id, hit.trouble);
  }
  return out;
}

/** An agent's trouble from its own last jobs, or null while any of them worked. */
async function failingOf(service: SupabaseClient, agentId: string): Promise<AgentTrouble | null> {
  const { data, error } = await service.from('agent_activities').select('activity_type, created_at, metadata').eq('agent_id', agentId)
    .in('activity_type', ['turn.completed', 'turn.failed']).gte('created_at', new Date(Date.now() - LOOK_BACK_MS).toISOString())
    .order('created_at', { ascending: false }).limit(FAILING_AFTER);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  if (rows.length < FAILING_AFTER || rows.some((row) => row.activity_type !== 'turn.failed')) return null;
  return { kind: 'failing', since: rows[rows.length - 1].created_at, resets_at: null, detail: detailOf(rows[0]) };
}

/**
 * GET /api/workspace/agents/troubles: every agent this person sees that has
 * something wrong. Their own assistant and company agents; people who manage
 * agents see the newest error's words, and Owners every assistant.
 */
export async function agentTroublesView(service: SupabaseClient, access: AccessContext, memberId: string): Promise<{ agents: Record<string, AgentTrouble> }> {
  const owner = access.role === 'owner';
  const manages = owner || hasPermission(access, 'agents.manage');
  let query = service.from('team_members').select('id, delegate_of, runtime_hosted').eq('role', 'agent').is('retired_at', null).neq('status', 'suspended');
  if (!owner) query = access.role === 'guest' ? query.eq('delegate_of', memberId) : query.or(`delegate_of.is.null,delegate_of.eq.${memberId}`);
  const [{ data, error }, accounts] = await Promise.all([query.order('id').limit(1000), accountTroubles(service)]);
  if (error) throw error;
  const agents = (data ?? []) as Row[];
  const out: Record<string, AgentTrouble> = {};
  for (const agent of agents) {
    const hit = accounts.find((entry) => entry.serves(agent));
    if (hit) out[agent.id] = hit.trouble;
  }
  // Only agents with enough recent failures are looked at one by one.
  const failures = new Map<string, number>();
  for (const row of await failedJobs(service, agents.filter((agent) => !out[agent.id]).map((agent) => agent.id as string))) {
    failures.set(row.agent_id, (failures.get(row.agent_id) ?? 0) + 1);
  }
  await Promise.all([...failures].filter(([, count]) => count >= FAILING_AFTER).map(async ([id]) => {
    const trouble = await failingOf(service, id);
    if (trouble) out[id] = trouble;
  }));
  return {
    agents: Object.fromEntries(Object.entries(out).map(([id, trouble]) => [id, manages ? trouble : { ...trouble, detail: null }])),
  };
}

/**
 * After a failed job is recorded: its managers hear once, when the third in
 * a row lands. The fourth and later say nothing, and neither does a failure
 * the AI account explains (the Owners hear about that once, for every agent).
 */
export async function tellOfFailingAgent(service: SupabaseClient, agentId: string): Promise<boolean> {
  const { data, error } = await service.from('agent_activities').select('activity_type, metadata').eq('agent_id', agentId)
    .in('activity_type', ['turn.completed', 'turn.failed']).order('created_at', { ascending: false }).limit(FAILING_AFTER + 1);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  const failed = rows.findIndex((row) => row.activity_type !== 'turn.failed');
  const streak = failed < 0 ? rows.length : failed;
  if (streak !== FAILING_AFTER || classifyFailure(rows[0].metadata?.error)) return false;
  if ((await accountTroubleByAgent(service, [agentId])).size > 0) return false;
  const { data: agent } = await service.from('team_members').select('name').eq('id', agentId).maybeSingle();
  await notifyAgentManagers(service, agentId, {
    title: `${(agent as Row | null)?.name ?? 'An agent'}'s last ${FAILING_AFTER} jobs failed`,
    message: `Latest: ${detailOf(rows[0]) ?? 'no reason given'}`,
    link: `/ai/agents/${agentId}`, entityType: 'member', entityId: agentId,
  });
  return true;
}

/** The notice for the Owners when the AI account's trouble starts or ends; null when nothing changed. */
export function accountNotice(before: AgentTrouble | null, now: AgentTrouble | null): { title: string; message: string } | null {
  if (now && before?.kind !== now.kind) {
    // No time here: each Owner reads it in their own zone, on the page it opens.
    return { title: `AI agents can't answer. ${troubleLine({ kind: now.kind, resets_at: null })}`, message: troubleFix({ kind: now.kind, resets_at: null }, true) };
  }
  if (before && !now) return { title: 'AI agents can answer again', message: 'The AI account works again.' };
  return null;
}
