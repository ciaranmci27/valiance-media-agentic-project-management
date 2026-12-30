import { z } from 'zod';
import { calendarDate } from './schemas/shared';
import { calendarDateLabel, keyDatesOf, mainKeyDate, TEMPLATE_TASKS_MAX, type TemplateRole, type TemplateTask } from './task-templates';
import { dueText, partsOf } from './template-due';
import { dateSource, stepSource } from './template-editor';
import { dateRuleSchema, type DateLimit, type DateRule, type DayOff, type InputUnit } from './template-dates';
import { changeRun, datesToUpdate, finishOf, isHandSet, lateBy, pushesOthers, runDates, workingDaysBetween, type RunChange, type RunPlan, type RunState, type StepMove } from './template-run';
import { delayInputSchema, type LateBy, type TaskDelay } from './task-delays';
import { sameDays } from './working-days';

/**
 * Work started from a template, as people and programs see it, and what they
 * may ask of it. The server and the demo build the same view with this code.
 * Pure and client-safe.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const RUN_NOTE_MAX = 1000;

const step = z.string().min(1).max(80);
export const changeTemplateRunSchema = z.object({
  /** true: answer what it would do, write nothing. */
  dry_run: z.boolean().optional(),
  /** The revision this was worked out from (a dry run or a read says it). The run changed since: 409 run_changed. */
  expected_revision: z.string().regex(/^[0-9a-f]{32}$/, 'expected_revision is the revision a read or a dry run answered').optional(),
  key_dates: z.record(z.string(), calendarDate).optional(),
  inputs: z.record(z.string(), z.number().nullable()).optional(),
  steps: z.array(z.object({
    /** Its key, or its task's id. */
    step,
    due_date: calendarDate.nullable().optional(),
    finished_on: calendarDate.optional(),
    skipped: z.boolean().optional(),
    with_followers: z.boolean().optional(),
  }).strict()).max(TEMPLATE_TASKS_MAX).optional(),
  roles: z.record(z.string(), z.string().regex(UUID, 'A role maps to a member id or null').nullable()).optional(),
  update_dates: z.boolean().optional(),
  follow_again: z.array(step).max(TEMPLATE_TASKS_MAX).optional(),
  /** What a step counts from in this run. A task added by hand joins the run this way: name it by its id. */
  date_rules: z.array(z.object({ step, date_rule: dateRuleSchema.nullable() }).strict()).max(TEMPLATE_TASKS_MAX).optional(),
  /** Kept in the history, for everyone who reads it. Why something is late goes in delay. */
  note: z.string().trim().max(RUN_NOTE_MAX, `A note is ${RUN_NOTE_MAX} characters at most`).optional(),
  /** Why it gets later. Read by people with View delays; refused when nothing gets later. */
  delay: delayInputSchema.optional(),
  /** false: nobody is told. Needs tasks.manage_all. */
  notify: z.boolean().optional(),
}).strict();
export const settleTemplateStepSchema = z.object({
  task_id: z.string().regex(UUID, 'task_id must be a UUID'),
  /** The due date it had before, when that is what changed: tells later from earlier. */
  due_from: calendarDate.nullable().optional(),
  /** The person said "Not now": whoever answers for the work is told that dates wait. */
  tell_owner: z.boolean().optional(),
}).strict();
export type ChangeTemplateRunInput = z.infer<typeof changeTemplateRunSchema>;

export interface TemplateRunStepView {
  key: string;
  /** Null for a step that is in another project now. */
  task_id: string | null;
  title: string | null;
  parent: string | null;
  status: 'open' | 'done' | 'skipped' | 'moved_project';
  due_date: string | null;
  start_date: string | null;
  finished_on: string | null;
  /** The date its rule gives it now. */
  rule_date: string | null;
  /** What its due date comes from. */
  dated_by: 'template' | 'hand' | 'fixed' | 'none';
  date_rule: DateRule | null;
  /** What its date counts from, in words: "2 weeks after Sample approved". */
  dated_from: string | null;
  role: string | null;
  assignee_ids: string[];
  /** Unfinished tasks it waits on. */
  waits_on: string[];
  /** Open, and nothing blocks it. */
  ready: boolean;
  /** Someone said it is late, and it has no new date yet. */
  delayed: boolean;
}

export interface TemplateRunMove { step: string; task_id: string; title: string; from: string | null; to: string | null; start_from: string | null; start_to: string | null; by: 'set' | 'rule' }

/** One run as it stands. */
export interface TemplateRunView {
  id: string;
  name: string;
  template: { id: string; name: string; version: number };
  project_id: string;
  project_name: string | null;
  section: { id: string; name: string; status: string; in_trash: boolean; made_by_run: boolean } | null;
  owner: { kind: 'member' | 'group'; id: string; name: string | null } | null;
  run_by: string | null;
  created_at: string;
  revision: string;
  key_dates: { key: string; label: string; date: string | null; main: boolean }[];
  inputs: { key: string; label: string; unit: InputUnit; value: number | null; required: boolean }[];
  day_off: DayOff;
  roles: { key: string; label: string; member_id: string | null; member_name: string | null }[];
  /** days_late: working days its finish has moved since it started; negative is earlier. */
  finish: { original: string | null; date: string | null; step: string | null; open: boolean; days_late: number | null };
  steps: TemplateRunStepView[];
  /** Steps the reader may not see. */
  hidden_steps: number;
  /** Dates that are out of date, for the run's owner to accept (update_dates). */
  dates_to_update: TemplateRunMove[];
  /** Working days changed since it started, which can be why. */
  calendar_changed: boolean;
  /** Accepting dates_to_update needs a delay: some move later, and not only because working days changed. */
  update_needs_reason: boolean;
  /** What the reader may do. dates: move its key dates and lead times. steps: give these a date or a finish. */
  can: { change: boolean; dates: boolean; accept: boolean; steps: string[] };
}

export interface TemplateRunHistoryEntry {
  id: string;
  kind: 'change' | 'finished' | 'undo';
  summary: string;
  note: string | null;
  actor_id: string | null;
  actor_name: string | null;
  finish_from: string | null;
  finish_to: string | null;
  created_at: string;
  /** What got later and by how many working days; task_id and title null for the whole plan. Null: nothing did. */
  late: (LateBy & { title: string | null }) | null;
  /** Why, for someone with View delays. */
  delay: TaskDelay | null;
  /** Whether someone said why, for a reader without View delays too. */
  explained: boolean;
  /** Whether the reader may say why, or put right what was said. */
  can_explain: boolean;
  undone: { by: string | null; by_name: string | null; at: string } | null;
  can_undo: boolean;
}

/** What the view needs beside the run's dates. */
export interface RunFacts {
  id: string;
  name: string;
  template: TemplateRunView['template'];
  project_id: string;
  project_name: string | null;
  section: TemplateRunView['section'];
  owner: TemplateRunView['owner'];
  run_by: string | null;
  created_at: string;
  revision: string;
  roles: readonly TemplateRole[];
  names: ReadonlyMap<string, string>;
  /** Unfinished tasks each task waits on, by task id. */
  waits_on: ReadonlyMap<string, string[]>;
  calendar_changed: boolean;
  /** Nothing waits but what changed working days moved (onlyDaysChanged). */
  only_days_changed: boolean;
}

export interface RunReader {
  /** The steps they may see, by key. Null: all of them. */
  sees: ReadonlySet<string> | null;
  /** Steps of theirs they may change, by key. */
  own: ReadonlySet<string>;
  change: boolean;
  /** Move the key dates and lead times: every step still open is one they may change. */
  dates: boolean;
  accept: boolean;
  /** Whether they may know how late it is. Why is delays.view (lib/api/task-delays.ts). */
  late: boolean;
}

export const taskItems = (items: readonly TemplateTask[]) => new Map(items.flatMap((task) => [task, ...(task.subtasks ?? [])]).map((task) => [task.key as string, task]));

export const moveView = (state: RunState, move: StepMove): TemplateRunMove => ({
  step: move.key, task_id: move.task_id, title: titleOf(state, move.key), from: move.from, to: move.to, start_from: move.start_from, start_to: move.start_to, by: move.by,
});
const titleOf = (state: Pick<RunState, 'steps'>, key: string) => state.steps.find((entry) => entry.key === key)?.title ?? '';

/** What a step's date counts from, in words. A step the reader may not see is not named. */
function datedFrom(item: Pick<TemplateTask, 'date_rule' | 'anchor' | 'due_in_days'>, state: RunState, sees: (key: string) => boolean): string | null {
  const keyDates = keyDatesOf([...state.key_date_list]);
  const at = (key: string) => (keyDates.some((keyDate) => keyDate.key === key) ? dateSource(key) : stepSource(key));
  const lag = (part: DateLimit) => ({ weeks: part.weeks, days: part.days, calendar_days: part.calendar_days, input: part.input ? { uid: part.input.key, sign: part.input.sign ?? 1 as const } : undefined, from: at(part.from) });
  const rule = item.date_rule;
  if (!rule && item.due_in_days == null) return null;
  const main = rule ? lag(rule) : { from: at(item.anchor ?? keyDates[0].key), calendar_days: item.due_in_days! };
  return dueText({ from: main.from, parts: partsOf(main), calendar: false, limits: (rule?.not_before ?? []).map(lag), workDays: null, startInDays: null }, {
    source: (from) => {
      const key = from.slice(5);
      return from.startsWith('date:') ? keyDates.find((keyDate) => keyDate.key === key)?.label ?? key : sees(key) ? titleOf(state, key) || 'a step' : 'another step';
    },
    input: (key) => state.inputs.find((input) => input.key === key)?.label ?? key,
  });
}

export function runView(state: RunState, facts: RunFacts, reader: RunReader): TemplateRunView {
  const dates = runDates(state);
  const finish = finishOf(state, dates);
  const items = taskItems(state.items);
  const keyDates = keyDatesOf([...state.key_date_list]);
  const main = mainKeyDate(keyDates).key;
  const sees = (key: string) => !reader.sees || reader.sees.has(key);
  const parents = new Map(state.steps.map((entry) => [entry.task_id, entry.key]));
  const place = new Map([...items.keys()].map((key, i) => [key, i]));
  const steps = state.steps.filter((entry) => items.has(entry.key) && sees(entry.key)).sort((a, b) => place.get(a.key)! - place.get(b.key)!).map((entry): TemplateRunStepView => {
    const item = items.get(entry.key)!;
    const at = dates.get(entry.key);
    const waits = facts.waits_on.get(entry.task_id) ?? [];
    const moved = entry.place === 'elsewhere';
    return {
      key: entry.key, task_id: moved ? null : entry.task_id, title: moved ? null : entry.title,
      parent: (entry.parent_task_id && parents.get(entry.parent_task_id)) || null,
      status: moved ? 'moved_project' : entry.place === 'trash' ? 'skipped' : entry.done ? 'done' : 'open',
      due_date: moved ? null : entry.due, start_date: moved ? null : entry.start, finished_on: moved ? null : entry.finished_on, rule_date: at?.rule ?? null,
      dated_by: entry.fixed ? 'fixed' : isHandSet(entry) ? 'hand' : at?.rule || entry.start ? 'template' : 'none',
      date_rule: item.date_rule ?? null, dated_from: datedFrom(item, state, sees), role: item.role ?? null, assignee_ids: moved ? [] : entry.assignee_ids,
      waits_on: waits, ready: entry.place === 'here' && !entry.done && !waits.length, delayed: entry.place === 'here' && !!entry.delayed,
    };
  });
  // Someone who sees part of it learns the people of that part only.
  const shown = reader.sees && new Set(steps.map((step) => step.role));
  const toUpdate = datesToUpdate(state, dates).filter((move) => sees(move.key));
  return {
    id: facts.id, name: facts.name, template: facts.template, project_id: facts.project_id, project_name: facts.project_name, section: facts.section, owner: facts.owner,
    run_by: facts.run_by, created_at: facts.created_at, revision: facts.revision,
    key_dates: keyDates.map((keyDate) => ({ key: keyDate.key, label: keyDate.label, date: state.key_dates[keyDate.key] ?? null, main: keyDate.key === main })),
    inputs: state.inputs.map((input) => ({ key: input.key, label: input.label, unit: input.unit ?? 'weeks', value: state.input_values[input.key] ?? null, required: input.required !== false })),
    day_off: state.day_off,
    roles: facts.roles.filter((role) => !shown || shown.has(role.key)).map((role) => { const member = state.role_members[role.key] ?? null; return { key: role.key, label: role.label, member_id: member, member_name: member ? facts.names.get(member) ?? null : null }; }),
    finish: {
      original: reader.late ? state.original_finish : null, date: finish.date, step: finish.step && sees(finish.step) ? finish.step : null, open: finish.open,
      days_late: reader.late && state.original_finish && finish.date ? workingDaysBetween(state.original_finish, finish.date, state.calendar) : null,
    },
    steps,
    hidden_steps: state.steps.filter((entry) => items.has(entry.key) && !sees(entry.key)).length,
    dates_to_update: toUpdate.map((move) => moveView(state, move)),
    calendar_changed: facts.calendar_changed,
    update_needs_reason: !facts.only_days_changed && toUpdate.some(movesLater),
    can: { change: reader.change, dates: reader.dates, accept: reader.accept, steps: [...reader.own] },
  };
}

export const movesLater = (move: { from: string | null; to: string | null }): boolean => !!move.from && !!move.to && move.to > move.from;

/** Whether a change needs a reason because others move later. onlyDays: what waits, waits only because working days changed (onlyDaysChanged). */
export function needsReason(change: RunChange, plan: RunPlan, onlyDays: boolean): boolean {
  if (onlyDays && acceptsOnly(change)) return false;
  return pushesOthers(plan, change);
}
/** A change that only accepts the dates that wait. */
export const acceptsOnly = (change: RunChange): boolean => !!change.update_dates && !change.steps?.length && !change.follow_again?.length && !change.rules?.length
  && ![change.key_dates, change.inputs, change.roles].some((part) => Object.keys(part ?? {}).length);

/** Whether the working days a run started with are not the ones it goes by now. Runs from before did not keep them. */
export const calendarChanged = (started: unknown, now: RunState['calendar']) => !!started && typeof started === 'object' && !sameDays(started as RunState['calendar'], now);

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const quoted = (title: string) => `"${title.length > 60 ? `${title.slice(0, 59)}…` : title}"`;

/**
 * A change in words, as the history says it: what was asked, then what moved
 * with it. names: people by id.
 */
export function describeChange(state: RunState, change: RunChange, plan: RunPlan, names: ReadonlyMap<string, string>, roles: readonly TemplateRole[], settled = false): string {
  const said: string[] = [];
  const title = (key: string) => quoted(titleOf(state, key));
  const list = (keys: readonly string[]) => (keys.length > 2 ? `${title(keys[0])} and ${keys.length - 1} more` : keys.map(title).join(' and '));
  const moves = new Map(plan.moves.map((move) => [move.key, move]));
  for (const key of Object.keys(change.key_dates ?? {})) {
    if (plan.key_dates[key] !== state.key_dates[key]) said.push(`Moved ${keyDatesOf([...state.key_date_list]).find((keyDate) => keyDate.key === key)?.label ?? key} to ${calendarDateLabel(plan.key_dates[key])}`);
  }
  for (const input of state.inputs) {
    const [from, to] = [state.input_values[input.key] ?? null, plan.inputs[input.key] ?? null];
    if (from !== to) said.push(to === null ? `Cleared ${input.label}` : `Set ${input.label} to ${count(to, (input.unit ?? 'weeks').slice(0, -1))}`);
  }
  const asked = new Set<string>();
  for (const entry of change.steps ?? []) {
    asked.add(entry.step);
    const move = moves.get(entry.step);
    if (entry.finished_on !== undefined && !entry.skipped) said.push(`${title(entry.step)} finished ${calendarDateLabel(entry.finished_on)}`);
    if (entry.due_date !== undefined && (settled || move?.by === 'set')) said.push(entry.due_date ? `Moved ${title(entry.step)} to ${calendarDateLabel(entry.due_date)}` : `Took the date off ${title(entry.step)}`);
  }
  for (const { step: key, date_rule } of change.rules ?? []) { asked.add(key); said.push(date_rule ? `Dated ${title(key)} from ${keyDatesOf([...state.key_date_list]).find((keyDate) => keyDate.key === date_rule.from)?.label ?? title(date_rule.from)}` : `${title(key)} keeps its own date`); }
  for (const key of change.follow_again ?? []) { asked.add(key); if (moves.has(key)) said.push(`${title(key)} follows the template again`); }
  if (plan.skipped.length) said.push(`Skipped ${list(plan.skipped)}`);
  if (plan.restored.length) said.push(`Put back ${list(plan.restored)}`);
  for (const role of Object.keys(change.roles ?? {})) {
    const member = plan.role_members[role];
    if ((state.role_members[role] ?? null) !== (member ?? null)) said.push(`${roles.find((entry) => entry.key === role)?.label ?? role} is now ${member ? names.get(member) ?? 'someone else' : 'nobody'}`);
  }
  const moved = plan.moves.filter((move) => !asked.has(move.key) && (move.from !== move.to || move.start_from !== move.start_to));
  if (moved.length) {
    if (!said.length) said.push(`Updated ${count(moved.length, 'date')}`);
    else said[said.length - 1] += `, and moved ${count(moved.length, 'other step')}`;
  }
  return (said.join('. ') || 'Changed the dates').slice(0, 500);
}

export interface TemplateRunChangeResult {
  dry_run: boolean;
  run_id: string;
  /** Null when nothing changed, and on a dry run. */
  change_id: string | null;
  /** The revision it was worked out from; after writing, the one it left. */
  revision: string;
  summary: string;
  moved: TemplateRunMove[];
  /** Earlier dates that wait for the run's owner. */
  waiting: TemplateRunMove[];
  kept: { step: string; task_id: string; title: string; reason: 'hand_set' | 'fixed'; due_date: string | null; rule_date: string | null }[];
  finished: { step: string; task_id: string; title: string; from: string | null; to: string }[];
  skipped: { step: string; task_id: string; title: string; with_parent: boolean }[];
  restored: { step: string; task_id: string; title: string; with_parent: boolean }[];
  not_skipped: { step: string; task_id: string; title: string }[];
  assigned: { step: string; task_id: string; title: string; role: string; from: string[]; to: string[] }[];
  kept_assigned: { step: string; task_id: string; title: string; role: string; to: string[] }[];
  finish: { original: string | null; from: string | null; to: string | null; open: boolean };
  /** The step it makes later and by how many working days, or the whole plan (task_id null). Null: nothing gets later. */
  late: LateBy | null;
  dates_to_update: TemplateRunMove[];
  /** It needs a delay before it is saved: it moves other steps later, or the workspace asks every time. */
  needs_reason: boolean;
  /** Steps it moves that the caller may not see. */
  hidden: number;
  warnings: RunPlan['warnings'];
  date_warnings: RunPlan['date_warnings'];
}

/** What a change does, for whoever asked: without the steps they may not see. */
export function changeResult(run: { id: string; revision: string; state: RunState; reader: Pick<RunReader, 'sees' | 'late'> }, plan: RunPlan, summary: string, dryRun: boolean, late: LateBy | null, needsWhy: boolean): TemplateRunChangeResult {
  const { state, reader } = run;
  const sees = (key: string) => !reader.sees || reader.sees.has(key);
  const at = new Map(state.steps.map((step) => [step.key, step]));
  const named = (key: string) => ({ step: key, task_id: at.get(key)!.task_id, title: at.get(key)!.title });
  const shown = plan.moves.filter((move) => sees(move.key) && (move.from !== move.to || move.start_from !== move.start_to));
  return {
    dry_run: dryRun, run_id: run.id, change_id: null, revision: run.revision, summary,
    moved: shown.map((move) => moveView(state, move)),
    waiting: plan.waiting.filter((move) => sees(move.key)).map((move) => moveView(state, move)),
    kept: plan.kept.filter((kept) => sees(kept.key)).map((kept) => ({ ...named(kept.key), reason: kept.reason, due_date: kept.due, rule_date: kept.rule })),
    finished: plan.finished.filter((entry) => sees(entry.key)).map((entry) => ({ ...named(entry.key), from: entry.from, to: entry.to })),
    skipped: [...plan.skipped.map((key) => ({ ...named(key), with_parent: false })), ...plan.skipped_with.map((key) => ({ ...named(key), with_parent: true }))],
    restored: [...plan.restored.map((key) => ({ ...named(key), with_parent: false })), ...plan.restored_with.map((key) => ({ ...named(key), with_parent: true }))],
    not_skipped: plan.not_skipped.map(named),
    assigned: plan.assignments.map((entry) => ({ ...named(entry.key), role: entry.role, from: entry.from, to: entry.to })),
    kept_assigned: plan.kept_assignments.map((entry) => ({ ...named(entry.key), role: entry.role, to: entry.to })),
    finish: { original: reader.late ? plan.finish.original : null, from: plan.finish.from.date, to: plan.finish.to.date, open: plan.finish.to.open },
    late: !late || reader.late ? late : late.task_id && [...at.values()].some((step) => step.task_id === late.task_id && sees(step.key)) ? late : null,
    dates_to_update: plan.due.filter((move) => sees(move.key)).map((move) => moveView(state, move)),
    needs_reason: needsWhy,
    hidden: [...plan.moves, ...plan.waiting].filter((move) => !sees(move.key)).length,
    warnings: plan.warnings.filter((warning) => sees(warning.step)),
    // Each names other steps, so only someone who sees them all is told.
    date_warnings: reader.sees ? [] : plan.date_warnings,
  };
}

/** What was asked, with each step named by its key. */
export function asRunChange(input: ChangeTemplateRunInput, keyOf: (ref: string) => string): RunChange {
  return {
    key_dates: input.key_dates, inputs: input.inputs, roles: input.roles, update_dates: input.update_dates,
    steps: input.steps?.map(({ step: ref, ...entry }) => ({ step: keyOf(ref), ...entry })),
    follow_again: input.follow_again?.map(keyOf),
    rules: input.date_rules?.map(({ step: ref, date_rule }) => ({ step: keyOf(ref), date_rule })),
  };
}

/**
 * Whether dates that move earlier move at once, or wait for the run's owner.
 * They move for whoever may accept them, for key dates and lead times by
 * someone who may move those, and for a task that only joins: its own date.
 */
export const changeDirection = (may: { accept: boolean; dates: boolean }, change: RunChange, joins: boolean): 'all' | 'later' =>
  may.accept || (joins && !change.steps?.length && !change.follow_again?.length && !change.update_dates) || (may.dates && !!(change.key_dates || change.inputs)) ? 'all' : 'later';

/**
 * What a change would do, worked out where the run is shown: the same sum the
 * server does when it is sent. problem: why it would be refused.
 */
export function previewChange(run: Pick<TemplateRunView, 'id' | 'revision' | 'owner' | 'can' | 'update_needs_reason'>, state: RunState, input: ChangeTemplateRunInput, today: string): { result: TemplateRunChangeResult; problem: RunPlan['problems'][number] | null; plan: RunPlan } {
  const byTask = new Map(state.steps.map((entry) => [entry.task_id, entry.key]));
  const change = asRunChange(input, (ref) => byTask.get(ref) ?? ref);
  const plan = changeRun(state, change, { today, owner: run.owner?.kind === 'member' ? run.owner.id : null, direction: changeDirection(run.can, change, false) });
  return { plan, problem: plan.problems[0] ?? null, result: changeResult({ id: run.id, revision: run.revision, state, reader: { sees: null, late: true } }, plan, '', true, lateBy(state, change, plan), needsReason(change, plan, !run.update_needs_reason)) };
}
