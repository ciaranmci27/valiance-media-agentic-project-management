import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { ApiError, notFound } from './errors';
import { assertOwnerCaller, assertPersonCaller } from './people-only';
import { requireAgentsEnabled } from './agents';

/**
 * Retiring an agent, bringing it back, and deleting one that never did
 * anything (20261204600000_retire_agent.sql). Owner decision 2026-12-03:
 * "Retire, and hard delete if unused". A member is never deleted while
 * anything it did is on record, so removing an agent retires it: suspended,
 * its keys revoked, off agent server keys, inbox handling and the org
 * chart, its runs stopped, claims freed and timers finished. Its history
 * stays. Only an agent with no history at all can be deleted for good.
 *
 * Each is an Owner's, by role, and a person's own: an agent key, even an
 * Owner's assistant, is refused (403 people_only), since an agent never
 * removes another agent.
 */

export interface AgentHistoryItem {
  schema: string;
  table: string;
  column: string;
  /** What it is, in plain words ("time entries"). */
  label: string;
}

/** Plain words for the records that keep an agent from being deleted, by table. */
const HISTORY_LABELS: Record<string, string> = {
  project_time_entries: 'time entries',
  task_comments: 'comments',
  agent_runs: 'runs',
  agent_activities: 'activity',
  activities: 'activity',
  questions: 'questions',
  answers: 'answers',
  api_audit_log: 'audit log entries',
  task_assignees: 'task assignments',
  tasks: 'tasks',
  task_events: 'task history',
  team_member_notifications: 'notifications sent',
  chat_messages: 'chat messages',
  chat_conversations: 'chat conversations',
  messages: 'inbox messages',
  initiatives: 'initiatives',
  initiative_entries: 'initiative updates',
  task_files: 'files',
  reminders: 'reminders',
  schedules: 'schedules',
  task_suggestions: 'suggestions',
  leads: 'leads',
};

export function historyLabel(table: string): string {
  return HISTORY_LABELS[table] ?? table.replace(/_/g, ' ');
}

/** "time entries, comments and runs": each label once, in order. */
export function historyWords(items: Pick<AgentHistoryItem, 'label'>[]): string {
  const labels = [...new Set(items.map((item) => item.label))];
  if (labels.length <= 1) return labels[0] ?? '';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

const pending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Retiring an agent works once the database update 20261204600000_retire_agent.sql is applied', { reason: 'migration_pending' });
const missing = (error: { code?: string; message?: string }) =>
  ['42883', 'PGRST202'].includes(error.code ?? '') || /retire_agent|restore_agent|agent_history|delete_unused_agent/.test(error.message ?? '');

type Outcome = Record<string, unknown> & { outcome: string };

async function rpc(db: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<Outcome> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (missing(error)) throw pending();
    throw error;
  }
  return data as Outcome;
}

/** Whoever may retire, restore or delete an agent: an Owner, in person (not an agent key). */
function assertOwnerInPerson(access: AccessContext, what: string) {
  assertPersonCaller(access);
  assertOwnerCaller(access, what);
}

function withLabels(rows: unknown): AgentHistoryItem[] {
  return (Array.isArray(rows) ? rows : []).map((row) => {
    const r = row as { schema: string; table: string; column: string };
    return { schema: r.schema, table: r.table, column: r.column, label: historyLabel(r.table) };
  });
}

/** What the agent did, as the records that keep it; [] when it never did anything; null before the migration. */
export async function agentHistory(db: SupabaseClient, agentId: string): Promise<AgentHistoryItem[] | null> {
  const { data, error } = await db.rpc('agent_history', { p_agent_id: agentId });
  if (error) {
    if (missing(error)) return null;
    throw error;
  }
  return withLabels(data);
}

function refuse(result: Outcome, name: string): never {
  switch (result.outcome) {
    case 'not_found':
      throw notFound('Agent');
    case 'not_agent':
      throw new ApiError(422, 'VALIDATION_ERROR', 'Only an agent is retired or deleted here; a person is suspended in Team', { reason: 'agents_only' });
    case 'personal':
      throw new ApiError(422, 'VALIDATION_ERROR', "A personal assistant goes with its person's assistant settings", { reason: 'personal_agent' });
    case 'orchestrates': {
      const agents = (result.agents ?? []) as { id: string; name: string }[];
      throw new ApiError(409, 'CONFLICT', `${name} directs ${agents.map((a) => a.name).join(', ')}. Move them to another orchestrator, or to none, first.`, { reason: 'orchestrates_agents', agents });
    }
    case 'has_history': {
      const history = withLabels(result.history);
      throw new ApiError(409, 'CONFLICT', `${name} has ${historyWords(history)}, so it is kept for its history. Retire it instead.`, { reason: 'has_history', history });
    }
    case 'not_retired':
      throw new ApiError(409, 'CONFLICT', `${name} is not retired`, { reason: 'not_retired' });
    default:
      throw new ApiError(500, 'INTERNAL_ERROR', `Unexpected answer: ${result.outcome}`);
  }
}

async function agentRow(db: SupabaseClient, agentId: string): Promise<Record<string, unknown>> {
  const { data, error } = await db.from('team_members').select('*').eq('id', agentId).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Agent');
  return data as Record<string, unknown>;
}

export interface RetireCaller { access: AccessContext; memberId: string }

/**
 * Retires a company agent. Answers { agent, retired_at, already_retired,
 * keys_revoked, delegations_revoked, host_key_ids, inbox_ids,
 * questions_withdrawn, run_ids, released_task_ids, chat_leases_released,
 * time_entry_ids }. Retiring a retired agent changes nothing.
 */
export async function retireAgent(db: SupabaseClient, caller: RetireCaller, agentId: string) {
  requireAgentsEnabled(caller.access);
  assertOwnerInPerson(caller.access, 'retires an agent');
  const before = await agentRow(db, agentId);
  const result = await rpc(db, 'retire_agent', { p_agent_id: agentId, p_actor: caller.memberId });
  if (result.outcome !== 'retired' && result.outcome !== 'already_retired') refuse(result, String(before.name ?? 'This agent'));
  const after = await agentRow(db, agentId);
  const { outcome, ...summary } = result;
  return { before, after, answer: { agent: after, already_retired: outcome === 'already_retired', ...summary } };
}

/** Brings a retired agent back: active again, with no keys (make new ones). Answers { agent }. */
export async function restoreAgent(db: SupabaseClient, caller: RetireCaller, agentId: string) {
  requireAgentsEnabled(caller.access);
  assertOwnerInPerson(caller.access, 'restores an agent');
  const before = await agentRow(db, agentId);
  const result = await rpc(db, 'restore_agent', { p_agent_id: agentId });
  if (result.outcome !== 'restored') refuse(result, String(before.name ?? 'This agent'));
  return { before, after: await agentRow(db, agentId) };
}

/** Deletes an agent that never did anything, for good. 409 has_history (with the list) otherwise. Answers { deleted: true, agent: { id, name } }. */
export async function deleteAgent(db: SupabaseClient, caller: RetireCaller, agentId: string) {
  requireAgentsEnabled(caller.access);
  assertOwnerInPerson(caller.access, 'deletes an agent');
  const before = await agentRow(db, agentId);
  const result = await rpc(db, 'delete_unused_agent', { p_agent_id: agentId });
  if (result.outcome !== 'deleted') refuse(result, String(before.name ?? 'This agent'));
  return { before, answer: { deleted: true, agent: result.agent as { id: string; name: string } } };
}
