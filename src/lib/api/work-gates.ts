import { ApiError } from './errors';

/**
 * The rules a builder agent's work passes before it starts and before it is
 * handed off, held by the server so no harness can talk around them (they
 * used to live in the fleet's Hermes plugin). Pure: each reads a task as
 * GET /api/v1/tasks/{id} answers it (readTaskInFull) and says what is wrong,
 * in plain words an agent can pass on to the person who fixes the spec.
 *
 * - Start (start_task, task_timer start): the task is ai_ready (needs_spec
 *   has its own words: its spec is not finished), has a real description,
 *   at least one acceptance criterion with text, no unfinished blocker, and
 *   the caller is one of its assignees.
 * - Status on start: work starts from todo or in_progress; any other status
 *   (in review, done, backlog) re-enters work only with a reason, so a stale
 *   wake-up never silently restarts billed work.
 * - Hand-off (hand_off_task): in_progress, at least one criterion, every
 *   criterion satisfied.
 */

/** A task as the task read answers it: only the fields the gates look at. */
export interface GateTask {
  id?: string;
  title?: string | null;
  status?: string | null;
  ai_readiness?: string | null;
  description?: string | null;
  acceptance_criteria?: Array<{ id?: string; criterion?: string | null; satisfied?: boolean | null }> | null;
  dependencies_met?: boolean | null;
  blocked_by?: Array<{ id?: string; title?: string | null; status?: string | null }> | null;
  assignee_ids?: string[] | null;
}

/** Statuses work starts from without a reason. */
export const WORK_START_STATUSES: readonly string[] = ['todo', 'in_progress'];

/** Whether a reason is real text, not blank. */
const present = (value: string | null | undefined) => typeof value === 'string' && value.trim().length > 0;

/** What keeps the caller from starting work on the task: empty when nothing does. */
export function specGateProblems(task: GateTask, memberId: string): string[] {
  const problems: string[] = [];
  if (task.ai_readiness === 'needs_spec') {
    problems.push('the task is not ai_ready: it is needs_spec, so its spec is not finished yet');
  } else if (task.ai_readiness !== 'ai_ready') {
    // No readiness, or human_only: a person's task, never an agent's.
    problems.push('the task is not ai_ready');
  }
  if (!present(task.description)) problems.push('the task has no description');
  if (!(task.acceptance_criteria ?? []).some((row) => present(row?.criterion))) {
    problems.push('the task has no acceptance criteria');
  }
  if (task.dependencies_met === false) {
    const open = (task.blocked_by ?? []).filter((blocker) => blocker?.status !== 'done').map((blocker) => blocker.title || blocker.id).filter(Boolean);
    problems.push(`unfinished tasks block it${open.length ? ` (${open.join(', ')})` : ''}`);
  }
  const me = memberId.toLowerCase();
  if (!(task.assignee_ids ?? []).some((id) => String(id).toLowerCase() === me)) {
    problems.push('the task is not assigned to you');
  }
  return problems;
}

/**
 * Starting work: from todo or in_progress freely; from any other status only
 * with a reentry_reason (the person's instruction that sends it back to work).
 */
export function startStatusProblem(task: GateTask, reentryReason?: string | null): string | null {
  const status = task.status ?? 'unknown';
  if (WORK_START_STATUSES.includes(status) || present(reentryReason)) return null;
  return `the task is ${status}: work starts only from todo or in_progress, so send reentry_reason when a person told you to take it back to work`;
}

/** The timer runs only on a task in progress. */
export function timerStatusProblem(task: GateTask): string | null {
  return task.status === 'in_progress' ? null : `the task is ${task.status ?? 'unknown'}: the timer runs only on a task in_progress (start_task moves it there)`;
}

/** The criteria still open on a task: none at all counts as unmet too. */
export function unmetCriteria(task: GateTask): { total: number; unmet: string[] } {
  const rows = (task.acceptance_criteria ?? []).filter((row) => present(row?.criterion));
  return { total: rows.length, unmet: rows.filter((row) => row.satisfied !== true).map((row) => String(row.criterion).trim()) };
}

/** 422 spec_gate_failed: work does not start, nothing was written. */
export function specGateFailed(problems: string[]): ApiError {
  return new ApiError(422, 'VALIDATION_ERROR', `Spec gate failed: ${problems.join('; ')}. Nothing was changed. Ask whoever owns the spec to fix it first.`, {
    reason: 'spec_gate_failed',
    problems,
  });
}

/** 422 criteria_unmet: the work is not handed off, nothing was written. */
export function criteriaUnmet(total: number, unmet: string[]): ApiError {
  const shown = unmet.slice(0, 5).join('; ') + (unmet.length > 5 ? '; ...' : '');
  const message = total === 0
    ? 'The task has no acceptance criteria, so it cannot be handed off. Ask for criteria first.'
    : `Every acceptance criterion must be satisfied before hand-off. Still open: ${shown}. Finish and check each one, or ask a blocking question; never split or defer scope yourself.`;
  return new ApiError(422, 'VALIDATION_ERROR', message, { reason: 'criteria_unmet', unmet });
}

/** 422 invalid_status: the task is not where this step starts from. */
export function invalidStatus(task: GateTask, wanted: string, hint: string): ApiError {
  return new ApiError(422, 'VALIDATION_ERROR', `The task is ${task.status ?? 'unknown'}, not ${wanted}. ${hint}`, {
    reason: 'invalid_status',
    status: task.status ?? null,
  });
}
