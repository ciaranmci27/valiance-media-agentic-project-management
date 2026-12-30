/**
 * A template after it was started (src/lib/template-run.ts): thousands of
 * made-up runs are changed the way people change them, and what comes out is
 * compared with planning the same thing from nothing. Then the cases worth
 * reading: branches that join, steps left out, finishes early and late.
 *
 *   npm run test:template-run            (about 10 seconds)
 *   TEMPLATE_RUN_SEED=7 TEMPLATE_RUN_COUNT=20000 npm run test:template-run
 */
import { isDeepStrictEqual } from 'node:util';
import { hasDateRules, keyDatesOf, planRun, templateDocumentSchema, templateIssues, type TemplateDocument, type TemplateSubtask, type TemplateTask } from '../src/lib/task-templates';
import type { DateLimit, DayOff, TemplateInput } from '../src/lib/template-dates';
import { applyPlan, changeRun, datesToUpdate, finishOf, isHandSet, lateBy, latestStart, planChanges, pushesOthers, runDates, workingDayFor, workingDaysBetween, type RunChange, type RunPlan, type RunState, type RunStep } from '../src/lib/template-run';
import { addDays, workCalendar, type WorkingDays } from '../src/lib/work-calendar';

let passed = 0;
const failures: string[] = [];
const seen = new Map<string, number>();
const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) { passed++; return; }
  seen.set(label, (seen.get(label) ?? 0) + 1);
  if (seen.get(label)! <= 2) failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
};

let state = Number(process.env.TEMPLATE_RUN_SEED ?? 20261226) >>> 0;
const random = () => { state = (state + 0x6d2b79f5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
const chance = (p: number) => random() < p;
const pick = <T,>(list: readonly T[]): T => list[int(0, list.length - 1)];

const PEOPLE = ['ann', 'bo', 'cy', 'dee'];
const OFFICE: WorkingDays = { weekdays: [1, 2, 3, 4, 5], holidays: ['2031-07-04'] };

function makeTemplate(): TemplateDocument {
  const dates = Array.from({ length: pick([1, 1, 2, 3]) }, (_, i) => ({ key: `date_${i}`, label: `Date ${i}` }));
  const roles = Array.from({ length: int(0, 2) }, (_, i) => ({ key: `role_${i}`, label: `Role ${i}` }));
  const inputs: TemplateInput[] = Array.from({ length: int(0, 2) }, (_, i) => ({ key: `lead_${i}`, label: `Lead ${i}`, unit: pick(['weeks', 'days'] as const), default: int(0, 6) }));
  const lag = (i: number): DateLimit => {
    const calendar = chance(0.2);
    const usable = calendar ? inputs.filter((x) => x.unit === 'days') : inputs;
    return {
      from: i && chance(0.75) ? `t${int(0, i - 1)}` : pick(dates).key,
      ...(calendar ? { calendar_days: int(-4, 12) } : { ...(chance(0.4) ? { weeks: int(-4, 12) / 4 } : {}), ...(chance(0.7) ? { days: int(-4, 9) } : {}) }),
      ...(usable.length && chance(0.4) ? { input: { key: pick(usable).key, sign: pick([1, 1, -1] as const) } } : {}),
    };
  };
  const dated = (i: number): Partial<TemplateSubtask> => {
    if (chance(0.7)) return { date_rule: { ...lag(i), ...(chance(0.2) ? { not_before: [lag(i)] } : {}), ...(chance(0.4) ? { work_days: int(1, 8) } : {}) } };
    if (chance(0.15)) return {};
    const due = int(-20, 30);
    return { anchor: pick(dates).key, due_in_days: due, ...(chance(0.3) ? { start_in_days: due - int(0, 9) } : {}) };
  };
  const task = (i: number, title: string) => ({ title, description: '', priority: 'medium', tags: [], assignee: null, ...(roles.length && chance(0.5) ? { role: pick(roles).key } : {}), ...dated(i) });
  const items = Array.from({ length: int(1, 9) }, (_, i) => ({
    ...task(i, `Step ${i}`), key: `t${i}`,
    ...(i && chance(0.4) ? { depends_on: [`t${int(0, i - 1)}`] } : {}),
    subtasks: Array.from({ length: chance(0.2) ? int(1, 2) : 0 }, (_unused, j) => ({ ...task(i, `Part ${i}.${j}`), key: `t${i}.${j}` })),
  })) as TemplateTask[];
  if (chance(0.3)) items.sort(() => random() - 0.5);
  return templateDocumentSchema.parse({ name: 'Craft fair', items, key_dates: dates, roles, inputs });
}

/** A run as starting it leaves it: every step on its planned dates. */
function start(doc: Pick<TemplateDocument, 'items' | 'key_dates' | 'inputs'>, given: { key_dates: Record<string, string>; inputs?: Record<string, number | null>; calendar?: WorkingDays; day_off?: DayOff; roles?: Record<string, string> }): RunState {
  const list = keyDatesOf(doc.key_dates);
  const values = Object.fromEntries((doc.inputs ?? []).map((input) => [input.key, given.inputs?.[input.key] ?? input.default ?? null]));
  const calendar = given.calendar ?? OFFICE;
  const dayOff = given.day_off ?? 'next';
  const plan = planRun(doc.items, { keyDates: given.key_dates, defaultAnchor: list[0].key, values: {}, runnerId: null, inputs: doc.inputs, inputValues: values, calendar, dayOff });
  const steps: RunStep[] = plan.flatMap((task) => [{ task, parent: null as string | null }, ...task.subtasks.map((sub) => ({ task: sub, parent: `id-${task.key}` as string | null }))]).map(({ task, parent }) => ({
    key: task.key as string, task_id: `id-${task.key}`, title: task.title, place: 'here', done: false, finished_on: null, due: task.due_date, start: task.start_date ?? null,
    planned_due: task.due_date, planned_start: task.start_date ?? null, fixed: false, parent_task_id: parent, assignee_ids: [],
  }));
  const made: RunState = {
    items: doc.items, key_date_list: list, key_dates: given.key_dates, inputs: doc.inputs ?? [], input_values: values, day_off: dayOff, calendar, role_members: given.roles ?? {}, steps,
    section: null, original_finish: null,
  };
  const roles = new Map(doc.items.flatMap((t) => [t, ...(t.subtasks ?? [])]).map((t) => [t.key, t.role]));
  return { ...made, original_finish: finishOf(made).date, steps: steps.map((step) => ({ ...step, assignee_ids: [made.role_members[roles.get(step.key) ?? '']].filter((id): id is string => !!id) })) };
}
const datesIn = (run: RunState) => Object.fromEntries(run.steps.filter((step) => step.place === 'here').map((step) => [step.key, [step.due, step.start]]));
const change = (run: RunState, what: RunChange, options: Parameters<typeof changeRun>[2] = {}) => { const plan = changeRun(run, what, options); return { plan, run: applyPlan(run, plan) }; };

const finish = (run: RunState, key: string, on: string | null): RunState => ({ ...run, steps: run.steps.map((step) => (step.key === key ? { ...step, done: true, finished_on: on } : step)) });
const wanted = Number(process.env.TEMPLATE_RUN_COUNT ?? 600);
const began = Date.now();
let changes = 0;
for (let n = 0; n < wanted; n++) {
  const doc = makeTemplate();
  if (templateIssues(doc).length) continue;
  const weekdays = pick([[1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4], [2, 4], [0, 1, 2, 3, 4, 5, 6]]);
  const calendar: WorkingDays = { weekdays, holidays: Array.from({ length: int(0, 5) }, () => addDays('2031-03-03', int(0, 120))) };
  const dayOff = pick(['next', 'previous', 'keep'] as const);
  const base = addDays('2031-03-03', int(0, 60));
  const keys = (doc.key_dates ?? []).map((k) => k.key);
  const keyDates = Object.fromEntries(keys.map((key, i) => [key, addDays(base, i * int(0, 30))]));
  const leads = Object.fromEntries((doc.inputs ?? []).map((input) => [input.key, int(0, 8)]));
  const fresh = start(doc, { key_dates: keyDates, inputs: leads, calendar, day_off: dayOff });
  const want = (over: Partial<Parameters<typeof start>[1]>) => start(doc, { key_dates: keyDates, inputs: leads, calendar, day_off: dayOff, ...over });

  // Started, it is up to date, and changing nothing changes nothing.
  check('a run that was just started has nothing out of date', datesToUpdate(fresh).length === 0, datesToUpdate(fresh));
  check('a change that says nothing does nothing', !planChanges(changeRun(fresh, {}), fresh) && !planChanges(changeRun(fresh, { update_dates: true }), fresh));

  // New key dates and lead times: every step where a new run would have put it.
  const moved = Object.fromEntries(keys.map((key) => [key, addDays(keyDates[key], int(-15, 25))]));
  const longer = Object.fromEntries(Object.keys(leads).map((key) => [key, int(0, 8)]));
  const both = change(fresh, { key_dates: moved, inputs: longer });
  const dues = (run: RunState) => Object.fromEntries(Object.entries(datesIn(run)).map(([key, [due]]) => [key, due]));
  check('new key dates and lead times date every step as a new run would', isDeepStrictEqual(dues(both.run), dues(want({ key_dates: moved, inputs: longer }))), { got: dues(both.run), want: dues(want({ key_dates: moved, inputs: longer })) });
  check('and nothing is left out of date', datesToUpdate(both.run).length === 0 && both.plan.due.length === 0, datesToUpdate(both.run));
  check('a step that takes working days still takes them', both.run.steps.every((step) => {
    const rule = doc.items.flatMap((t) => [t, ...(t.subtasks ?? [])]).find((t) => t.key === step.key)!.date_rule;
    return !rule?.work_days || !step.due || step.start === runDates(both.run).get(step.key)!.start;
  }));
  const back = change(both.run, { key_dates: keyDates, inputs: leads });
  check('changed back, every date is what it was', isDeepStrictEqual(dues(back.run), dues(fresh)), { got: dues(back.run), want: dues(fresh) });

  // Some steps finish, some are dated by hand, one is left out; then the dates change under them.
  const busy: RunState = { ...fresh, steps: fresh.steps.map((step) => {
    if (step.due && chance(0.2)) return { ...step, done: true, finished_on: chance(0.8) ? addDays(step.due, int(-8, 8)) : null };
    if (chance(0.12)) { const to = addDays(step.due ?? base, int(1, 12)); return { ...step, due: to, start: step.start ? to : null }; }
    return chance(0.08) ? { ...step, fixed: true } : step;
  }) };
  const holds = (step: RunStep) => step.done || step.fixed || isHandSet(step);
  const open = busy.steps.filter((step) => !step.done);
  const target = open.length ? pick(open) : null;
  const what: RunChange = {
    ...(chance(0.4) ? { key_dates: moved } : {}), ...(chance(0.4) ? { inputs: longer } : {}),
    ...(target ? { steps: [chance(0.4) && busy.steps.length > 3 ? { step: target.key, skipped: true, with_followers: chance(0.4) } : { step: target.key, due_date: addDays(base, int(0, 60)) }] } : {}),
  };
  for (const direction of ['all', 'later'] as const) {
    const { plan, run } = change(busy, what, { direction });
    changes++;
    const asked = new Set((what.steps ?? []).map((step) => step.step));
    const at = new Map(run.steps.map((step) => [step.key, step]));
    check('what a person set, fixed or finished never moves by itself', busy.steps.every((step) => !holds(step) || asked.has(step.key) || (at.get(step.key)!.due === step.due && at.get(step.key)!.start === step.start)), plan.moves);
    check('one move for each step', new Set([...plan.moves, ...plan.waiting].map((move) => move.key)).size === plan.moves.length + plan.waiting.length);
    check('a step is told to stay only when it has a date of its own', plan.kept.every((kept) => holds(busy.steps.find((step) => step.key === kept.key)!)));
    if (direction === 'later') {
      // Back to the plan at most: never a day gained because something was finished early or a date was brought forward.
      const slow = runDates({ ...run, steps: run.steps.map((step) => (step.done ? { ...step, finished_on: [step.finished_on, step.due].filter(Boolean).sort().at(-1) ?? null }
        : isHandSet(step) && !step.fixed && step.due && step.planned_due && step.due < step.planned_due ? { ...step, due: step.planned_due, planned_due: null } : step)) });
      check('later: nothing a rule moves goes earlier than the plan', plan.moves.every((move) => move.by === 'set' || !move.from || !move.to || move.to >= move.from || (asked.size > 0 && !!slow.get(move.key)!.due && move.to >= slow.get(move.key)!.due!)), { moves: plan.moves, slow: [...slow].map(([key, x]) => [key, x.due]) });
      check('later: what waits is what is out of date', plan.waiting.every((move) => plan.due.some((due) => due.key === move.key)), { waiting: plan.waiting, due: plan.due });
    } else check('nothing waits when everything may move', plan.waiting.length === 0);
    check('what the plan calls out of date is what the run finds out of date', isDeepStrictEqual(plan.due, datesToUpdate(run)), { plan: plan.due, run: datesToUpdate(run) });
    check('the finish it promises is the finish it has', isDeepStrictEqual(plan.finish.to, finishOf(run)));
    const last = run.steps.filter((step) => step.place === 'here' && !step.done && step.due).map((step) => step.due!).sort().at(-1);
    check('nothing finishes before the last date its open tasks still have', !last || (!!plan.finish.to.date && plan.finish.to.date >= last), { last, finish: plan.finish.to });
    // Accepting what is out of date settles it, in one go.
    const settled = change(run, { update_dates: true });
    check('accepted, nothing is out of date', datesToUpdate(settled.run).length === 0 && settled.plan.due.length === 0, { due: datesToUpdate(settled.run) });
    const truth = runDates(settled.run);
    check('and every step that follows the template is where its rule says', settled.run.steps.every((step) => step.place !== 'here' || holds(step) || step.due === truth.get(step.key)!.due));
    check('a second look changes nothing', !planChanges(changeRun(settled.run, { update_dates: true }), settled.run));
  }
  // Saying when a step was finished twice is the same as saying only the last one.
  const dated = fresh.steps.filter((step) => step.due);
  if (dated.length) {
    const one = pick(dated);
    const noted = (run: RunState, on: string) => change(finish(run, one.key, on), { steps: [{ step: one.key, finished_on: on }] }).run;
    const [first, last] = [addDays(one.due!, int(-9, 12)), chance(0.4) ? one.due! : addDays(one.due!, int(-9, 12))];
    const twice = change(noted(fresh, first), { steps: [{ step: one.key, finished_on: last }] });
    check('a finish corrected leaves what a finish said once leaves', isDeepStrictEqual(datesIn(twice.run), datesIn(noted(fresh, last))) && twice.plan.due.length === 0, { one: one.key, first, last, got: datesIn(twice.run), want: datesIn(noted(fresh, last)), due: twice.plan.due });
    const late = { ...noted(fresh, first) };
    const after = change({ ...late, steps: late.steps.map((step) => (step.key === one.key ? { ...step, finished_on: last } : step)) }, { steps: [{ step: one.key, finished_on: last }] });
    check('the same when the task was corrected before the run was told', isDeepStrictEqual(datesIn(after.run), datesIn(noted(fresh, last))) && after.plan.due.length === 0, { one: one.key, first, last, got: datesIn(after.run), want: datesIn(noted(fresh, last)) });
    const careful = changeRun(noted(fresh, first), { steps: [{ step: one.key, finished_on: last }] }, { direction: 'later' });
    check('corrected with only later dates applied: the earlier ones wait', isDeepStrictEqual([...careful.moves, ...careful.waiting].map((move) => [move.key, move.to]).sort(), twice.plan.moves.map((move) => [move.key, move.to]).sort()), { careful: careful.moves, waiting: careful.waiting, twice: twice.plan.moves });
  }
  // Left out and put back: as it was.
  if (fresh.steps.length > 2) {
    const one = pick(fresh.steps);
    const without = change(fresh, { steps: [{ step: one.key, skipped: true }] });
    if (!without.plan.problems.length) {
      check('a step that is left out has no date and no one waits for it', !without.plan.moves.some((move) => move.key === one.key) && finishOf(without.run).step !== one.key);
      const again = change(without.run, { steps: [{ step: one.key, skipped: false }] });
      const settled = change(again.run, { update_dates: true });
      check('put back, every date is what it was', again.plan.problems.length === 0 && isDeepStrictEqual(dues(settled.run), dues(fresh)), { one: one.key, problems: again.plan.problems, got: dues(settled.run), want: dues(fresh) });
    }
  }
  // Any date a person can give under next or previous is a working day, and the one suggested is one they can.
  const odd = addDays(base, int(0, 30));
  const better = workingDayFor(odd, fresh);
  check('a suggested date is a working day on the right side', better === null || (dayOff !== 'keep' && workCalendar(calendar).isWorkday(better) && (dayOff === 'next' ? better > odd : better < odd)), { odd, better, dayOff });
  // The latest start that still finishes in time.
  const end = finishOf(fresh).date;
  if (end) {
    const by = addDays(end, int(-20, 20));
    const latest = latestStart(fresh, by);
    const shifted = (first: string) => { const gap = Math.round((Date.parse(first) - Date.parse(keyDates[keys[0]])) / 86_400_000); return start(doc, { key_dates: Object.fromEntries(keys.map((key) => [key, addDays(keyDates[key], gap)])), inputs: fresh.input_values, calendar, day_off: dayOff }).original_finish!; };
    check('the latest start finishes in time', !!latest && shifted(latest) <= by, { by, latest, end: latest && shifted(latest) });
    const next = latest && (dayOff === 'keep' ? addDays(latest, 1) : workCalendar(calendar).after(latest, 1));
    check('and starting any later does not', !!next && shifted(next) > by, { by, latest, next, end: next && shifted(next), dayOff });
  }
}

// ── Cases worth reading ──────────────────────────────────────────────────
type Item = Record<string, unknown>;
const template = (items: Item[], more: Item = {}) => templateDocumentSchema.parse({ name: 'Village fete', key_dates: [{ key: 'start', label: 'Start' }], items, ...more });
const after = (from: string, days: number, more: Item = {}) => ({ date_rule: { from, days, ...more } });
const dues = (state: RunState) => Object.fromEntries(state.steps.map((step) => [step.key, step.due]));
const due = (run: RunState, key: string) => run.steps.find((step) => step.key === key)!.due;

// Three teams side by side, joining twice.
const fete = template([
  { key: 'plan', title: 'Agree the plan', due_in_days: 0 },
  { key: 'food', title: 'Order the food', ...after('plan', 10) },
  { key: 'stage', title: 'Hire the stage', ...after('plan', 4) },
  { key: 'print', title: 'Print the posters', ...after('plan', 3) },
  { key: 'site', title: 'Set out the field', ...after('food', 1, { not_before: [{ from: 'stage', days: 1 }] }), depends_on: ['food', 'stage'] },
  { key: 'open', title: 'Open the gates', ...after('site', 2, { not_before: [{ from: 'print', days: 5 }] }), depends_on: ['site', 'print'] },
]);
const made = start(fete, { key_dates: { start: '2031-03-03' } });
check('branches: each team has its own dates, and they join on the latest', isDeepStrictEqual(made.steps.map((step) => step.due), ['2031-03-03', '2031-03-17', '2031-03-07', '2031-03-06', '2031-03-18', '2031-03-20']), made.steps.map((step) => step.due));
const lateStage = change(made, { steps: [{ step: 'stage', due_date: '2031-03-12' }] }, { direction: 'later' });
check('branches: a late step in one team moves nothing while another still sets the date', lateStage.plan.moves.length === 1 && lateStage.plan.finish.to.date === '2031-03-20', lateStage.plan.moves);
const veryLate = change(made, { steps: [{ step: 'stage', due_date: '2031-03-19' }] }, { direction: 'later' });
check('branches: later than the others it moves the join and what follows it', due(veryLate.run, 'site') === '2031-03-20' && due(veryLate.run, 'open') === '2031-03-24' && due(veryLate.run, 'print') === '2031-03-06', veryLate.plan.moves);

// Early and late finishes.
const chain = template([
  { key: 'a', title: 'Book the hall', due_in_days: 4 }, { key: 'b', title: 'Send the invites', ...after('a', 3) }, { key: 'c', title: 'Count the replies', ...after('b', 5) }, { key: 'd', title: 'Set the tables', ...after('c', 1) },
]);
const run = start(chain, { key_dates: { start: '2031-03-03' } });
check('a chain is dated step by step', isDeepStrictEqual(run.steps.map((step) => step.due), ['2031-03-07', '2031-03-12', '2031-03-19', '2031-03-20']), run.steps.map((step) => step.due));
const early = changeRun(finish(run, 'a', '2031-03-05'), { steps: [{ step: 'a', finished_on: '2031-03-05' }] }, { direction: 'later' });
check('an early finish moves nobody by itself: the earlier dates wait to be accepted', early.moves.length === 0 && isDeepStrictEqual(early.waiting.map((move) => [move.key, move.to]), [['b', '2031-03-10'], ['c', '2031-03-17'], ['d', '2031-03-18']]) && early.due.length === 3, early);
// Told after the fact: the run hears of a finish once it is on the task, and nothing says where it stood before.
{
  const step = (state: RunState, by: Partial<RunState['steps'][number]>): RunState => ({ ...state, steps: state.steps.map((entry) => (entry.key === 'a' ? { ...entry, ...by } : entry)) });
  const settle = (state: RunState) => { const a = state.steps[0]; return change(state, { steps: [a.done ? { step: 'a', finished_on: a.finished_on! } : { step: 'a', due_date: a.due }] }, { direction: 'later', settled: true }); };
  const slip = settle(step(run, { done: true, finished_on: '2031-03-11' }));
  const slipped = slip.run;
  const ends = ({ plan }: { plan: RunPlan }) => [plan.finish.from.date, plan.finish.to.date];
  check('the history can say what a late finish did to the end', isDeepStrictEqual(ends(slip), ['2031-03-20', '2031-03-24']), slip.plan.finish);
  const reopened = settle(step(slipped, { done: false, finished_on: null }));
  check('reopened: what a late finish moved goes back to the plan', isDeepStrictEqual(dues(reopened.run), dues(run)) && reopened.plan.waiting.length === 0, reopened.plan);
  check('and the end goes back from where it was', isDeepStrictEqual(ends(reopened), ['2031-03-24', '2031-03-20']), reopened.plan.finish);
  const redated = settle(step(run, { due: '2031-03-12' }));
  check('a date given to a task says what it did to the end', isDeepStrictEqual(ends(redated), ['2031-03-20', '2031-03-25']), redated.plan.finish);
  const last = { ...run, steps: run.steps.map((entry) => (entry.key === 'd' ? { ...entry, done: true, finished_on: '2031-03-26' } : entry)) };
  const lastPlan = changeRun(last, { steps: [{ step: 'd', finished_on: '2031-03-26' }] }, { direction: 'later', settled: true });
  check('and so does the last step finished late', isDeepStrictEqual(ends({ plan: lastPlan }), ['2031-03-20', '2031-03-26']), lastPlan.finish);
  check('finished again on time, whether the reopening was heard or not: on the plan', [reopened.run, step(slipped, { done: false, finished_on: null })].every((state) => isDeepStrictEqual(Object.values(dues(settle(step(state, { done: true, finished_on: '2031-03-07' })).run)), ['2031-03-07', '2031-03-12', '2031-03-19', '2031-03-20'])));
  const gained = settle(step(slipped, { finished_on: '2031-03-05' }));
  check('corrected to an early day: the days gained wait for the owner', gained.plan.moves.length === 0 && gained.plan.waiting.length === 3, gained.plan);
  const dragged = settle(step(run, { due: '2031-03-14' })).run;
  check('a date put back takes its followers back', isDeepStrictEqual(dues(settle(step(dragged, { due: '2031-03-07' })).run), dues(run)));
}
check('the finish stays where the tasks say until then', early.finish.to.date === '2031-03-20' && early.finish.from.date === '2031-03-20' && lateBy(finish(run, 'a', '2031-03-05'), {}, early) === null, early.finish);
{
  // Days gained and not taken yet: whatever comes next is counted from the dates the tasks have.
  const ahead = finish(run, 'a', '2031-03-05');
  const does = (what: RunChange) => { const { plan, run: next } = change(ahead, what); return [plan.finish.from.date, plan.finish.to.date, lateBy(ahead, what, plan)?.days ?? null, finishOf(next).date]; };
  check('the earlier dates accepted: gained then', isDeepStrictEqual(does({ update_dates: true }), ['2031-03-20', '2031-03-18', null, '2031-03-18']), does({ update_dates: true }));
  check('the last step moved later than its task says: only by that much', isDeepStrictEqual(does({ steps: [{ step: 'd', due_date: '2031-03-25' }] }), ['2031-03-20', '2031-03-25', 3, '2031-03-25']), does({ steps: [{ step: 'd', due_date: '2031-03-25' }] }));
  check('moved earlier than its task says, though later than it could be: nothing is late', isDeepStrictEqual(does({ steps: [{ step: 'd', due_date: '2031-03-19' }] }), ['2031-03-20', '2031-03-19', null, '2031-03-19']), does({ steps: [{ step: 'd', due_date: '2031-03-19' }] }));
}
const late = change(finish(run, 'a', '2031-03-11'), { steps: [{ step: 'a', finished_on: '2031-03-11' }] }, { direction: 'later' });
check('a late finish moves what follows at once', isDeepStrictEqual(late.run.steps.map((step) => step.due), ['2031-03-07', '2031-03-14', '2031-03-21', '2031-03-24']), late.run.steps.map((step) => step.due));
check('nobody said when it was finished: its due date counts', datesToUpdate(finish(run, 'a', null)).length === 0);
const saturday = change(finish(run, 'a', '2031-03-08'), { steps: [{ step: 'a', finished_on: '2031-03-08' }] });
check('it may have been finished on a day off', saturday.plan.problems.length === 0 && due(saturday.run, 'b') === '2031-03-12', saturday.plan);

// Left out.
const one = change(run, { steps: [{ step: 'b', skipped: true }] });
check('left out: what followed counts from what it counted from', due(one.run, 'c') === '2031-03-14' && due(one.run, 'd') === '2031-03-17', one.plan.moves);
const two = change(run, { steps: [{ step: 'b', skipped: true }, { step: 'c', skipped: true }] });
check('left out, two in a row: it reaches past both', due(two.run, 'd') === '2031-03-10', two.plan.moves);
const along = changeRun(run, { steps: [{ step: 'b', skipped: true, with_followers: true }] });
check('left out with what follows: they all go', isDeepStrictEqual([...along.skipped].sort(), ['b', 'c', 'd']), along.skipped);
const heldD = { ...run, steps: run.steps.map((step) => (step.key === 'c' ? { ...step, due: '2031-03-26' } : step)) };
const stays = changeRun(heldD, { steps: [{ step: 'b', skipped: true, with_followers: true }] });
check('left out with what follows: one with a date of its own stays, and is named', isDeepStrictEqual(stays.skipped, ['b']) && isDeepStrictEqual(stays.not_skipped, ['c']), stays);
const noDate = { ...finish(run, 'c', null), steps: finish(run, 'c', null).steps.map((step) => (step.key === 'c' ? { ...step, due: null } : step)) };
const around = changeRun(noDate, { steps: [{ step: 'b', skipped: true, with_followers: true }] });
check('left out with what follows: a finished step without a date stays too', isDeepStrictEqual(around.skipped, ['b']) && isDeepStrictEqual(around.not_skipped, ['c']), around);
const nested = start(template([{ key: 'p', title: 'Decorate', due_in_days: 2, subtasks: [{ key: 'p.1', title: 'Bunting' }, { key: 'p.2', title: 'Lights' }] }, { key: 'q', title: 'Sweep', due_in_days: 3 }]), { key_dates: { start: '2031-03-03' } });
const tidy = change(finish(nested, 'p.1', '2031-03-04'), { steps: [{ step: 'p', skipped: true }] });
check('left out with its subtasks: they are named, and a finished one is said', isDeepStrictEqual(tidy.plan.skipped_with, ['p.1', 'p.2']) && tidy.plan.warnings.some((w) => w.code === 'finished_goes_too' && w.step === 'p.1'), tidy.plan);
const partOut = change(change(nested, { steps: [{ step: 'p.2', skipped: true }] }).run, { steps: [{ step: 'p', skipped: true }] });
const partBack = change(partOut.run, { steps: [{ step: 'p', skipped: false }] });
check('put back: a subtask left out before it stays out', isDeepStrictEqual(partBack.run.steps.map((step) => [step.key, step.place]), [['p', 'here'], ['p.1', 'here'], ['p.2', 'trash'], ['q', 'here']]) && isDeepStrictEqual(partBack.plan.restored_with, ['p.1']), partBack.run.steps);
check('and can come back by itself', change(partBack.run, { steps: [{ step: 'p.2', skipped: false }] }).run.steps[2].place === 'here');
check('a finished step cannot be left out', changeRun(finish(run, 'b', null), { steps: [{ step: 'b', skipped: true }] }).problems[0]?.code === 'step_done');
check('nor can every step', changeRun(run, { steps: run.steps.map((step) => ({ step: step.key, skipped: true })) }).problems.some((p) => p.code === 'nothing_left'));

// Dates set by hand.
const hand = change(run, { steps: [{ step: 'b', due_date: '2031-03-17' }] });
check('a date set by hand moves what counts from it', isDeepStrictEqual(hand.run.steps.map((step) => step.due), ['2031-03-07', '2031-03-17', '2031-03-24', '2031-03-25']), hand.run.steps.map((step) => step.due));
const held = change(hand.run, { key_dates: { start: '2031-03-10' } });
check('and holds when the start moves, which is said', due(held.run, 'b') === '2031-03-17' && due(held.run, 'a') === '2031-03-14' && held.plan.kept[0]?.key === 'b' && held.plan.kept[0].rule === '2031-03-19', held.plan.kept);
const followed = change(held.run, { follow_again: ['b'] });
check('until it is told to follow again', due(followed.run, 'b') === '2031-03-19' && due(followed.run, 'd') === '2031-03-27' && !isHandSet(followed.run.steps[1]), followed.plan.moves);
const same = change(hand.run, { steps: [{ step: 'b', due_date: '2031-03-12' }] });
check('put back on its rule date it follows again', !isHandSet(same.run.steps[1]) && due(change(same.run, { key_dates: { start: '2031-03-10' } }).run, 'b') === '2031-03-19', same.run.steps[1]);
const fixedB = change({ ...run, steps: run.steps.map((step) => (step.key === 'b' ? { ...step, fixed: true } : step)) }, { key_dates: { start: '2031-03-10' } });
check('a fixed date holds, and what counts from it stays with it', isDeepStrictEqual(fixedB.run.steps.map((step) => step.due), ['2031-03-14', '2031-03-12', '2031-03-19', '2031-03-20']) && fixedB.plan.kept[0]?.reason === 'fixed', fixedB.plan);
const closed = { ...run, calendar: { ...OFFICE, holidays: ['2031-03-12'] } };
const onRule = change(closed, { steps: [{ step: 'b', due_date: '2031-03-13' }] });
check('a date typed that is the one its rule now gives is the rule\'s', !isHandSet(onRule.run.steps[1]) && due(change(onRule.run, { key_dates: { start: '2031-03-10' } }).run, 'b') === '2031-03-19', onRule.run.steps[1]);
const off = changeRun(run, { steps: [{ step: 'b', due_date: '2031-03-15' }] });
check('a day off is refused with the working day to use', off.problems[0]?.code === 'day_off' && off.problems[0].suggestion === '2031-03-17', off.problems);
check('unless days off are kept', changeRun({ ...run, day_off: 'keep' }, { steps: [{ step: 'b', due_date: '2031-03-15' }] }).problems.length === 0);
const limited = changeRun(made, { steps: [{ step: 'site', due_date: '2031-03-05' }] });
check('a date before what the template allows is a warning', limited.warnings[0]?.code === 'breaks_limit' && limited.warnings[0].date === '2031-03-10', limited.warnings);
check('a date that has passed is a warning', changeRun(run, { steps: [{ step: 'b', due_date: '2031-03-05' }] }, { today: '2031-03-06' }).warnings.some((w) => w.code === 'date_in_past'));
check('a day off added later shows as dates to update', isDeepStrictEqual(datesToUpdate({ ...run, calendar: { ...OFFICE, holidays: ['2031-03-12'] } }).map((move) => [move.key, move.to]), [['b', '2031-03-13'], ['c', '2031-03-20'], ['d', '2031-03-21']]));

const dragged = { ...run, steps: run.steps.map((step) => (step.key === 'b' ? { ...step, due: '2031-03-17' } : step)) };
const told = change(dragged, { steps: [{ step: 'b', due_date: '2031-03-17' }] }, { direction: 'later' });
check('a date changed on the board moves what follows once the run hears of it', isDeepStrictEqual(told.run.steps.map((step) => step.due), hand.run.steps.map((step) => step.due)), told.plan.moves);
const corrected = change(late.run, { steps: [{ step: 'a', finished_on: '2031-03-07' }] });
check('a finish corrected to the due date puts back what the late one moved', isDeepStrictEqual(corrected.run.steps.map((step) => step.due), run.steps.map((step) => step.due)), corrected.plan);
const codes = (what: RunChange, from: RunState = run) => changeRun(from, what, { today: '2031-03-10' }).problems.map((p) => p.code);
check('days that do not exist are refused', isDeepStrictEqual(codes({ key_dates: { start: '2031-13-01' }, steps: [{ step: 'b', due_date: '2031-02-30' }, { step: 'c', due_date: 'soon' }] }), ['invalid_date', 'invalid_date', 'invalid_date']));
check('a finish cannot be a day to come', isDeepStrictEqual(codes({ steps: [{ step: 'a', finished_on: '2031-03-11' }] }, late.run), ['finish_in_future']) && isDeepStrictEqual(codes({ steps: [{ step: 'a', finished_on: '2031-03-10' }] }, late.run), []));
check('a step is changed once in one change', isDeepStrictEqual(codes({ steps: [{ step: 'b', due_date: '2031-03-13' }, { step: 'b', due_date: '2031-03-14' }] }), ['duplicate_step']) && isDeepStrictEqual(codes({ steps: [{ step: 'b', skipped: true, due_date: '2031-03-13' }] }), ['step_skipped']));
check('nothing left counts from the start: there is no latest start', latestStart({ ...run, steps: run.steps.map((step) => ({ ...step, done: true, finished_on: step.due })) }, '2031-06-01') === null);
// Whether others move later: what someone has to say why for.
const pushes = (from: RunState, what: RunChange, options: Parameters<typeof changeRun>[2] = {}) => pushesOthers(changeRun(from, what, options), what);
check('a later date pushes the steps that count from it', pushes(run, { steps: [{ step: 'a', due_date: '2031-03-12' }] }));
check('the last step pushes nobody, however late', !pushes(run, { steps: [{ step: 'd', due_date: '2031-05-20' }] }));
check('an earlier date pushes nobody', !pushes(run, { steps: [{ step: 'a', due_date: '2031-03-05' }] }) && !pushes(run, { key_dates: { start: '2031-02-24' } }));
check('a later key date pushes the steps dated from it', pushes(run, { key_dates: { start: '2031-03-10' } }));
check('a step told to follow again, or given another rule, is the one that changed', (() => {
  const byHand = change(run, { steps: [{ step: 'd', due_date: '2031-03-12' }] }).run;
  return due(byHand, 'd') === '2031-03-12' && !pushes(byHand, { follow_again: ['d'] }) && !pushes(run, { rules: [{ step: 'd', date_rule: { from: 'a', days: 60 } }] });
})());
const waitingRun = finish(run, 'a', '2031-03-11');
check('a late finish pushes what follows, and so does accepting those dates', pushes(waitingRun, { steps: [{ step: 'a', finished_on: '2031-03-11' }] }, { direction: 'later', settled: true }) && pushes(waitingRun, { update_dates: true }));
check('the dates it left count from the day the work was planned to end', (() => { const what = { update_dates: true }; const by = lateBy(waitingRun, what, changeRun(waitingRun, what)); return by?.task_id === null && by.days === 2 && by.from < by.to; })(), lateBy(waitingRun, { update_dates: true }, changeRun(waitingRun, { update_dates: true })));

// What a step counts from, changed in this run.
const reruled = change(run, { rules: [{ step: 'd', date_rule: { from: 'a', days: 10 } }] });
check('a step can count from another one in this run', due(reruled.run, 'd') === '2031-03-21' && due(change(reruled.run, { steps: [{ step: 'a', due_date: '2031-03-10' }] }).run, 'd') === '2031-03-24' && due(reruled.run, 'c') === '2031-03-19', reruled.plan);
const loose = change(run, { rules: [{ step: 'c', date_rule: null }] });
check('or from nothing: it keeps its date', due(change(loose.run, { key_dates: { start: '2031-04-07' }, update_dates: true }).run, 'c') === '2031-03-19' && datesToUpdate(loose.run).length === 0, loose.plan);
check('a step without a rule cannot follow one: its date stays', changeRun(loose.run, { follow_again: ['c'] }).problems[0]?.code === 'no_rule' && changeRun(run, { rules: [{ step: 'c', date_rule: null }], follow_again: ['c'] }).problems[0]?.code === 'no_rule', changeRun(loose.run, { follow_again: ['c'] }));
check('the same step twice in one change is refused', changeRun(run, { rules: [{ step: 'd', date_rule: { from: 'a', days: 1 } }, { step: 'd', date_rule: { from: 'b', days: 1 } }] }).problems.some((p) => p.code === 'duplicate_step'));
check('the rule it already has is no change', (() => { const rule = run.items.find((item) => item.key === 'c')!.date_rule!; return [rule, Object.fromEntries(Object.entries({ ...rule, weeks: rule.weeks ?? 0 }).reverse())].every((same) => !planChanges(changeRun(run, { rules: [{ step: 'c', date_rule: same as unknown as typeof rule }] }), run)) && !planChanges(changeRun(loose.run, { rules: [{ step: 'c', date_rule: null }] }), loose.run); })());
check('never from itself, in a loop or from nowhere', [{ from: 'b' }, { from: 'c' }, { from: 'zz' }].every((rule) => changeRun(run, { rules: [{ step: 'b', date_rule: { ...rule, days: 1 } }] }).problems.some((p) => p.code === 'invalid_rule' && !!p.message)));
const settledByHand = { ...run, steps: run.steps.map((step) => (step.key === 'b' ? { ...step, planned_due: '2031-03-10' } : step)) };
check('told to follow again when it is already on its rule date, it follows', !isHandSet(change(settledByHand, { follow_again: ['b'] }).run.steps[1]));

// People.
const staffed = template([{ key: 'a', title: 'Cook', role: 'cook', due_in_days: 1 }, { key: 'b', title: 'Serve', role: 'cook', due_in_days: 2 }, { key: 'c', title: 'Wash up', role: 'cook', due_in_days: 3 }, { key: 'd', title: 'Greet', role: 'host', due_in_days: 3 }],
  { roles: [{ key: 'cook', label: 'Cook' }, { key: 'host', label: 'Host' }] });
const team = finish(start(staffed, { key_dates: { start: '2031-03-03' }, roles: { cook: PEOPLE[0] } }), 'a', null);
const given = { ...team, steps: team.steps.map((step) => (step.key === 'c' ? { ...step, assignee_ids: [PEOPLE[2]] } : step)) };
const swap = changeRun(given, { roles: { cook: PEOPLE[1] } }, { owner: PEOPLE[3] });
check('a new person for a role gets its open steps, not finished ones or ones given to someone else', isDeepStrictEqual(swap.assignments.map((x) => [x.key, x.to]), [['b', [PEOPLE[1]]]]) && isDeepStrictEqual(swap.kept_assignments.map((x) => x.key), ['c']), swap);
check('a role left to nobody goes to the run owner', isDeepStrictEqual(changeRun(given, { roles: { cook: null } }, { owner: PEOPLE[3] }).assignments.map((x) => x.to), [[PEOPLE[3]]]));
check('a role the run does not have is refused', changeRun(given, { roles: { clown: PEOPLE[1] } }).problems[0]?.code === 'unknown_role');

// The section.
const withSection = { ...run, section: { start_date: '2031-03-03', target_date: '2031-03-20' } };
const later = changeRun(withSection, { key_dates: { start: '2031-03-10' } });
check('the section starts and ends with the run', later.section?.start_to === '2031-03-10' && later.section.start_follows && later.section.to === '2031-03-27' && later.section.follows, later.section);
check('one with dates of its own keeps them', changeRun({ ...withSection, section: { start_date: '2031-03-03', target_date: '2031-04-30' } }, { key_dates: { start: '2031-03-10' } }).section?.follows === false);
check('unknown steps, key dates and lead times are refused', isDeepStrictEqual(changeRun(run, { key_dates: { end: '2031-04-01' }, inputs: { paint: 2 }, steps: [{ step: 'zz' }] }).problems.map((p) => p.code).sort(), ['invalid_input', 'unknown_key_date', 'unknown_step']), changeRun(run, { key_dates: { end: '2031-04-01' }, inputs: { paint: 2 }, steps: [{ step: 'zz' }] }).problems);
check('working days between two dates count both ways', workingDaysBetween('2031-03-07', '2031-03-12', OFFICE) === 3 && workingDaysBetween('2031-03-12', '2031-03-07', OFFICE) === -3);
check('a template dated from key dates alone keeps its key date as the end', !hasDateRules(staffed.items));

if (failures.length) { console.error(`template-run: ${passed} passed, ${[...seen.values()].reduce((a, b) => a + b, 0)} failed\n- ${failures.join('\n- ')}`); process.exit(1); }
console.log(`template-run: ${passed} checks passed (${wanted} runs, ${changes} changes, ${((Date.now() - began) / 1000).toFixed(1)} s)`);
