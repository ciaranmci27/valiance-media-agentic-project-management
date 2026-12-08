import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { agentHealthReportSchema, DEFAULT_HEARTBEAT_INTERVAL_SECONDS } from '@/lib/schemas';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { badRequest } from '@/lib/api/errors';
import { recordInstance } from '@/lib/api/agent-instances';
import { agentsKeyedByAiServer, missingRuntimeSchema } from '@/lib/api/ai-server';

/**
 * Infrastructure heartbeats from a fleet publisher. An agent reporting only
 * itself uses /api/v1/agents/heartbeat instead.
 *
 * This is the app's only authoritative view of agent liveness: whether each
 * container is up and whether a turn is executing right now, straight from
 * the same sources the deploy tooling trusts (docker state and the agents'
 * execution ledgers). Prose in agent_activities stays the narrative layer;
 * this feed decides working / idle / offline.
 *
 * Upsert-in-place by design: the table holds current state, one row per
 * agent, and readers treat a stale reported_at as an outage because the
 * publisher promises a beat every minute (or every expected_interval_seconds
 * it declares). That contract is why this endpoint
 * never accepts partial silence as normal: a publisher that can only report
 * some agents still reports the others' containers as down, which is the
 * truth as far as it can see.
 *
 * An agent the AI server runs is skipped: a company agent set to run there
 * (team_members.runtime_hosted), or one whose newest live key a live AI
 * server key made (created_by_key_id, as for a personal assistant it
 * serves). The runtime beats for it with the agent's own key on POST
 * /api/v1/agents/heartbeat, and that beat is the authority for its row, so a
 * publisher that still lists it (or a dead one whose last row lingers) never
 * fights it. Its reports are left out, nothing is written for it, and the
 * answer lists them in skipped ({ member_id, reason: 'runtime_hosted' or
 * 'ai_server_key' }).
 *
 * Permission: agents.manage, explicitly. The path does not contain the
 * substrings the permission inference recognizes, and defaulting a write
 * to projects.manage would let a broader key than intended feed this table.
 */
export const POST = withApi<z.infer<typeof agentHealthReportSchema>>(async ({ supabase, body, access }) => {
  requireAgentsEnabled(access);

  // Body arrives schema-validated: withApi parses and enforces the zod
  // schema passed in the options below before the handler runs.

  // Every reported id must be a real agent member: this table drives status
  // UI for the whole fleet, and a typo'd uuid silently upserting a ghost row
  // would render a phantom agent forever.
  const ids = [...new Set(body.reports.map((r) => r.member_id))];
  const readMembers = (columns: string) => supabase.from('team_members').select(columns).in('id', ids)
    .then(({ data, error }) => ({ data: (data ?? []) as unknown as { id: string; role: string; runtime_hosted?: boolean }[], error }));
  let { data: members, error: memberError } = await readMembers('id, role, runtime_hosted');
  // Before the AI server migration there is no runtime_hosted: read without it (no agent is runtime-hosted yet).
  if (missingRuntimeSchema(memberError)) ({ data: members, error: memberError } = await readMembers('id, role'));
  if (memberError) throw memberError;
  const agentIds = new Set((members || []).filter((m) => m.role === 'agent').map((m) => m.id));
  const unknown = ids.filter((id) => !agentIds.has(id));
  if (unknown.length > 0) {
    throw badRequest(`Not agent team members: ${unknown.join(', ')}`);
  }

  const now = new Date().toISOString();
  // The AI server's own beat is the authority for the agents it runs.
  const runtimeHosted = new Set((members || []).filter((m) => m.runtime_hosted === true).map((m) => m.id as string));
  const keyedByAiServer = await agentsKeyedByAiServer(supabase, ids.filter((id) => !runtimeHosted.has(id)));
  const skipped = ids.filter((id) => runtimeHosted.has(id) || keyedByAiServer.has(id))
    .map((member_id) => ({ member_id, reason: runtimeHosted.has(member_id) ? 'runtime_hosted' as const : 'ai_server_key' as const }));
  const reports = body.reports.filter((r) => !runtimeHosted.has(r.member_id) && !keyedByAiServer.has(r.member_id));
  // Workers of one agent (instance_id): each kept on its own, and the agent
  // reported once, up when any is, working when any is (since the earliest).
  for (const r of reports) {
    if (r.instance_id) {
      await recordInstance(supabase, r.member_id, {
        instance_id: r.instance_id, working: r.turn_running, turn_started_at: r.turn_started_at ?? null,
        expected_interval_seconds: r.expected_interval_seconds,
      });
    }
  }
  const merged = new Map<string, (typeof reports)[number]>();
  for (const r of reports) {
    const seen = merged.get(r.member_id);
    if (!seen) { merged.set(r.member_id, { ...r }); continue; }
    const starts = [seen.turn_running ? seen.turn_started_at : null, r.turn_running ? r.turn_started_at : null].filter((v): v is string => !!v).sort();
    merged.set(r.member_id, {
      ...seen,
      container_running: seen.container_running || r.container_running,
      turn_running: seen.turn_running || r.turn_running,
      turn_started_at: starts[0] ?? null,
      expected_interval_seconds: seen.expected_interval_seconds ?? r.expected_interval_seconds,
    });
  }
  // A batch that declares no interval writes exactly the columns it always
  // did, so each row keeps the interval it has. One that declares any sets
  // every row's (60 where left out): a batch upsert writes the same columns
  // for every row.
  const declaresInterval = reports.some((r) => r.expected_interval_seconds !== undefined);
  if (merged.size === 0) return success({ reported: 0, reported_at: now, skipped });
  const { error } = await supabase.from('agent_health').upsert(
    [...merged.values()].map((r) => ({
      member_id: r.member_id,
      container: r.container ?? null,
      container_running: r.container_running,
      turn_running: r.turn_running,
      turn_started_at: r.turn_started_at ?? null,
      reported_at: now,
      ...(declaresInterval
        ? { expected_interval_seconds: r.expected_interval_seconds ?? DEFAULT_HEARTBEAT_INTERVAL_SECONDS }
        : {}),
    })),
    { onConflict: 'member_id' }
  );
  if (error) throw error;

  return success({ reported: reports.length, reported_at: now, skipped });
}, { schema: agentHealthReportSchema, permission: 'agents.manage' });
