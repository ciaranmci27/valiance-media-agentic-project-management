import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from './errors';

/**
 * Copies at once (20261204100000_agent_parallel_billing.sql): how many
 * copies of an agent may hold work at the same time. A copy is a worker of
 * the agent, named by its instance_id; it holds work while it has a running
 * run (updated in the last two hours), a live task claim or a running timer
 * (not paused). Work that names
 * no copy is the agent itself and never adds one, so a harness that sends
 * no instance_id works exactly as before.
 *
 * Every agent has a limit (team_members.agent_max_copies, default 1; the
 * migration starts each existing agent at the most copies it has run at
 * once). A new copy's run start, claim or timer past it is refused with 409
 * copies_limit_reached. The check and the copy's place are one locked step
 * in the database (pm.reserve_agent_copy), so two copies starting at the
 * same moment never both get past it. A database before the migration has
 * no limit.
 */

export const MAX_COPIES_CEILING = 100;

export interface AgentCopy {
  /** Null: work that names no copy (the agent itself). */
  instance_id: string | null;
  running_runs: number;
  live_claims: number;
  running_timers: number;
}

export interface AgentCopiesState {
  max_copies: number;
  /** Copies holding work now: the named ones, or 1 when only unnamed work is live. */
  live_copies: number;
  copies: AgentCopy[];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export type CopyWork = 'run' | 'claim' | 'timer';

const WHAT: Record<CopyWork, string> = { run: 'start a run', claim: 'claim a task', timer: 'start a timer' };

const missingSchema = (error: { code?: string } | null) =>
  !!error && ['42P01', '42703', '42883', 'PGRST205', 'PGRST204', 'PGRST202'].includes(error.code ?? '');

function readState(data: unknown): AgentCopiesState {
  const state = (data ?? {}) as Row;
  return {
    max_copies: Math.max(1, Number(state.max_copies ?? 1) || 1),
    live_copies: Number(state.live_copies ?? 0) || 0,
    copies: (Array.isArray(state.copies) ? state.copies : []).map((copy: Row) => ({
      instance_id: typeof copy.instance_id === 'string' ? copy.instance_id : null,
      running_runs: Number(copy.running_runs ?? 0) || 0,
      live_claims: Number(copy.live_claims ?? 0) || 0,
      running_timers: Number(copy.running_timers ?? 0) || 0,
    })),
  };
}

/** An agent's copies now, or null on a database before the limit. */
export async function loadCopiesState(db: SupabaseClient, agentId: string): Promise<AgentCopiesState | null> {
  const { data, error } = await db.rpc('agent_copies_state', { p_agent_id: agentId });
  if (error) {
    if (missingSchema(error)) return null;
    throw error;
  }
  return readState(data);
}

/** Whether a copy starting work would go past the limit. Pure, for the check below and tests. */
export function wouldExceedCopies(state: AgentCopiesState, instanceId: string | null | undefined): boolean {
  if (!instanceId) return false;
  const named = state.copies.filter((copy) => copy.instance_id !== null);
  if (named.some((copy) => copy.instance_id === instanceId)) return false;
  return named.length + 1 > state.max_copies;
}

export function copiesLimitReached(agentName: string, state: AgentCopiesState, instanceId: string, what: CopyWork): ApiError {
  const named = state.copies.filter((copy) => copy.instance_id !== null).length;
  return new ApiError(409, 'CONFLICT',
    `${agentName} already has ${named} cop${named === 1 ? 'y' : 'ies'} working, its limit at once (${state.max_copies}). Copy ${instanceId} cannot ${WHAT[what]} until one finishes. A person who manages ${agentName} raises "Copies at once" on its Rules tab (max_copies).`, {
      reason: 'copies_limit_reached',
      max_copies: state.max_copies,
      live_copies: state.live_copies,
      instance_id: instanceId,
      copies: state.copies,
      hint: 'Finish or release a copy\'s run, claim or timer first. Only a person who manages the agent changes max_copies (PATCH /api/v1/agents/{id}).',
    });
}

/**
 * Refuses a copy's new run, claim or timer past the agent's limit, and
 * otherwise holds the copy's place for a minute while the caller writes it
 * (pm.reserve_agent_copy: the check and the hold under one lock on the
 * agent). Answers a release to call once the work is written (a failed
 * write leaves the hold to lapse in a minute). Nothing to check without an
 * instance_id (the agent itself) or before the migration.
 */
export async function enforceCopiesLimit(db: SupabaseClient, agentId: string, instanceId: string | null | undefined, what: CopyWork): Promise<() => Promise<void>> {
  const nothing = async () => {};
  if (!instanceId) return nothing;
  const { data, error } = await db.rpc('reserve_agent_copy', { p_agent_id: agentId, p_instance_id: instanceId });
  if (error) {
    if (missingSchema(error)) return nothing;
    throw error;
  }
  if ((data as Row | null)?.allowed !== false) {
    // Once its run, claim or timer is written that holds the copy's place:
    // the hold goes, so a copy that finishes quickly frees it at once.
    return async () => {
      await db.from('agent_copy_reservations').delete().eq('agent_id', agentId).eq('instance_id', instanceId);
    };
  }
  const state = readState(data);
  const { data: agent } = await db.from('team_members').select('name').eq('id', agentId).maybeSingle();
  throw copiesLimitReached((agent as Row | null)?.name ?? 'This agent', state, instanceId, what);
}

/**
 * Records which copy holds a task's claim. A database before the migration
 * keeps nothing; the claim itself is already made.
 */
export async function recordClaimCopy(db: SupabaseClient, taskId: string, agentId: string, instanceId: string | null | undefined): Promise<void> {
  const write = instanceId
    ? db.from('task_claim_instances').upsert({ task_id: taskId, agent_id: agentId, instance_id: instanceId, claimed_at: new Date().toISOString() }, { onConflict: 'task_id' })
    : db.from('task_claim_instances').delete().eq('task_id', taskId);
  const { error } = await write;
  if (error && !missingSchema(error)) throw error;
}
