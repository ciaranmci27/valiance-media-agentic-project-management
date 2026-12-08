import { z } from 'zod';
import type { ApiError } from '@/lib/api/errors';
import {
  criteriaUnmet, invalidStatus, specGateFailed, specGateProblems, startStatusProblem, timerStatusProblem, unmetCriteria, WORK_START_STATUSES,
  type GateTask,
} from '@/lib/api/work-gates';
import type { CallRoute, PmTool, RouteResult, ToolOutcome } from '../core';
import { readEvery } from './read-every';

/**
 * A builder agent's work tools: start a task, hand it off, and run the day's
 * timer on it, with the gates (lib/api/work-gates.ts) checked on the server
 * before anything is written. Each step is the v1 route REST uses, run as
 * the caller's key, so withApi still decides who may do what; the first step
 * that does not succeed (a refusal, or 202 awaiting_approval) ends the tool
 * and is its answer.
 *
 * Time is billable, so these tools never set an entry's times, hours or
 * work type: a pause may only end the running segment earlier (worked_until,
 * bounded by the pause route), and update changes only the description and
 * the linked tasks.
 */

const TASKS_PATH = '/api/v1/tasks/{id}';
const CLAIM_PATH = '/api/v1/tasks/{id}/claim';
const COMMENTS_PATH = '/api/v1/tasks/{id}/comments';
const ENTRIES_PATH = '/api/v1/projects/{id}/time-entries';
const ENTRY_PATH = '/api/v1/projects/{id}/time-entries/{entryId}';
const PAUSE_PATH = '/api/v1/projects/{id}/time-entries/{entryId}/pause';
const RESUME_PATH = '/api/v1/projects/{id}/time-entries/{entryId}/resume';
const STOP_PATH = '/api/v1/projects/{id}/time-entries/{entryId}/stop';

const uuid = (what: string) => z.uuid(`${what} must be a uuid`);

/** An entry's open segment may end earlier than now: an ISO time with its offset (Z or +hh:mm). */
export const workedUntilInput = z.iso.datetime({ offset: true, message: 'worked_until must be an ISO 8601 time with its offset, such as 2026-12-07T14:05:00Z' })
  .describe('pause only: when you really stopped working, if earlier than now (after a cut-off). It must fall inside the running segment and not in the future, so it only ever shortens billed time');

const instanceInput = z.string().min(1).max(100);

/** The actions on an existing entry, shared by timer and task_timer. */
export type EntryAction = 'pause' | 'resume' | 'stop' | 'update';

export interface EntryActionArgs {
  project_id: string;
  entry_id: string;
  worked_until?: string;
  description?: string;
  task_ids?: string[];
}

/**
 * The argument rules for an action on an existing entry: worked_until only on
 * pause, description and task_ids only on update (which needs one of them).
 * Never times or work_type: those change billed hours.
 */
export function entryActionIssues(args: { action: string; worked_until?: unknown; description?: unknown; task_ids?: unknown }, ctx: z.RefinementCtx) {
  if (args.worked_until !== undefined && args.action !== 'pause') {
    ctx.addIssue({ code: 'custom', path: ['worked_until'], message: 'worked_until is for pause only' });
  }
  if (args.action === 'update' && args.description === undefined && args.task_ids === undefined) {
    ctx.addIssue({ code: 'custom', path: ['description'], message: 'update needs description or task_ids' });
  }
}

/** Runs pause, resume, stop or update on one of the caller's entries. */
export async function runEntryAction(action: EntryAction, args: EntryActionArgs, call: CallRoute): Promise<ToolOutcome> {
  const params = { id: args.project_id, entryId: args.entry_id };
  if (action === 'update') {
    // Only the description and the linked tasks (task_ids replaces the list).
    const body = {
      ...(args.description !== undefined ? { description: args.description } : {}),
      ...(args.task_ids !== undefined ? { task_ids: args.task_ids } : {}),
    };
    return { kind: 'route', result: await call({ method: 'PATCH', path: ENTRY_PATH, params, body }) };
  }
  const path = action === 'pause' ? PAUSE_PATH : action === 'resume' ? RESUME_PATH : STOP_PATH;
  const result = await call({
    method: 'POST',
    path,
    params,
    // The body only when worked_until is set: a plain pause sends none.
    ...(action === 'pause' && args.worked_until ? { body: { worked_until: args.worked_until } } : {}),
  });
  return {
    kind: 'route',
    result,
    present: (data) => {
      const row = data as { end_time?: string | null } | null;
      return action === 'resume' && row?.end_time ? { ...row, finalized: true } : data;
    },
  };
}

/** A gate's refusal, answered as a route refusal would be. */
function refused(error: ApiError): ToolOutcome {
  return {
    kind: 'route',
    result: { status: error.statusCode, envelope: { success: false, error: { code: error.code, message: error.message, details: error.details } } },
  };
}

/** A step that did its change: 2xx with data, and not 202 awaiting_approval (nothing done yet). */
function succeeded(result: RouteResult): boolean {
  return result.status >= 200 && result.status < 300 && result.status !== 202 && result.envelope?.success === true;
}

/** The step that stopped the tool is its answer; a 202 says which step waits, and that nothing after it ran. */
function stoppedAt(step: string, result: RouteResult): ToolOutcome {
  return {
    kind: 'route',
    result,
    present: (data) => (result.status === 202 && data && typeof data === 'object'
      ? { ...(data as Record<string, unknown>), step, note: `${step} waits on approval; nothing after it ran. Call this tool again once it is approved.` }
      : data),
  };
}

async function readTask(call: CallRoute, taskId: string): Promise<{ task: GateTask & Record<string, unknown> } | { stop: ToolOutcome }> {
  const result = await call({ method: 'GET', path: TASKS_PATH, params: { id: taskId } });
  if (!succeeded(result)) return { stop: stoppedAt('read_task', result) };
  return { task: result.envelope?.data as GateTask & Record<string, unknown> };
}

/**
 * A small, stable fingerprint of a comment's text (two FNV-1a 32-bit
 * hashes), for an Idempotency-Key that makes a rerun's comment a replay.
 * No node:crypto: this file is listed on the docs page too.
 */
function fingerprint(text: string): string {
  let a = 0x811c9dc5;
  let b = 0x01000193 ^ text.length;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x5bd1e995) >>> 0;
  }
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

interface TimeEntryRow {
  id: string;
  member_id?: string;
  instance_id?: string | null;
  end_time?: string | null;
  segments?: Array<{ start: string; end: string | null }> | null;
  task_ids?: string[] | null;
}

/** start_task: the gate, then the claim, then in_progress. */
const startTask: PmTool = {
  name: 'start_task',
  lead: 'Start work on a task: check its spec, claim it.',
  progressLabel: 'Starting a task',
  detail:
    'Reads the task and checks it first: ai_ready (needs_spec means its spec is not finished), a real description, at least one acceptance criterion, no unfinished blocker, and you are an assignee. Work starts from todo or in_progress; from any other status send reentry_reason, the instruction a person gave you to take it back to work. Any problem is 422 spec_gate_failed with problems[] and nothing is changed. Then it claims the task for you (lease_minutes, default 30, and instance_id as claim_task takes them; 409 when someone else holds it) and moves it to in_progress. Answers { task, claim, previous_status, reentry_reason }. Start the day\'s timer with task_timer.',
  input: z.object({
    task_id: uuid('task_id'),
    lease_minutes: z.number().int().min(1).max(240).optional(),
    instance_id: instanceInput.optional().describe('Which copy of you, when you run several at once (your instance_id)'),
    reentry_reason: z.string().trim().min(1).max(2000).optional().describe('Only to take a task back to work from in_review, done or backlog: what the person told you'),
  }).strict(),
  permission: 'tasks.manage_assigned',
  requires: ['tasks.read'],
  routes: [
    { method: 'GET', path: TASKS_PATH },
    { method: 'POST', path: CLAIM_PATH },
    { method: 'PATCH', path: TASKS_PATH },
  ],
  write: true,
  destructive: false,
  idempotent: true,
  agentsOnly: true,
  run: async (args, call, context) => {
    const { task_id, lease_minutes, instance_id, reentry_reason } = args as { task_id: string; lease_minutes?: number; instance_id?: string; reentry_reason?: string };
    const read = await readTask(call, task_id);
    if ('stop' in read) return read.stop;
    const { task } = read;
    const statusProblem = startStatusProblem(task, reentry_reason);
    const problems = [...(statusProblem ? [statusProblem] : []), ...specGateProblems(task, context.memberId)];
    if (problems.length) return refused(specGateFailed(problems));

    const claim = await call({
      method: 'POST',
      path: CLAIM_PATH,
      params: { id: task_id },
      body: { ...(lease_minutes !== undefined ? { lease_minutes } : {}), ...(instance_id !== undefined ? { instance_id } : {}) },
    });
    if (!succeeded(claim)) return stoppedAt('claim', claim);
    const claimed = claim.envelope?.data as Record<string, unknown>;

    let current: Record<string, unknown> = claimed;
    if (task.status !== 'in_progress') {
      const moved = await call({ method: 'PATCH', path: TASKS_PATH, params: { id: task_id }, body: { status: 'in_progress' } });
      if (!succeeded(moved)) return stoppedAt('move_to_in_progress', moved);
      current = moved.envelope?.data as Record<string, unknown>;
    }
    return {
      kind: 'payload',
      payload: {
        ok: true,
        data: {
          task: current,
          claim: claimed?.claim ?? null,
          previous_status: task.status ?? null,
          // Kept only when it was needed: the record of why work re-entered.
          reentry_reason: WORK_START_STATUSES.includes(task.status ?? '') ? null : reentry_reason ?? null,
        },
      },
    };
  },
};

/** hand_off_task: in_progress with every criterion met, then the comment, then in_review. */
const handOffTask: PmTool = {
  name: 'hand_off_task',
  lead: 'Hand finished work on a task off for review.',
  progressLabel: 'Handing off a task',
  detail:
    'The task must be in_progress (422 invalid_status otherwise) with at least one acceptance criterion and every one satisfied (422 criteria_unmet with unmet[] otherwise: finish and check each, never defer scope yourself); nothing is changed when it is refused. Then it comments on the task with pr_url and note, and moves it to in_review. The comment comes first so the review always finds the PR link; a rerun (after a failure, or once a held comment is approved) finds the comment on the task and does not post it twice. Answers { task, comment }.',
  input: z.object({
    task_id: uuid('task_id'),
    pr_url: z.url().max(2000).optional().describe('The pull request with the work, when there is one'),
    note: z.string().trim().min(1).max(10_000).optional().describe('What the reviewer should know'),
  }).strict(),
  permission: 'tasks.manage_assigned',
  requires: ['tasks.read'],
  routes: [
    { method: 'GET', path: TASKS_PATH },
    { method: 'GET', path: COMMENTS_PATH },
    { method: 'POST', path: COMMENTS_PATH },
    { method: 'PATCH', path: TASKS_PATH },
  ],
  write: true,
  destructive: false,
  idempotent: false,
  agentsOnly: true,
  run: async (args, call, context) => {
    const { task_id, pr_url, note } = args as { task_id: string; pr_url?: string; note?: string };
    const read = await readTask(call, task_id);
    if ('stop' in read) return read.stop;
    const { task } = read;
    if (task.status !== 'in_progress') {
      return refused(invalidStatus(task, 'in_progress', task.status === 'in_review' ? 'It is already handed off.' : 'Start it with start_task and finish the work first.'));
    }
    const { total, unmet } = unmetCriteria(task);
    if (total === 0 || unmet.length) return refused(criteriaUnmet(total, unmet));

    const text = ['Ready for review.', ...(pr_url ? [`PR: ${pr_url}`] : []), ...(note ? ['', note] : [])].join('\n');
    // The comment may already be on the task: an earlier run posted it, or a
    // held one was approved and the server posted it under its own key. The
    // Idempotency-Key cannot tell: it keeps a held post's 202 for 24 hours.
    const comments = await readEvery<{ user_id?: string | null; text?: string | null }>(call, COMMENTS_PATH, task_id);
    if ('stopped' in comments) return stoppedAt('find_comment', comments.stopped);
    let comment: unknown = comments.rows.find((row) => row.user_id === context.memberId && row.text === text);
    if (!comment) {
      const posted = await call({
        method: 'POST',
        path: COMMENTS_PATH,
        params: { id: task_id },
        body: { user_id: context.memberId, text },
        idempotencyKey: `hand_off_task:${task_id}:${fingerprint(text)}`,
      });
      if (!succeeded(posted)) return stoppedAt('comment', posted);
      comment = posted.envelope?.data ?? null;
    }

    const moved = await call({ method: 'PATCH', path: TASKS_PATH, params: { id: task_id }, body: { status: 'in_review' } });
    if (!succeeded(moved)) return stoppedAt('move_to_in_review', moved);
    return { kind: 'payload', payload: { ok: true, data: { task: moved.envelope?.data ?? null, comment } } };
  },
};

/**
 * task_timer start: the gate and in_progress, then the caller's open entry
 * on the task's project (for this copy) is the day's: resumed when paused and
 * the task linked to it. A pause from an earlier day closes that entry on the
 * resume (the resume route's rule), and a new one is opened, as when there
 * is none.
 */
async function startTaskTimer(args: { task_id: string; description?: string; instance_id?: string }, call: CallRoute, memberId: string): Promise<ToolOutcome> {
  const read = await readTask(call, args.task_id);
  if ('stop' in read) return read.stop;
  const { task } = read;
  const statusProblem = timerStatusProblem(task);
  const problems = [...(statusProblem ? [statusProblem] : []), ...specGateProblems(task, memberId)];
  if (problems.length) return refused(specGateFailed(problems));
  const projectId = String(task.project_id ?? '');
  const params = { id: projectId };

  const listed = await call({
    method: 'GET',
    path: ENTRIES_PATH,
    params,
    query: { member_id: memberId, running: true, limit: 100, ...(args.instance_id ? { instance_id: args.instance_id } : {}) },
  });
  if (!succeeded(listed)) return stoppedAt('find_open_entry', listed);
  const copy = args.instance_id ?? null;
  // Unfinalized entries (running or paused) are one per member, project and
  // copy; an entry naming no copy is the agent itself.
  const open = ((listed.envelope?.data ?? []) as TimeEntryRow[])
    .find((entry) => entry.member_id === memberId && (entry.instance_id ?? null) === copy && !entry.end_time);

  let closedEntryId: string | null = null;
  if (open) {
    const entryParams = { id: projectId, entryId: open.id };
    const segments = Array.isArray(open.segments) ? open.segments : [];
    const paused = segments.length > 0 && segments[segments.length - 1].end !== null;
    let resumedRow: TimeEntryRow | null = null;
    if (paused) {
      const resume = await call({ method: 'POST', path: RESUME_PATH, params: entryParams });
      if (!succeeded(resume)) return stoppedAt('resume', resume);
      const row = resume.envelope?.data as TimeEntryRow;
      if (row?.end_time) closedEntryId = open.id; // An earlier day's entry, now closed at its pause.
      else resumedRow = row;
    }
    if (!closedEntryId) {
      const linked = (open.task_ids ?? []).map(String);
      const alreadyLinked = linked.includes(args.task_id);
      // The resume answer carries no task links: they are the listed entry's.
      let entry: unknown = resumedRow ? { ...resumedRow, task_ids: linked } : open;
      if (!alreadyLinked) {
        const patched = await call({ method: 'PATCH', path: ENTRY_PATH, params: entryParams, body: { task_ids: [...linked, args.task_id] } });
        if (!succeeded(patched)) return stoppedAt('link_task', patched);
        entry = patched.envelope?.data;
      }
      return {
        kind: 'payload',
        payload: { ok: true, data: { entry, joined: true, resumed: resumedRow !== null, task_linked: !alreadyLinked, project_id: projectId, task_id: args.task_id } },
      };
    }
  }

  const created = await call({
    method: 'POST',
    path: ENTRIES_PATH,
    params,
    // member_id is the caller's; the route and the agent's billing settings decide rate and work type.
    body: {
      member_id: memberId,
      description: args.description ?? `Work on: ${String(task.title ?? '').trim()}`,
      task_ids: [args.task_id],
      ...(args.instance_id ? { instance_id: args.instance_id } : {}),
    },
  });
  if (!succeeded(created)) return stoppedAt('create_entry', created);
  return {
    kind: 'payload',
    payload: {
      ok: true,
      data: {
        entry: created.envelope?.data ?? null, joined: false, resumed: false, task_linked: true, project_id: projectId, task_id: args.task_id,
        ...(closedEntryId ? { closed_entry_id: closedEntryId } : {}),
      },
    },
  };
}

const taskTimer: PmTool = {
  name: 'task_timer',
  lead: "Run the day's timer on a task you work on.",
  progressLabel: 'Running the task timer',
  detail:
    "start (task_id): the task must pass the spec gate and be in_progress (start_task first), else 422 spec_gate_failed with problems[]. Your open entry on its project (for your instance_id, when you send one) is the day's: it is resumed if paused and the task is linked to it; when there is none, or a resume closes an entry paused on an earlier day (closed_entry_id), a new entry is made with description (default \"Work on: <title>\"). Answers { entry, joined, resumed, task_linked, project_id }. pause, resume, stop and update take project_id and entry_id: pause takes worked_until when you really stopped earlier (it only shortens the running segment); update changes only description and task_ids (task_ids replaces the list). Times and work type are never changed here. A resume after a pause that crossed into another day closes the entry instead: check finalized.",
  input: z.object({
    action: z.enum(['start', 'pause', 'resume', 'stop', 'update']),
    task_id: uuid('task_id').optional().describe('start only'),
    project_id: uuid('project_id').optional().describe('pause, resume, stop and update'),
    entry_id: uuid('entry_id').optional().describe('pause, resume, stop and update'),
    worked_until: workedUntilInput.optional(),
    description: z.string().max(2000).optional().describe('start (a new entry only) and update'),
    task_ids: z.array(uuid('task_ids')).max(20).optional().describe('update only: the full list of linked tasks'),
    instance_id: instanceInput.optional().describe('start only: which copy of you, when you run several at once'),
  }).strict().superRefine((args, ctx) => {
    if (args.action === 'start') {
      if (!args.task_id) ctx.addIssue({ code: 'custom', path: ['task_id'], message: 'start needs task_id' });
      for (const field of ['project_id', 'entry_id', 'task_ids'] as const) {
        if (args[field] !== undefined) ctx.addIssue({ code: 'custom', path: [field], message: `start takes no ${field}: the task decides the project` });
      }
    } else {
      if (!args.project_id) ctx.addIssue({ code: 'custom', path: ['project_id'], message: `${args.action} needs project_id` });
      if (!args.entry_id) ctx.addIssue({ code: 'custom', path: ['entry_id'], message: `${args.action} needs entry_id` });
      if (args.task_id !== undefined) ctx.addIssue({ code: 'custom', path: ['task_id'], message: `${args.action} takes no task_id` });
      if (args.instance_id !== undefined) ctx.addIssue({ code: 'custom', path: ['instance_id'], message: `${args.action} takes no instance_id: the entry already names its copy` });
      if (args.action !== 'update' && (args.description !== undefined || args.task_ids !== undefined)) {
        ctx.addIssue({ code: 'custom', path: ['description'], message: 'description and task_ids are for start and update' });
      }
    }
    entryActionIssues(args, ctx);
  }),
  permission: 'tasks.manage_assigned',
  requires: ['tasks.read', 'time.manage_own'],
  // It calls the time entry routes: it goes with Time tracking, as timer does.
  module: 'time',
  routes: [
    { method: 'GET', path: TASKS_PATH },
    { method: 'GET', path: ENTRIES_PATH },
    { method: 'POST', path: ENTRIES_PATH },
    { method: 'PATCH', path: ENTRY_PATH },
    { method: 'POST', path: PAUSE_PATH },
    { method: 'POST', path: RESUME_PATH },
    { method: 'POST', path: STOP_PATH },
  ],
  write: true,
  destructive: false,
  idempotent: false,
  agentsOnly: true,
  run: async (args, call, context) => {
    const { action, ...rest } = args as { action: 'start' | EntryAction; task_id?: string; project_id?: string; entry_id?: string; worked_until?: string; description?: string; task_ids?: string[]; instance_id?: string };
    if (action === 'start') return startTaskTimer({ task_id: rest.task_id as string, description: rest.description, instance_id: rest.instance_id }, call, context.memberId);
    return runEntryAction(action, {
      project_id: rest.project_id as string,
      entry_id: rest.entry_id as string,
      worked_until: rest.worked_until,
      description: rest.description,
      task_ids: rest.task_ids,
    }, call);
  },
};

export const BUILDER_TOOLS: PmTool[] = [startTask, handOffTask, taskTimer];
