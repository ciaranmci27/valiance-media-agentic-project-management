/**
 * The date engine of task templates (src/lib/template-dates.ts): fixed
 * examples, then thousands of made-up templates checked against a second
 * calculation written another way (one day at a time, whole numbers only),
 * and the rules that must always hold. Nothing here is anyone's data.
 *
 *   npm run test:template-dates            (about 10 seconds)
 *   TEMPLATE_DATES_SEED=7 TEMPLATE_DATES_COUNT=50000 npm run test:template-dates
 */
import assert from 'node:assert/strict';
import {
  assignTemplateKeys, plannedDateIssues, planRun, runDateNotes, runInputs, runTaskTemplateSchema, templateDocumentSchema, templateIssues, templateWarnings, withoutSteps,
  type TemplateTask,
} from '../src/lib/task-templates';
import { dayOffFor, followersOf, lagDate, planDates, startFromWorkDays, type DatedStep, type DateLimit, type DateRule, type DayOff, type TemplateInput } from '../src/lib/template-dates';
import { cpuMs } from './lib/steady';

let passed = 0;
const failures: string[] = [];
const check = (label: string, ok: boolean, detail?: unknown) => {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
};

const HOLIDAY = '2031-07-04';
const office = { weekdays: [1, 2, 3, 4, 5], holidays: [HOLIDAY] };
const at = (from: string, lag: Partial<DateLimit>, dayOff: DayOff = 'keep') => lagDate(from, lag, { calendar: office, dayOff })?.date ?? null;

// ── Fixed examples: weeks and working days ───────────────────────────────
const examples: [string, number, number, string][] = [
  ['2031-03-08', 0, 0, '2031-03-08'], ['2031-03-08', 0, 1, '2031-03-10'], ['2031-03-08', 0, -1, '2031-03-07'], ['2031-03-08', 2, 0, '2031-03-24'],
  ['2031-03-10', 2, 3, '2031-03-27'], ['2031-06-20', 2, 0, '2031-07-07'], ['2031-06-20', 2, 1, '2031-07-08'], ['2031-07-18', -2, 0, '2031-07-07'],
  ['2031-07-18', -2, -1, '2031-07-03'], ['2031-03-10', 2.5, 0, '2031-03-27'], ['2031-03-31', -2.5, 0, '2031-03-13'], ['2031-03-10', 0.4, 0, '2031-03-12'],
  ['2031-03-10', -0.4, 0, '2031-03-06'], ['2031-03-10', 0.5, 1, '2031-03-13'], ['2031-07-04', 0, 0, '2031-07-04'],
  // A part week that comes to less than a working day is no lag; so are a part week and days that cancel out.
  ['2031-03-08', 0.1, 0, '2031-03-08'], ['2031-03-08', 0.4, -2, '2031-03-08'], ['2031-03-12', 0.1, 0, '2031-03-12'],
  // Leap day, year end, and one week exactly.
  ['2032-02-22', 1, 0, '2032-03-01'], ['2032-02-28', 0, 1, '2032-03-01'], ['2032-02-27', 0.2, 0, '2032-03-01'], ['2031-12-31', 0, 1, '2032-01-01'], ['2031-12-26', 1, 0, '2032-01-02'],
];
for (const [from, weeks, days, to] of examples) check(`${from} ${weeks} weeks ${days} days`, at(from, { weeks, days }) === to, { got: at(from, { weeks, days }), to });
// Part weeks are part of this calendar's working week, whatever its length.
const partWeeks: [number[], number, string][] = [[[1, 2, 3, 4, 5], 0.4, '2031-03-12'], [[1, 2, 3, 4, 5, 6], 0.5, '2031-03-13'], [[0, 1, 2, 3, 4, 5, 6], 0.5, '2031-03-13'], [[0, 1, 2, 3, 4, 5, 6], 0.9, '2031-03-16'], [[3], 0.4, '2031-03-10']];
for (const [weekdays, weeks, to] of partWeeks) {
  const got = lagDate('2031-03-10', { weeks }, { calendar: { weekdays, holidays: [] }, dayOff: 'keep' })?.date;
  check(`part weeks: ${weeks} on a ${weekdays.length} day week`, got === to, got);
}
const oneDay = (['keep', 'next', 'previous'] as const).map((dayOff) => lagDate('2031-03-10', { weeks: 0.4 }, { calendar: { weekdays: [3], holidays: [] }, dayOff })?.date);
check('part weeks: on a one day week 0.4 is no lag, so the day-off setting decides', oneDay.join() === '2031-03-10,2031-03-12,2031-03-05', oneDay);
const cancel = lagDate('2031-03-14', { weeks: 2.8, input: { key: 'lead', sign: -1 } }, { calendar: office, dayOff: 'keep', input: { unit: 'weeks' }, value: 2 });
check('the template and a lead time in weeks add up before anything else (2.8 - 2 is 0.8)', cancel?.date === '2031-03-20', cancel);
const zero = lagDate('2031-03-08', { weeks: 2, input: { key: 'lead', sign: -1 } }, { calendar: office, dayOff: 'keep', input: { unit: 'weeks' }, value: 2 });
check('a lead time that cancels the weeks out is no lag', zero?.date === '2031-03-08', zero);

// ── Fixed examples: a date on a day off ──────────────────────────────────
const dayOffExamples: [string, Partial<DateLimit>, string, string, string][] = [
  ['2031-03-08', {}, '2031-03-08', '2031-03-10', '2031-03-07'],
  ['2031-07-04', {}, '2031-07-04', '2031-07-07', '2031-07-03'],
  ['2031-03-10', { calendar_days: 5 }, '2031-03-15', '2031-03-17', '2031-03-14'],
  ['2031-06-30', { calendar_days: 4 }, '2031-07-04', '2031-07-07', '2031-07-03'],
  ['2031-06-20', { weeks: 2 }, '2031-07-07', '2031-07-07', '2031-07-03'],
  ['2031-06-20', { weeks: 2, days: 1 }, '2031-07-08', '2031-07-08', '2031-07-07'],
  ['2031-03-08', { days: 1 }, '2031-03-10', '2031-03-10', '2031-03-10'],
  ['2031-07-18', { weeks: -2 }, '2031-07-07', '2031-07-07', '2031-07-03'],
];
for (const [from, lag, keep, next, previous] of dayOffExamples) {
  const got = (['keep', 'next', 'previous'] as const).map((setting) => at(from, lag, setting));
  check(`day off: ${from} ${JSON.stringify(lag)}`, got.join() === [keep, next, previous].join(), got);
}
const limited = planDates({
  steps: [{ key: 'a', date_rule: { from: 'start', calendar_days: -3, not_before: [{ from: 'start' }] } }], keyDates: { start: '2031-03-08' }, calendar: office, dayOff: 'previous',
}).get('a');
check('day off: a limit never moves back', limited?.date === '2031-03-10' && limited.limit === 0, limited);
check('day off: which setting applies', dayOffFor({ template: 'keep', project: 'previous', workspace: 'next', hasRules: true }) === 'keep'
  && dayOffFor({ project: 'previous', workspace: 'next', hasRules: true }) === 'previous' && dayOffFor({ workspace: 'previous', hasRules: false }) === 'previous'
  && dayOffFor({ hasRules: true }) === 'next' && dayOffFor({ hasRules: false }) === 'keep');

// ── A process with branches: limits, skipped and held steps ──────────────
const inputs: TemplateInput[] = [
  { key: 'print_lead', label: 'Print lead time', unit: 'weeks', default: 3 },
  { key: 'dry', label: 'Drying time', unit: 'days', required: false },
];
const fair: TemplateTask[] = templateDocumentSchema.parse({
  name: 'Craft fair', inputs,
  items: [
    { key: 'proof', title: 'Proof approved', due_in_days: 10 },
    { key: 'venue', title: 'Venue confirmed', due_in_days: 5 },
    { key: 'delivery', title: 'Prints delivered', date_rule: { from: 'proof', input: { key: 'print_lead' }, days: 1, not_before: [{ from: 'venue', weeks: 1 }] } },
    { key: 'courier', title: 'Book the courier', date_rule: { from: 'delivery', weeks: -1 } },
    { key: 'frame', title: 'Frame the prints', depends_on: ['delivery'], date_rule: { from: 'delivery', days: 2, input: { key: 'dry' }, work_days: 3 }, subtasks: [{ key: 'glass', title: 'Order glass', date_rule: { from: 'frame', days: -2 } }] },
    { key: 'hang', title: 'Hang the show', depends_on: ['frame'], date_rule: { from: 'frame', calendar_days: 4 } },
  ],
}).items;
const fairKeys = { start: '2031-06-02' };
const plan = (extra: Partial<Parameters<typeof planRun>[1]> = {}) => {
  const tasks = planRun(fair, { keyDates: fairKeys, values: {}, runnerId: null, inputs, calendar: office, dayOff: 'next', ...extra });
  return { tasks, dates: Object.fromEntries(tasks.flatMap((task) => [task, ...task.subtasks]).map((task) => [task.key as string, task.due_date])), of: (key: string) => tasks.flatMap((task) => [task, ...task.subtasks]).find((task) => task.key === key)! };
};
const base = plan();
check('steps count from each other', JSON.stringify(base.dates) === JSON.stringify({
  proof: '2031-06-12', venue: '2031-06-09', delivery: '2031-07-07', courier: '2031-06-30', frame: '2031-07-09', glass: '2031-07-07', hang: '2031-07-14',
}), base.dates);
check('how long a step takes sets its start', base.of('frame').start_date === '2031-07-07', base.of('frame').start_date);
check('a start before the run starts, or before today, is a note', (() => {
  const notes = runDateNotes(plan({ held: new Map([['frame', '2031-06-03']]) }).tasks, [{ key: 'start', label: 'Start date' }], fairKeys, { inputs, calendar: office }, '2031-07-01');
  return notes.some((note) => note.code === 'starts_before_run' && note.keys.join() === 'frame') && !runDateNotes(base.tasks, [{ key: 'start', label: 'Start date' }], fairKeys, { inputs, calendar: office }, '2031-06-02').some((note) => /^starts/.test(note.code))
    && runDateNotes(base.tasks, [{ key: 'start', label: 'Start date' }], fairKeys, { inputs, calendar: office }, '2031-07-08').some((note) => note.code === 'starts_in_past' && note.keys.join() === 'frame');
})());
check('taking one day starts and ends the same day; a due date on a day off counts back from the working day before', startFromWorkDays('2031-03-12', 1, office) === '2031-03-12' && startFromWorkDays('2031-03-08', 1, office) === '2031-03-07');
check('a blank optional lead time counts as 0 and says so', base.of('frame').dated?.blank_inputs.join() === 'dry' && runDateNotes(base.tasks, [{ key: 'start', label: 'Start date' }], fairKeys, { inputs, calendar: office })
  .some((note) => note.code === 'blank_lead_time' && note.message.includes('Frame the prints')));
const slow = plan({ inputValues: { print_lead: 5 } }).dates;
const fast = plan({ inputValues: { print_lead: 0 } });
check('a longer lead time moves only what counts from it', slow.delivery === '2031-07-18' && slow.proof === base.dates.proof && slow.venue === base.dates.venue && slow.hang! > base.dates.hang!, slow);
check('a shorter one moves it earlier, down to the limit', fast.dates.delivery === '2031-06-16' && fast.of('delivery').dated?.limit === 0, fast.dates);
const held = plan({ held: new Map([['delivery', '2031-06-13']]) });
check('a held date stays, later steps count from it, and a limit it breaks is told', held.dates.delivery === '2031-06-13' && held.dates.frame === '2031-06-17'
  && held.of('delivery').dated?.breaks_limit === '2031-06-16' && held.of('delivery').dated?.rule_date === '2031-07-07', held.of('delivery'));
const skipOne = plan({ skipped: new Set(['delivery']) }).dates;
check('a skipped step passes on what it counted from', skipOne.delivery === null && skipOne.frame === '2031-06-16' && skipOne.courier === '2031-06-05', skipOne);
const skipTwo = plan({ skipped: new Set(['delivery', 'frame']) }).dates;
check('so do two in a row', skipTwo.hang === '2031-06-16', skipTwo);
check('a limit on a skipped step is ignored', plan({ inputValues: { print_lead: 0 }, skipped: new Set(['venue']) }).dates.delivery === '2031-06-13');
check('the steps to skip with one', [...followersOf(fair as DatedStep[], ['delivery'])].sort().join() === 'courier,frame,hang', [...followersOf(fair as DatedStep[], ['delivery'])]);
const undated = plan({ keyDates: {} });
check('a step with no date yet leaves its followers waiting on it', undated.dates.delivery === null && undated.of('delivery').dated?.waiting_on.join() === 'proof,venue', undated.of('delivery').dated);
check('a run far outside the calendar is refused, not dated wrongly', plannedDateIssues(planRun(assignTemplateKeys(fair), {
  keyDates: { start: '2200-12-20' }, values: {}, runnerId: null, inputs, calendar: office, dayOff: 'next',
})).some((issue) => issue.code === 'invalid_date'));

// ── Templates without date rules plan as before ──────────────────────────
const old = templateDocumentSchema.parse({ name: 'Old', items: [{ title: 'A', start_in_days: 1, due_in_days: 5 }, { title: 'B', due_in_days: null }] }).items;
const oldPlan = planRun(assignTemplateKeys(old), { startDate: '2031-03-10', values: {}, runnerId: null });
check('a template without rules is dated as before, weekends included', oldPlan[0].due_date === '2031-03-15' && oldPlan[0].start_date === '2031-03-11' && oldPlan[1].due_date === null
  && !('dated' in oldPlan[0]) && !('date_rule' in oldPlan[0]), oldPlan);
const oldNext = planRun(assignTemplateKeys(old), { startDate: '2031-03-10', values: {}, runnerId: null, dayOff: 'next' });
check('the day-off setting covers its dates too once it is on', oldNext[0].due_date === '2031-03-17' && oldNext[0].dated?.moved_from === '2031-03-15', oldNext[0]);

// ── What a template may not say ──────────────────────────────────────────
const problems = (value: Record<string, unknown>) => templateIssues({ name: 'X', ...value }).map((issue) => `${issue.code} ${issue.path}`);
const one = (item: Record<string, unknown>, more: Record<string, unknown> = {}) => problems({ items: [{ key: 'a', title: 'A', due_in_days: 1 }, { key: 'b', title: 'B', ...item }], ...more });
const refused: [string, string[], string][] = [
  ['an unknown source', one({ date_rule: { from: 'nope' } }), 'unknown_date_source items[1].date_rule.from'],
  ['an unknown limit', one({ date_rule: { from: 'a', not_before: [{ from: 'a' }, { from: 'nope' }] } }), 'unknown_date_source items[1].date_rule.not_before[1].from'],
  ['a step counting from itself', one({ date_rule: { from: 'b' } }), 'date_rule_cycle items[1].date_rule.from'],
  ['a rule and a due day', one({ due_in_days: 3, date_rule: { from: 'a' } }), 'date_rule_conflict items[1].due_in_days'],
  ['a rule and a start day', one({ start_in_days: 3, date_rule: { from: 'a' } }), 'date_rule_conflict items[1].start_in_days'],
  ['a rule and an anchor', one({ anchor: 'start', date_rule: { from: 'a' } }), 'date_rule_conflict items[1].anchor'],
  ['calendar and working days together', one({ date_rule: { from: 'a', calendar_days: 1, days: 1 } }), 'lag_units_conflict items[1].date_rule.calendar_days'],
  ['an unknown lead time', one({ date_rule: { from: 'a', input: { key: 'lead' } } }), 'unknown_input items[1].date_rule.input.key'],
  ['weeks added to calendar days', one({ date_rule: { from: 'a', calendar_days: 1, input: { key: 'lead' } } }, { inputs: [{ key: 'lead', label: 'Lead' }] }), 'input_unit_conflict items[1].date_rule.input.key'],
  ['a key that is a step and a key date', one({ date_rule: { from: 'a' } }, { key_dates: [{ key: 'a', label: 'A' }] }), 'ambiguous_date_source items[1].date_rule.from'],
  ['a subtask as the source', problems({ items: [{ key: 'a', title: 'A', subtasks: [{ key: 'a.1', title: 'S' }] }, { key: 'b', title: 'B', date_rule: { from: 'a.1' } }] }), 'date_source_not_top_level items[1].date_rule.from'],
  ['a negative default', one({}, { inputs: [{ key: 'lead', label: 'Lead', default: -1 }] }), 'invalid_value inputs[0].default'],
  ['part of a day', one({}, { inputs: [{ key: 'lead', label: 'Lead', unit: 'days', default: 1.5 }] }), 'invalid_value inputs[0].default'],
  ['two lead times with one key', one({}, { inputs: [{ key: 'lead', label: 'Lead' }, { key: 'lead', label: 'Lead' }] }), 'duplicate_key inputs[1].key'],
  ['a loop', problems({ items: [{ key: 'a', title: 'A', date_rule: { from: 'c' } }, { key: 'b', title: 'B', date_rule: { from: 'a' } }, { key: 'c', title: 'C', date_rule: { from: 'b' } }] }), 'date_rule_cycle items[0].date_rule.from'],
  ['a loop through a limit', problems({ items: [{ key: 'a', title: 'A', date_rule: { from: 'start', not_before: [{ from: 'b' }] } }, { key: 'b', title: 'B', date_rule: { from: 'a' } }] }), 'date_rule_cycle items[0].date_rule.not_before[0].from'],
];
for (const [label, got, want] of refused) check(`refused: ${label}`, got.includes(want), got);
check('a step dated back from one that waits on it is fine', problems({ items: [
  { key: 'a', title: 'A', date_rule: { from: 'b', weeks: -1 } }, { key: 'b', title: 'B', due_in_days: 20, depends_on: ['a'] }] }).length === 0);
check('counting from a step with no date is a warning, not an error', templateWarnings({ items: [{ key: 'a', title: 'A' }, { key: 'b', title: 'B', date_rule: { from: 'a' } }] }).map((issue) => issue.code).join() === 'date_source_undated');
for (const [label, rule] of Object.entries<Record<string, unknown>>({
  'half a working day': { from: 'a', days: 0.5 }, 'too many decimals': { from: 'a', weeks: 1.234 }, 'too many weeks': { from: 'a', weeks: 521 }, 'not a number': { from: 'a', weeks: Number.NaN },
  'endless weeks': { from: 'a', weeks: Infinity }, 'text for a number': { from: 'a', days: '3' }, 'another property': { from: 'a', months: 1 }, 'no source': { weeks: 1 }, 'a sign of 2': { from: 'a', input: { key: 'lead', sign: 2 } },
})) check(`shape: ${label} is refused`, !templateDocumentSchema.safeParse({ name: 'X', items: [{ title: 'B', date_rule: rule }] }).success);
check('shape: 2.8 weeks and -2.5 weeks are fine', templateDocumentSchema.safeParse({ name: 'X', items: [{ key: 'a', title: 'A' }, { title: 'B', date_rule: { from: 'a', weeks: 2.8, not_before: [{ from: 'a', weeks: -2.5 }] } }] }).success);
const asked = (given: Record<string, number | null>) => runInputs([...inputs, { key: 'must', label: 'Must', unit: 'weeks' }], given);
check('a run needs each required lead time', asked({}).errors.map((e) => `${e.code} ${e.path}`).join() === 'missing_inputs inputs.must' && asked({ must: 0 }).errors.length === 0);
check('a run uses its own value, else the default, else blank', JSON.stringify(asked({ must: 1.5, print_lead: null }).values) === JSON.stringify({ print_lead: 3, dry: null, must: 1.5 }), asked({ must: 1.5 }).values);
check('a run refuses a negative, unknown or broken lead time', asked({ must: -1 }).errors[0]?.code === 'invalid_value' && asked({ must: 1, other: 2 }).errors[0]?.code === 'unknown_input'
  && asked({ must: 1, dry: 1.5 }).errors[0]?.path === 'inputs.dry' && !runTaskTemplateSchema.safeParse({ inputs: { must: '3' } }).success);

// ── A second calculation, written another way ────────────────────────────
// Days are numbers, weeks are whole hundredths, and every working day is
// found by looking at one day after another. It shares no code with the app.
const DAY = 24 * 60 * 60 * 1000;
const num = (date: string) => Date.parse(`${date}T12:00:00Z`) / DAY - 0.5;
const text = (n: number) => { const d = new Date((n + 0.5) * DAY); return [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')].join('-'); };
interface Week { days: boolean[]; closed: Set<number> }
const opened = (week: Week, n: number) => week.days[(((n + 4) % 7) + 7) % 7] && !week.closed.has(n);
const walk = (week: Week, from: number, count: number) => {
  let n = from;
  for (let left = Math.abs(count); left > 0;) { n += Math.sign(count); if (opened(week, n)) left--; }
  return n;
};
const slide = (week: Week, n: number, setting: DayOff) => { let m = n; if (setting !== 'keep') while (!opened(week, m)) m += setting === 'next' ? 1 : -1; return m; };
interface PlainLag { from: string; hundredths: number; days: number; plain: number | null; input: number | null; sign: number }
interface PlainStep { key: string; lag: PlainLag | null; limits: PlainLag[]; offset: number | null }
interface Case { steps: PlainStep[]; inputs: { unit: 'weeks' | 'days'; hundredths: number | null }[]; start: number; week: Week; setting: DayOff; held: Map<string, number>; skipped: Set<string> }

function lagged(c: Case, from: number, lag: PlainLag, setting: DayOff): number {
  const input = lag.input === null ? null : c.inputs[lag.input];
  const extra = input ? lag.sign * (input.hundredths ?? 0) : 0;
  if (lag.plain !== null) return slide(c.week, from + lag.plain + extra / 100, setting);
  const hundredths = lag.hundredths + (input?.unit === 'weeks' ? extra : 0);
  const days = lag.days + (input?.unit === 'days' ? extra / 100 : 0);
  if (hundredths === 0 && days === 0) return slide(c.week, from, setting);
  const firm: DayOff = setting === 'keep' ? 'next' : setting;
  if (hundredths > -100 && hundredths < 100) {
    const worked = c.week.days.filter(Boolean).length;
    const total = worked * hundredths + 100 * days;
    const whole = (total - (total % 100)) / 100;
    return whole === 0 ? slide(c.week, from, setting) : walk(c.week, from, whole);
  }
  const seven = hundredths * 7;
  const landed = slide(c.week, from + (seven - (((seven % 100) + 100) % 100)) / 100, firm);
  return walk(c.week, landed, days);
}
/** Goes round until nothing new is known, instead of following each step to its source. */
function second(c: Case): Map<string, number | null> {
  const dates = new Map<string, number>([['start', c.start]]);
  for (let changed = true; changed;) {
    changed = false;
    for (const step of c.steps) {
      if (dates.has(step.key)) continue;
      if (c.skipped.has(step.key)) {
        const source = step.lag ? dates.get(step.lag.from) : c.start;
        if (source !== undefined) { dates.set(step.key, source); changed = true; }
        continue;
      }
      if (c.held.has(step.key)) { dates.set(step.key, c.held.get(step.key)!); changed = true; continue; }
      if (!step.lag) {
        if (step.offset !== null) { dates.set(step.key, slide(c.week, c.start + step.offset, c.setting)); changed = true; }
        continue;
      }
      const limits = step.limits.filter((limit) => !c.skipped.has(limit.from));
      const known = [step.lag, ...limits].every((lag) => dates.has(lag.from));
      if (!known) continue;
      const all = [lagged(c, dates.get(step.lag.from)!, step.lag, c.setting), ...limits.map((limit) => lagged(c, dates.get(limit.from)!, limit, c.setting === 'keep' ? 'keep' : 'next'))];
      dates.set(step.key, Math.max(...all));
      changed = true;
    }
  }
  return new Map(c.steps.map((step) => [step.key, c.skipped.has(step.key) ? null : dates.get(step.key) ?? null]));
}

// ── Made-up templates ────────────────────────────────────────────────────
const seed = Number(process.env.TEMPLATE_DATES_SEED ?? 20311);
let state = seed >>> 0;
const rnd = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const int = (min: number, max: number) => min + Math.floor(rnd() * (max - min + 1));
const chance = (p: number) => rnd() < p;
const pick = <T>(list: readonly T[]) => list[int(0, list.length - 1)];
const WEEKS = [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [1, 2, 3, 4, 5], [0, 1, 2, 3, 4], [1, 2, 3, 4, 5, 6], [0, 1, 2, 3, 4, 5, 6], [2, 4], [3]];
const starts = ['2031-12-24', '2032-02-27', '2032-02-29', '2028-02-28', '2031-07-04', '2031-01-01', '2036-12-31', '2031-03-30', '2031-10-26'].map(num);

function makeCase(): { c: Case; engine: Parameters<typeof planDates>[0] } {
  const weekdays = pick(WEEKS);
  const start = chance(0.3) ? pick(starts) + int(-3, 3) : num('2030-01-01') + int(0, 3000);
  const holidays = new Set<number>();
  for (let i = int(0, 12); i > 0; i--) holidays.add(start + int(-120, 400));
  if (chance(0.15)) { const from = start + int(0, 60); for (let i = int(5, 40); i > 0; i--) holidays.add(from + i); }
  const inputCount = int(0, 3);
  const leads = Array.from({ length: inputCount }, () => {
    const unit = chance(0.6) ? 'weeks' as const : 'days' as const;
    return { unit, hundredths: chance(0.15) ? null : unit === 'weeks' ? pick([0, 40, 50, 80, 100, 200, 250, 280, int(0, 1200)]) : 100 * int(0, 30) };
  });
  const size = chance(0.05) ? 50 : int(1, 14);
  const order = Array.from({ length: size }, (_, i) => `s${i}`);
  const makeLag = (i: number): PlainLag => {
    const from = i === 0 || chance(0.15) ? 'start' : chance(0.6) ? order[i - 1] : order[int(0, i - 1)];
    const input = leads.length && chance(0.3) ? int(0, leads.length - 1) : null;
    const plain = chance(0.2) && (input === null || leads[input].unit === 'days') ? int(-20, 40) : null;
    return { from, input, plain, sign: chance(0.75) ? 1 : -1, hundredths: plain !== null || chance(0.35) ? 0 : pick([100, 200, -100, 40, -40, 50, 250, -250, 280, int(-400, 900)]), days: plain !== null || chance(0.4) ? 0 : int(-8, 15) };
  };
  const steps: PlainStep[] = order.map((key, i) => (chance(0.12)
    ? { key, lag: null, limits: [], offset: chance(0.1) ? null : int(-15, 60) }
    : { key, lag: makeLag(i), limits: chance(0.35) ? Array.from({ length: int(1, 2) }, () => makeLag(i)) : [], offset: null }));
  const held = new Map<string, number>();
  const skipped = new Set<string>();
  if (chance(0.35)) for (const step of steps) { if (chance(0.12)) held.set(step.key, start + int(-20, 200)); else if (chance(0.15)) skipped.add(step.key); }
  const setting = pick(['next', 'previous', 'keep'] as const);
  const c: Case = { steps, inputs: leads, start, week: { days: [0, 1, 2, 3, 4, 5, 6].map((d) => weekdays.includes(d)), closed: holidays }, setting, held, skipped };
  const lagOf = (lag: PlainLag): DateRule => ({
    from: lag.from, ...(lag.plain !== null ? { calendar_days: lag.plain } : { ...(lag.hundredths ? { weeks: lag.hundredths / 100 } : {}), ...(lag.days ? { days: lag.days } : {}) }),
    ...(lag.input !== null ? { input: { key: `i${lag.input}`, sign: lag.sign as 1 | -1 } } : {}),
  });
  const shuffled = [...steps].sort(() => rnd() - 0.5);
  return {
    c,
    engine: {
      steps: shuffled.map((step) => ({ key: step.key, anchor: 'start', ...(step.lag ? { date_rule: { ...lagOf(step.lag), ...(step.limits.length ? { not_before: step.limits.map(lagOf) } : {}) } } : { due_in_days: step.offset }) })),
      keyDates: { start: text(start) }, inputs: leads.map((lead, i) => ({ key: `i${i}`, label: `Lead ${i}`, unit: lead.unit, required: false })),
      values: Object.fromEntries(leads.map((lead, i) => [`i${i}`, lead.hundredths === null ? null : lead.hundredths / 100])),
      calendar: { weekdays, holidays: [...holidays].map(text) }, dayOff: setting,
      held: new Map([...held].map(([key, n]) => [key, text(n)])), skipped,
    },
  };
}

const wanted = Number(process.env.TEMPLATE_DATES_COUNT ?? 12_000);
const began = Date.now();
let compared = 0;
let undatedSeen = 0;
let limitsWon = 0;
const wrong: Record<string, unknown[]> = {};
const fail = (rule: string, detail: unknown) => { (wrong[rule] ??= []).push(detail); };
for (let n = 0; n < wanted; n++) {
  const { c, engine } = makeCase();
  const got = planDates(engine);
  const expected = second(c);
  for (const step of c.steps) {
    const mine = got.get(step.key)!;
    const theirs = expected.get(step.key) ?? null;
    // The engine dates a step from what it knows while a limit still waits; the second calculation waits too.
    if (theirs === null && mine.waiting_on.length) { undatedSeen++; continue; }
    if (theirs === null && mine.date && engine.steps.length) {
      const chain = [...got.values()].some((date) => date.waiting_on.length);
      if (chain) { undatedSeen++; continue; }
    }
    compared++;
    if (mine.limit !== null) limitsWon++;
    if (mine.date !== (theirs === null ? null : text(theirs))) fail('both calculations agree', { n, seed, step, got: mine, expected: theirs === null ? null : text(theirs), setting: c.setting, inputs: c.inputs, engine: n < 3 ? engine : undefined });
    // The rules that always hold.
    if (!mine.date || c.held.has(step.key)) continue;
    const dayWorked = opened(c.week, num(mine.date));
    if (mine.on_day_off === dayWorked) fail('a day off is told as one', { n, key: step.key, mine });
    if (c.setting !== 'keep' && !dayWorked) fail('with the setting on, no calculated date is a day off', { n, key: step.key, mine, setting: c.setting });
    if (c.setting === 'keep' && !dayWorked && step.lag) {
      const lag = mine.limit === null ? step.lag : step.limits[mine.limit];
      const extra = lag.input === null ? 0 : lag.sign * (c.inputs[lag.input].hundredths ?? 0);
      const byWeek = lag.input !== null && c.inputs[lag.input].unit === 'weeks' ? extra : 0;
      const hundredths = lag.hundredths + byWeek;
      const worked = c.week.days.filter(Boolean).length;
      const comes = Math.abs(hundredths) >= 100 || Math.abs(worked * hundredths + 100 * lag.days + (extra - byWeek)) >= 100;
      if (lag.plain === null && comes) fail('with it off, only the same day and calendar days can be one', { n, step, mine });
    }
  }
  if (n % 20) continue;
  // The same again gives the same; a step moves only what counts on it; leaving steps out is skipping them.
  if (JSON.stringify([...planDates(engine)]) !== JSON.stringify([...got])) fail('the same input gives the same dates', { n });
  const root = pick(c.steps).key;
  const touched = new Set([root]);
  for (let grew = true; grew;) {
    grew = false;
    for (const step of c.steps) if (!touched.has(step.key) && [step.lag, ...step.limits].some((lag) => lag && touched.has(lag.from))) { touched.add(step.key); grew = true; }
  }
  const nudged = planDates({ ...engine, held: new Map([...(engine.held ?? []), [root, text(c.start + int(-50, 300))]]) });
  for (const step of c.steps) if (!touched.has(step.key) && nudged.get(step.key)!.date !== got.get(step.key)!.date) fail('moving a step moves only what counts on it', { n, root, key: step.key });
  const template = engine.steps.map((step) => ({ title: step.key, depends_on: [], subtasks: [], ...step })) as unknown as TemplateTask[];
  const without = withoutSteps(template, new Set(engine.skipped), 'start');
  const left = planDates({ ...engine, steps: without as DatedStep[], skipped: undefined });
  for (const step of without) if (left.get(step.key as string)!.date !== got.get(step.key as string)!.date) fail('leaving a step out dates the rest as skipping it does', { n, key: step.key, left: left.get(step.key as string), got: got.get(step.key as string) });
}
for (const rule of ['both calculations agree', 'a day off is told as one', 'with the setting on, no calculated date is a day off', 'with it off, only the same day and calendar days can be one',
  'the same input gives the same dates', 'moving a step moves only what counts on it', 'leaving a step out dates the rest as skipping it does']) {
  check(`${rule} (${wanted} templates, seed ${seed})`, !wrong[rule], { times: wrong[rule]?.length, first: wrong[rule]?.[0] });
}
check('the made-up templates cover limits that win and steps with no date', limitsWon > 500 && undatedSeen > 50, { limitsWon, undatedSeen });

// A start that is worked back is a working day, and the count is right.
for (let n = 0; n < 2000; n++) {
  const weekdays = pick(WEEKS);
  const due = num('2031-01-01') + int(0, 700);
  const closed = new Set(Array.from({ length: int(0, 8) }, () => due - int(0, 40)));
  const week: Week = { days: [0, 1, 2, 3, 4, 5, 6].map((d) => weekdays.includes(d)), closed };
  const takes = int(1, 30);
  const start = startFromWorkDays(text(due), takes, { weekdays, holidays: [...closed].map(text) })!;
  let count = 0;
  for (let d = num(start); d <= due; d++) if (opened(week, d)) count++;
  if (count !== takes || !opened(week, num(start))) { check('a step starts as many working days back as it takes', false, { due: text(due), takes, start, count }); break; }
}

// The largest template there is: 50 steps in a row, 150 subtasks, in a few milliseconds.
const big = Array.from({ length: 50 }, (_, i) => ({
  key: `t${i}`, title: `Step ${i}`, date_rule: { from: i ? `t${i - 1}` : 'start', weeks: 1, days: 1, not_before: [{ from: 'start', weeks: i }] },
  subtasks: Array.from({ length: 3 }, (_unused, j) => ({ key: `t${i}.${j}`, title: `Part ${j}`, date_rule: { from: `t${i}`, days: -j } })),
}));
const parsed = templateDocumentSchema.parse({ name: 'Big', items: big });
const t0 = cpuMs();
const bigPlan = planRun(parsed.items, { keyDates: { start: '2031-01-06' }, values: {}, runnerId: null, calendar: { weekdays: [1, 2, 3, 4, 5], holidays: Array.from({ length: 366 }, (_, i) => text(num('2031-01-01') + i * 3)) }, dayOff: 'next' });
const ms = cpuMs() - t0;
check('200 tasks and 366 holidays are planned at once', bigPlan.length === 50 && bigPlan.every((task) => task.due_date) && ms < 500 && templateIssues(parsed).length === 0, { ms });

assert.ok(compared > wanted, 'the comparison ran');
if (failures.length) {
  console.error(`template-dates: ${passed} passed, ${failures.length} failed\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
console.log(`template-dates: ${passed} checks passed (${compared} dates in ${wanted} templates compared, ${undatedSeen} waiting, ${((Date.now() - began) / 1000).toFixed(1)} s; 200 tasks in ${ms.toFixed(1)} ms)`);
