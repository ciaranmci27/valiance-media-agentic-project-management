import {
  hasDateRules, isCalendarDate, keyDatesOf, mainKeyDate, pastDueOf, planRun, reflowDateWarnings, reflowStep, runDateNotes, runDateWarnings, runInputs, sectionMove, stepStart, templateIssues,
  type PlannedTask, type RunDates, type StepDates, type TemplateDateNote, type TemplateDateWarning, type TemplateKeyDate, type TemplatePastDue, type TemplateTask,
} from './task-templates';
import { followersOf, planDates, type DatedStep, type DateRule, type DayOff, type StepDate, type TemplateInput } from './template-dates';
import type { LateBy } from './task-delays';
import { addDays, MONDAY_TO_FRIDAY, workCalendar, type WorkingDays } from './work-calendar';

/**
 * A template after someone started it: where its dates stand, and what one
 * change does to them. The server, the screens and the demo use this code, so
 * a preview and what is saved are always the same sum.
 *
 * Every date is worked out from the run's own copy of the template, its key
 * dates and lead times, and what really happened:
 * - A finished step counts from the day it was finished, or from its due date
 *   when nobody said. What follows it counts from there.
 * - A date a person set holds, and so does a fixed one. What follows counts
 *   from it.
 * - A step that was skipped (it is in Trash, or in another project) passes on
 *   what it counted from.
 *
 * A step's own date changes only when the change moved it, never because
 * something else was out of date. What is out of date is listed (due), and
 * moves when someone accepts it. Finished, fixed and hand-set steps never
 * move by themselves.
 *
 * Pure and client-safe.
 */

export interface RunStep {
  /** The template step it came from. */
  key: string;
  task_id: string;
  title: string;
  /** trash: skipped, or deleted by hand. elsewhere: it was moved to another project. */
  place: 'here' | 'trash' | 'elsewhere';
  /** In Trash of its own accord, not because its parent is: it stays there when the parent comes back. */
  own_trash?: boolean;
  done: boolean;
  /** Someone said it is late, and it has no new date yet. */
  delayed?: boolean;
  /** When it was really finished, once someone said or it was ticked. */
  finished_on: string | null;
  due: string | null;
  start: string | null;
  /** The dates the template gave it last. Its due date differs from this one when a person set it. */
  planned_due: string | null;
  planned_start: string | null;
  fixed: boolean;
  parent_task_id: string | null;
  assignee_ids: string[];
}

/** Everything a run's dates depend on, as one read. */
export interface RunState {
  items: readonly TemplateTask[];
  key_date_list: readonly TemplateKeyDate[];
  key_dates: Readonly<Record<string, string>>;
  inputs: readonly TemplateInput[];
  input_values: Readonly<Record<string, number | null>>;
  day_off: DayOff;
  calendar: WorkingDays;
  /** Who fills each role, by role key. */
  role_members: Readonly<Record<string, string | null>>;
  steps: readonly RunStep[];
  /** The section the run made. Null: it made none, or only used one. */
  section: { start_date: string | null; target_date: string | null } | null;
  /** The finish the run was started with. */
  original_finish: string | null;
}

export interface StepChange {
  step: string;
  /** A date a person gives it. Null takes its date away. */
  due_date?: string | null;
  /** When a finished step was really finished. */
  finished_on?: string;
  /** true: leave it out (its task goes to Trash). false: put it back. */
  skipped?: boolean;
  /** With skipped true: leave out what counts from it too. */
  with_followers?: boolean;
}

export interface RunChange {
  key_dates?: Readonly<Record<string, string>>;
  inputs?: Readonly<Record<string, number | null>>;
  steps?: readonly StepChange[];
  roles?: Readonly<Record<string, string | null>>;
  /** Move every step whose date is out of date (due) to the date it should have. */
  update_dates?: boolean;
  /** Steps with a date set by hand that go back to the template's. */
  follow_again?: readonly string[];
  /** What a step's date counts from, in this run only. Null: nothing, it keeps the date it has. */
  rules?: readonly { step: string; date_rule: DateRule | null }[];
}

export interface ChangeOptions {
  /**
   * later: only dates that move later are applied. Earlier ones are listed as
   * waiting, for the run's owner to accept, except back to the plan: a finish
   * noted late by mistake, or a date put back, takes its followers back too.
   */
  direction?: 'all' | 'later';
  /** Today where the person is, for the notes about dates that have passed. */
  today?: string;
  /** Who a role nobody fills goes to: the run's owner. */
  owner?: string | null;
  /** The steps in the change already have what it says (their task was edited): its finish is counted from before that. */
  settled?: boolean;
}

export interface StepMove {
  key: string;
  task_id: string;
  from: string | null;
  to: string | null;
  start_from: string | null;
  start_to: string | null;
  /** set: a person gave it this date. rule: the template's rule did. */
  by: 'set' | 'rule';
  /** The dates the template gives it now. */
  planned_due: string | null;
  planned_start: string | null;
}

/** A step that keeps a date the template would change. */
export interface StepKept { key: string; task_id: string; reason: 'hand_set' | 'fixed'; due: string | null; rule: string | null }

export interface StepAssignment { key: string; task_id: string; role: string; from: string[]; to: string[] }

export type RunProblemCode =
  | 'unknown_step' | 'step_skipped' | 'step_not_skipped' | 'step_moved_project' | 'step_done' | 'step_open' | 'parent_skipped'
  | 'duplicate_step' | 'finish_in_future' | 'day_off' | 'unknown_key_date' | 'unknown_role' | 'invalid_date' | 'invalid_input' | 'fixed_date' | 'nothing_left' | 'invalid_rule' | 'no_rule';
export interface RunProblem {
  code: RunProblemCode;
  message: string;
  step?: string;
  field?: string;
  /** For a date on a day off: the working day to use instead. */
  suggestion?: string;
}

export interface RunWarning {
  code: 'date_in_past' | 'breaks_limit' | 'finished_goes_too';
  message: string;
  step: string;
  /** Null when it is not about a date. */
  date: string | null;
}

export interface RunFinish {
  /** Its last step's date. Null: no step has one. */
  date: string | null;
  step: string | null;
  /** Some step waits for a date, so the finish can still move. */
  open: boolean;
}

export interface RunPlan {
  problems: RunProblem[];
  moves: StepMove[];
  /** Earlier dates this change leaves for the run's owner. */
  waiting: StepMove[];
  kept: StepKept[];
  finished: { key: string; task_id: string; from: string | null; to: string }[];
  skipped: string[];
  restored: string[];
  /** Subtasks that go to Trash, or come back, because their parent does. */
  skipped_with: string[];
  restored_with: string[];
  /** Asked to be skipped along with another step, but finished or dated by hand, so it stays. */
  not_skipped: string[];
  assignments: StepAssignment[];
  /** Steps of a changed role that someone gave to another person by hand. They stay with that person. */
  kept_assignments: { key: string; task_id: string; role: string; to: string[] }[];
  finish: { original: string | null; from: RunFinish; to: RunFinish };
  /** What is out of date once this is applied, the waiting steps included. */
  due: StepMove[];
  key_dates: Record<string, string>;
  inputs: Record<string, number | null>;
  role_members: Record<string, string | null>;
  section: ReturnType<typeof sectionMove> | null;
  /** The run's steps with their new rules. Null: no rule changed. */
  items: TemplateTask[] | null;
  warnings: RunWarning[];
  date_warnings: TemplateDateWarning[];
}

type Loose = TemplateTask & { key: string };

/** Each step of the run's template, subtasks after their parent. */
function flatten(items: readonly TemplateTask[]): { task: Loose; parent: string | null }[] {
  return items.flatMap((task) => [
    { task: task as Loose, parent: null },
    ...(task.subtasks ?? []).map((subtask) => ({ task: subtask as unknown as Loose, parent: task.key as string })),
  ]);
}

/** Whether a person gave it its date: it is not the one the template gave it last. */
export const isHandSet = (step: Pick<RunStep, 'due' | 'planned_due' | 'done'>): boolean => !step.done && step.due !== step.planned_due;

/** The date that holds whatever the rule says, or null. */
function heldDate(step: RunStep): string | null {
  if (step.done) return step.finished_on ?? step.due;
  return step.fixed || isHandSet(step) ? step.due : null;
}

export interface RunStepDates extends StepDates {
  /** The date its rule gives it, whatever it holds. */
  rule: string | null;
  dated: StepDate;
}

/** What every step's dates should be now, from what the run knows. */
export function runDates(state: Omit<RunState, 'section' | 'original_finish' | 'role_members'>, overrides: {
  held?: ReadonlyMap<string, string | null>; skipped?: ReadonlySet<string>;
} = {}): Map<string, RunStepDates> {
  const flat = flatten(state.items);
  const byKey = new Map(state.steps.map((step) => [step.key, step]));
  const anchor = keyDatesOf(state.key_date_list as TemplateKeyDate[])[0].key;
  const held = new Map<string, string>();
  const skipped = new Set(overrides.skipped ?? flat.filter(({ task }) => byKey.get(task.key)?.place !== 'here').map(({ task }) => task.key));
  for (const step of state.steps) {
    const date = overrides.held?.has(step.key) ? overrides.held.get(step.key)! : heldDate(step);
    if (date && !skipped.has(step.key)) held.set(step.key, date);
  }
  const dates = planDates({
    steps: flat.map(({ task }): DatedStep => ({ key: task.key, date_rule: task.date_rule, anchor: task.anchor ?? anchor, due_in_days: task.due_in_days })),
    keyDates: state.key_dates, inputs: state.inputs, values: state.input_values, calendar: state.calendar, dayOff: state.day_off, held, skipped,
  });
  return new Map(flat.map(({ task }) => {
    const dated = dates.get(task.key)!;
    return [task.key, {
      due: dated.date,
      start: stepStart(task, dated.date, state.key_dates[task.anchor ?? anchor], { calendar: state.calendar, dayOff: state.day_off }) ?? null,
      rule: dated.rule_date, dated,
      ...(task.date_rule?.work_days ? { work_days: task.date_rule.work_days } : {}),
    }];
  }));
}

/** The last of the dates the rules give, whatever the tasks say. */
function lastOf(dates: ReadonlyMap<string, RunStepDates>, taskDates?: ReadonlyMap<string, string | null>): RunFinish {
  let date: string | null = null;
  let step: string | null = null;
  let open = false;
  for (const [key, at] of dates) {
    if (at.dated.skipped) continue;
    if (at.dated.waiting_on.length) open = true;
    const due = laterOf(at.due, taskDates?.get(key) ?? null);
    if (due && (!date || due >= date)) { date = due; step = key; }
  }
  return { date, step, open };
}

/**
 * The day the run finishes. A step that should come later than its task says
 * counts at once. One that could come earlier counts by its task until someone
 * accepts the earlier date: days gained are gained once the work is moved.
 */
export function finishOf(state: Parameters<typeof runDates>[0], dates: ReadonlyMap<string, RunStepDates> = runDates(state)): RunFinish {
  return lastOf(dates, new Map(state.steps.map((step) => [step.key, step.done ? null : step.due])));
}

/** Working days from one date to another; negative when it is earlier. */
export function workingDaysBetween(from: string, to: string, calendar: WorkingDays): number {
  const work = workCalendar(calendar);
  return from <= to ? work.count(addDays(from, 1), addDays(to, 1)) : -work.count(addDays(to, 1), addDays(from, 1));
}

/** The working day a date on a day off should be, by the run's setting. Null: it is fine as it is. */
export function workingDayFor(date: string, state: Pick<RunState, 'calendar' | 'day_off'>): string | null {
  const work = workCalendar(state.calendar);
  if (state.day_off === 'keep' || work.isWorkday(date)) return null;
  return state.day_off === 'next' ? work.after(date, 1) : work.before(date, 1);
}

/** What is out of date: open steps on their planned date whose rule now gives another one. */
export function datesToUpdate(state: RunState, dates: ReadonlyMap<string, RunStepDates> = runDates(state)): StepMove[] {
  return state.steps.flatMap((step) => {
    if (step.place !== 'here' || step.done || step.fixed || isHandSet(step)) return [];
    const move = ruleMove(step, dates.get(step.key), state.calendar);
    return move ? [move] : [];
  });
}

/** The move that puts a step on its rule's dates, or null when it is there. */
function ruleMove(step: RunStep, next: RunStepDates | undefined, calendar: WorkingDays): StepMove | null {
  if (!next) return null;
  const at = reflowStep({ due: step.due, start: step.start }, { due: step.planned_due, start: step.planned_start }, next, calendar);
  // A start a person moved stays when only the start would change.
  const startMoved = at.start_to !== step.start && (step.start === step.planned_start || at.to !== step.due);
  if (at.to === step.due && !startMoved) return null;
  return {
    key: step.key, task_id: step.task_id, from: step.due, to: at.to, start_from: step.start, start_to: at.start_to,
    by: 'rule', planned_due: next.due, planned_start: next.start,
  };
}

/** A step already on its rule's dates that a person had set by hand: only what the template plans for it changes. */
const follows = (step: RunStep, now: RunStepDates): StepMove | null => (step.planned_due === now.due && step.planned_start === now.start ? null : {
  key: step.key, task_id: step.task_id, from: step.due, to: step.due, start_from: step.start, start_to: step.start, by: 'rule', planned_due: now.due, planned_start: now.start,
});

/** Whether anything but a person gives it a date. */
const isDated = (task: TemplateTask) => !!task.date_rule || typeof task.due_in_days === 'number' || typeof task.start_in_days === 'number';

/** The run's steps with what some of them count from changed. */
function withRules(items: readonly TemplateTask[], rules: ReadonlyMap<string, DateRule | null>): TemplateTask[] {
  const ruled = <T extends object>(task: T, key: string | undefined): T => {
    if (!key || !rules.has(key)) return task;
    const kept = Object.fromEntries(Object.entries(task).filter(([name]) => !['date_rule', 'anchor', 'due_in_days', 'start_in_days'].includes(name))) as T;
    const rule = rules.get(key);
    return rule ? { ...kept, date_rule: rule } : kept;
  };
  return items.map((task) => ({ ...ruled(task, task.key), ...(task.subtasks ? { subtasks: task.subtasks.map((subtask) => ruled(subtask, subtask.key)) } : {}) }));
}

/** Where the section's end goes: the main key date, or for a template dated step by step from one key date, its last step. */
const targetsFinish = (state: Pick<RunState, 'items' | 'key_date_list'>) =>
  hasDateRules(state.items) && state.key_date_list.length <= 1 && !state.key_date_list.some((keyDate) => keyDate.main);

export function runTarget(state: Pick<RunState, 'items' | 'key_date_list'>, keyDates: Readonly<Record<string, string>>, finish: string | null): string | null {
  const main = keyDates[mainKeyDate(state.key_date_list as TemplateKeyDate[]).key] ?? null;
  if (!targetsFinish(state) || !finish) return main;
  // Work that only leads up to its key date ends on it.
  return main && main > finish ? main : finish;
}

/** How a step starts when it is not simply to do. */
export interface StepStart { finished_on?: string; due_date?: string; skipped?: boolean }

/**
 * The tasks started work begins with: planRun, with the steps that start
 * finished, on a date of their own or left out. finish: its last day as it
 * really stands. target: where its section ends.
 */
export function planStart(items: readonly TemplateTask[], keyDateList: readonly TemplateKeyDate[], input: Omit<Parameters<typeof planRun>[1], 'keyDates' | 'held' | 'skipped' | 'defaultAnchor'> & {
  keyDates: Readonly<Record<string, string>>;
  starts?: ReadonlyMap<string, StepStart>;
  /** Who a role nobody fills goes to. */
  owner?: string | null;
}): { plan: PlannedTask[]; finish: string | null; target: string | null } {
  const { starts = new Map<string, StepStart>(), owner, ...rest } = input;
  const plan = planRun(items, {
    ...rest, defaultAnchor: keyDateList[0].key,
    held: new Map([...starts].flatMap(([key, start]): [string, string][] => { const date = start.finished_on ?? start.due_date; return date && isCalendarDate(date) ? [[key, date]] : []; })),
    skipped: new Set([...starts].filter(([, start]) => start.skipped).map(([key]) => key)),
  });
  let [finish, planned]: (string | null)[] = [null, null];
  for (const task of plan.flatMap((entry) => [entry, ...entry.subtasks])) {
    const begins = starts.get(task.key as string);
    if (begins?.skipped) continue;
    finish = laterOf(finish, begins?.finished_on ?? task.due_date);
    // Done on another day, it was still due when the template says.
    if (begins?.finished_on) task.due_date = task.dated?.rule_date ?? null;
    planned = laterOf(planned, task.due_date);
    if (owner && task.role && !task.assignee_id) task.assignee_id = owner;
  }
  return { plan, finish, target: runTarget({ items, key_date_list: keyDateList as TemplateKeyDate[] }, input.keyDates, planned) };
}

/**
 * The finish as it stood before these steps were finished or re-dated on
 * their tasks. What follows them still holds the dates from then, and they
 * were due when they were.
 */
function finishBefore(state: RunState, change: RunChange): RunFinish {
  const edited = new Set((change.steps ?? []).map((entry) => entry.step));
  const steps = state.steps.map((step) => (edited.has(step.key) ? { ...step, done: false, finished_on: null, due: step.done ? step.due : step.planned_due } : step));
  const before = { ...state, steps };
  return finishOf(before, runDates(before, { held: new Map(steps.map((step) => [step.key, step.done ? heldDate(step) : step.due])) }));
}

/** The last date the steps hold, as they are planned (a late finish changes the forecast, not the plan). */
function plannedEnd(steps: readonly RunStep[], moves: ReadonlyMap<string, StepMove>, left: (step: RunStep) => boolean): string | null {
  let end: string | null = null;
  for (const step of steps) {
    if (left(step)) continue;
    const due = moves.has(step.key) ? moves.get(step.key)!.to : step.due;
    if (due && (!end || due > end)) end = due;
  }
  return end;
}

/** A rule as it counts: what is left out, empty or 0 says the same. */
const ruleText = (rule: unknown): string => JSON.stringify(rule ?? null, (_, value) => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([, part]) => part !== undefined && part !== null && part !== 0 && !(Array.isArray(part) && !part.length)).sort(([a], [b]) => (a < b ? -1 : 1)))
  : value));

/** Steps whose date comes from any of these, by its rule or by a limit, up to the ones that hold a date of their own. */
function reachedFrom(items: readonly TemplateTask[], keys: Iterable<string>, holds: ReadonlySet<string>): Set<string> {
  const from = new Set(keys);
  const out = new Set<string>();
  const ruled = flatten(items).filter(({ task }) => task.date_rule);
  for (let grew = from.size > 0; grew;) {
    grew = false;
    for (const { task } of ruled) {
      if (out.has(task.key) || from.has(task.key) || holds.has(task.key)) continue;
      const sources = [task.date_rule!.from, ...(task.date_rule!.not_before ?? []).map((limit) => limit.from)];
      if (sources.some((source) => from.has(source) || out.has(source))) { out.add(task.key); grew = true; }
    }
  }
  return out;
}

const laterOf = (a: string | null, b: string | null) => (a && b ? (a > b ? a : b) : a ?? b);

const isEarlier = (move: StepMove) => (move.to && move.from ? move.to < move.from : !!move.start_to && !!move.start_from && !move.to && !move.from && move.start_to < move.start_from);

/** What a change to a live run does. Nothing is written here. */
export function changeRun(state: RunState, change: RunChange, options: ChangeOptions = {}): RunPlan {
  const problems: RunProblem[] = [];
  const flat = flatten(state.items);
  const known = new Map(flat.map((entry) => [entry.task.key, entry]));
  const byKey = new Map(state.steps.map((step) => [step.key, step]));
  const stepOf = (key: string): RunStep | null => {
    const step = known.has(key) ? byKey.get(key) : undefined;
    if (!step) problems.push({ code: 'unknown_step', step: key, message: `"${key}" is not a step of this run.` });
    return step ?? null;
  };

  // ── What the change says ──────────────────────────────────────────────
  const keyDateKeys = new Set(state.key_date_list.map((keyDate) => keyDate.key));
  for (const key of Object.keys(change.key_dates ?? {})) {
    if (!keyDateKeys.has(key)) problems.push({ code: 'unknown_key_date', field: `key_dates.${key}`, message: `"${key}" is not one of this run's key dates.` });
    else if (!isCalendarDate(change.key_dates![key])) problems.push({ code: 'invalid_date', field: `key_dates.${key}`, message: `${change.key_dates![key]} is not a real date.` });
  }
  const keyDates = { ...state.key_dates, ...Object.fromEntries(Object.entries(change.key_dates ?? {}).filter(([key, date]) => keyDateKeys.has(key) && isCalendarDate(date))) };
  // Null puts a lead time back to blank only where the template allows it.
  const lead = runInputs(state.inputs, { ...state.input_values, ...(change.inputs ?? {}) });
  if (change.inputs) problems.push(...lead.errors.map((issue) => ({ code: 'invalid_input' as const, field: issue.path, message: issue.message })));
  const inputs = change.inputs ? lead.values : { ...state.input_values };

  const set = new Map<string, string | null>();
  const finishedOn = new Map<string, string>();
  const skip = new Set<string>();
  const withFollowers = new Set<string>();
  const restore = new Set<string>();
  const named = new Set<string>();
  for (const entry of change.steps ?? []) {
    const step = stepOf(entry.step);
    if (!step) continue;
    const name = `"${step.title}"`;
    if (named.has(step.key)) {
      problems.push({ code: 'duplicate_step', step: step.key, message: `${name} is in this change twice. Say everything about it once.` });
      continue;
    }
    named.add(step.key);
    if (entry.skipped && (entry.due_date !== undefined || entry.finished_on !== undefined)) {
      problems.push({ code: 'step_skipped', step: step.key, message: `${name} cannot be skipped and given a date in one change.` });
      continue;
    }
    if (step.place === 'elsewhere') {
      problems.push({ code: 'step_moved_project', step: step.key, message: `${name} was moved to another project. Change it there.` });
      continue;
    }
    if (entry.skipped === false) {
      if (step.place === 'here') problems.push({ code: 'step_not_skipped', step: step.key, message: `${name} is not skipped.` });
      else restore.add(step.key);
    } else if (step.place === 'trash') {
      problems.push({ code: 'step_skipped', step: step.key, message: `${name} was skipped. Put it back first.` });
      continue;
    } else if (entry.skipped) {
      if (step.done) problems.push({ code: 'step_done', step: step.key, message: `${name} is finished, so it cannot be skipped.` });
      else {
        skip.add(step.key);
        if (entry.with_followers) withFollowers.add(step.key);
      }
    }
    if (entry.due_date !== undefined) {
      if (step.done) {
        problems.push({ code: 'step_done', step: step.key, field: 'due_date', message: `${name} is finished. Change when it was finished, or reopen it.` });
      } else {
        const real = !entry.due_date || isCalendarDate(entry.due_date);
        if (!real) {
          problems.push({ code: 'invalid_date', step: step.key, field: 'due_date', message: `${entry.due_date} is not a real date.` });
          continue;
        }
        const better = entry.due_date ? workingDayFor(entry.due_date, state) : null;
        if (better) problems.push({ code: 'day_off', step: step.key, field: 'due_date', suggestion: better, message: `${entry.due_date} is a day off. The nearest working day by this run's setting is ${better}.` });
        set.set(step.key, entry.due_date);
      }
    }
    if (entry.finished_on !== undefined) {
      if (!step.done) problems.push({ code: 'step_open', step: step.key, field: 'finished_on', message: `${name} is not finished yet.` });
      else if (!isCalendarDate(entry.finished_on)) problems.push({ code: 'invalid_date', step: step.key, field: 'finished_on', message: `${entry.finished_on} is not a real date.` });
      else if (options.today && entry.finished_on > options.today) problems.push({ code: 'finish_in_future', step: step.key, field: 'finished_on', message: `${name} cannot have been finished on ${entry.finished_on}: that day is still to come.` });
      else finishedOn.set(step.key, entry.finished_on);
    }
  }
  const follow = new Set<string>();
  for (const key of change.follow_again ?? []) {
    const step = stepOf(key);
    if (!step || step.place !== 'here' || step.done) continue;
    if (step.fixed) problems.push({ code: 'fixed_date', step: key, message: `"${step.title}" has a fixed date. Turn that off on the task first.` });
    else follow.add(key);
  }
  const rules = new Map<string, DateRule | null>();
  const ruled = new Set<string>();
  for (const { step: key, date_rule } of change.rules ?? []) {
    const step = stepOf(key);
    if (!step) continue;
    if (ruled.has(key)) {
      problems.push({ code: 'duplicate_step', step: key, message: `"${step.title}" is in this change twice. Say everything about it once.` });
      continue;
    }
    ruled.add(key);
    if (step.place !== 'here') problems.push({ code: 'step_skipped', step: key, message: `"${step.title}" was skipped. Put it back first.` });
    else if (step.done) problems.push({ code: 'step_done', step: key, message: `"${step.title}" is finished, so nothing dates it any more.` });
    else if (step.fixed && date_rule) problems.push({ code: 'fixed_date', step: key, message: `"${step.title}" has a fixed date. Turn that off on the task first.` });
    else if (ruleText(date_rule) !== ruleText(known.get(key)!.task.date_rule) || (!date_rule && isDated(known.get(key)!.task))) {
      rules.set(key, date_rule);
      if (date_rule) follow.add(key);
    }
  }
  const items = rules.size ? withRules(state.items, rules) : null;
  if (items) {
    for (const issue of templateIssues({ name: 'Run', items, key_dates: state.key_date_list, inputs: state.inputs })) {
      if (issue.path.includes('date_rule')) problems.push({ code: 'invalid_rule', field: 'date_rule', message: issue.message });
    }
  }

  const dating = new Map(flatten(items ?? state.items).map(({ task }) => [task.key, isDated(task)]));
  for (const key of follow) {
    if (!dating.get(key)) problems.push({ code: 'no_rule', step: key, message: `"${byKey.get(key)!.title}" has no rule to follow, so it keeps its own date.` });
  }

  // Skipping: the steps asked for, what counts from them when asked, and subtasks with their parent.
  const steps: DatedStep[] = flat.map(({ task }) => ({ key: task.key, date_rule: task.date_rule }));
  const stays = new Set(state.steps.filter((step) => step.place === 'here' && (step.done || heldDate(step) !== null)).map((step) => step.key));
  const notSkipped = new Set<string>();
  if (withFollowers.size) {
    const reachable = followersOf(steps, withFollowers, stays);
    const reached = new Set([...withFollowers, ...reachable]);
    for (const { task } of flat) {
      if (stays.has(task.key) && task.date_rule && reached.has(task.date_rule.from) && !skip.has(task.key)) notSkipped.add(task.key);
    }
    for (const key of reachable) if (byKey.get(key)?.place === 'here') skip.add(key);
  }
  const childOf = (step: RunStep, parents: ReadonlySet<string>) => {
    const parent = step.parent_task_id && state.steps.find((other) => other.task_id === step.parent_task_id);
    return !!parent && parents.has(parent.key);
  };
  const gone = (step: RunStep) => (step.place !== 'here' && !restore.has(step.key) && !(step.place === 'trash' && !step.own_trash && childOf(step, restore)))
    || skip.has(step.key) || childOf(step, skip);
  const skippedWith = state.steps.filter((step) => step.place === 'here' && !skip.has(step.key) && childOf(step, skip));
  for (const key of restore) {
    const step = byKey.get(key)!;
    const parent = step.parent_task_id && state.steps.find((other) => other.task_id === step.parent_task_id);
    if (parent && gone(parent)) problems.push({ code: 'parent_skipped', step: key, message: `"${step.title}" belongs to "${parent.title}", which is skipped. Put that back first.` });
  }
  const left = new Set(flat.filter(({ task }) => { const step = byKey.get(task.key); return !step || gone(step); }).map(({ task }) => task.key));
  if (skip.size && !state.steps.some((step) => !gone(step))) problems.push({ code: 'nothing_left', message: 'That would skip every step. Move the section to Trash instead.' });

  // ── Dates before and after ────────────────────────────────────────────
  // Before: a finish that was only just noted has not moved anything yet. One being corrected has: what follows went by it.
  // The same for a date someone gave a step on the board or the calendar: said again here, it moves what follows.
  const before = runDates(state, { held: new Map([
    ...[...finishedOn].filter(([key, date]) => byKey.get(key)!.finished_on === date).map(([key]): [string, string | null] => [key, byKey.get(key)!.due]),
    ...[...set].filter(([key, date]) => byKey.get(key)!.due === date && isHandSet(byKey.get(key)!)).map(([key]): [string, string | null] => [key, byKey.get(key)!.planned_due]),
  ]) });
  const heldNow = new Map<string, string | null>([
    ...[...follow].map((key): [string, null] => [key, null]),
    ...[...rules].filter(([, rule]) => !rule).map(([key]): [string, string | null] => [key, byKey.get(key)!.due]),
    ...set,
    ...finishedOn,
  ]);
  // A rule that does not hold up is a problem of its own: no dates are worked out from it.
  const sound = items && !problems.some((problem) => problem.code === 'invalid_rule');
  const next: RunState = { ...state, items: sound ? items : state.items, key_dates: keyDates, input_values: inputs };
  const after = runDates(next, { held: heldNow, skipped: left });

  // What a step named here dates is put right even when the run was told after the fact: a finish corrected, or taken back
  // and noted again, on the task itself says nothing about where its followers were left.
  const reached = reachedFrom(next.items, [...set.keys(), ...finishedOn.keys()], stays);
  // The plan without the days gained by finishing early.
  const plan = options.direction === 'later' ? runDates(next, {
    skipped: left,
    held: new Map(state.steps.flatMap((step): [string, string | null][] => {
      if (heldNow.has(step.key) && !set.has(step.key) && !finishedOn.has(step.key)) return [[step.key, heldNow.get(step.key)!]];
      const date = finishedOn.get(step.key) ?? (set.has(step.key) ? set.get(step.key)! : heldDate(step));
      return date ? [[step.key, laterOf(date, step.done ? step.due : step.fixed ? null : step.planned_due)]] : [];
    })),
  }) : null;
  const waits = (move: StepMove) => {
    if (!plan || !isEarlier(move)) return false;
    if (!reached.has(move.key)) return true;
    const planned = plan.get(move.key)!;
    return !(move.to ? planned.due && move.to >= planned.due : move.start_to && planned.start && move.start_to >= planned.start);
  };

  const moves: StepMove[] = [];
  const waiting: StepMove[] = [];
  const kept: StepKept[] = [];
  const warnings: RunWarning[] = [];
  for (const step of state.steps) {
    if (gone(step) || step.done || !known.has(step.key)) continue;
    const was = before.get(step.key)!;
    const now = after.get(step.key)!;
    if (set.has(step.key)) {
      const to = set.get(step.key)!;
      const at = reflowStep({ due: step.due, start: step.start }, { due: step.due, start: step.start }, { ...now, due: to }, state.calendar);
      const move: StepMove = {
        key: step.key, task_id: step.task_id, from: step.due, to, start_from: step.start, start_to: to ? at.start_to : step.start,
        by: 'set', planned_due: now.rule, planned_start: step.planned_start,
      };
      if (move.to !== move.from || move.start_to !== move.start_from || now.rule !== step.planned_due) moves.push(move);
      if (now.dated.breaks_limit) {
        warnings.push({ code: 'breaks_limit', step: step.key, date: now.dated.breaks_limit, message: `"${step.title}" would be before the earliest date the template allows, ${now.dated.breaks_limit}.` });
      }
      continue;
    }
    if (rules.get(step.key) === null) {
      // Nothing dates it from here on, so the date it has is its own.
      if (step.planned_due !== null || step.planned_start !== null) {
        moves.push({ key: step.key, task_id: step.task_id, from: step.due, to: step.due, start_from: step.start, start_to: step.start, by: 'set', planned_due: null, planned_start: null });
      }
      continue;
    }
    if (!follow.has(step.key) && (step.fixed || isHandSet(step))) {
      const ruleMoved = was.rule !== now.rule;
      if ((ruleMoved || change.update_dates) && now.rule !== step.due) kept.push({ key: step.key, task_id: step.task_id, reason: step.fixed ? 'fixed' : 'hand_set', due: step.due, rule: now.rule });
      continue;
    }
    const changed = was.due !== now.due || was.start !== now.start;
    if (!changed && !reached.has(step.key) && !change.update_dates && !follow.has(step.key)) continue;
    const move = follow.has(step.key)
      ? ruleMove({ ...step, planned_due: step.due, planned_start: step.start }, now, state.calendar) ?? follows(step, now)
      : ruleMove(step, now, state.calendar);
    if (!move) continue;
    if (waits(move)) waiting.push(move);
    else moves.push(move);
  }
  // A step someone put on the date its rule gives it anyway follows the template again.
  const applied = new Map(moves.map((move) => [move.key, move]));
  const done: RunPlan['finished'] = [...finishedOn].flatMap(([key, to]) => {
    const step = byKey.get(key)!;
    return step.finished_on === to ? [] : [{ key, task_id: step.task_id, from: step.finished_on, to }];
  });

  for (const step of skippedWith) {
    if (step.done) warnings.push({ code: 'finished_goes_too', step: step.key, date: null, message: `"${step.title}" is finished and goes to Trash with the step it belongs to.` });
  }
  if (options.today) {
    for (const move of moves) {
      if (move.to && move.to < options.today && move.to !== move.from) {
        warnings.push({ code: 'date_in_past', step: move.key, date: move.to, message: `"${byKey.get(move.key)!.title}" would be due ${move.to}, before today.` });
      }
    }
  }

  // ── Who does what ─────────────────────────────────────────────────────
  const roles = new Map(flat.map(({ task }) => [task.key, task.role ?? null]));
  const usedRoles = new Set([...roles.values(), ...Object.keys(state.role_members)].filter(Boolean));
  const assignments: StepAssignment[] = [];
  const keptAssignments: RunPlan['kept_assignments'] = [];
  for (const [role, member] of Object.entries(change.roles ?? {})) {
    if (!usedRoles.has(role)) {
      problems.push({ code: 'unknown_role', field: `roles.${role}`, message: `"${role}" is not one of this run's roles.` });
      continue;
    }
    const was = state.role_members[role] ?? null;
    const target = member ?? options.owner ?? null;
    for (const step of state.steps) {
      if (roles.get(step.key) !== role || step.done || gone(step)) continue;
      const held = was ?? options.owner ?? null;
      const theirs = !step.assignee_ids.length || (held !== null && step.assignee_ids.includes(held));
      if (!theirs) {
        if (!target || !step.assignee_ids.includes(target)) keptAssignments.push({ key: step.key, task_id: step.task_id, role, to: step.assignee_ids });
        continue;
      }
      const to = [...new Set([...step.assignee_ids.filter((id) => id !== held), ...(target ? [target] : [])])];
      if (to.length !== step.assignee_ids.length || to.some((id) => !step.assignee_ids.includes(id))) {
        assignments.push({ key: step.key, task_id: step.task_id, role, from: step.assignee_ids, to });
      }
    }
  }

  // ── What it adds up to ────────────────────────────────────────────────
  const settled: RunState = {
    ...next,
    steps: state.steps.map((step) => {
      const move = applied.get(step.key);
      return {
        ...step,
        place: gone(step) ? (step.place === 'elsewhere' ? 'elsewhere' : 'trash') : 'here',
        own_trash: skip.has(step.key) || (!!step.own_trash && gone(step)),
        ...(move ? { due: move.to, start: move.start_to, planned_due: move.planned_due, planned_start: move.planned_start } : {}),
        ...(finishedOn.has(step.key) ? { finished_on: finishedOn.get(step.key)! } : {}),
      };
    }),
  };
  const settledDates = runDates(settled);
  const endBefore = runTarget(state, state.key_dates, plannedEnd(state.steps, new Map(), (step) => step.place !== 'here'));
  const endAfter = runTarget(next, keyDates, plannedEnd(state.steps, applied, gone));
  // The same rule for the section's end either way: one date, before and after.
  const END = '\u0000end';
  const withEnd = (dates: Readonly<Record<string, string>>, end: string | null) => ({ ...dates, ...(end ? { [END]: end } : {}) });
  const section = state.section ? sectionTarget(state.section, state.key_dates, keyDates, withEnd, endBefore, endAfter, END) : null;
  const active = new Map(state.steps.filter((step) => !gone(step) && !step.done).map((step) => [step.key, { title: step.title, due_date: step.due }]));
  return {
    problems,
    moves, waiting, kept,
    finished: done,
    skipped: [...skip],
    restored: [...restore],
    skipped_with: skippedWith.map((step) => step.key),
    restored_with: state.steps.filter((step) => step.place === 'trash' && !restore.has(step.key) && !gone(step)).map((step) => step.key),
    not_skipped: [...notSkipped],
    assignments,
    kept_assignments: keptAssignments,
    finish: { original: state.original_finish, from: options.settled ? finishBefore(state, change) : finishOf(state), to: finishOf(settled, settledDates) },
    due: datesToUpdate(settled, settledDates),
    key_dates: keyDates,
    inputs,
    role_members: { ...state.role_members, ...(change.roles ?? {}) },
    section,
    items: sound ? items : null,
    warnings,
    date_warnings: reflowDateWarnings(
      flat.filter(({ parent }) => !parent).map(({ task }) => ({ key: task.key, depends_on: task.depends_on ?? [] })),
      active, moves.map((move) => ({ item_key: move.key, to: move.to })), state.key_date_list, state.key_dates, keyDates,
    ),
  };
}

/** sectionMove, with the section's end counted as endBefore and endAfter instead of a key date. Its start stays the earliest key date. */
function sectionTarget(
  section: { start_date: string | null; target_date: string | null }, from: Readonly<Record<string, string>>, to: Readonly<Record<string, string>>,
  withEnd: (dates: Readonly<Record<string, string>>, end: string | null) => Record<string, string>, endBefore: string | null, endAfter: string | null, key: string,
) {
  return sectionMove(section, withEnd(from, endBefore), withEnd(to, endAfter), key);
}

/** The run once a plan is applied: what the server ends up with, and what the demo shows. */
export function applyPlan(state: RunState, plan: RunPlan): RunState {
  const moves = new Map(plan.moves.map((move) => [move.key, move]));
  const finished = new Map(plan.finished.map((step) => [step.key, step.to]));
  const who = new Map(plan.assignments.map((step) => [step.key, step.to]));
  const trashed = new Set([...plan.skipped, ...plan.skipped_with]);
  const back = new Set([...plan.restored, ...plan.restored_with]);
  return {
    ...state, items: plan.items ?? state.items, key_dates: plan.key_dates, input_values: plan.inputs, role_members: plan.role_members,
    section: state.section && plan.section ? {
      start_date: plan.section.start_follows ? plan.section.start_to : state.section.start_date,
      target_date: plan.section.follows ? plan.section.to : state.section.target_date,
    } : state.section,
    steps: state.steps.map((step) => {
      const move = moves.get(step.key);
      return {
        ...step, place: trashed.has(step.key) ? 'trash' : back.has(step.key) ? 'here' : step.place,
        own_trash: plan.skipped.includes(step.key) || (!!step.own_trash && !back.has(step.key)),
        finished_on: finished.get(step.key) ?? step.finished_on, assignee_ids: who.get(step.key) ?? step.assignee_ids,
        ...(move ? { due: move.to, start: move.start_to, planned_due: move.planned_due, planned_start: move.planned_start } : {}),
      };
    }),
  };
}

/**
 * What a change makes later: the step someone dated or finished, by how far
 * its own date went, or the whole plan by its finish. Everything else that
 * moves is knock-on. Null: nothing gets later.
 */
export function lateBy(state: RunState, change: RunChange, plan: RunPlan, settled = false): LateBy | null {
  const at = new Map(state.steps.map((step) => [step.key, step]));
  const own = (change.steps ?? []).flatMap((entry): LateBy[] => {
    const step = at.get(entry.step);
    const to = entry.finished_on ?? entry.due_date;
    if (!step || !to || entry.skipped) return [];
    // An edit already made says what it is now, not what it was: the plan's date then. A finish put right counts from what it said before.
    const from = entry.finished_on ? (!settled && step.finished_on !== entry.finished_on && step.finished_on) || step.due : settled ? step.planned_due : step.due;
    return from && to > from ? [{ task_id: step.task_id, from, to, days: workingDaysBetween(from, to, state.calendar) }] : [];
  }).sort((a, b) => b.days - a.days);
  if (own.length) return own[0];
  // The finish already counts dates that wait, so accepting them is late against the last date the steps still have.
  const from = change.update_dates ? plannedEnd(state.steps, new Map(), (step) => step.place !== 'here') : plan.finish.from.date;
  const to = plan.finish.to.date;
  if (from && to && to > from) return { task_id: null, from, to, days: workingDaysBetween(from, to, state.calendar) };
  const later = plan.moves.find((move) => move.from && move.to && move.to > move.from);
  return later ? { task_id: null, from: later.from!, to: later.to!, days: 0 } : null;
}

/**
 * What a plan moves later besides the steps the change is about: somebody
 * else has to wait, so someone has to say why.
 */
export function pushedLater(plan: Pick<RunPlan, 'moves'>, change: RunChange): StepMove[] {
  const edited = new Set([...(change.steps ?? []).map((entry) => entry.step), ...(change.follow_again ?? []), ...(change.rules ?? []).map((entry) => entry.step)]);
  return plan.moves.filter((move) => !edited.has(move.key) && !!move.from && !!move.to && move.to > move.from);
}
export const pushesOthers = (plan: Pick<RunPlan, 'moves'>, change: RunChange): boolean => pushedLater(plan, change).length > 0;

/** Whether every date that waits to be moved later does so only because working days changed since the work was started: nobody is late. */
export function onlyDaysChanged(state: RunState, startedWith: WorkingDays): boolean {
  return !datesToUpdate({ ...state, calendar: startedWith }).some((move) => !!move.from && !!move.to && move.to > move.from);
}

/** Whether a plan does anything at all. */
export const planChanges = (plan: RunPlan, state: RunState): boolean => !!(plan.moves.length || plan.finished.length || plan.skipped.length || plan.restored.length || plan.assignments.length || plan.items
  || plan.section?.follows || plan.section?.start_follows
  || JSON.stringify([plan.key_dates, plan.inputs, plan.role_members]) !== JSON.stringify([{ ...state.key_dates }, { ...state.input_values }, { ...state.role_members }]));

/**
 * The last day the run could start and still finish by a date: every key date
 * moves by the same number of days. Null: no such day within ten years, or
 * its finish does not depend on when it starts.
 */
export function latestStart(state: Parameters<typeof runDates>[0], finishBy: string): string | null {
  const first = keyDatesOf(state.key_date_list as TemplateKeyDate[])[0].key;
  const base = state.key_dates[first];
  if (!base) return null;
  const work = workCalendar(state.calendar);
  const finishAt = (shift: number) => lastOf(runDates({
    ...state, key_dates: Object.fromEntries(Object.entries(state.key_dates).map(([key, date]) => [key, addDays(date, shift)])),
  })).date;
  const now = finishAt(0);
  if (!now) return null;
  // A day later never finishes sooner, so the answer lies between these two.
  let low = -3650;
  let high = 3650;
  const fits = (shift: number) => { const end = finishAt(shift); return !!end && end <= finishBy; };
  if (!fits(low) || finishAt(high) === now) return null;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  // Starting on a day off is no use: the working day before gives the same time or more.
  let start = addDays(base, low);
  if (state.day_off !== 'keep' && !work.isWorkday(start)) start = work.before(start, 1) ?? start;
  return start;
}

/** What a preview of starting a template says beyond its tasks. */
export interface StartOutlook {
  /** Its last day. */
  finish: string | null;
  /** Asked with finish_by: the last day its first key date can be and still finish by then. start null: no such day. passed: it is before today. */
  latest_start: { finish_by: string; key_date: string; start: string | null; passed: boolean } | null;
  past_due: TemplatePastDue[];
  date_warnings: TemplateDateWarning[];
  date_notes: TemplateDateNote[];
}

/** Notes on a start that planStart worked out. Finished steps and ones left out need nothing said about them. */
export function startOutlook(started: { plan: readonly PlannedTask[]; finish: string | null }, context: {
  items: readonly TemplateTask[]; keyDateList: readonly TemplateKeyDate[]; keyDates: Readonly<Record<string, string>>; dates: RunDates; starts?: ReadonlyMap<string, StepStart>; today: string; finishBy?: string;
}): StartOutlook {
  const { items, keyDateList, keyDates, dates, starts, today, finishBy } = context;
  const open = (task: { key?: string }) => { const start = starts?.get(task.key as string); return !start?.finished_on && !start?.skipped; };
  // A subtask still open under a finished step stands on its own.
  const plan = started.plan.flatMap((task): PlannedTask[] => { const subtasks = task.subtasks.filter(open); return open(task) ? [{ ...task, subtasks }] : subtasks.map((subtask) => ({ ...subtask, depends_on: [], subtasks: [] })); });
  const steps = started.plan.flatMap((task) => [task, ...task.subtasks]).map((task): RunStep => {
    const start = starts?.get(task.key as string);
    return {
      key: task.key as string, task_id: task.key as string, title: task.title, place: start?.skipped ? 'trash' : 'here', done: !!start?.finished_on, finished_on: start?.finished_on ?? null,
      due: task.due_date, start: task.start_date ?? null, planned_due: start?.due_date ? task.dated?.rule_date ?? null : task.due_date, planned_start: task.start_date ?? null,
      fixed: false, parent_task_id: null, assignee_ids: [],
    };
  });
  const start = finishBy && isCalendarDate(finishBy) && keyDateList.every((keyDate) => keyDates[keyDate.key]) ? latestStart({
    items, key_date_list: [...keyDateList], key_dates: keyDates, inputs: dates.inputs ?? [], input_values: dates.inputValues ?? {}, day_off: dates.dayOff ?? 'keep', calendar: dates.calendar ?? MONDAY_TO_FRIDAY, steps,
  }, finishBy) : null;
  return {
    finish: started.finish,
    latest_start: finishBy ? { finish_by: finishBy, key_date: keyDateList[0].key, start, passed: !!start && start < today } : null,
    past_due: pastDueOf(plan, today),
    date_warnings: runDateWarnings(plan, keyDateList, keyDates),
    date_notes: runDateNotes(plan, keyDateList, keyDates, dates, today),
  };
}
