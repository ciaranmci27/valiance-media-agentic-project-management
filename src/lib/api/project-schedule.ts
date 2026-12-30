import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { presentPlan, pushedByPlan, type Snapshot, type PlanRequest } from '@/lib/project-plan';
import { accessAllowsProject } from './access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { assertProjectWritable } from './request-gate';
import { readPage, type PaginationParams } from './pagination';
import { liveTaskIds } from './task-guards';
import { canTakeBack, followersOfSchedule, pushedByDate, settleTemplateTasks, takeBackFollowers } from './template-runs';
import { delaySight, delaysOfEvents, readableTask, readDelayReasons, reasonNeeded, type PushedMoves } from './task-delays';
import type { TaskDelay } from '@/lib/task-delays';
import { readProjectsMode } from './home-project';
import { readWorkspaceDays } from './working-days';
import { badRequest, conflict, forbidden, notFound } from './errors';

const changed = 'The schedule changed. Reload the project and preview again.';

async function checkMode(service: SupabaseClient, project: string) {
  const mode = await readProjectsMode(service);
  if (mode.ready && (mode.mode === 'home_only' ? mode.home_project?.id !== project :
    !mode.home_in_use && mode.home_project?.id === project)) throw notFound('Project');
}

export async function taskScheduleHistory(service: SupabaseClient, caller: AgentCaller, project: string, task: string, page: PaginationParams) {
  // The service client bypasses session RLS. Assigned-only access remains app
  // only, where the signed-in client reads the events under their task policy.
  if ((!callerHolds(caller, 'tasks.read') && !callerHolds(caller, 'tasks.manage_all'))
    || !accessAllowsProject(caller.access, project, callerChannel(caller))) throw forbidden('Task history is unavailable.');
  await checkMode(service, project);
  const current = await service.from('tasks').select('parent_task_id, project:projects!inner(id)')
    .eq('id', task).eq('project_id', project).is('deleted_at', null).is('project.deleted_at', null).maybeSingle();
  if (current.error) throw current.error;
  if (!current.data || (current.data.parent_task_id && !(await liveTaskIds(service, [task])).has(task))) throw notFound('Task');

  // Events stay in the project where they happened, even after a task moves.
  const { data, count, error } = await readPage(service.from('task_schedule_events')
    .select(`${EVENT_FIELDS}, task:tasks!inner(id), project:projects!inner(id)`, { count: 'exact' })
    .eq('task_id', task).eq('project_id', project).eq('task.project_id', project).is('task.deleted_at', null).is('project.deleted_at', null)
    .order('recorded_at', { ascending: false }).order('id', { ascending: false }), page);
  if (error) throw error;
  return { entries: await eventsFor(service, caller, task, (data ?? []) as unknown as EventRow[]), total: count ?? 0 };
}

const EVENT_FIELDS = 'id, recorded_at, previous_start, previous_due, start_date, due_date, note, kind, batch_id';
type EventRow = Omit<TaskDateEvent, 'delay'> & { batch_id: string | null };

/** One change to a task's dates. delay is why, for someone with View delays, when that was said with it. */
export interface TaskDateEvent {
  id: string; recorded_at: string; previous_start: string | null; previous_due: string | null; start_date: string | null; due_date: string | null;
  note: string | null; kind: 'dates' | 'delay' | 'resolved'; delay: TaskDelay | null;
}

/**
 * What was typed about a delay reaches only the people who may read it. Why a
 * project's dates moved is part of its plan: anyone who reads all its tasks
 * sees it, except a guest. Everyone keeps the dates.
 */
async function eventsFor(service: SupabaseClient, caller: AgentCaller, taskId: string, rows: EventRow[]): Promise<TaskDateEvent[]> {
  const full = delaySight(caller) === 'full';
  const plan = caller.access.role !== 'guest' && (callerHolds(caller, 'tasks.read') || callerHolds(caller, 'tasks.manage_all'));
  const delays = await delaysOfEvents(service, caller, taskId, rows.map((row) => row.batch_id));
  return rows.map(({ batch_id, note, ...row }) => ({ ...row, note: full || (row.kind === 'dates' && plan) ? note : null, delay: (batch_id && delays.get(batch_id)) || null }));
}

/** A task's date changes, for anyone who may open the task: the signed-in app reads its history here. */
export async function taskDateHistory(service: SupabaseClient, caller: AgentCaller, taskId: string, page: PaginationParams) {
  const task = await readableTask(service, caller, taskId);
  const { data, count, error } = await readPage(service.from('task_schedule_events').select(EVENT_FIELDS, { count: 'exact' })
    .eq('task_id', task.id).eq('project_id', task.project_id).order('recorded_at', { ascending: false }).order('id', { ascending: false }), page);
  if (error) throw error;
  return { entries: await eventsFor(service, caller, task.id, (data ?? []) as unknown as EventRow[]), total: count ?? 0, page: page.page, limit: page.limit };
}

/** What a plan moves later besides the task it is about: by the timeline, and by the template that task came from. */
async function othersPushed(service: SupabaseClient, caller: AgentCaller, moves: ReturnType<typeof presentPlan>['moves'], root: { id: string; due_date: string | null }): Promise<PushedMoves> {
  const own = moves.find((move) => move.id === root.id);
  const mine = pushedByPlan(moves, root.id).map(({ id, title, fromDue, due_date }) => ({ task_id: id, title, from: fromDue, to: due_date }));
  const { data, error } = own?.due_date && own.due_date !== root.due_date ? await service.from('tasks').select('template_run_id').eq('id', root.id).is('deleted_at', null).maybeSingle() : { data: null, error: null };
  // Before the database update no task knows its run.
  if (error && !['42703', 'PGRST204'].includes(error.code)) throw error;
  const step = data?.template_run_id ? await pushedByDate(service, caller, { id: root.id, due_date: root.due_date, template_run_id: data.template_run_id as string }, own!.due_date) : null;
  return { late: step?.late ?? null, hidden: 0, moves: [...mine, ...(step?.moves ?? []).filter((move) => !mine.some((entry) => entry.task_id === move.task_id))] };
}

export async function projectSchedule(service: SupabaseClient, caller: AgentCaller, input: PlanRequest) {
  const { project } = input;
  if (!callerHolds(caller, 'tasks.manage_all') || !accessAllowsProject(caller.access, project, callerChannel(caller))) {
    throw forbidden('Managing a project schedule requires access to all its tasks.');
  }
  assertProjectWritable(project);
  await checkMode(service, project);
  const actor = { p_project: project, p_actor: caller.memberId };
  if (input.action === 'undo') {
    // What followed it in work started from a template goes back first, once every part of it can.
    const followed = await followersOfSchedule(service, input.batch);
    if (followed.length) {
      const same = await service.rpc('schedule_unchanged', { ...actor, p_batch: input.batch });
      if (same.error) throw same.error;
      if (!same.data || !(await canTakeBack(service, caller, followed)) || !(await takeBackFollowers(service, caller, followed, input.batch))) throw conflict(changed);
    }
    const { data, error } = await service.rpc('undo_schedule', { ...actor, p_batch: input.batch });
    if (error) throw error;
    if (!data) throw conflict(changed);
    return { undone: true };
  }

  const read = await service.rpc('schedule_snapshot', { p_project: project });
  if (read.error) throw read.error;
  if (!read.data) throw notFound('Project');
  const state = read.data as Snapshot;
  const root = state.tasks.find(row => row.id === input.change.id);
  if (!root) throw notFound('Task');
  if (root.start_date !== input.original.start_date || root.due_date !== input.original.due_date) throw conflict(changed);
  const plan = presentPlan(state, input.change, (await readWorkspaceDays(service)).calendar);
  // A preview binds the full graph, calendar, dates, reason, recipient and
  // calculated output. Only the server generates the final list of writes.
  const version = createHash('sha256').update(JSON.stringify([actor,state,input.change,input.reason,plan])).digest('hex');
  const pushed = await othersPushed(service, caller, plan.moves, root);
  // What follows by a template moves with it, though the timeline's own plan does not hold it.
  if (input.action === 'preview') return { ...plan, version, needs_reason: pushed.moves.length > 0, follows: pushed.moves.filter((move) => !plan.moves.some((entry) => entry.id === move.task_id)) };
  if (input.version !== version) throw conflict(changed);
  if (!plan.allowed) throw badRequest('Resolve schedule conflicts before applying these dates.');
  // Someone else has to wait: the reason is part of the change, and the steps that follow by a template carry it too.
  if (pushed.moves.length && !input.reason) {
    const view = await readDelayReasons(service);
    throw reasonNeeded({ ...view, settings: { ...view.settings, reason_required: false } }, pushed, 'Preview the same change again with reason saying why, then apply it.');
  }
  const { data, error } = await service.rpc('apply_schedule', {
    ...actor, p_snapshot: state, p_reason: input.reason,
    p_moves: plan.moves.map(({ id, start_date, due_date }) => ({ id, start_date, due_date })),
  });
  if (error) throw error;
  if (!data) throw conflict(changed);
  await settleTemplateTasks(service, caller, plan.moves.map((move) => move.id), { batch: data as string, ...(input.reason ? { delay: { details: input.reason } } : {}) });
  return { batch: data as string };
}
