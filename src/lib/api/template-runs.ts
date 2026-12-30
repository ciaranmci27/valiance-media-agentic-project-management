import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  assignTemplateKeys, calendarDateLabel, hasDateRules, keyDatesOf, type TemplateKeyDate, type TemplateRole, type TemplateTask,
} from '@/lib/task-templates';
import { changeRun, datesToUpdate, finishOf, lateBy, onlyDaysChanged, planChanges, pushedLater, runDates, workingDaysBetween, type RunChange, type RunPlan, type RunState, type RunStep } from '@/lib/template-run';
import {
  acceptsOnly, asRunChange, calendarChanged, changeDirection, changeResult, describeChange, moveView, needsReason, runView, taskItems, type ChangeTemplateRunInput, type RunReader, type TemplateRunChangeResult, type TemplateRunHistoryEntry, type TemplateRunView,
} from '@/lib/template-run-view';
import type { TemplateInput } from '@/lib/template-dates';
import { MONDAY_TO_FRIDAY } from '@/lib/work-calendar';
import { projectDays } from '@/lib/working-days';
import { accessAllowsProject, resolveMemberAccess } from './access';
import { agentIdsAmong, mayGiveAgentWork, workGiverOf } from './agent-access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { afterResponse } from './after-response';
import { ApiError, forbidden, notFound } from './errors';
import { groupIdsOf, groupNames } from './groups';
import { deliverDueNotifications } from '@/lib/notification-delivery';
import { currentActorVia } from './request-context';
import { assertProjectWritable } from './request-gate';
import { groupNamesOf, missingTemplatesSchema, reachableProjects, reaches, readsAllProjects, requireRead, runnerToday, templatesMigrationPending } from './task-templates';
import { answerFor, checkEditDelay, correctDelay, delayOfChange, delayRow, delaySight, delaysOfChanges, explainedAmong, readDelayReasons, reasonNeeded, saidWhy, writeDelay, type DelayAnswer, type DelayVia, type PushedMoves } from './task-delays';
import { upsertNotification } from './notifications';
import { readWorkspaceDays } from './working-days';
import { byNeed, countRuns, RUN_FILTERS, runMatches, runRow, type TemplateRunCounts, type TemplateRunFilter, type TemplateRunRow } from '@/lib/template-run-list';
import type { DelayInput, LateBy } from '@/lib/task-delays';

/**
 * Work already started from a template: reading it, changing it and taking a
 * change back, for the API (v1, MCP) and the session routes. What a change
 * does is worked out by lib/template-run.ts, the same code the screens
 * preview with; this file says who may ask for it and writes it.
 *
 * Who may do what:
 * - Your own step (or a subtask of one): a new date and when it was really
 *   finished. tasks.manage_assigned. What follows moves with it, whoever has
 *   those steps; only dates that move earlier wait for the run's owner.
 * - Key dates and lead times: tasks.manage_all, or tasks.create when every
 *   open step is theirs, so nobody else's date moves.
 * - Skipping, who fills a role, what a step counts
 *   from, someone else's step: tasks.manage_all.
 * - Moving anybody else's step later, whoever does it: only with why (delay).
 *   Asked without: 422 reason_required, nothing written. Saved already where
 *   tasks are edited: those steps keep their dates and wait as dates to update
 *   until someone says why.
 * - Accepting dates that are out of date: tasks.manage_all, or the run's
 *   owner (its section's owner; whoever started it when it has no section of
 *   its own).
 * Someone who does not read every task sees their own steps, and how many
 * others there are.
 *
 * Writing (pm.change_task_template_run) is one transaction with one entry in
 * the run's history and one notice for each person. A change worked out from
 * an older read is worked out again, or refused when the caller said which
 * revision they saw.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const objectOf = <T,>(value: unknown): Record<string, T> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, T> : {});
const listOf = <T,>(value: unknown): T[] => (Array.isArray(value) ? value as T[] : []);

interface LoadedRun {
  row: Row;
  section: Row | null;
  steps: Row[];
  state: RunState;
  roles: TemplateRole[];
  /** What the database compares before writing. */
  fingerprint: string;
  /** What a caller saw: the run, and the working days its dates go by. */
  revision: string;
  name: string;
  project: string | null;
  calendarChanged: boolean;
  /** What waits to be moved later waits only because of that: nobody is late. */
  onlyDaysChanged: boolean;
  reader: RunReader;
  /** The person who answers for it. */
  ownerId: string | null;
  today: string;
}

const inTrash = () => new ApiError(409, 'CONFLICT', 'Its section is in Trash, so nothing in it can change. Restore the section first.', { reason: 'initiative_in_trash', hint: 'Restore the section from Trash, then try again.' });
const changedSince = () => new ApiError(409, 'CONFLICT', 'Someone changed this a moment ago. Check it again.', { reason: 'run_changed', hint: 'Read the run again, or send dry_run true to see what the change does now.' });

const revisionFrom = (fingerprint: string, calendar: RunState['calendar']) => createHash('md5').update(JSON.stringify([fingerprint, [...calendar.weekdays].sort(), [...calendar.holidays].sort()])).digest('hex');

/** A run as the database has it, for this caller. Out of reach and missing read the same. */
async function loadRun(service: SupabaseClient, caller: AgentCaller, runId: string): Promise<LoadedRun> {
  const read = await readRun(service, caller, runId);
  const [context] = await contextsOf(service, caller, [read]);
  const run = context && runFrom(read, context, caller);
  if (!run) throw notFound('Run');
  return run;
}

interface RunRead { run: Row; section: Row | null; steps: Row[]; fingerprint: string | null }
/** What a run is read with beside its own rows. */
interface RunContext { project: Row; days: Awaited<ReturnType<typeof readWorkspaceDays>>; groups: string[]; today: string }

async function readRun(service: SupabaseClient, caller: AgentCaller, runId: string): Promise<RunRead> {
  if (!UUID.test(runId)) throw notFound('Run');
  const { data, error } = await service.rpc('template_run_state', { p_run: runId });
  if (error) { if (missingTemplatesSchema(error)) throw templatesMigrationPending(); throw error; }
  const read = data as RunRead | null;
  if (!read || !accessAllowsProject(caller.access, read.run.project_id, callerChannel(caller))) throw notFound('Run');
  return read;
}

/** Each read's project and what they all share. Null: its project is gone. */
async function contextsOf(service: SupabaseClient, caller: AgentCaller, reads: readonly RunRead[]): Promise<(RunContext | null)[]> {
  const [projects, days, groups, today] = await Promise.all([
    service.from('projects').select('id, name, schedule_calendar').in('id', [...new Set(reads.map((read) => read.run.project_id as string))]).is('deleted_at', null),
    readWorkspaceDays(service),
    reads.some((read) => read.section?.owner_group_id) ? groupIdsOf(service, caller.memberId) : Promise.resolve([] as string[]),
    runnerToday(service, caller.memberId),
  ]);
  if (projects.error) throw projects.error;
  const at = new Map(((projects.data ?? []) as Row[]).map((project) => [project.id as string, project]));
  return reads.map((read) => { const project = at.get(read.run.project_id); return project ? { project, days, groups, today } : null; });
}

/** A run with what this caller may see and do. Null: nothing of it is theirs to see. */
function runFrom(read: RunRead, { project, days, groups, today }: RunContext, caller: AgentCaller): LoadedRun | null {
  const { run: row, section } = read;

  const snapshot = objectOf<unknown>(row.snapshot);
  const items = assignTemplateKeys(listOf<TemplateTask>(snapshot.items));
  const keyDateList = keyDatesOf(listOf<TemplateKeyDate>(snapshot.key_dates));
  const stored = objectOf<string>(row.key_dates);
  const set = projectDays(project.schedule_calendar, days.calendar);
  const calendar = set ? { weekdays: set.weekdays, holidays: set.holidays } : MONDAY_TO_FRIDAY;
  const own = row.initiative_id ? section : null;
  // In the template's order.
  const place = new Map(items.flatMap((task) => [task.key as string, ...(task.subtasks ?? []).map((subtask) => subtask.key as string)]).map((key, i) => [key, i]));
  const steps = [...read.steps].sort((a, b) => (place.get(a.item_key) ?? place.size) - (place.get(b.item_key) ?? place.size));
  const state: RunState = {
    items, key_date_list: keyDateList, key_dates: Object.keys(stored).length ? stored : { start: String(row.start_date) },
    inputs: listOf<TemplateInput>(snapshot.inputs), input_values: objectOf<number | null>(row.inputs), day_off: (snapshot.day_off as RunState['day_off'] | null) ?? 'keep', calendar,
    role_members: objectOf<string | null>(row.role_members),
    steps: steps.map((step): RunStep => ({
      key: step.item_key, task_id: step.task_id, title: step.title, place: step.project_id !== row.project_id ? 'elsewhere' : step.trashed ? 'trash' : 'here', own_trash: step.own_trash === true,
      done: step.done, delayed: step.delayed === true, finished_on: step.finished_on, due: step.due_date, start: step.start_date, planned_due: step.planned_due_date, planned_start: step.planned_start_date,
      fixed: step.fixed_date === true, parent_task_id: step.parent_task_id, assignee_ids: listOf<string>(step.assignee_ids),
    })),
    section: own ? { start_date: own.start_date, target_date: own.target_date } : null,
    original_finish: row.original_finish ?? steps.map((step) => step.baseline_due ?? step.planned_due_date).filter(Boolean).sort().at(-1) ?? null,
  };
  // Runs from before the planned start was kept: what its dates give it.
  const planned = runDates(state);
  state.steps = state.steps.map((step) => (step.planned_start === null && step.start && !step.done ? { ...step, planned_start: planned.get(step.key)?.start ?? null } : step));

  const daysChanged = calendarChanged(snapshot.calendar, calendar);

  // Who is asking, and what of it is theirs.
  const manageAll = callerHolds(caller, 'tasks.manage_all');
  const guest = caller.access.role === 'guest';
  const mine = new Set(steps.filter((step) => listOf<string>(step.assignee_ids).includes(caller.memberId)).map((step) => step.task_id as string));
  const isMine = (step: Row) => mine.has(step.task_id) || (!!step.parent_task_id && mine.has(step.parent_task_id));
  const readsAll = manageAll || callerHolds(caller, 'tasks.read');
  const readsOwn = callerHolds(caller, 'tasks.read_assigned');
  const sees = readsAll ? null : new Set(steps.filter((step) => readsOwn && (isMine(step) || step.created_by === caller.memberId)).map((step) => step.item_key as string));
  if (sees && !sees.size) return null;
  const ownerId = own ? own.owner_member_id ?? null : row.run_by ?? null;
  const owns = !guest && callerHolds(caller, 'tasks.manage_assigned') && (own ? own.owner_member_id === caller.memberId || groups.includes(own.owner_group_id) : row.run_by === caller.memberId);
  const editable = (step: Row) => step.project_id === row.project_id && (manageAll || (callerHolds(caller, 'tasks.manage_assigned') && isMine(step)));
  return {
    row, section, steps, state, roles: listOf<TemplateRole>(snapshot.roles), fingerprint: read.fingerprint ?? '', revision: revisionFrom(read.fingerprint ?? '', calendar), project: project.name ?? null, today, ownerId,
    name: (snapshot.run_name as string | undefined) || section?.name || (snapshot.name as string | undefined) || 'Template',
    calendarChanged: daysChanged, onlyDaysChanged: daysChanged && onlyDaysChanged(state, snapshot.calendar as RunState['calendar']),
    reader: { sees, own: new Set(steps.filter(editable).map((step) => step.item_key as string)), change: manageAll, dates: manageAll || (callerHolds(caller, 'tasks.create') && callerHolds(caller, 'tasks.manage_assigned') && steps.every((step) => step.trashed || step.done || editable(step))), accept: manageAll || owns, late: !guest },
  };
}

async function namesOf(service: SupabaseClient, ids: readonly (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Map();
  const { data, error } = await service.from('team_members').select('id, name').in('id', unique);
  if (error) throw error;
  return new Map(((data ?? []) as { id: string; name: string }[]).map((member) => [member.id, member.name]));
}

const ownerGroupOf = (run: LoadedRun) => (run.row.initiative_id ? run.section?.owner_group_id as string | null | undefined : null);

async function viewOf(service: SupabaseClient, run: LoadedRun): Promise<TemplateRunView> {
  const [names, groups] = await Promise.all([namesOf(service, [run.ownerId, ...Object.values(run.state.role_members)]), groupNames(service, [ownerGroupOf(run)])]);
  return viewWith(run, names, groups);
}

function viewWith(run: LoadedRun, names: ReadonlyMap<string, string>, groups: ReadonlyMap<string, string>): TemplateRunView {
  const { row, section } = run;
  const groupId = ownerGroupOf(run);
  return runView(run.state, {
    id: row.id, name: run.name, template: { id: row.template_id, name: row.snapshot?.name ?? '', version: row.template_version }, project_id: row.project_id, project_name: run.project,
    section: section ? { id: section.id, name: section.name, status: section.status, in_trash: !!section.deleted_at, made_by_run: !!row.initiative_id } : null,
    owner: run.ownerId ? { kind: 'member', id: run.ownerId, name: names.get(run.ownerId) ?? null } : groupId ? { kind: 'group', id: groupId, name: groups.get(groupId) ?? null } : null,
    run_by: row.run_by, created_at: row.created_at, revision: run.revision, roles: run.roles, names, calendar_changed: run.calendarChanged, only_days_changed: run.onlyDaysChanged,
    waits_on: new Map(run.steps.map((step) => [step.task_id as string, listOf<string>(step.blocked_by)])),
  }, run.reader);
}

/** One run. state: what the screens preview changes with, for someone who sees every step. */
export async function readTemplateRun(service: SupabaseClient, caller: AgentCaller, runId: string): Promise<{ run: TemplateRunView; state: RunState | null }> {
  const run = await loadRun(service, caller, runId);
  return { run: await viewOf(service, run), state: run.reader.sees ? null : { ...run.state, original_finish: run.reader.late ? run.state.original_finish : null } };
}

// ── The list ────────────────────────────────────────────────────────────

/** Started work a list goes through at once. Past it the list says it is cut. */
export const OPEN_RUNS_MAX = 1000;
const STATES_AT_ONCE = 50;

export interface TemplateRunFilters {
  status: TemplateRunFilter;
  template_id?: string | null;
  group_id?: string | null;
  project_id?: string | null;
  offset: number;
  limit: number;
}

export function runFiltersFrom(searchParams: URLSearchParams): Omit<TemplateRunFilters, 'offset' | 'limit'> {
  const status = searchParams.get('status') ?? 'in_progress';
  if (!(RUN_FILTERS as readonly string[]).includes(status)) {
    throw new ApiError(422, 'VALIDATION_ERROR', `status is one of ${RUN_FILTERS.join(', ')}`, { reason: 'invalid_filter', field: 'status' });
  }
  return { status: status as TemplateRunFilter, ...idFilters(searchParams, ['template_id', 'group_id', 'project_id']) };
}

/** Ids a list is filtered by. One that is not an id is refused, not ignored. */
export function idFilters<K extends string>(searchParams: URLSearchParams, keys: readonly K[]): Record<K, string | null> {
  return Object.fromEntries(keys.map((key) => {
    const value = searchParams.get(key) || null;
    if (value && !UUID.test(value)) throw new ApiError(422, 'VALIDATION_ERROR', `${key} must be a uuid`, { reason: 'invalid_filter', field: key });
    return [key, value];
  })) as Record<K, string | null>;
}

/** Whose runs a caller can list: which projects (null: all), and only with a step of theirs (null: any). Null: none. */
export function runReach(caller: AgentCaller): { projects: string[] | null; member: string | null } | null {
  if (caller.access.role === 'guest') return null;
  const all = callerHolds(caller, 'tasks.manage_all') || callerHolds(caller, 'tasks.read');
  if (!all && !callerHolds(caller, 'tasks.read_assigned')) return null;
  const projects = readsAllProjects(caller) ? null : reachableProjects(caller);
  return projects && !projects.length ? null : { projects, member: all ? null : caller.memberId };
}

/** Which runs match, newest first, before anything is read of them. */
export async function findRuns(service: SupabaseClient, reach: { projects: string[] | null; member: string | null }, filters: Pick<TemplateRunFilters, 'template_id' | 'group_id' | 'project_id'>, open: boolean, page: { offset: number; limit: number }): Promise<{ total: number; ids: string[] }> {
  const { data, error } = await service.rpc('find_template_runs', {
    p_projects: filters.project_id ? [filters.project_id] : reach.projects, p_member: reach.member, p_template: filters.template_id ?? null, p_group: filters.group_id ?? null,
    p_open: open, p_limit: page.limit, p_offset: page.offset,
  });
  if (error) { if (missingTemplatesSchema(error)) throw templatesMigrationPending(); throw error; }
  return data as { total: number; ids: string[] };
}

/** Many runs for this caller, in the order asked for, without what only a change needs. */
export async function loadRuns(service: SupabaseClient, caller: AgentCaller, ids: readonly string[]): Promise<LoadedRun[]> {
  const batches = Array.from({ length: Math.ceil(ids.length / STATES_AT_ONCE) }, (_, i) => ids.slice(i * STATES_AT_ONCE, (i + 1) * STATES_AT_ONCE));
  const reads = new Map<string, RunRead>();
  // A few at a time: each is a read of every step of up to fifty runs.
  for (let i = 0; i < batches.length; i += 4) {
    const answers = await Promise.all(batches.slice(i, i + 4).map((batch) => service.rpc('template_run_states', { p_runs: batch, p_light: true })));
    for (const { data, error } of answers) {
      if (error) throw error;
      for (const row of (data ?? []) as { run_id: string; state: RunRead }[]) reads.set(row.run_id, row.state);
    }
  }
  const found = ids.flatMap((id) => { const read = reads.get(id); return read ? [read] : []; });
  if (!found.length) return [];
  const contexts = await contextsOf(service, caller, found);
  return found.flatMap((read, i) => { const context = contexts[i]; const run = context && runFrom(read, context, caller); return run ? [run] : []; });
}

/**
 * Work started from templates across projects, a line each. Worked out with
 * the same code as the plan on a section's page. Only in projects the caller
 * can open, and for someone who sees only their own tasks, only runs with one
 * of theirs; the counts say no more than the list does. Never for a guest.
 */
export async function listTemplateRuns(service: SupabaseClient, caller: AgentCaller, filters: TemplateRunFilters): Promise<{ rows: TemplateRunRow[]; total: number; counts: TemplateRunCounts; complete: boolean }> {
  requireRead(caller);
  const reach = runReach(caller);
  if (!reach || (filters.project_id && !reaches(caller, filters.project_id))) return { rows: [], total: 0, counts: countRuns([], 0), complete: true };
  // A group in Trash holds nothing, and one it cannot see reads the same.
  if (filters.group_id && !(await groupNamesOf(service, [filters.group_id])).size) return { rows: [], total: 0, counts: countRuns([], 0), complete: true };
  const finished = filters.status === 'finished';
  const [open, done] = await Promise.all([
    findRuns(service, reach, filters, true, { offset: 0, limit: OPEN_RUNS_MAX }),
    findRuns(service, reach, filters, false, finished ? filters : { offset: 0, limit: 0 }),
  ]);
  const runs = await loadRuns(service, caller, [...open.ids, ...done.ids]);
  const [names, groups] = await Promise.all([namesOf(service, runs.flatMap((run) => [run.ownerId, run.row.run_by as string | null])), groupNames(service, runs.map(ownerGroupOf))]);
  const isDone = new Set(done.ids);
  const rows = runs.map((run) => {
    const { row, state, section } = run;
    const here = state.steps.filter((step) => step.place === 'here');
    return runRow(viewWith(run, names, groups), {
      run_by_name: names.get(row.run_by) ?? null, via: row.via, today: run.today, finished: isDone.has(row.id), paused: section?.status === 'paused',
      open_due: here.filter((step) => !step.done).map((step) => step.due), delayed: here.some((step) => step.delayed), done: here.filter((step) => step.done).length, total: here.length,
    });
  });
  const live = rows.filter((row) => row.status !== 'finished').sort(byNeed);
  const counts = countRuns(live, done.total);
  const complete = open.total <= OPEN_RUNS_MAX;
  if (finished) return { rows: rows.filter((row) => row.status === 'finished'), total: done.total, counts, complete };
  const matching = live.filter((row) => runMatches(row, filters.status));
  return { rows: matching.slice(filters.offset, filters.offset + filters.limit), total: matching.length, counts, complete };
}

const refuse = (problems: RunPlan['problems']) => new ApiError(422, 'VALIDATION_ERROR', problems.length === 1 ? problems[0].message : `${problems[0].message} (and ${problems.length - 1} more)`, {
  reason: problems[0].code, errors: problems, ...(problems[0].suggestion ? { suggestion: problems[0].suggestion } : {}),
  hint: problems[0].suggestion ? `Use ${problems[0].suggestion}, or mark the task's date as fixed to keep a day off.` : 'Fix each error and send it again. Send dry_run true to see what a change does first.',
});

/** What was asked, with each step named by its key, and a task that joins the run as a step of its own. */
async function asChange(service: SupabaseClient, caller: AgentCaller, run: LoadedRun, input: ChangeTemplateRunInput): Promise<{ change: RunChange; attach: { task_id: string; item_key: string }[]; state: RunState }> {
  const byTask = new Map(run.state.steps.map((step) => [step.task_id, step.key]));
  const items = new Set(run.state.items.flatMap((task) => [task.key, ...(task.subtasks ?? []).map((subtask) => subtask.key)]));
  const keyOf = (ref: string) => byTask.get(ref) ?? ref;
  const attach: { task_id: string; item_key: string }[] = [];
  let state = run.state;
  for (const { step: ref, date_rule } of input.date_rules ?? []) {
    if (!UUID.test(ref) || (byTask.has(ref) && items.has(byTask.get(ref)!)) || !date_rule) continue;
    const { data, error } = await service.from('tasks').select('id, title, status, project_id, due_date, start_date, fixed_date, parent_task_id, template_run_id, created_by, task_assignees(member_id)')
      .eq('id', ref).eq('project_id', run.row.project_id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    const task = data as Row | null;
    const people = listOf<Row>(task?.task_assignees).map((entry) => entry.member_id as string);
    const mayEdit = run.reader.change || (callerHolds(caller, 'tasks.manage_assigned') && people.includes(caller.memberId));
    if (!task || !mayEdit) throw notFound('Task');
    if (task.template_run_id && task.template_run_id !== run.row.id) {
      throw new ApiError(409, 'CONFLICT', `"${task.title}" is a step of other work started from a template, so it cannot follow this one too.`, { reason: 'step_of_another_run' });
    }
    const key = byTask.get(ref) ?? `added_${ref.replaceAll('-', '').slice(0, 24)}`;
    if (!byTask.has(ref)) attach.push({ task_id: ref, item_key: key });
    byTask.set(ref, key);
    run.reader = { ...run.reader, own: new Set([...run.reader.own, key]), sees: run.reader.sees && new Set([...run.reader.sees, key]) };
    const due = task.due_date ? String(task.due_date).slice(0, 10) : null;
    state = {
      ...state,
      items: [...state.items, { key, title: task.title, description: '', priority: 'medium', tags: [], assignee: null, due_in_days: null, subtasks: [] }],
      steps: [...state.steps.filter((step) => step.key !== key), {
        key, task_id: ref, title: task.title, place: 'here', done: task.status === 'done', finished_on: null, due, start: task.start_date, planned_due: due, planned_start: task.start_date,
        fixed: task.fixed_date === true, parent_task_id: task.parent_task_id, assignee_ids: people,
      }],
    };
  }
  const change = asRunChange(input, keyOf);
  // A step they may not see does not exist for them, so neither its name nor its date comes back in the answer.
  const { sees } = run.reader;
  const hidden = sees ? new Set(state.steps.map((step) => step.key).filter((key) => !sees.has(key))) : null;
  for (const { date_rule } of hidden ? change.rules ?? [] : []) {
    const from = [date_rule, ...(date_rule?.not_before ?? [])].map((lag) => lag?.from).find((key) => key && hidden!.has(key));
    if (from) throw refuse([{ code: 'invalid_rule', field: 'date_rule', message: `No step or key date has the key "${from}"` }]);
  }
  return { attach, state, change };
}

/** Refuses what this caller may not ask for. Steps they cannot see are never named. */
function checkRights(run: LoadedRun, change: RunChange, attached: ReadonlySet<string>, input: Pick<ChangeTemplateRunInput, 'notify'>) {
  const { reader } = run;
  if (reader.change) return;
  const needsAll = (what: string) => forbidden(`${what} needs Manage all tasks`, { reason: 'missing_permission', needs: 'tasks.manage_all', hint: 'You can give your own steps a new date and say when they were finished.' });
  if (!reader.dates && Object.keys(change.key_dates ?? {}).length) throw needsAll('Moving the key dates');
  if (!reader.dates && Object.keys(change.inputs ?? {}).length) throw needsAll('Changing the lead times');
  if (Object.keys(change.roles ?? {}).length) throw needsAll('Changing who does what');
  if (change.steps?.some((entry) => entry.skipped !== undefined)) throw needsAll('Skipping a step');
  if (change.rules?.some((entry) => !attached.has(entry.step))) throw needsAll('Changing what a step counts from');
  if (input.notify === false) throw needsAll('Telling nobody');
  if (change.update_dates && !reader.accept) throw forbidden('Only its owner, or someone with Manage all tasks, can update the dates that wait', { reason: 'missing_permission', needs: 'tasks.manage_all' });
  const others = [...(change.steps ?? []).map((entry) => entry.step), ...(change.follow_again ?? [])].filter((key) => !reader.own.has(key));
  if (others.length) throw forbidden('You can change only steps that are yours', { reason: 'not_your_step', needs: 'tasks.manage_all', steps: others });
}

/** Whoever takes over a role has to be able to do the work: active, in the project, and an agent the caller may give work to. */
async function checkRoles(service: SupabaseClient, caller: AgentCaller, run: LoadedRun, roles: RunChange['roles']): Promise<void> {
  const wanted = Object.entries(roles ?? {}).filter((entry): entry is [string, string] => !!entry[1]);
  if (!wanted.length) return;
  const ids = [...new Set(wanted.map(([, id]) => id))];
  const [access, agents, names] = await Promise.all([Promise.all(ids.map((id) => resolveMemberAccess(service, id))), agentIdsAmong(service, ids), namesOf(service, ids)]);
  const giver = workGiverOf(caller.access, caller.memberId);
  for (const [i, id] of ids.entries()) {
    const theirs = access[i];
    const role = run.roles.find((entry) => entry.key === wanted.find(([, member]) => member === id)![0]);
    const wrong = !theirs || theirs.status !== 'active' ? 'is not on the team'
      : !accessAllowsProject(theirs, run.row.project_id, 'app') && !accessAllowsProject(theirs, run.row.project_id, 'api') ? 'cannot open this project'
        : agents.includes(id) && !await mayGiveAgentWork(service, id, giver) ? 'is not available to you right now' : null;
    if (wrong) {
      throw new ApiError(422, 'VALIDATION_ERROR', `${names.get(id) ?? 'That person'} ${wrong}, so ${role?.label ?? 'this role'} cannot go to them.`, {
        reason: 'member_not_available', member_id: id, field: `roles.${role?.key ?? ''}`, hint: 'Pick someone who can open the project.',
      });
    }
  }
}

/** A task someone adds to the run and dates from a step is not late: it had no plan before. */
const onlyJoins = (change: RunChange, attach: readonly unknown[]) => attach.length > 0 && !change.steps?.length && !Object.keys(change.key_dates ?? {}).length && !Object.keys(change.inputs ?? {}).length && !change.update_dates;

type Ops = { tasks?: Row[]; trash?: string[]; restore?: string[]; attach?: { task_id: string; item_key: string }[]; detach?: string[]; link?: [string, string][]; assign?: { task_id: string; add: string[]; remove: string[] }[]; run?: Row; section?: Row };

/** What the database writes for a plan, and what puts it back. */
function opsOf(run: LoadedRun, state: RunState, plan: RunPlan, attach: { task_id: string; item_key: string }[]): { ops: Ops; undo: Ops } {
  const at = new Map(state.steps.map((step) => [step.key, step]));
  const id = (key: string) => at.get(key)!.task_id;
  const tasks = new Map<string, Row>();
  const before = new Map<string, Row>();
  const write = (key: string, to: Row, from: Row) => { tasks.set(key, { task_id: id(key), ...tasks.get(key), ...to }); before.set(key, { task_id: id(key), ...before.get(key), ...from }); };
  for (const move of plan.moves) {
    const step = at.get(move.key)!;
    write(move.key,
      { due_date: move.to, start_date: move.start_to, planned_due_date: move.planned_due, planned_start_date: move.planned_start },
      { due_date: step.due, start_date: step.start, planned_due_date: step.planned_due, planned_start_date: step.planned_start });
  }
  for (const entry of plan.finished) write(entry.key, { finished_on: entry.to }, { finished_on: entry.from });
  const ops: Ops = {};
  const undo: Ops = {};
  if (tasks.size) { ops.tasks = [...tasks.values()]; undo.tasks = [...before.values()]; }
  if (attach.length) { ops.attach = attach; undo.detach = attach.map((entry) => entry.task_id); }
  // A step before its subtasks, so each comes back to a parent that is there.
  const back = [...plan.restored, ...plan.restored_with].map(id);
  if (plan.skipped.length) { ops.trash = plan.skipped.map(id); undo.restore = ops.trash; }
  if (back.length) {
    ops.restore = back;
    undo.trash = plan.restored.map(id);
    ops.link = missingLinks(run, state, plan);
  }
  if (plan.assignments.length) {
    ops.assign = plan.assignments.map((entry) => ({ task_id: entry.task_id, add: entry.to.filter((person) => !entry.from.includes(person)), remove: entry.from.filter((person) => !entry.to.includes(person)) }));
    undo.assign = ops.assign.map((entry) => ({ task_id: entry.task_id, add: entry.remove, remove: entry.add }));
  }
  const runOps: Row = {};
  const runUndo: Row = {};
  const keep = (key: string, to: unknown, from: unknown) => { if (JSON.stringify(to) !== JSON.stringify(from)) { runOps[key] = to; runUndo[key] = from; } };
  keep('key_dates', plan.key_dates, { ...state.key_dates });
  if (runOps.key_dates) {
    const first = state.key_date_list[0]?.key ?? 'start';
    keep('start_date', plan.key_dates.start ?? plan.key_dates[first], state.key_dates.start ?? state.key_dates[first]);
  }
  keep('inputs', plan.inputs, { ...state.input_values });
  keep('role_members', plan.role_members, { ...state.role_members });
  if (plan.items) { runOps.items = plan.items; runUndo.items = run.row.snapshot?.items ?? []; }
  if (Object.keys(runOps).length) { ops.run = runOps; undo.run = runUndo; }
  if (plan.section && (plan.section.follows || plan.section.start_follows)) {
    ops.section = { ...(plan.section.follows ? { target_date: plan.section.to } : {}), ...(plan.section.start_follows ? { start_date: plan.section.start_to } : {}) };
    undo.section = { ...(plan.section.follows ? { target_date: plan.section.from } : {}), ...(plan.section.start_follows ? { start_date: plan.section.start_from } : {}) };
  }
  return { ops, undo };
}

/** A step left out when the run was started never got what it waits on, or what waits on it: it does when it comes back. */
function missingLinks(run: LoadedRun, state: RunState, plan: RunPlan): [string, string][] {
  const made = new Set(run.steps.filter((step) => step.made_skipped).map((step) => step.item_key as string));
  const back = new Set(plan.restored.filter((key) => made.has(key)));
  if (!back.size) return [];
  const gone = new Set([...plan.skipped, ...plan.skipped_with]);
  const here = new Map(state.steps.filter((step) => (step.place === 'here' && !gone.has(step.key)) || plan.restored.includes(step.key)).map((step) => [step.key, step.task_id]));
  return state.items.flatMap((task) => (task.depends_on ?? []).filter((from) => (back.has(task.key as string) || back.has(from)) && here.has(task.key as string) && here.has(from))
    .map((from): [string, string] => [here.get(task.key as string)!, here.get(from)!]));
}

/** One notice for each person whose work this touches: what they got, else what moved. */
function noticesOf(run: LoadedRun, state: RunState, plan: RunPlan): Row[] {
  const at = new Map(state.steps.map((step) => [step.key, step]));
  const people = new Map<string, { given: RunStep[]; moved: { step: RunStep; to: string | null }[]; skipped: RunStep[]; back: RunStep[] }>();
  const of = (person: string) => { if (!people.has(person)) people.set(person, { given: [], moved: [], skipped: [], back: [] }); return people.get(person)!; };
  const given = new Map(plan.assignments.map((entry) => [entry.key, entry]));
  for (const entry of plan.assignments) for (const person of entry.to) if (!entry.from.includes(person)) of(person).given.push(at.get(entry.key)!);
  for (const move of plan.moves) {
    if (move.from === move.to) continue;
    const step = at.get(move.key)!;
    for (const person of step.assignee_ids) if (!given.has(step.key) || given.get(step.key)!.to.includes(person)) of(person).moved.push({ step, to: move.to });
  }
  for (const key of plan.skipped) for (const person of at.get(key)!.assignee_ids) of(person).skipped.push(at.get(key)!);
  for (const key of plan.restored) for (const person of at.get(key)!.assignee_ids) of(person).back.push(at.get(key)!);
  const steps = (n: number) => `${n} ${n === 1 ? 'step' : 'steps'}`;
  const due = (date: string | null) => (date ? `now due ${calendarDateLabel(date)}` : 'now without a date');
  return [...people].map(([member_id, theirs]) => {
    const first = [...theirs.moved].sort((a, b) => (a.to ?? '9999').localeCompare(b.to ?? '9999'))[0];
    const said = [
      ...(theirs.given.length ? [`Yours now: ${theirs.given[0].title}${theirs.given.length > 1 ? ` and ${theirs.given.length - 1} more` : ''}.`] : []),
      ...(theirs.back.length ? [`Back in: ${theirs.back.map((step) => step.title).slice(0, 3).join(', ')}.`] : []),
      ...(first ? [theirs.moved.length === 1 ? `${first.step.title}, ${due(first.to)}.` : `${steps(theirs.moved.length)} moved. First: ${first.step.title}, ${due(first.to)}.`] : []),
      ...(theirs.skipped.length ? [`Not needed any more: ${theirs.skipped.map((step) => step.title).slice(0, 3).join(', ')}.`] : []),
    ];
    return {
      member_id, category: theirs.given.length ? 'task_assignments' : 'task_updates', message: said.join(' '),
      title: theirs.given.length ? `${steps(theirs.given.length)} for you in ${run.name}` : theirs.moved.length ? `Dates changed in ${run.name}` : `Your steps changed in ${run.name}`,
    };
  });
}

const eventOf = (run: LoadedRun, state: RunState, plan: RunPlan, kind: string, summary: string): Row => {
  const id = (key: string) => state.steps.find((step) => step.key === key)!.task_id;
  const touched = new Set([...plan.moves.map((move) => move.key), ...plan.skipped, ...plan.restored, ...plan.assignments.map((entry) => entry.key), ...plan.finished.map((entry) => entry.key)]);
  return {
    member_ids: [...new Set([...state.steps.filter((step) => touched.has(step.key)).flatMap((step) => step.assignee_ids), ...plan.assignments.flatMap((entry) => entry.to)])],
    kind, summary,
    run: { id: run.row.id, name: run.name, template_id: run.row.template_id, template_name: run.row.snapshot?.name ?? '', project_id: run.row.project_id, initiative_id: run.row.initiative_id ?? null, key_dates: plan.key_dates, inputs: plan.inputs },
    finish: { original: plan.finish.original, from: plan.finish.from.date, to: plan.finish.to.date },
    moved: plan.moves.filter((move) => move.from !== move.to).map((move) => ({ step: move.key, task_id: move.task_id, from: move.from, to: move.to })),
    skipped: plan.skipped.map(id), restored: plan.restored.map(id), assigned: plan.assignments.map((entry) => ({ task_id: entry.task_id, member_ids: entry.to })),
  };
};

const busy = (error: { code?: string; message?: string }) => error.code === '40001' || error.code === '40P01' || /run_changed/.test(error.message ?? '');

async function write(service: SupabaseClient, caller: AgentCaller, run: LoadedRun, ops: Ops, change: Row): Promise<string | null> {
  assertProjectWritable(run.row.project_id);
  const { data, error } = await service.rpc('change_task_template_run', { p_run: run.row.id, p_fingerprint: run.fingerprint, p_actor: caller.memberId, p_ops: ops, p_change: change });
  if (!error) return data as string;
  if (busy(error)) return null;
  if (missingTemplatesSchema(error)) throw templatesMigrationPending();
  if (error.code === '22023' || error.code === '23514') throw new ApiError(422, 'VALIDATION_ERROR', error.message ?? 'That change is not possible', { reason: 'invalid_change' });
  throw error;
}

export interface ChangeOptions {
  via: 'app' | 'api' | 'mcp';
  /** finished: a step's real finish, or a date given to its task elsewhere, moving what follows. */
  kind?: 'change' | 'finished';
  /** The project schedule change this follows: undoing that takes this back with it. */
  schedule_batch?: string;
}

/** What a change moves later besides what it is about, as this caller may know it. */
function pushedBy(run: LoadedRun, state: RunState, change: RunChange, plan: RunPlan, late: LateBy | null): PushedMoves {
  const { sees } = run.reader;
  const pushed = pushedLater(plan, change);
  const shown = pushed.filter((move) => !sees || sees.has(move.key));
  const known = !late || run.reader.late || (!!late.task_id && state.steps.some((step) => step.task_id === late.task_id && (!sees || sees.has(step.key))));
  return { late: known ? late : null, hidden: pushed.length - shown.length, moves: shown.map((move) => { const { task_id, title, from, to } = moveView(state, move); return { task_id, title, from, to }; }) };
}

/** The answer when others would move later and nobody said why: nothing moved, and this is what waits. */
function leftWaiting(result: TemplateRunChangeResult, change: RunChange, run: LoadedRun, plan: RunPlan): TemplateRunChangeResult {
  const edited = new Set((change.steps ?? []).map((entry) => entry.step));
  const others = [...plan.moves, ...plan.waiting].filter((move) => !edited.has(move.key));
  return { ...result, change_id: null, moved: [], waiting: [...result.moved.filter((move) => !edited.has(move.step)), ...result.waiting], needs_reason: true, hidden: others.filter((move) => run.reader.sees && !run.reader.sees.has(move.key)).length };
}

/** Changes a run, or says what a change would do (dry_run). */
export async function changeTemplateRun(service: SupabaseClient, caller: AgentCaller, runId: string, input: ChangeTemplateRunInput, options: ChangeOptions): Promise<TemplateRunChangeResult> {
  for (let attempt = 0; ; attempt++) {
    const run = await loadRun(service, caller, runId);
    if (run.section?.deleted_at) throw inTrash();
    if (input.expected_revision && input.expected_revision !== run.revision) throw changedSince();
    const { change, attach, state } = await asChange(service, caller, run, input);
    checkRights(run, change, new Set(attach.map((entry) => entry.item_key)), input);
    const plan = changeRun(state, change, { today: run.today, owner: run.ownerId, direction: options.kind === 'finished' ? 'later' : changeDirection(run.reader, change, attach.length > 0), settled: options.kind === 'finished' });
    if (plan.problems.length) throw refuse(plan.problems);
    await checkRoles(service, caller, run, change.roles);
    const names = await namesOf(service, Object.values(plan.role_members));
    const said = describeChange(state, change, plan, names, run.roles, options.kind === 'finished');
    const late = onlyJoins(change, attach) ? null : lateBy(state, change, plan, options.kind === 'finished');
    const settled = options.kind === 'finished';
    const pushes = needsReason(change, plan, run.onlyDaysChanged);
    const conflicts = Object.keys(change.key_dates ?? {}).length ? plan.date_warnings.filter((warning) => !warning.existing) : [];
    // A finish or a date given elsewhere is already saved: it is asked about, never refused.
    const { row: delay, needed } = await delayOfChange(service, input.delay, late, {
      roles: shownRoles(run), roleMembers: plan.role_members, must: !settled && !input.dry_run, pushes, exempt: run.onlyDaysChanged && acceptsOnly(change), shown: pushedBy(run, state, change, plan, late),
    });
    const result = changeResult({ ...run, id: runId, state }, plan, said, input.dry_run === true, late, needed);
    if (input.dry_run) return result;
    // Nobody else's date moves later without a word: they wait until someone says why.
    if (settled && needed && pushes) return leftWaiting(result, change, run, plan);
    if (conflicts.length) throw new ApiError(409, 'CONFLICT', 'Resolve the date conflicts before applying.', { reason: 'date_conflict', date_warnings: conflicts });
    if (!planChanges(plan, state) && !(options.kind === 'finished' && plan.finish.from.date !== plan.finish.to.date)) return result;

    const { ops, undo } = opsOf(run, state, plan, attach);
    const id = await write(service, caller, run, ops, {
      via: options.via, kind: options.kind ?? 'change', summary: said, note: input.note || null, finish_from: plan.finish.from.date, finish_to: plan.finish.to.date, undo, late, schedule_batch: options.schedule_batch, ...(delay ? { delay: { ...delay, via: options.via } } : {}),
      ...(input.notify === false ? {} : { notices: noticesOf(run, state, plan) }), event: eventOf(run, state, plan, options.kind ?? 'change', said),
    });
    if (id) {
      tell(service, input.notify === false ? [] : state.steps.flatMap((step) => step.assignee_ids).concat(plan.assignments.flatMap((entry) => entry.to)));
      return { ...result, change_id: id, revision: await revisionOf(service, run) };
    }
    // Someone else's change came first. Worked out again from what it left, unless the caller said what they saw.
    // A date already given on the task has nobody waiting to try again, so it tries for longer.
    if (input.expected_revision || attempt >= (options.kind === 'finished' ? 24 : 4)) throw changedSince();
    await pause(attempt);
  }
}

/** Between two tries, a little longer each time and never the same for two people. */
const pause = (attempt: number) => new Promise((resolve) => { setTimeout(resolve, Math.random() * Math.min(400, 20 * 2 ** attempt)); });

const tell = (service: SupabaseClient, people: string[]) => {
  if (people.length) afterResponse('template run notices', () => deliverDueNotifications(service, { memberIds: [...new Set(people)] }));
};
async function revisionOf(service: SupabaseClient, run: LoadedRun): Promise<string> {
  const { data, error } = await service.rpc('template_run_state', { p_run: run.row.id });
  if (error) throw error;
  return revisionFrom((data as { fingerprint: string }).fingerprint, run.state.calendar);
}

/**
 * A step was finished, reopened or given another date where tasks are edited
 * (the list, the board, the API): what follows it moves by the template's
 * rules. Earlier dates wait for the run's owner. Later ones move only with a
 * reason (delay): without it nothing moves, the answer says needs_reason and
 * what waits. Null: nothing follows it, or nothing moved. Without a delay it
 * never fails the edit that called it.
 */
export async function settleTemplateStep(service: SupabaseClient, caller: AgentCaller, task: { id: string; template_run_id?: string | null }, via: ChangeOptions['via'], options: SettleOptions = {}): Promise<Settled | null> {
  return task.template_run_id ? settleRun(service, caller, task.template_run_id, [task.id], via, options) : null;
}
type Settled = Pick<TemplateRunChangeResult, 'change_id' | 'moved' | 'waiting' | 'hidden' | 'finish' | 'late' | 'needs_reason'> & {
  /** The delay sent with it was kept with this change. */
  explained: boolean;
};
export interface SettleOptions {
  /** Why it is late: what follows moves later with it. */
  delay?: DelayInput;
  /** The project schedule change this follows. */
  batch?: string;
  /** Tell whoever answers for the work when dates are left waiting: nobody is there to be asked. */
  tell?: boolean;
  /** The due date the task had before, when that is what changed. */
  due_from?: string | null;
  /** Only what waits for a reason: anything else this edit moved is done already. */
  waiting_only?: boolean;
}

/**
 * The same for tasks changed by anything else that writes dates: the
 * project's schedule (batch, and the reason given there), an email's plan, a
 * repeat. One change for each run: they are returned, for an undo to take
 * back. Later dates nobody gave a reason for wait, and the run's owner is told.
 */
export async function settleTemplateTasks(service: SupabaseClient, caller: AgentCaller, taskIds: string[], options: Pick<SettleOptions, 'batch' | 'delay'> = {}): Promise<{ run_id: string; change_id: string }[]> {
  const made: { run_id: string; change_id: string }[] = [];
  const byRun = new Map<string, string[]>();
  for (let i = 0; i < taskIds.length; i += 100) {
    // includes-deleted: a step just moved to the trash can be what frees the next one, so its run has to be found.
    const { data, error } = await service.from('tasks').select('id, template_run_id').in('id', taskIds.slice(i, i + 100)).not('template_run_id', 'is', null);
    // Before the database update no task knows its run.
    if (error) { if (!missingTemplatesSchema(error)) console.error('[template-runs] could not look for steps', error); return made; }
    for (const row of (data ?? []) as { id: string; template_run_id: string }[]) byRun.set(row.template_run_id, [...(byRun.get(row.template_run_id) ?? []), row.id]);
  }
  for (const [runId, ids] of byRun) {
    // A reason this workspace does not take (words, where it asks for one from its list) leaves the dates waiting.
    const settled = await settleRun(service, caller, runId, ids, currentActorVia(), { ...options, tell: true }).catch((error) => {
      if (!options.delay || !(error instanceof ApiError) || error.statusCode >= 500) throw error;
      return settleRun(service, caller, runId, ids, currentActorVia(), { batch: options.batch, tell: true });
    });
    if (settled?.change_id) made.push({ run_id: runId, change_id: settled.change_id });
  }
  return made;
}

/**
 * Takes back what moved with a change made elsewhere, latest first, before
 * that change itself is undone. One already undone, or changed again since,
 * is left as it is. False: something was left.
 */
export async function takeBackFollowers(service: SupabaseClient, caller: AgentCaller, changes: readonly { run_id: string; change_id: string }[], batch?: string): Promise<boolean> {
  let all = true;
  for (const change of [...changes].reverse()) {
    try {
      await undoTemplateRunChange(service, caller, change.run_id, change.change_id, currentActorVia(), batch);
    } catch (error) {
      if (!(error instanceof ApiError) || error.statusCode >= 500) throw error;
      if (!NOTHING_LEFT.has(String((error.details as Row | undefined)?.reason))) all = false;
    }
  }
  return all;
}

/** Whether every one of these can be undone as things stand: nothing changed since, and no section in Trash. */
export async function canTakeBack(service: SupabaseClient, caller: AgentCaller, changes: readonly { run_id: string; change_id: string }[]): Promise<boolean> {
  const checks = await Promise.all(changes.map((change) => undoable(service, caller, change.run_id, change.change_id).then(() => true, (error) => {
    if (!(error instanceof ApiError) || error.statusCode >= 500) throw error;
    return NOTHING_LEFT.has(String((error.details as Row | undefined)?.reason));
  })));
  return checks.every(Boolean);
}
const NOTHING_LEFT = new Set(['already_undone', 'nothing_to_undo']);

/** What followed one change to a project's schedule and still stands. */
export async function followersOfSchedule(service: SupabaseClient, batch: string): Promise<{ run_id: string; change_id: string }[]> {
  const { data, error } = await service.from('task_template_run_changes').select('id, run_id').eq('schedule_batch', batch).neq('kind', 'undo').order('created_at').order('id');
  if (error) { if (missingTemplatesSchema(error)) return []; throw error; }
  return ((data ?? []) as { id: string; run_id: string }[]).map((row) => ({ run_id: row.run_id, change_id: row.id }));
}

async function settleRun(service: SupabaseClient, caller: AgentCaller, runId: string, taskIds: string[], via: ChangeOptions['via'], options: SettleOptions = {}): Promise<Settled | null> {
  try {
    const run = await loadRun(service, caller, runId);
    if (run.section?.deleted_at || !hasDateRules(run.state.items)) return null;
    const ids = new Set(taskIds);
    const steps = run.state.steps.filter((step) => ids.has(step.task_id) && step.place === 'here' && run.reader.own.has(step.key) && !(step.done && !step.finished_on));
    if (!steps.length) return null;
    const change = { steps: steps.map((step) => (step.done ? { step: step.key, finished_on: step.finished_on! } : { step: step.key, due_date: step.due })) };
    // A date that does not hold up here (a day off, say) was the person's to give: what follows still counts from it.
    const plan = changeRun(run.state, change, { direction: 'later', settled: true });
    if (plan.problems.some((problem) => problem.code !== 'day_off')) return null;
    const own = new Set(steps.map((step) => step.key));
    const pushes = pushedLater(plan, change).length > 0;
    if (options.waiting_only && !pushes) return null;
    // The last step can move the end with nothing after it: that is kept in the history too.
    const movesEnd = plan.finish.from.date !== plan.finish.to.date && !!plan.finish.from.date && !!plan.finish.to.date;
    const late = lateBy(run.state, change, plan, true);
    const asks = !options.delay && await asksEveryTime(service, steps, late, options);
    if (!plan.moves.some((move) => !own.has(move.key)) && !plan.waiting.length && !movesEnd) {
      return asks ? { change_id: null, moved: [], waiting: [], hidden: 0, finish: { original: null, from: plan.finish.from.date, to: plan.finish.to.date, open: plan.finish.to.open }, late, needs_reason: true, explained: false } : null;
    }
    const delay = late ? options.delay : undefined;
    const settled = plan.problems.length ? await settleOnDayOff(service, caller, run, steps, change, plan, via, { ...options, delay })
      : await changeTemplateRun(service, caller, run.row.id, { ...change, ...(delay ? { delay } : {}) }, { via, kind: 'finished', schedule_batch: options.batch });
    if (!settled) return null;
    const left = pushes && settled.needs_reason && settled.change_id === null;
    if (left && options.tell) await tellDatesWait(service, caller, run, steps, settled.waiting.length + settled.hidden);
    const { change_id, moved, waiting, hidden, finish } = settled;
    return { change_id, moved: moved.filter((move) => !ids.has(move.task_id)), waiting, hidden, finish, late: settled.late, needs_reason: left || asks, explained: !!delay && !!change_id };
  } catch (error) {
    // A reason someone just gave is answered for: they hear why it was not kept.
    if (options.delay) throw error;
    if (!(error instanceof ApiError) || error.statusCode >= 500 || (error.details as Row | undefined)?.reason === 'run_changed') console.error('[template-runs] could not move what follows', taskIds, error);
    return null;
  }
}

/** With the workspace asking every time: whether this edit made its own task later and nobody said why yet. */
async function asksEveryTime(service: SupabaseClient, steps: readonly RunStep[], late: LateBy | null, { due_from }: SettleOptions): Promise<boolean> {
  const step = steps.find((entry) => entry.task_id === late?.task_id);
  // An open step says what it is due now, not whether that is later than it was.
  if (!late || !step || (!step.done && !(due_from && step.due && step.due > due_from))) return false;
  const { ready, settings } = await readDelayReasons(service);
  return ready && settings.reason_required && !await saidWhy(service, step.task_id, late.to);
}

async function settleOnDayOff(service: SupabaseClient, caller: AgentCaller, run: LoadedRun, steps: RunStep[], change: RunChange, plan: RunPlan, via: ChangeOptions['via'], options: SettleOptions): Promise<Omit<Settled, 'explained'> | null> {
  const said = describeChange(run.state, change, plan, new Map(), [], true);
  const late = lateBy(run.state, change, plan, true);
  const pushes = needsReason(change, plan, false);
  const { row: delay, needed } = await delayOfChange(service, options.delay, late, { roles: shownRoles(run), roleMembers: plan.role_members, must: false, pushes, shown: pushedBy(run, run.state, change, plan, late) });
  const result = changeResult({ ...run, id: run.row.id }, plan, said, false, late, needed);
  if (needed && pushes) return leftWaiting(result, change, run, plan);
  if (!plan.moves.length && plan.finish.from.date === plan.finish.to.date) return result;
  const { ops, undo } = opsOf(run, run.state, plan, []);
  const id = await write(service, caller, run, ops, {
    via, kind: 'finished', summary: said, finish_from: plan.finish.from.date, finish_to: plan.finish.to.date, late, undo, schedule_batch: options.batch, notices: noticesOf(run, run.state, plan), event: eventOf(run, run.state, plan, 'finished', said),
    ...(delay ? { delay: { ...delay, via } } : {}),
  });
  // Someone else's change came first: worked out again from what it left.
  if (!id) { await pause(1); return settleRun(service, caller, run.row.id, steps.map((step) => step.task_id), via, options); }
  return { ...result, change_id: id };
}

/**
 * Tells whoever answers for the work that later dates wait for a reason. Once
 * for a task and the date it is late to, read or not; never the one who left
 * them waiting. It names no step: the plan it opens shows each reader theirs.
 */
async function tellDatesWait(service: SupabaseClient, caller: AgentCaller, run: LoadedRun, steps: readonly RunStep[], waiting: number): Promise<void> {
  const to = run.ownerId ?? (run.row.run_by as string | null);
  if (!to || to === caller.memberId || !waiting) return;
  const step = [...steps].sort((a, b) => a.task_id.localeCompare(b.task_id))[0];
  const entity = `${run.row.id}:waits:${step.task_id}:${step.done ? step.finished_on : step.due}`;
  const [{ data: person, error }, { data: told, error: toldError }] = await Promise.all([
    service.from('team_members').select('status, role, notification_prefs').eq('id', to).maybeSingle(),
    service.from('team_member_notifications').select('id').eq('user_id', to).eq('entity_type', 'template_run').eq('entity_id', entity).limit(1),
  ]);
  if (error || toldError) throw error ?? toldError;
  if (!person || person.status !== 'active' || person.role === 'agent' || (person.notification_prefs as Row | null)?.task_updates === false || told?.length) return;
  await upsertNotification(service, {
    userId: to, title: `Dates wait in ${run.name}`.slice(0, 300), message: `${waiting === 1 ? '1 date gets' : `${waiting} dates get`} later. Open the plan to say why and move ${waiting === 1 ? 'it' : 'them'}.`,
    link: `/projects/${run.row.project_id}${run.section ? `/initiatives/${run.section.id}` : ''}`, entityType: 'template_run', entityId: entity, category: 'task_updates', projectId: run.row.project_id, actorId: caller.memberId,
  });
  tell(service, [to]);
}

/** The due date a step's template gave it last. Null: it is no step here, or has none. */
export async function plannedDue(service: SupabaseClient, runId: string, taskId: string): Promise<string | null> {
  const { data, error } = await service.from('task_template_run_tasks').select('planned_due_date').eq('run_id', runId).eq('task_id', taskId).maybeSingle();
  if (error) throw error;
  return data?.planned_due_date ? String(data.planned_due_date).slice(0, 10) : null;
}

type DatedTask = { id: string; template_run_id?: string | null; due_date: string | null };

/** What another due date on a task would move later in its work started from a template. Null: it is no step the caller may change. */
export async function pushedByDate(service: SupabaseClient, caller: AgentCaller, task: DatedTask, to: string | null): Promise<PushedMoves | null> {
  const run = task.template_run_id ? await loadRun(service, caller, task.template_run_id).catch((error) => {
    // Its work was left behind: a date like any other task's.
    if (error instanceof ApiError && error.statusCode < 500) return null;
    throw error;
  }) : null;
  const step = run?.state.steps.find((entry) => entry.task_id === task.id && entry.place === 'here' && run.reader.own.has(entry.key));
  if (!run || !step || run.section?.deleted_at) return null;
  // As it will be once the edit is saved, which is what moves the rest.
  const state: RunState = { ...run.state, steps: run.state.steps.map((entry) => (entry === step ? { ...entry, due: to, done: false, finished_on: null } : entry)) };
  const change = { steps: [{ step: step.key, due_date: to }] };
  const plan = changeRun(state, change, { direction: 'later', settled: true });
  const from = task.due_date?.slice(0, 10);
  const late = from && to && to > from ? { task_id: task.id, from, to, days: workingDaysBetween(from, to, state.calendar) } : null;
  const follows = hasDateRules(run.state.items) && plan.problems.every((problem) => problem.code === 'day_off');
  return pushedBy(run, state, change, follows ? plan : { ...plan, moves: [] }, late);
}

/**
 * A due date about to be saved on a task by the API, checked before anything
 * of that edit is. Refused (422 reason_required) when it moves other steps of
 * its work later, or the workspace asks every time, and no delay says why.
 */
export async function checkStepDate(service: SupabaseClient, caller: AgentCaller, task: DatedTask, to: string | null, delay?: DelayInput): Promise<void> {
  const pushed = await pushedByDate(service, caller, task, to);
  const others = !!pushed && pushed.moves.length + pushed.hidden > 0;
  const later = !!task.due_date && !!to && to > task.due_date.slice(0, 10);
  if (delay) return checkEditDelay(service, caller, task, delay, later || others);
  if (!pushed || !(others || later)) return;
  const view = await readDelayReasons(service);
  if (view.ready && (others || view.settings.reason_required)) throw reasonNeeded(view, pushed);
}

// ── History and undo ────────────────────────────────────────────────────

const readsHistory = (run: LoadedRun) => !run.reader.sees && run.reader.late;
const canUndo = (run: LoadedRun, caller: AgentCaller, change: Row) => change.kind !== 'undo' && (run.reader.accept || (change.actor_id === caller.memberId && callerHolds(caller, 'tasks.manage_assigned')));

export async function templateRunHistory(service: SupabaseClient, caller: AgentCaller, runId: string, page: { offset: number; limit: number }): Promise<{ rows: TemplateRunHistoryEntry[]; total: number }> {
  const run = await loadRun(service, caller, runId);
  // It names every step and how late each made it.
  if (!readsHistory(run)) throw forbidden('The history needs View tasks', { reason: 'missing_permission', needs: 'tasks.read' });
  const { data, count, error } = await service.from('task_template_run_changes').select('id, kind, summary, note, late, actor_id, applied, finish_from, finish_to, created_at', { count: 'exact' })
    .eq('run_id', runId).order('created_at', { ascending: false }).order('id').range(page.offset, page.offset + page.limit - 1);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  const { data: undone, error: undoneError } = rows.length
    ? await service.from('task_template_run_changes').select('undoes, actor_id, created_at').in('undoes', rows.map((row) => row.id)) : { data: [], error: null };
  if (undoneError) throw undoneError;
  const taken = new Map(((undone ?? []) as Row[]).map((row) => [row.undoes as string, row]));
  const [names, delays, explained] = await Promise.all([
    namesOf(service, [...rows, ...taken.values()].map((row) => row.actor_id)), delaysOfChanges(service, delaySight(caller), rows.map((row) => row.id)), explainedAmong(service, rows.map((row) => row.id)),
  ]);
  const titles = new Map(run.state.steps.map((step) => [step.task_id, step.title]));
  return {
    total: count ?? rows.length,
    rows: rows.map((row) => {
      const by = taken.get(row.id);
      return {
        id: row.id, kind: row.kind, summary: row.summary, note: row.note, actor_id: row.actor_id, actor_name: names.get(row.actor_id) ?? null, finish_from: row.finish_from, finish_to: row.finish_to,
        late: row.late ? { ...row.late as LateBy, title: (row.late.task_id && titles.get(row.late.task_id)) || null } : null, delay: delays.get(row.id) ?? null, explained: explained.has(row.id),
        can_explain: !!row.late && !by && mayExplain(run, caller, row),
        created_at: row.created_at, undone: by ? { by: by.actor_id, by_name: names.get(by.actor_id) ?? null, at: by.created_at } : null,
        // Only while everything it changed is as it left it.
        can_undo: !by && canUndo(run, caller, row) && !run.section?.deleted_at && writesAnything(row.applied) && !changedAfter(run, row.applied as Ops).length,
      };
    }),
  };
}

/** A last step's finish moves the end and nothing else: there is nothing to take back. */
const writesAnything = (applied: unknown) => Object.keys(objectOf(applied)).length > 0;

/** The roles this reader may name: someone who sees part of it learns the people of that part only. */
function shownRoles(run: LoadedRun): TemplateRole[] {
  const { sees } = run.reader;
  if (!sees) return run.roles;
  const shown = new Set([...taskItems(run.state.items)].filter(([key]) => sees.has(key)).map(([, item]) => item.role));
  return run.roles.filter((role) => shown.has(role.key));
}

/** What a delay on one of a run's steps is checked against: the roles this reader may name and who has them, and whether they answer for the work. */
export async function delayContext(service: SupabaseClient, caller: AgentCaller, runId: string): Promise<{ roles: TemplateRole[]; roleMembers: Readonly<Record<string, string | null>>; owns: boolean }> {
  try {
    const run = await loadRun(service, caller, runId);
    return { roles: shownRoles(run), roleMembers: run.state.role_members, owns: run.reader.accept };
  } catch (error) {
    // A step moved to a project this reader can open, out of one they cannot.
    if (error instanceof ApiError && error.statusCode === 404) return { roles: [], roleMembers: {}, owns: false };
    throw error;
  }
}

/** Why something got later: whoever made the change, the step's own people, and the work's owner. */
const mayExplain = (run: LoadedRun, caller: AgentCaller, change: Row) => run.reader.accept || (callerHolds(caller, 'tasks.manage_assigned')
  && (change.actor_id === caller.memberId || run.state.steps.some((step) => step.task_id === (change.late as LateBy | null)?.task_id && run.reader.own.has(step.key))));

/** Says why one change made the work later, after the fact. Said already: this puts it right. */
export async function explainTemplateRunChange(service: SupabaseClient, caller: AgentCaller, runId: string, changeId: string, input: DelayInput, via: DelayVia): Promise<DelayAnswer> {
  if (!UUID.test(changeId)) throw notFound('Change');
  const run = await loadRun(service, caller, runId);
  const [{ data, error }, { data: undone, error: undoneError }, { data: said, error: saidError }] = await Promise.all([
    service.from('task_template_run_changes').select('id, late, actor_id').eq('id', changeId).eq('run_id', runId).maybeSingle(),
    service.from('task_template_run_changes').select('id').eq('undoes', changeId).maybeSingle(),
    service.from('task_delays').select('id, corrects').eq('change_id', changeId),
  ]);
  if (error || undoneError || saidError) throw error ?? undoneError ?? saidError;
  const change = data as Row | null;
  if (!change || (run.reader.sees && !mayExplain(run, caller, change))) throw notFound('Change');
  const late = change.late as LateBy | null;
  if (!mayExplain(run, caller, change)) throw forbidden('You can say why only for your own steps and changes', { reason: 'not_your_step', needs: 'tasks.manage_all' });
  if (!late) throw new ApiError(422, 'VALIDATION_ERROR', 'That change made nothing later, so there is no delay to explain.', { reason: 'nothing_later' });
  if (undone) throw new ApiError(409, 'CONFLICT', 'That change was undone, so nothing is late because of it.', { reason: 'already_undone' });
  const corrected = new Set((said ?? []).map((row) => row.corrects));
  const now = (said ?? []).find((row) => !corrected.has(row.id));
  if (now) return correctDelay(service, caller, now.id, input, via, true);
  assertProjectWritable(run.row.project_id);
  const row = await delayRow(service, input, { roles: shownRoles(run), roleMembers: run.state.role_members });
  const id = await writeDelay(service, caller, { ...row, task_id: late.task_id, run_id: runId, change_id: changeId, due_from: late.from, due_to: late.to, days: late.days, via });
  if (!id) throw new ApiError(409, 'CONFLICT', 'Someone said why a moment ago. Read it first.', { reason: 'already_explained' });
  return answerFor(service, caller, id);
}

/** Why a step was late, finished or given another date (to) where tasks are edited: said about the change that made. Null: it made none. */
export async function explainLateFinish(service: SupabaseClient, caller: AgentCaller, runId: string, taskId: string, input: DelayInput, via: DelayVia, to?: string): Promise<DelayAnswer | null> {
  const { data, error } = await service.from('task_template_run_changes').select('id, kind, late, undoes').eq('run_id', runId).order('created_at', { ascending: false }).limit(1000);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  const undone = new Set(rows.map((row) => row.undoes));
  const change = rows.find((row) => (row.late as LateBy | null)?.task_id === taskId && !undone.has(row.id));
  return change?.kind === 'finished' && (!to || (change.late as LateBy).to === to) ? explainTemplateRunChange(service, caller, runId, change.id, input, via) : null;
}

/** What a change wrote that is no longer as it left it: the steps' titles, or what else. */
function changedAfter(run: LoadedRun, applied: Ops): string[] {
  const at = new Map(run.state.steps.map((step) => [step.task_id, step]));
  const raw = new Map(run.steps.map((step) => [step.task_id as string, step]));
  const out = new Set<string>();
  const title = (id: string) => `"${at.get(id)?.title ?? 'A step'}"`;
  for (const task of applied.tasks ?? []) {
    const now = raw.get(task.task_id);
    if (!now || now.project_id !== run.row.project_id || ['due_date', 'start_date', 'finished_on'].some((field) => field in task && (task[field] ?? null) !== (now[field] ?? null))) out.add(title(task.task_id));
  }
  for (const id of applied.trash ?? []) if (at.get(id)?.place !== 'trash') out.add(title(id));
  for (const id of applied.restore ?? []) if (at.get(id)?.place !== 'here') out.add(title(id));
  for (const entry of applied.assign ?? []) {
    const people = at.get(entry.task_id)?.assignee_ids ?? [];
    if (entry.add.some((person) => !people.includes(person)) || entry.remove.some((person) => people.includes(person))) out.add(title(entry.task_id));
  }
  const same = (a: unknown, b: unknown) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
  if (applied.run?.key_dates && !same(applied.run.key_dates, run.row.key_dates)) out.add('the key dates');
  if (applied.run?.inputs && !same(applied.run.inputs, run.row.inputs)) out.add('the lead times');
  if (applied.run?.role_members && !same(applied.run.role_members, run.row.role_members)) out.add('who does what');
  if (applied.run?.items && !same(applied.run.items, run.row.snapshot?.items)) out.add('what a step counts from');
  return [...out];
}
const sorted = (value: unknown): unknown => (Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, sorted(entry)])) : value);

/** The run and the change, once it can be taken back. Refused with why when it cannot. */
async function undoable(service: SupabaseClient, caller: AgentCaller, runId: string, changeId: string): Promise<{ run: LoadedRun; change: Row }> {
  const run = await loadRun(service, caller, runId);
  if (run.section?.deleted_at) throw inTrash();
  const [{ data, error }, { data: undone, error: undoneError }] = await Promise.all([
    service.from('task_template_run_changes').select('id, kind, summary, actor_id, applied, undo, finish_from, finish_to').eq('id', changeId).eq('run_id', runId).maybeSingle(),
    service.from('task_template_run_changes').select('id').eq('undoes', changeId).maybeSingle(),
  ]);
  if (error || undoneError) throw error ?? undoneError;
  const change = data as Row | null;
  if (!change || (run.reader.sees && change.actor_id !== caller.memberId)) throw notFound('Change');
  if (change.kind === 'undo') throw new ApiError(409, 'CONFLICT', 'That was already an undo. Make the change again instead.', { reason: 'is_undo' });
  if (undone) throw new ApiError(409, 'CONFLICT', 'That change was already undone.', { reason: 'already_undone' });
  if (!writesAnything(change.applied)) throw new ApiError(409, 'CONFLICT', 'That is when a step was finished, and nothing else moved with it. Change the day it was finished on the task.', { reason: 'nothing_to_undo' });
  if (!canUndo(run, caller, change)) throw forbidden('You can undo only your own changes', { reason: 'missing_permission', needs: 'tasks.manage_all' });
  const changed = changedAfter(run, change.applied as Ops);
  if (changed.length) {
    const visible = run.reader.sees ? [] : changed;
    throw new ApiError(409, 'CONFLICT', visible.length ? `${visible.slice(0, 3).join(', ')}${visible.length > 3 ? ` and ${visible.length - 3} more` : ''} changed after this, so it cannot be undone. Change the dates instead.` : 'Something in it changed after this, so it cannot be undone. Change the dates instead.', { reason: 'changed_since', changed: visible });
  }
  return { run, change };
}

/** Takes one change back: every date, person and step it changed is as it was before. Refused once any of them changed again. */
export async function undoTemplateRunChange(service: SupabaseClient, caller: AgentCaller, runId: string, changeId: string, via: ChangeOptions['via'], batch?: string): Promise<{ run_id: string; change_id: string; undid: string; revision: string; summary: string }> {
  if (!UUID.test(changeId)) throw notFound('Change');
  for (let attempt = 0; ; attempt++) {
    const { run, change } = await undoable(service, caller, runId, changeId);
    const applied = change.applied as Ops;
    const undo = { ...(change.undo as Ops) };
    // The section's dates go back only if they are still the ones this change gave it.
    const own = run.row.initiative_id ? run.section : null;
    if (undo.section) undo.section = Object.fromEntries(Object.entries(undo.section).filter(([field]) => own && (own[field] ?? null) === (applied.section?.[field] ?? null)));
    // A step finished since keeps its dates: what is done is done.
    const done = new Set(run.state.steps.filter((step) => step.done).map((step) => step.task_id));
    if (undo.tasks) undo.tasks = undo.tasks.map((task) => (done.has(task.task_id) && !('finished_on' in task) ? { task_id: task.task_id, planned_due_date: task.planned_due_date, planned_start_date: task.planned_start_date } : task));
    const summary = `Undid: ${change.summary}`.slice(0, 500);
    const { plan, state } = undoneAs(run, undo);
    const id = await write(service, caller, run, undo, {
      via, kind: 'undo', summary, finish_from: finishOf(run.state).date, finish_to: finishOf(state).date, undo: applied, undoes: changeId, schedule_batch: batch,
      notices: noticesOf(run, run.state, plan), event: eventOf(run, run.state, plan, 'undo', summary),
    });
    if (id) {
      tell(service, run.state.steps.flatMap((step) => step.assignee_ids).concat(plan.assignments.flatMap((entry) => entry.to)));
      return { run_id: runId, change_id: id, undid: changeId, revision: await revisionOf(service, run), summary };
    }
    if (attempt >= 4) throw changedSince();
  }
}

/** What an undo does, in the words of a plan (for its notices and its event), and the run it leaves. */
function undoneAs(run: LoadedRun, undo: Ops): { plan: RunPlan; state: RunState } {
  const key = new Map(run.state.steps.map((step) => [step.task_id, step]));
  const keys = (ids: string[] | undefined) => (ids ?? []).flatMap((id) => (key.has(id) ? [key.get(id)!.key] : []));
  const writes = new Map((undo.tasks ?? []).map((task) => [task.task_id as string, task]));
  const assign = new Map((undo.assign ?? []).map((entry) => [entry.task_id, entry]));
  const [trash, back] = [new Set(undo.trash ?? []), new Set(undo.restore ?? [])];
  const state: RunState = {
    ...run.state, items: (undo.run?.items as TemplateTask[] | undefined) ? assignTemplateKeys(undo.run!.items as TemplateTask[]) : run.state.items,
    key_dates: undo.run?.key_dates ?? run.state.key_dates, input_values: undo.run?.inputs ?? run.state.input_values, role_members: undo.run?.role_members ?? run.state.role_members,
    steps: run.state.steps.map((step) => {
      const to = writes.get(step.task_id);
      const inside = (set: ReadonlySet<string>) => set.has(step.task_id) || (!!step.parent_task_id && set.has(step.parent_task_id) && !step.own_trash);
      return {
        ...step, place: inside(trash) ? 'trash' as const : inside(back) ? 'here' as const : step.place,
        ...(to && 'due_date' in to ? { due: to.due_date, start: to.start_date } : {}), ...(to && 'planned_due_date' in to ? { planned_due: to.planned_due_date, planned_start: to.planned_start_date } : {}),
        ...(to && 'finished_on' in to ? { finished_on: to.finished_on } : {}),
      };
    }),
  };
  const empty = changeRun(run.state, {});
  const after = finishOf(state);
  return {
    state,
    plan: {
      ...empty, key_dates: { ...state.key_dates }, inputs: { ...state.input_values }, role_members: { ...state.role_members }, skipped: keys(undo.trash), restored: keys(undo.restore), finish: { ...empty.finish, to: after }, due: datesToUpdate(state),
      moves: run.state.steps.flatMap((step) => {
        const to = writes.get(step.task_id);
        return to && 'due_date' in to ? [{ key: step.key, task_id: step.task_id, from: step.due, to: to.due_date, start_from: step.start, start_to: to.start_date, by: 'set' as const, planned_due: to.planned_due_date, planned_start: to.planned_start_date }] : [];
      }),
      assignments: run.state.steps.flatMap((step) => {
        const entry = assign.get(step.task_id);
        return entry ? [{ key: step.key, task_id: step.task_id, role: '', from: step.assignee_ids, to: [...new Set([...step.assignee_ids.filter((person) => !entry.remove.includes(person)), ...entry.add])] }] : [];
      }),
    },
  };
}
