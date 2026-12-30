import type { demoProjectSectionTemplateRuns } from './demo-data';
import { assignTemplateKeys, keyDatesOf, type TaskTemplateView, type TemplateRole } from './task-templates';
import { applyPlan, changeRun, finishOf, lateBy, planChanges, pushedLater, workingDaysBetween, type RunState, type RunStep } from './template-run';
import {
  asRunChange, changeResult, describeChange, needsReason, runView, type ChangeTemplateRunInput, type TemplateRunChangeResult, type TemplateRunHistoryEntry, type TemplateRunView,
} from './template-run-view';
import { WorkspaceApiError } from './agent-workspace';
import type { SectionLogDelay } from './section-log';
import type { TaskDelay } from './task-delays';
import { demoChangeDelay, demoDelay, demoDelayReasons, demoRunDelays } from './task-delays-demo';
import { delayReport, saidAbout, type DelayReportAnswer, type DelayReportChange } from './delay-report';
import { runRow, type TemplateRunRow } from './template-run-list';
import type { Task } from './types';
import { MONDAY_TO_FRIDAY, type WorkingDays } from './work-calendar';

/**
 * Work started from a template, in the demo: the server's part
 * (lib/api/template-runs.ts) over the demo's own rows. The dates are worked
 * out by the same code; this only reads and writes them. Everyone may change
 * everything there.
 */

export type DemoRunEntry = (typeof demoProjectSectionTemplateRuns)[number];
/** Tasks as they were before a change; null is one the change put there. */
type Before = Map<string, Task | null>;
export interface DemoRunChange { entry: TemplateRunHistoryEntry; /** The change this one took back. */ undoes?: string; /** Other steps it moved later. */ pushed?: number; before: Before; run: Pick<DemoRunEntry, 'run' | 'dates' | 'role_members' | 'items' | 'tasks' | 'trashed'> }

const day = (value: string | null | undefined) => (value ? value.slice(0, 10) : null);
let changes = 0;
const revisionOf = (entry: DemoRunEntry) => (entry.revision ??= String(++changes).padStart(32, '0'));

export interface DemoRunContext {
  tasks: readonly Task[];
  template: Pick<TaskTemplateView, 'items' | 'key_dates' | 'roles' | 'inputs' | 'day_off' | 'version'>;
  section: { id: string; name: string; status: string; start_date: string | null; target_date: string | null; owner_member_id: string | null } | null;
  projectName: string | null;
  calendar?: WorkingDays | null;
  nameOf: (id: string) => string | null;
  me: string | null;
  today: string;
}

export function demoRunState(entry: DemoRunEntry, context: DemoRunContext): RunState {
  const { template } = context;
  const items = entry.items ?? assignTemplateKeys(template.items);
  const byId = new Map([...(entry.trashed ?? []), ...context.tasks].map((task) => [task.id, task]));
  const here = new Set(context.tasks.map((task) => task.id));
  const steps = entry.tasks.flatMap((link): RunStep[] => {
    const task = byId.get(link.task_id);
    if (!task) return [];
    return [{
      key: link.item_key, task_id: task.id, title: task.title, place: task.project_id !== entry.project_id ? 'elsewhere' : here.has(task.id) ? 'here' : 'trash',
      done: task.status === 'done', delayed: !!task.delayed_since && task.status !== 'done', finished_on: day(task.finished_on), due: day(task.due_date), start: day(task.start_date), planned_due: day(link.planned_due_date), planned_start: day(link.planned_start_date),
      fixed: task.fixed_date === true, parent_task_id: task.parent_task_id ?? null, assignee_ids: task.assignee_ids,
    }];
  });
  return {
    items, key_date_list: keyDatesOf(template.key_dates), key_dates: Object.fromEntries(entry.run.key_dates.map((keyDate) => [keyDate.key, keyDate.date])),
    inputs: [...(entry.dates?.inputs ?? template.inputs ?? [])], input_values: entry.dates?.inputValues ?? {}, day_off: entry.dates?.dayOff ?? template.day_off ?? 'keep',
    calendar: context.calendar ?? MONDAY_TO_FRIDAY, role_members: entry.role_members ?? {}, steps,
    section: entry.initiative_id && context.section ? { start_date: context.section.start_date, target_date: context.section.target_date } : null,
    original_finish: entry.original_finish ?? entry.tasks.map((link) => day(link.planned_due_date)).filter((date): date is string => !!date).sort().at(-1) ?? null,
  };
}

const rolesOf = (context: DemoRunContext): TemplateRole[] => context.template.roles ?? [];

export function demoRunView(entry: DemoRunEntry, context: DemoRunContext): { run: TemplateRunView; state: RunState } {
  const state = demoRunState(entry, context);
  const done = new Set(context.tasks.filter((task) => task.status === 'done').map((task) => task.id));
  const here = new Set(context.tasks.map((task) => task.id));
  const { section } = context;
  const names = new Map(Object.values(state.role_members).flatMap((id): [string, string][] => (id ? [[id, context.nameOf(id) ?? '']] : [])));
  const run = runView(state, {
    id: entry.run.run_id, name: entry.run_name ?? section?.name ?? entry.run.template_name, template: { id: entry.run.template_id, name: entry.run.template_name, version: context.template.version },
    project_id: entry.project_id, project_name: context.projectName,
    section: section ? { id: section.id, name: section.name, status: section.status, in_trash: false, made_by_run: !!entry.initiative_id } : null,
    owner: section?.owner_member_id ? { kind: 'member', id: section.owner_member_id, name: context.nameOf(section.owner_member_id) } : null,
    run_by: null, created_at: entry.run.created_at, revision: revisionOf(entry), roles: rolesOf(context), names, calendar_changed: false, only_days_changed: false,
    waits_on: new Map(context.tasks.map((task) => [task.id, task.blocked_by_ids.filter((id) => here.has(id) && !done.has(id))])),
  }, { sees: null, own: new Set(state.steps.map((step) => step.key)), change: true, dates: true, accept: true, late: true });
  return { run, state };
}

/** What the store does with a change: tasks to replace, take off and put back. */
export interface DemoRunWrite { result: TemplateRunChangeResult; apply: ((tasks: Task[]) => Task[]) | null; section: { start_date?: string | null; target_date?: string | null } | null }

export function demoChangeRun(entry: DemoRunEntry, context: DemoRunContext, input: ChangeTemplateRunInput, kind: 'change' | 'finished' = 'change', why?: ChangeTemplateRunInput['delay']): DemoRunWrite {
  // A date saved already may turn out to hold nobody up: then there is nothing to explain.
  const said = input.delay ?? why;
  let state = demoRunState(entry, context);
  const byId = new Map(context.tasks.map((task) => [task.id, task]));
  const links = [...entry.tasks];
  // A task added by hand joins the run by counting from one of its steps.
  for (const { step: id, date_rule } of input.date_rules ?? []) {
    const task = byId.get(id);
    if (!task || !date_rule || links.some((link) => link.task_id === id)) continue;
    const key = `added_${id.replaceAll('-', '').slice(0, 24)}`;
    const [due, start] = [day(task.due_date), day(task.start_date)];
    links.push({ task_id: id, item_key: key, planned_due_date: due, planned_start_date: start });
    state = {
      ...state, items: [...state.items, { key, title: task.title, description: '', priority: 'medium', tags: [], assignee: null, due_in_days: null, subtasks: [] }],
      steps: [...state.steps, { key, task_id: id, title: task.title, place: 'here', done: task.status === 'done', finished_on: null, due, start, planned_due: due, planned_start: start, fixed: task.fixed_date === true, parent_task_id: task.parent_task_id ?? null, assignee_ids: task.assignee_ids }],
    };
  }
  const keys = new Map(state.steps.map((step) => [step.task_id, step.key]));
  const change = asRunChange(input, (ref) => keys.get(ref) ?? ref);
  const onlyJoins = links.length > entry.tasks.length && !input.steps?.length && !Object.keys(input.key_dates ?? {}).length && !Object.keys(input.inputs ?? {}).length;
  const plan = changeRun(state, change, { today: context.today, owner: context.section?.owner_member_id ?? null, direction: kind === 'finished' ? 'later' : 'all', settled: kind === 'finished' });
  if (plan.problems.length) throw new Error(plan.problems[0].message);
  const names = new Map(Object.values(plan.role_members).flatMap((id): [string, string][] => (id ? [[id, context.nameOf(id) ?? '']] : [])));
  const summary = describeChange(state, change, plan, names, rolesOf(context), kind === 'finished');
  const late = onlyJoins ? null : lateBy(state, change, plan, kind === 'finished');
  const delay = late ? said : undefined;
  if (!late && input.delay) throw new Error('Nothing gets later, so there is no delay to explain.');
  const pushed = pushedLater(plan, change);
  const pushes = needsReason(change, plan, false);
  const needed = !!late && !delay && (pushes || demoDelayReasons().settings.reason_required);
  const result = changeResult({ id: entry.run.run_id, revision: revisionOf(entry), state, reader: { sees: null, late: true } }, plan, summary, input.dry_run === true, late, needed);
  if (needed && !input.dry_run && kind !== 'finished') {
    const keys = new Set(pushed.map((move) => move.key));
    throw new WorkspaceApiError(pushes ? `This moves ${pushed.length} other ${pushed.length === 1 ? 'task' : 'tasks'} later. Say why, and it is saved.` : 'Say why it gets later: this workspace asks for a reason.', 422, 'VALIDATION_ERROR', {
      reason: 'reason_required', late, moves: result.moved.filter((move) => keys.has(move.step)), hidden: 0,
    });
  }
  // Saved already: the others wait until someone says why.
  if (needed && pushes && kind === 'finished') {
    const own = new Set((change.steps ?? []).map((step) => step.step));
    return { result: { ...result, change_id: null, moved: [], waiting: [...result.moved.filter((move) => !own.has(move.step)), ...result.waiting] }, apply: null, section: null };
  }
  // A finish or a date that moves nothing else is the task's own business.
  const alone = kind === 'finished' && !plan.moves.some((move) => !change.steps?.some((step) => step.step === move.key));
  const movesEnd = kind === 'finished' && plan.finish.from.date !== plan.finish.to.date;
  if (input.dry_run || (alone && !movesEnd) || (!planChanges(plan, state) && !movesEnd)) return { result, apply: null, section: null };

  const after = applyPlan(state, plan);
  const was = new Map(state.steps.map((step) => [step.task_id, step]));
  const now = new Map(after.steps.map((step) => [step.task_id, step]));
  const all = new Map([...(entry.trashed ?? []), ...context.tasks].map((task) => [task.id, task]));
  const before: Before = new Map([...now].filter(([id, step]) => JSON.stringify(step) !== JSON.stringify(was.get(id)) && all.has(id)).map(([id, step]) => [id, step.place === 'here' && was.get(id)?.place !== 'here' ? null : all.get(id)!]));
  const saved = { run: entry.run, dates: entry.dates, role_members: entry.role_members, items: entry.items, tasks: entry.tasks, trashed: entry.trashed };
  const id = `demo-change-${++changes}`;
  entry.changes = [{
    before, run: saved, pushed: pushed.length,
    entry: {
      id, kind, summary, note: input.note || null, actor_id: context.me, actor_name: context.me ? context.nameOf(context.me) : null, finish_from: plan.finish.from.date, finish_to: plan.finish.to.date,
      created_at: new Date().toISOString(), undone: null, can_undo: !alone,
      late: late && { ...late, title: state.steps.find((step) => step.task_id === late.task_id)?.title ?? null },
      delay: late && delay ? demoDelay(delay, { ...context, roles: rolesOf(context), roleMembers: plan.role_members }, { ...late, run_id: entry.run.run_id, change_id: id }) : null, explained: !!delay, can_explain: !!late,
    },
  }, ...(entry.changes ?? [])];
  const written = (task: Task): Task => {
    const step = now.get(task.id);
    if (!step) return task;
    return { ...task, due_date: step.due, start_date: step.start, finished_on: step.finished_on, assignee_ids: [...step.assignee_ids], template_run_id: entry.run.run_id };
  };
  Object.assign(entry, {
    run: { ...entry.run, key_dates: entry.run.key_dates.map((keyDate) => ({ ...keyDate, date: plan.key_dates[keyDate.key] ?? keyDate.date })) },
    dates: { ...entry.dates, inputs: state.inputs, inputValues: plan.inputs, dayOff: state.day_off },
    role_members: Object.fromEntries(Object.entries(plan.role_members).filter((pair): pair is [string, string] => !!pair[1])),
    items: [...after.items], tasks: links.map((link) => { const step = now.get(link.task_id); return step ? { ...link, planned_due_date: step.planned_due, planned_start_date: step.planned_start } : link; }),
    trashed: [...all.values()].filter((task) => now.get(task.id)?.place === 'trash').map(written), revision: String(++changes).padStart(32, '0'),
    original_finish: state.original_finish,
  });
  const apply = (tasks: Task[]) => {
    const known = new Set(tasks.map((task) => task.id));
    const back = [...all.values()].filter((task) => !known.has(task.id) && now.get(task.id)?.place === 'here');
    return [...tasks.filter((task) => now.get(task.id)?.place !== 'trash'), ...back].map(written);
  };
  return {
    result: { ...result, change_id: id, revision: entry.revision! }, apply,
    section: plan.section ? { ...(plan.section.follows ? { target_date: plan.section.to } : {}), ...(plan.section.start_follows ? { start_date: plan.section.start_to } : {}) } : null,
  };
}

/** What changed in it, newest first. Only the last change can be taken back here. */
export function demoRunHistory(entry: DemoRunEntry): TemplateRunHistoryEntry[] {
  const last = entry.changes?.find((change) => !change.entry.undone && change.entry.kind !== 'undo');
  return (entry.changes ?? []).map((change) => ({ ...change.entry, delay: demoChangeDelay(change.entry.id) ?? change.entry.delay, explained: !!(demoChangeDelay(change.entry.id) ?? change.entry.delay), can_undo: change.entry.can_undo && change === last }));
}

/** Takes a change back, or says why it cannot be. */
export function demoUndoRun(entry: DemoRunEntry, context: DemoRunContext, changeId: string): (tasks: Task[]) => Task[] {
  const change = entry.changes?.find((made) => made.entry.id === changeId);
  if (!change || change.entry.undone) throw new Error('That change was already undone.');
  if (entry.changes!.find((made) => !made.entry.undone && made.entry.kind !== 'undo') !== change) throw new Error('Something in it changed after this, so it cannot be undone. Change the dates instead.');
  const from = finishOf(demoRunState(entry, context)).date;
  const by = context.me ? context.nameOf(context.me) : null;
  change.entry = { ...change.entry, can_undo: false, can_explain: false, undone: { by: context.me, by_name: by, at: new Date().toISOString() } };
  Object.assign(entry, change.run, { revision: String(++changes).padStart(32, '0') });
  entry.changes = [{
    before: new Map(), run: change.run, undoes: changeId,
    entry: { id: `demo-change-${++changes}`, kind: 'undo', summary: `Undid: ${change.entry.summary}`, note: null, actor_id: context.me, actor_name: by, finish_from: from, finish_to: change.entry.finish_from, created_at: new Date().toISOString(), undone: null, can_undo: false, late: null, delay: null, explained: false, can_explain: false },
  }, ...entry.changes!];
  return (tasks) => {
    const known = new Set(tasks.map((task) => task.id));
    return [...tasks.flatMap((task) => { const old = change.before.get(task.id); return old === null ? [] : [old ? { ...task, due_date: old.due_date, start_date: old.start_date, finished_on: old.finished_on, assignee_ids: old.assignee_ids } : task]; }),
      ...[...change.before.values()].filter((task): task is Task => !!task && !known.has(task.id))];
  };
}

/** The delays in a section's log, as the server lists them (lib/api/section-log.ts). */
export function demoSectionDelays(sectionId: string, runs: readonly DemoRunEntry[], delays: readonly TaskDelay[], titleOf: (taskId: string) => string | null, calendar: WorkingDays = MONDAY_TO_FRIDAY): SectionLogDelay[] {
  const changes = new Map(runs.flatMap((run) => (run.changes ?? []).map((change) => [change.entry.id, change] as const)));
  return delays.flatMap((delay): SectionLogDelay[] => {
    const change = delay.change_id ? changes.get(delay.change_id) : undefined;
    if (change?.entry.undone) return [];
    const [from, to] = [change?.entry.finish_from, change?.entry.finish_to];
    return [{
      id: delay.id, kind: 'delay', automatic: true, initiative_id: sectionId, task_id: delay.task_id, task_title: change?.entry.late?.title ?? (delay.task_id ? titleOf(delay.task_id) : null), run_id: delay.run_id,
      reason: delay.reason, waiting_on: delay.waiting_on, details: delay.details, has_details: delay.has_details, days: delay.days, due_from: delay.due_from, due_to: delay.due_to,
      moved_later: change ? change.pushed ?? 0 : null, finish_days: from && to ? workingDaysBetween(from, to, calendar) : null,
      created_by: delay.by?.id ?? null, created_by_name: delay.by?.name ?? null, created_at: delay.first_said_at ?? delay.created_at,
    }];
  }).sort((a, b) => b.created_at.localeCompare(a.created_at));
}

/** One line of the list of started work. */
export function demoRunRow(entry: DemoRunEntry, context: DemoRunContext): TemplateRunRow {
  const { run, state } = demoRunView(entry, context);
  const here = state.steps.filter((step) => step.place === 'here');
  const open = here.filter((step) => !step.done);
  return runRow({ ...run, run_by: null }, {
    run_by_name: entry.run.run_by_name, via: 'app', today: context.today, finished: !open.length || context.section?.status === 'done', paused: context.section?.status === 'paused',
    open_due: open.map((step) => step.due), delayed: open.some((step) => step.delayed), done: here.length - open.length, total: here.length,
  });
}

/** What delays cost these, as the server's report has it. */
export function demoDelayReport(runs: readonly { entry: DemoRunEntry; context: DemoRunContext }[]): DelayReportAnswer {
  const live = runs.filter(({ context }) => context.section?.status !== 'paused');
  const changesOf = (entry: DemoRunEntry): DelayReportChange[] => (entry.changes ?? []).map((change) => ({
    id: change.entry.id, undoes: change.undoes ?? null, late_task: change.entry.late?.task_id ?? null, finish_from: change.entry.finish_from, finish_to: change.entry.finish_to, created_at: change.entry.created_at,
  }));
  const ids = new Set(live.map(({ entry }) => entry.run.run_id));
  const said = saidAbout(live.flatMap(({ entry }) => changesOf(entry)), demoRunDelays(ids));
  const report = delayReport(live.map(({ entry, context }) => {
    const state = demoRunState(entry, context);
    return { id: entry.run.run_id, name: entry.run_name ?? context.section?.name ?? entry.run.template_name, calendar: state.calendar, original: state.original_finish, finish: finishOf(state).date, changes: changesOf(entry) };
  }), said);
  return { ...report, paused: runs.length - live.length, complete: true };
}
