import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { presentPlan, type Snapshot, type PlanRequest } from '@/lib/project-plan';
import { accessAllowsProject } from './access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { assertProjectWritable } from './request-gate';
import { readPage, type PaginationParams } from './pagination';
import { liveTaskIds } from './task-guards';
import { readProjectsMode } from './home-project';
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
    .select('id, recorded_at, previous_start, previous_due, start_date, due_date, note, kind, task:tasks!inner(id), project:projects!inner(id)', { count: 'exact' })
    .eq('task_id', task).eq('project_id', project).eq('task.project_id', project).is('task.deleted_at', null).is('project.deleted_at', null)
    .order('recorded_at', { ascending: false }).order('id', { ascending: false }), page);
  if (error) throw error;
  const entries = (data ?? []).map(({ id, recorded_at, previous_start, previous_due, start_date, due_date, note, kind }) =>
    ({ id, recorded_at, previous_start, previous_due, start_date, due_date, note, kind }));
  return { entries, total: count ?? 0 };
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
  const plan = presentPlan(state, input.change);
  // A preview binds the full graph, calendar, dates, reason, recipient and
  // calculated output. Only the server generates the final list of writes.
  const version = createHash('sha256').update(JSON.stringify([actor,state,input.change,input.reason,plan])).digest('hex');
  if (input.action === 'preview') return { ...plan, version };
  if (input.version !== version) throw conflict(changed);
  if (!plan.allowed) throw badRequest('Resolve schedule conflicts before applying these dates.');
  const { data, error } = await service.rpc('apply_schedule', {
    ...actor, p_snapshot: state, p_reason: input.reason,
    p_moves: plan.moves.map(({ id, start_date, due_date }) => ({ id, start_date, due_date })),
  });
  if (error) throw error;
  if (!data) throw conflict(changed);
  return { batch: data as string };
}
