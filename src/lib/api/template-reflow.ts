import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { projectDays } from '@/lib/working-days';
import { liveColumns } from './live-templates';
import { readWorkspaceDays } from './working-days';
import {
  assignTemplateKeys, hasDateRules, isCalendarDate, keyDatesOf, mainKeyDate, planRun, plannedDateIssues, runDatesOf, reflowDateWarnings, reflowStep, sectionMove, stepDatesByKey, templateIssue, type TemplateDateWarning,
  type ReflowTemplateRunInput, type TemplateIssue, type TemplateKeyDate, type TemplateTask,
} from '@/lib/task-templates';
import { changeRun, runDates, workingDaysBetween, type RunState, type RunStepDates } from '@/lib/template-run';
import { MONDAY_TO_FRIDAY } from '@/lib/work-calendar';
import { accessAllows, accessAllowsProject, resolveMemberAccess } from './access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { currentActorVia } from './request-context';
import { assertProjectWritable } from './request-gate';
import { delayOfChange, writeDelay } from './task-delays';
import { ApiError, forbidden, notFound } from './errors';
import { canRunTemplates, missingTemplatesSchema, runnerToday, templateErrors } from './task-templates';

/**
 * Changing a live run's key dates (reflow), for the API (v1, MCP) and the
 * session routes. One function; dry_run answers what it would do, writing
 * nothing. The rules:
 * - Each run has its own linked tasks. Only a section the run created
 *   follows its dates. Reusing a section never grants ownership.
 * - Due dates recompute from key date plus offset only, from the run's own
 *   snapshot of the template; dependencies never drive dates.
 * - A task moves only while it is not done, not in Trash, and still due on
 *   the date the run planned (planned_due_date). A task someone changed by
 *   hand comes back as kept (reason hand_changed), and moves only when its id
 *   is in include_task_ids. Done and trashed tasks come back as ignored.
 *   A step moved outside the project contributes only a reason, no task data.
 * - Only tasks the caller may edit move (tasks.manage_all, or
 *   tasks.manage_assigned on their own tasks and the subtasks of those);
 *   others come back as kept (reason cannot_edit). When open steps would
 *   have to move that the caller may not edit, applying is refused (403
 *   cannot_edit_steps, naming them and who can), so a plan never ends up half
 *   on the old dates; allow_partial moves the caller's own anyway. Using it
 *   needs tasks.create on the run's project.
 * - A start date moves by as many days as its due date, so a task keeps its
 *   length. A step with only a start date moves by that. One still taking
 *   its rule's working days keeps those instead.
 * - Only a date conflict the change makes (or makes worse) blocks it (409
 *   date_conflict). One the run already had is a warning marked existing.
 * - The section's dates follow under the same rule: its target the main
 *   key date, its start the earliest key date, each only while it still is
 *   the old date. While the section is in Trash nothing moves (409
 *   initiative_in_trash, a dry run too): restore it first.
 * - Moving other people's tasks later needs a reason (delay): asked without,
 *   it is refused (422 reason_required) and nothing moves.
 * - A warning names every new date (a key date or a task's due date) that
 *   lands before today in the caller's time zone.
 * - Writing (pm.reflow_task_template_run) is one transaction: the moved tasks
 *   and their planned dates, the run's key dates, the section's target,
 *   and one team activity entry as the caller. A run whose key dates changed
 *   since they were read is 409 run_changed: read it again.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Ids per .in() read, so the URL stays short. */
const CHUNK = 100;

/** A date (YYYY-MM-DD) from a date column or a task's due_date text, or null. */
const dayOf = (value: unknown): string | null => (typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : value instanceof Date ? value.toISOString().slice(0, 10) : null);

const objectOf = (value: unknown): Record<string, string> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : {});

export const reflowMigrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE',
  'Changing a run\'s key dates works once the database update 20261126000300_template_reflow_drafts.sql is applied', { reason: 'migration_pending' });

/** A task the reflow moves (or would move). */
export interface ReflowTask {
  task_id: string;
  item_key: string;
  title: string;
  parent_task_id: string | null;
  /** Its due date now. */
  from: string | null;
  /** The due date the new key dates plan. */
  to: string | null;
  /** Its start date now, and after the move (its length stays the same). */
  start_from: string | null;
  start_to: string | null;
}

/** A task the reflow leaves where it is. */
export interface ReflowKept extends ReflowTask {
  /** hand_changed: someone changed its due date (include its id to move it anyway); cannot_edit: the caller may not edit it. */
  reason: 'hand_changed' | 'cannot_edit' | 'fixed_date';
  /** The due date the run planned for it, and its start. */
  planned: string | null;
  planned_start: string | null;
  can_include: boolean;
}

export interface ReflowWarning {
  code: 'date_in_past';
  message: string;
  /** The key date or the task it is about. */
  key_date?: string;
  task_id?: string;
  date: string;
}

export interface ReflowResult {
  preview_token?: string;
  dry_run: boolean;
  run_id: string;
  template_id: string;
  project_id: string;
  initiative_id: string | null;
  key_dates: { from: Record<string, string>; to: Record<string, string> };
  main_key_date: string;
  moved: ReflowTask[];
  kept: ReflowKept[];
  ignored: (
    | { task_id: string; item_key: string; title: string; reason: 'done' | 'trashed' }
    | { reason: 'moved_project' }
  )[];
  /** Tasks whose planned date does not change. */
  unchanged: number;
  initiative: ReflowProjectSection | null;
  warnings: ReflowWarning[];
  /** Dates that do not add up. Only those without existing: true block the change. */
  date_warnings: TemplateDateWarning[];
  /** False when open steps would have to move that the caller may not edit. */
  can_apply: boolean;
  /** Then: some of the people who can move them all. */
  can_edit_all: { id: string; name: string }[];
}

/** How many people a refusal names, and how many it looks at to find them. */
const NAMED = 5;
const LOOKED_AT = 40;

/** People (owners first) who can edit every task of a project, so someone who cannot knows who to ask. A guest is told nobody. */
async function whoCanEditAll(service: SupabaseClient, caller: AgentCaller, projectId: string): Promise<{ id: string; name: string }[]> {
  if (caller.access.role === 'guest') return [];
  const { data, error } = await service.from('team_members').select('id, name, role').eq('status', 'active').in('role', ['owner', 'admin', 'member']).order('name').order('id');
  if (error) throw error;
  const rank = (role: string) => ['owner', 'admin', 'member'].indexOf(role);
  const people = ((data ?? []) as Row[]).filter((row) => row.id !== caller.memberId).sort((a, b) => rank(a.role) - rank(b.role)).slice(0, LOOKED_AT);
  const found: { id: string; name: string }[] = [];
  for (let start = 0; start < people.length && found.length < NAMED; start += 8) {
    const batch = people.slice(start, start + 8);
    const access = await Promise.all(batch.map((person) => resolveMemberAccess(service, person.id)));
    batch.forEach((person, i) => {
      const theirs = access[i];
      if (theirs && accessAllows(theirs, 'tasks.manage_all', 'app') && accessAllowsProject(theirs, projectId, 'app')) found.push({ id: person.id, name: person.name });
    });
  }
  return found.slice(0, NAMED);
}

/**
 * The run's section and its dates: the target follows the main key date
 * (from, to, follows), the start the earliest key date (start_from,
 * start_to, start_follows), each only while it still is the old date. held:
 * the one that stays because the other, set by hand, is in its way.
 */
export interface ReflowProjectSection {
  id: string;
  name: string;
  target_date: string | null;
  from: string | null;
  to: string | null;
  follows: boolean;
  start_date: string | null;
  start_from: string | null;
  start_to: string | null;
  start_follows: boolean;
  held: 'target' | 'start' | null;
}

async function inChunks<T>(ids: string[], read: (chunk: string[]) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let start = 0; start < ids.length; start += CHUNK) {
    const { data, error } = await read(ids.slice(start, start + CHUNK));
    if (error) throw error;
    out.push(...((data ?? []) as T[]));
  }
  return out;
}

/**
 * Moves a live run to new key dates (or, with dry_run, answers what that
 * would do). key_dates holds only the key dates that change.
 */
export async function reflowTemplateRun(service: SupabaseClient, caller: AgentCaller, runId: string, input: ReflowTemplateRunInput): Promise<ReflowResult> {
  if (!UUID.test(runId)) throw notFound('Run');
  if (!canRunTemplates(caller)) {
    throw forbidden('Changing a run\'s dates needs tasks.create on its project', {
      reason: 'missing_permission', needs: 'tasks.create', hint: 'Ask an Owner to grant you Create tasks.',
    });
  }
  const { data: runRow, error: runError } = await service.from('task_template_runs')
    .select(await liveColumns(service, 'id, template_id, snapshot, project_id, start_date, key_dates, original_key_dates, inputs, role_members, initiative_id')).eq('id', runId).maybeSingle();
  if (runError) {
    if (missingTemplatesSchema(runError)) throw reflowMigrationPending();
    throw runError;
  }
  const run = runRow as Row | null;
  // Out of reach and missing read the same.
  if (!run || !accessAllowsProject(caller.access, run.project_id, callerChannel(caller))) throw notFound('Run');
  const sectionId = run.initiative_id ?? run.snapshot?.existing_initiative_id;

  // The run's own template, as it was when it ran.
  const keyDateList: TemplateKeyDate[] = keyDatesOf(Array.isArray(run.snapshot?.key_dates) ? run.snapshot.key_dates as TemplateKeyDate[] : null);
  const items = assignTemplateKeys(Array.isArray(run.snapshot?.items) ? run.snapshot.items as TemplateTask[] : []);
  const stored = objectOf(run.key_dates);
  const startDate = dayOf(run.start_date);
  const from: Record<string, string> = Object.keys(stored).length ? { ...stored } : (startDate ? { start: startDate } : {});

  const errors: TemplateIssue[] = [];
  const known = new Set(keyDateList.map((keyDate) => keyDate.key));
  for (const [key, value] of Object.entries(input.key_dates)) {
    if (!known.has(key)) {
      errors.push(templateIssue(['key_dates', key], 'unknown_key_date', `"${key}" is not one of this run's key dates`, `Use: ${[...known].join(', ')}.`));
    } else if (!isCalendarDate(value)) {
      errors.push(templateIssue(['key_dates', key], 'invalid_date', `${value} is not a real date`, 'Use a real calendar date, YYYY-MM-DD.'));
    }
  }
  const to: Record<string, string> = { ...from, ...input.key_dates };
  const mainKey = mainKeyDate(keyDateList).key;

  // Due dates from each step's own rule, on the lead times and day-off setting the run started with and the project's working days now.
  const { data: project, error: projectError } = await service.from('projects').select('schedule_calendar').eq('id', run.project_id).is('deleted_at', null).maybeSingle();
  if (projectError) throw projectError;
  // Its project is in the trash: nothing of the run is there to move.
  if (!project) throw notFound('Run');
  const { dates } = runDatesOf({ inputs: run.snapshot?.inputs, day_off: run.snapshot?.day_off ?? 'keep', items }, run.inputs ?? {}, projectDays((project as Row | null)?.schedule_calendar, (await readWorkspaceDays(service)).calendar));
  const planOn = (keyDates: Record<string, string>) => planRun(items, { keyDates, defaultAnchor: keyDateList[0].key, values: {}, runnerId: null, roleMembers: {}, ...dates });
  const plan = planOn(to);
  if (plannedDateIssues(plan).length) {
    errors.push(templateIssue(['key_dates'], 'invalid_date', 'The resulting schedule falls outside the supported calendar', 'Choose a different key date.'));
  }
  let plannedByKey = stepDatesByKey(plan);
  let before = stepDatesByKey(planOn(from));
  const made = run.original_key_dates ? objectOf(run.original_key_dates) : null;

  const { data: linkRows, error: linkError } = await service.from('task_template_run_tasks')
    .select(await liveColumns(service, 'task_id, item_key, planned_due_date, planned_start_date')).eq('run_id', runId);
  if (linkError) {
    if (missingTemplatesSchema(linkError)) throw reflowMigrationPending();
    throw linkError;
  }
  const links = (linkRows ?? []) as unknown as { task_id: string; item_key: string; planned_due_date: unknown; planned_start_date: unknown }[];
  if (!links.some(link => plannedByKey.has(link.item_key))) {
    throw new ApiError(409, 'CONFLICT', 'This run has no linked tasks to reschedule.', {
      reason: 'run_not_live', hint: 'Change the due dates of these tasks individually.',
    });
  }
  // Keep the preview stable even when the database returns links in another order.
  links.sort((a, b) => a.item_key.localeCompare(b.item_key));
  const ids = links.map((link) => link.task_id);
  const include = new Set(input.include_task_ids ?? []);
  const linked = new Set(ids);
  (input.include_task_ids ?? []).forEach((taskId, i) => {
    if (!linked.has(taskId)) {
      errors.push(templateIssue(['include_task_ids', i], 'unknown_step', 'That task is not one this run made', 'Send ids from kept in a dry run.'));
    }
  });
  if (errors.length) throw templateErrors(errors);

  const manageAll = callerHolds(caller, 'tasks.manage_all');
  const manageAssigned = callerHolds(caller, 'tasks.manage_assigned');
  // tasks.manage_all implies tasks.read even when a key lists only the broader scope.
  const readAll = manageAll || callerHolds(caller, 'tasks.read');
  const readAssigned = !readAll && callerHolds(caller, 'tasks.read_assigned');
  const taskColumns = await liveColumns(service, 'id, title, status, start_date, fixed_date, due_date, deleted_at, parent_task_id, created_by, finished_on');
  const [tasks, mine, projectSectionRow, today] = await Promise.all([
    // includes-deleted: a step in the trash is still a step of the run, listed as deleted and never moved.
    inChunks<Row>(ids, (chunk) => service.from('tasks').select(taskColumns).eq('project_id', run.project_id).in('id', chunk)),
    !readAssigned && (manageAll || !manageAssigned) ? Promise.resolve([] as Row[])
      : inChunks<Row>(ids, (chunk) => service.from('task_assignees').select('task_id').eq('member_id', caller.memberId).in('task_id', chunk)),
    sectionId ? service.from('initiatives').select('id, name, start_date, target_date, deleted_at')
      .eq('id', sectionId).eq('project_id', run.project_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
    runnerToday(service, caller.memberId),
  ]);
  if (projectSectionRow.error) throw projectSectionRow.error;
  // The run lives on its initiative: while that is in Trash, its dates stay
  // as they are (a dry run says so too), so the two never drift apart.
  if ((projectSectionRow.data as Row | null)?.deleted_at) throw projectSectionInTrash();
  const byId = new Map(tasks.map((task) => [task.id as string, task]));
  const assignedToMe = new Set(mine.map((row) => row.task_id as string));
  const mayEdit = (task: Row) => manageAll || (manageAssigned
    && (assignedToMe.has(task.id) || (!!task.parent_task_id && assignedToMe.has(task.parent_task_id))));

  // Steps dated from each other count from what really happened: a finish, a date set by hand, a step left out.
  const ini = run.initiative_id ? projectSectionRow.data as Row | null : null;
  const section = ini ? { start_date: dayOf(ini.start_date), target_date: dayOf(ini.target_date) } : null;
  let state: RunState | null = null;
  if (hasDateRules(items)) {
    state = {
      items, key_date_list: keyDateList, key_dates: from, inputs: Array.isArray(run.snapshot?.inputs) ? run.snapshot.inputs : [], input_values: run.inputs ?? {}, day_off: run.snapshot?.day_off ?? 'keep',
      calendar: dates.calendar ?? MONDAY_TO_FRIDAY, role_members: {}, original_finish: null, section,
      steps: links.map((link) => {
        const task = byId.get(link.task_id);
        const planned = dayOf(link.planned_due_date);
        return {
          key: link.item_key, task_id: link.task_id, title: task?.title ?? '', place: !task ? 'elsewhere' : task.deleted_at ? 'trash' : 'here', done: task?.status === 'done', finished_on: dayOf(task?.finished_on),
          due: task ? dayOf(task.due_date) : planned, start: dayOf(task?.start_date), planned_due: planned, planned_start: dayOf(link.planned_start_date), fixed: task?.fixed_date === true, parent_task_id: task?.parent_task_id ?? null, assignee_ids: [],
        };
      }),
    };
    const byRule = (at: ReadonlyMap<string, RunStepDates>) => new Map([...at].map(([key, step]) => [key, { ...step, due: step.rule }]));
    const freed = new Map(links.filter((link) => include.has(link.task_id)).map((link) => [link.item_key, null]));
    before = byRule(runDates(state));
    plannedByKey = byRule(runDates({ ...state, key_dates: to }, { held: freed }));
  }

  // Do not expose a restricted task's title or date through a schedule warning.
  const own = new Set<string>();
  const viaChild = new Set<string>();
  if (readAssigned) {
    for (const task of tasks) {
      if (task.deleted_at || !(task.created_by === caller.memberId || assignedToMe.has(task.id))) continue;
      own.add(task.id);
      if (task.parent_task_id) viaChild.add(task.parent_task_id);
    }
  }
  const active = new Map<string, { title: string; due_date: string | null }>();
  const moved: ReflowTask[] = [];
  const kept: ReflowKept[] = [];
  const ignored: ReflowResult['ignored'] = [];
  const moves: { task_id: string; expected_due_date: string | null; due_date: string | null; expected_start_date: string | null; start_date: string | null; planned_start_date: string | null; force: boolean }[] = [];
  // Open steps on their planned date that the caller may not move: the ones they can see, and how many more.
  const stuck: { task_id: string; title: string }[] = [];
  let stuckHidden = 0;
  const warnings: ReflowWarning[] = [];
  let unchanged = 0;
  for (const link of links) {
    if (!plannedByKey.has(link.item_key)) continue;
    const task = byId.get(link.task_id);
    if (!task) {
      // Links have a non-null task FK. Trash is included in the read, but other projects are not.
      if (readAll) ignored.push({ reason: 'moved_project' });
      continue;
    }
    const planned = dayOf(link.planned_due_date);
    const current = dayOf(task.due_date);
    const start = dayOf(task.start_date);
    // Runs from before planned_start_date was kept: what the key dates they have now plan.
    const plannedStart = dayOf(link.planned_start_date) ?? before.get(link.item_key)?.start ?? null;
    const next = plannedByKey.get(link.item_key)!;
    const move = reflowStep({ due: current, start }, { due: planned, start: plannedStart }, next, dates.calendar ?? undefined);
    // Out of date before this change: that is for its owner to accept, not for this to move along.
    if (state && move.untouched && next.due === before.get(link.item_key)?.due) move.same = true;
    const stays = !!task.deleted_at || task.status === 'done' || task.fixed_date || !move.untouched || move.same || mayEdit(task);
    if (!readAll && !own.has(link.task_id) && !viaChild.has(link.task_id) && !own.has(task.parent_task_id)) {
      if (!stays) stuckHidden++;
      continue;
    }
    const title = (task.title as string | undefined) ?? '';
    if (task.deleted_at) {
      ignored.push({ task_id: link.task_id, item_key: link.item_key, title, reason: 'trashed' });
      continue;
    }
    if (task.status === 'done') {
      ignored.push({ task_id: link.task_id, item_key: link.item_key, title, reason: 'done' });
      continue;
    }
    active.set(link.item_key, { title, due_date: current });
    const opted = include.has(link.task_id);
    if (move.same && (move.untouched || !opted)) {
      unchanged++;
      continue;
    }
    const entry: ReflowTask = { task_id: link.task_id, item_key: link.item_key, title, parent_task_id: (task.parent_task_id as string | null) ?? null, from: current, to: move.to, start_from: start, start_to: move.start_to };
    if (!mayEdit(task)) {
      if (!stays) stuck.push({ task_id: link.task_id, title });
      kept.push({ ...entry, reason: 'cannot_edit', planned, planned_start: plannedStart, can_include: false });
    } else if (task.fixed_date) {
      kept.push({ ...entry, reason: 'fixed_date', planned, planned_start: plannedStart, can_include: false });
    } else if (move.untouched || opted) {
      if (move.start_to && move.to && move.to < move.start_to) {
        throw templateErrors([templateIssue(['key_dates'], 'invalid_date', `"${title}" would be due before it starts`, 'Choose a later key date or edit the task start first.')]);
      }
      moves.push({ task_id: link.task_id, expected_due_date: current, due_date: move.to, expected_start_date: start, start_date: move.start_to, planned_start_date: next.start, force: !move.untouched });
      moved.push(entry);
      if (move.to && move.to < today) {
        warnings.push({ code: 'date_in_past', task_id: link.task_id, date: move.to, message: `"${title}" would be due ${move.to}, before today.` });
      }
    } else {
      kept.push({ ...entry, reason: 'hand_changed', planned, planned_start: plannedStart, can_include: true });
    }
  }
  for (const [key, value] of Object.entries(input.key_dates)) {
    if (value !== from[key] && value < today) {
      const label = keyDateList.find((keyDate) => keyDate.key === key)?.label ?? key;
      warnings.unshift({ code: 'date_in_past', key_date: key, date: value, message: `${label} is ${value}, before today.` });
    }
  }

  // Even if several runs share a destination, only its creator can update the section itself.
  const target = section?.target_date ?? null;
  const sectionStart = section?.start_date ?? null;
  const taskKeys = new Map(links.map((link) => [link.task_id, link.item_key]));
  const byChange = state && changeRun(state, { key_dates: input.key_dates, follow_again: moves.filter((move) => move.force).map((move) => taskKeys.get(move.task_id)!) }).section;
  const initiative: ReflowProjectSection | null = ini && section && !ini.deleted_at ? {
    id: ini.id as string, name: ini.name as string, target_date: target, start_date: sectionStart,
    ...(byChange ?? sectionMove(section, from, to, mainKey)),
  } : null;

  const canApply = !stuck.length && !stuckHidden;
  const result: ReflowResult = {
    dry_run: input.dry_run === true,
    run_id: run.id,
    template_id: run.template_id,
    project_id: run.project_id,
    initiative_id: run.initiative_id,
    key_dates: { from, to },
    main_key_date: mainKey,
    moved,
    kept,
    ignored,
    unchanged,
    initiative,
    warnings,
    date_warnings: reflowDateWarnings(plan, active, moved, keyDateList, from, to, made ? { plan: planOn(made), keyDates: made } : undefined),
    can_apply: canApply,
    can_edit_all: canApply ? [] : await whoCanEditAll(service, caller, run.project_id),
  };
  // Bind a browser confirmation to the exact visible plan, including manual holds.
  const token = createHash('sha256').update(JSON.stringify({ ...result, dry_run: true })).digest('hex');
  if (input.dry_run) return { ...result, preview_token: token };
  if (input.preview_token && input.preview_token !== token) {
    throw new ApiError(409, 'CONFLICT', 'This schedule changed. Preview the dates again.', { reason: 'run_changed' });
  }
  if (!canApply && !input.allow_partial) {
    const total = stuck.length + stuckHidden;
    throw new ApiError(403, 'FORBIDDEN', `${total === 1 ? '1 step moves' : `${total} steps move`} with these dates that you cannot edit, so nothing was changed`, {
      reason: 'cannot_edit_steps', steps: stuck, hidden_steps: stuckHidden, can_edit_all: result.can_edit_all,
      hint: 'Ask someone in can_edit_all to change the dates, or send allow_partial true to move only the steps you may edit.',
    });
  }
  const conflicts = result.date_warnings.filter((warning) => !warning.existing);
  if (conflicts.length) {
    throw new ApiError(409, 'CONFLICT', 'Resolve the date conflicts before applying.', {
      reason: 'date_conflict', date_warnings: conflicts,
    });
  }

  assertProjectWritable(run.project_id);
  const datesChange = Object.keys(input.key_dates).some((key) => input.key_dates[key] !== from[key]);
  if (!datesChange && moves.length === 0) return result;
  const pushed = moved.filter((task) => !!task.from && !!task.to && task.to > task.from && !include.has(task.task_id));
  // A delay belongs to a task or to a change in the history, which this older way does not write: the last task it moves carries it.
  const last = [...pushed].sort((a, b) => b.to!.localeCompare(a.to!))[0];
  const { row: delay } = await delayOfChange(service, input.delay, last ? { task_id: last.task_id, from: last.from!, to: last.to!, days: workingDaysBetween(last.from!, last.to!, dates.calendar ?? MONDAY_TO_FRIDAY) } : null, {
    roles: Array.isArray(run.snapshot?.roles) ? run.snapshot.roles : [], roleMembers: objectOf(run.role_members) as Record<string, string | null>, must: true, pushes: pushed.length > 0,
    shown: { late: null, hidden: 0, moves: pushed.map(({ task_id, title, from: was, to: now }) => ({ task_id, title, from: was, to: now })) },
  });
  const { data, error } = await service.rpc('reflow_task_template_run', {
    p_run_id: run.id,
    p_expected: run.key_dates ?? {},
    p_key_dates: to,
    p_start_date: to.start ?? to[keyDateList[0].key] ?? null,
    p_moves: moves,
    p_initiative: initiative && (initiative.follows || initiative.start_follows) ? {
      id: initiative.id,
      ...(initiative.follows ? { from: initiative.from, to: initiative.to } : {}),
      ...(initiative.start_follows ? { start_from: initiative.start_from, start_to: initiative.start_to } : {}),
    } : null,
  });
  if (error) {
    if (/initiative_in_trash/.test(error.message ?? '')) throw projectSectionInTrash();
    if (error.code === '40001' || /run_changed/.test(error.message ?? '')) {
      throw new ApiError(409, 'CONFLICT', 'This run\'s key dates changed a moment ago. Read it again.', {
        reason: 'run_changed', hint: 'Run the reflow again with dry_run true to see the new plan.',
      });
    }
    if (/run_not_found/.test(error.message ?? '')) throw notFound('Run');
    if (missingTemplatesSchema(error)) throw reflowMigrationPending();
    throw error;
  }
  if (delay) await writeDelay(service, caller, { ...delay, run_id: run.id, via: currentActorVia() });
  const answer = (data ?? {}) as { moved?: string[]; initiative_moved?: boolean; initiative_start_moved?: boolean };
  const done = new Set(answer.moved ?? []);
  // A task changed by hand between the read and the write stays where it is.
  for (const entry of moved.filter((task) => !done.has(task.task_id))) {
    kept.push({ ...entry, reason: 'hand_changed', planned: null, planned_start: null, can_include: true });
  }
  return {
    ...result,
    moved: moved.filter((task) => done.has(task.task_id)),
    kept,
    initiative: initiative ? {
      ...initiative,
      follows: answer.initiative_moved === true, target_date: answer.initiative_moved ? initiative.to : target,
      start_follows: answer.initiative_start_moved === true, start_date: answer.initiative_start_moved ? initiative.start_to : sectionStart,
    } : null,
  };
}

const projectSectionInTrash = () => new ApiError(409, 'CONFLICT', 'This run\'s section is in Trash, so its dates cannot change. Restore the section first.', {
  reason: 'initiative_in_trash', hint: 'Restore the section from Trash, then change the dates.',
});
