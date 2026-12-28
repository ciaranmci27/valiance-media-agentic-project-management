import type { SupabaseClient } from '@supabase/supabase-js';
import { delayReport, REPORT_STATUSES, saidAbout, type DelayReportAnswer, type DelayReportChange } from '@/lib/delay-report';
import { isCalendarDate } from '@/lib/task-templates';
import type { LateBy, TaskDelay } from '@/lib/task-delays';
import { finishOf } from '@/lib/template-run';
import { callerHolds, type AgentCaller } from './agent-owners';
import { ApiError, forbidden } from './errors';
import { readAll } from './read-all';
import { delayFor, delaysByIds, delaySight, delaysOfRuns } from './task-delays';
import { groupNamesOf, missingTemplatesSchema, reachableProjects, reaches, readsAllProjects, templatesMigrationPending } from './task-templates';
import { findRuns, idFilters, loadRuns, runReach } from './template-runs';

/**
 * Delays across tasks, for the API (v1, MCP) and the session routes: the
 * list, and what they cost work started from templates. Both need View
 * delays and View tasks, and hold only what is in projects the caller can
 * open. A guest gets no details in the list, and no report: it adds up work
 * nobody shows them.
 */

const invalid = (message: string, field: string) => new ApiError(422, 'VALIDATION_ERROR', message, { reason: 'invalid_filter', field });

function assertReads(caller: AgentCaller) {
  if (delaySight(caller) === 'none') throw forbidden('Seeing why work is late needs View delays', { reason: 'missing_permission', needs: 'delays.view' });
  if (!callerHolds(caller, 'tasks.read') && !callerHolds(caller, 'tasks.manage_all')) {
    throw forbidden('Delays across tasks need View tasks', { reason: 'missing_permission', needs: 'tasks.read', hint: 'Read the delays of a task of yours with GET /tasks/{id}/delays.' });
  }
}

const DELAY_FILTERS = ['project_id', 'task_id', 'run_id', 'template_id', 'group_id', 'reason_id', 'member_id'] as const;
export type DelayFilters = Record<(typeof DELAY_FILTERS)[number] | 'from' | 'to', string | null>;

export function delayFiltersFrom(searchParams: URLSearchParams): DelayFilters {
  const day = (key: 'from' | 'to') => {
    const value = searchParams.get(key) || null;
    if (value && !isCalendarDate(value)) throw invalid(`${key} must be a date (YYYY-MM-DD)`, key);
    return value;
  };
  return { ...idFilters(searchParams, DELAY_FILTERS), from: day('from'), to: day('to') };
}

export interface ListedDelay extends TaskDelay { task_title: string | null; project_id: string; project_name: string | null }

/** Delays as they stand now, newest first, paged. Undone ones and work in Trash are left out. */
export async function listDelays(service: SupabaseClient, caller: AgentCaller, { project_id, ...filters }: DelayFilters, page: { offset: number; limit: number }): Promise<{ rows: ListedDelay[]; total: number }> {
  assertReads(caller);
  if (project_id && !reaches(caller, project_id)) return { rows: [], total: 0 };
  if (filters.group_id && !(await groupNamesOf(service, [filters.group_id])).size) return { rows: [], total: 0 };
  const projects = project_id ? [project_id] : readsAllProjects(caller) ? null : reachableProjects(caller);
  if (projects && !projects.length) return { rows: [], total: 0 };
  const { data, error } = await service.rpc('find_task_delays', { p_projects: projects, p_filter: Object.fromEntries(Object.entries(filters).filter(([, value]) => value)), p_limit: page.limit, p_offset: page.offset });
  if (error) { if (missingTemplatesSchema(error)) throw templatesMigrationPending(); throw error; }
  const { ids, total } = data as { ids: string[]; total: number };
  const found = new Map((await delaysByIds(service, ids)).map((delay) => [delay.id, delay]));
  const delays = ids.flatMap((id) => found.get(id) ?? []);
  const named = async (table: 'tasks' | 'projects', column: 'title' | 'name', wanted: (string | null)[]) => {
    const unique = [...new Set(wanted.filter((id): id is string => !!id))];
    if (!unique.length) return new Map<string, string>();
    // trash-checked: tasks and projects both carry deleted_at, and a name from the trash is never shown.
    const { data: rows, error: namesError } = await service.from(table).select(`id, ${column}`).in('id', unique).is('deleted_at', null);
    if (namesError) throw namesError;
    return new Map(((rows ?? []) as unknown as Record<string, string>[]).map((row) => [row.id, row[column]]));
  };
  const [titles, names] = await Promise.all([named('tasks', 'title', delays.map((delay) => delay.task_id)), named('projects', 'name', delays.map((delay) => delay.project_id))]);
  const sight = delaySight(caller);
  return { total, rows: delays.map((delay) => ({ ...delayFor(sight, delay)!, task_title: delay.task_id ? titles.get(delay.task_id) ?? null : null, project_id: delay.project_id, project_name: names.get(delay.project_id) ?? null })) };
}

export interface DelayReportFilters { status: (typeof REPORT_STATUSES)[number]; template_id: string | null; group_id: string | null; project_id: string | null }

export function reportFiltersFrom(searchParams: URLSearchParams): DelayReportFilters {
  const status = searchParams.get('status') || 'in_progress';
  if (!(REPORT_STATUSES as readonly string[]).includes(status)) throw invalid(`status is one of ${REPORT_STATUSES.join(', ')}`, 'status');
  return { status: status as DelayReportFilters['status'], ...idFilters(searchParams, ['template_id', 'group_id', 'project_id']) };
}

const REPORT_RUNS_MAX = 1000;

/** Working days started work finishes later than first planned, by reason and by who it waited on. */
export async function reportDelays(service: SupabaseClient, caller: AgentCaller, filters: DelayReportFilters): Promise<DelayReportAnswer> {
  assertReads(caller);
  if (caller.access.role === 'guest') throw forbidden('The delay report is for the team', { reason: 'guest' });
  const empty = { ...delayReport([], new Map()), paused: 0, complete: true };
  const reach = runReach(caller);
  // On the team, with no project to open yet.
  if (!reach) return empty;
  if (filters.project_id && !reaches(caller, filters.project_id)) return empty;
  if (filters.group_id && !(await groupNamesOf(service, [filters.group_id])).size) return empty;
  const page = { offset: 0, limit: REPORT_RUNS_MAX };
  const found = await Promise.all((filters.status === 'all' ? [true, false] : [filters.status === 'in_progress']).map((open) => findRuns(service, reach, filters, open, page)));
  const all = await loadRuns(service, caller, found.flatMap((part) => part.ids));
  const runs = all.filter((run) => run.section?.status !== 'paused');
  const ids = runs.map((run) => run.row.id as string);
  const [changes, delays] = await Promise.all([changesOf(service, ids), delaysOfRuns(service, delaySight(caller), ids)]);
  const said = saidAbout([...changes.values()].flat(), delays);
  const report = delayReport(runs.map((run) => ({
    id: run.row.id, name: run.name, calendar: run.state.calendar, original: run.state.original_finish, finish: finishOf(run.state).date, changes: changes.get(run.row.id) ?? [],
  })), said);
  return { ...report, paused: all.length - runs.length, complete: found.every((part) => part.total <= REPORT_RUNS_MAX) };
}

const day = (value: string | null) => (value ? String(value).slice(0, 10) : null);

/** Every change to these runs, by run. */
async function changesOf(service: SupabaseClient, ids: string[]): Promise<Map<string, DelayReportChange[]>> {
  const out = new Map<string, DelayReportChange[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const rows = await readAll<Omit<DelayReportChange, 'late_task'> & { run_id: string; late: LateBy | null }>((from, to) => service.from('task_template_run_changes')
      .select('id, run_id, undoes, late, finish_from, finish_to, created_at').in('run_id', batch).order('created_at').order('id').range(from, to));
    for (const { run_id, late, ...change } of rows) out.set(run_id, [...(out.get(run_id) ?? []), { ...change, finish_from: day(change.finish_from), finish_to: day(change.finish_to), late_task: late?.task_id ?? null }]);
  }
  return out;
}
