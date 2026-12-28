import { z } from 'zod';
import { isApiDate } from './schemas/shared';
import { addDays, workCalendar, type WorkingDays } from './work-calendar';

/**
 * The dates of a template whose steps count from each other.
 *
 * A step's date_rule names what it counts from (another step, or a key date)
 * and how far: whole or part weeks and working days, or plain calendar days,
 * plus or minus a lead time the run fills in. not_before adds limits: the
 * latest of the rule and its limits wins.
 *
 * The arithmetic, in order:
 * 1. The template's weeks and a lead time in weeks are added up first.
 * 2. Weeks move on the calendar, whole days only (rounded down), then land on
 *    a working day. Working days are counted from there.
 * 3. Under one week, weeks are not calendar time: they become working days,
 *    the part of a working week they are, rounded towards zero.
 * 4. No lag at all, or one that comes to less than a working day, is the same
 *    date.
 *
 * The day-off setting says where a date that lands on a day off goes: the next
 * working day, the previous one, or it stays. It covers the same-day case and
 * calendar days too. A limit never moves back (that would break it), and weeks
 * never stay on a day off. Key dates and dates a person set stay as entered.
 *
 * Pure and client-safe: the server, the screens and the demo use this code.
 */

export const DAY_OFF_SETTINGS = ['next', 'previous', 'keep'] as const;
/** Where a calculated date goes when it lands on a day off. */
export type DayOff = (typeof DAY_OFF_SETTINGS)[number];

export const INPUT_UNITS = ['weeks', 'days'] as const;
export type InputUnit = (typeof INPUT_UNITS)[number];

export const TEMPLATE_INPUTS_MAX = 20;
export const DATE_LIMITS_MAX = 10;
export const LAG_WEEKS_MAX = 520;
export const LAG_DAYS_MAX = 3650;
export const WORK_DAYS_MAX = 365;

/** Every plain object already answers to "constructor", so no fill-in, key date, role or lead time may be called that. */
export const TEMPLATE_KEY = /^(?!constructor$)[a-z][a-z0-9_]{0,39}$/;
const SOURCE = /^[a-z0-9][a-z0-9_.-]{0,63}$/;

/** At most two decimals, read past what a computer adds (2.8 is 2.8000000000000003 after some sums). */
const twoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const weeks = (min: number) => z.number()
  .min(min, `Weeks are ${LAG_WEEKS_MAX} at most`).max(LAG_WEEKS_MAX, `Weeks are ${LAG_WEEKS_MAX} at most`)
  .refine(twoDecimals, 'Weeks have two decimals at most, such as 2.5');
const days = (min: number) => z.number().int('Days are whole numbers')
  .min(min, `Days are ${LAG_DAYS_MAX} at most`).max(LAG_DAYS_MAX, `Days are ${LAG_DAYS_MAX} at most`);

const lagFields = {
  /** A step's key, or a key date's. */
  from: z.string().regex(SOURCE, 'from is the key of a step or a key date'),
  /** Calendar weeks, then the day-off setting. Part weeks are fine; negative is before. */
  weeks: weeks(-LAG_WEEKS_MAX).optional(),
  /** Working days, counted after the weeks. Negative is before. */
  days: days(-LAG_DAYS_MAX).optional(),
  /** Calendar days, holidays and weekends included. Never together with weeks or days. */
  calendar_days: days(-LAG_DAYS_MAX).optional(),
  /** A lead time the run fills in, added (sign 1) or taken off (sign -1). */
  input: z.object({
    key: z.string().regex(TEMPLATE_KEY, 'input.key is the key of one of inputs'),
    sign: z.union([z.literal(1), z.literal(-1)]).default(1),
  }).strict().optional(),
};

export const dateLimitSchema = z.object(lagFields).strict();
export const dateRuleSchema = z.object({
  ...lagFields,
  /** Never before these: the latest of the rule and its limits wins. */
  not_before: z.array(dateLimitSchema).max(DATE_LIMITS_MAX, `A step has ${DATE_LIMITS_MAX} limits at most`).optional(),
  /** How many working days the step takes, its due date included. Sets its start date. */
  work_days: z.number().int().min(1).max(WORK_DAYS_MAX).optional(),
}).strict();

export const templateInputSchema = z.object({
  key: z.string().regex(TEMPLATE_KEY, 'An input key is lowercase letters, numbers and underscores, starting with a letter'),
  label: z.string().trim().min(1, 'Every lead time needs a label').max(60),
  /** weeks, or days (working days, or calendar days in a rule that counts them). */
  unit: z.enum(INPUT_UNITS).default('weeks'),
  /** What a run uses when it does not say. */
  default: z.number().nullable().optional(),
  /** Default true: a run must have a value (its own or the default). false: left blank it counts as 0. */
  required: z.boolean().optional(),
}).strict();

export const dayOffSchema = z.enum(DAY_OFF_SETTINGS);
const inputValues = { weeks: weeks(0), days: days(0) };

export type DateLimit = z.infer<typeof dateLimitSchema>;
export type DateRule = z.infer<typeof dateRuleSchema>;
export type TemplateInput = z.infer<typeof templateInputSchema>;

/** Why a lead time's value cannot be used, or null. */
export function inputValueError(input: Pick<TemplateInput, 'label' | 'unit'>, value: number): string | null {
  if (typeof value === 'number' && value < 0) return `${input.label} cannot be negative`;
  const parsed = inputValues[input.unit ?? 'weeks'].safeParse(value);
  return parsed.success ? null : `${input.label}: ${parsed.error.issues[0].message}`;
}

/** Each lead time's value: the run's, else the template's default, else null (blank). */
export function inputValuesOf(inputs: readonly TemplateInput[] | null | undefined, given: Readonly<Record<string, number | null>> = {}): Record<string, number | null> {
  return Object.fromEntries((inputs ?? []).map((input) => [input.key, given[input.key] ?? input.default ?? null]));
}

/** The lead times a run must still fill in. */
export function missingInputs(inputs: readonly TemplateInput[] | null | undefined, values: Readonly<Record<string, number | null>>): TemplateInput[] {
  return (inputs ?? []).filter((input) => input.required !== false && values[input.key] == null);
}

/** Adding 2.8 and -2 gives 0.7999999999999998: read as 0.8. */
const clean = (value: number) => Math.round(value * 10_000) / 10_000;

/** A step as the engine reads it. */
export interface DatedStep {
  key: string;
  date_rule?: DateRule | null;
  /** Without a rule: days from this key date, or no date. */
  anchor?: string | null;
  due_in_days?: number | null;
}

export interface StepDate {
  /** Its date: what a person set or what happened (held), else what its rule says. Null: not known yet. */
  date: string | null;
  /** What its rule says, whatever is held. */
  rule_date: string | null;
  /** The date before the day-off setting moved it, when it did. */
  moved_from: string | null;
  /** Its date is not a working day (kept, or set by a person). */
  on_day_off: boolean;
  /** The limit that set the date (its place in not_before), or null. */
  limit: number | null;
  /** The held date is before a limit, whose date this is. */
  breaks_limit: string | null;
  /** What it counts from that has no date yet, its limits included. */
  waiting_on: string[];
  /** Its rule leads past the dates the app supports. */
  out_of_range: boolean;
  /** Lead times it counts that are blank, so count as 0. */
  blank_inputs: string[];
  skipped: boolean;
}

export interface DatePlanInput {
  steps: readonly DatedStep[];
  /** Key dates by key. */
  keyDates: Readonly<Record<string, string>>;
  inputs?: readonly TemplateInput[] | null;
  /** The run's lead times by key (missing: the default). */
  values?: Readonly<Record<string, number | null>>;
  calendar: WorkingDays;
  dayOff: DayOff;
  /** Dates that hold whatever the rule says: set by a person, or when the step was really finished. Later steps count from them. */
  held?: ReadonlyMap<string, string>;
  /** Steps left out. What counted from one counts from what it counted from; a limit on one is ignored. */
  skipped?: ReadonlySet<string>;
}

type Landing = { date: string; moved_from: string | null } | null;

/** One lag from one date. Null: beyond the calendar the app supports. */
export function lagDate(
  from: string,
  lag: Pick<DateLimit, 'weeks' | 'days' | 'calendar_days' | 'input'>,
  options: { calendar: WorkingDays; dayOff: DayOff; input?: Pick<TemplateInput, 'unit'> | null; value?: number | null },
): Landing {
  if (!isApiDate(from)) return null;
  const work = workCalendar(options.calendar);
  const land = (date: string, setting: DayOff): Landing => {
    if (!isApiDate(date)) return null;
    if (setting === 'keep' || work.isWorkday(date)) return { date, moved_from: null };
    const to = setting === 'next' ? work.after(date, 1) : work.before(date, 1);
    return to ? { date: to, moved_from: date } : null;
  };
  const step = (date: string, n: number): Landing => {
    const to = n > 0 ? work.after(date, n) : work.before(date, -n);
    return to ? { date: to, moved_from: null } : null;
  };
  const extra = lag.input ? lag.input.sign * (options.value ?? 0) : 0;
  if (lag.calendar_days !== undefined) return land(addDays(from, lag.calendar_days + extra), options.dayOff);
  const inWeeks = (options.input?.unit ?? 'weeks') === 'weeks';
  const weekCount = clean((lag.weeks ?? 0) + (inWeeks ? extra : 0));
  const dayCount = (lag.days ?? 0) + (inWeeks ? 0 : extra);
  if (!weekCount && !dayCount) return land(from, options.dayOff);
  // Weeks always land on a working day, whichever way the setting goes.
  const weekSetting = options.dayOff === 'keep' ? 'next' : options.dayOff;
  if (Math.abs(weekCount) < 1) {
    const n = Math.trunc(clean(work.weekLength * weekCount + dayCount));
    return n ? step(from, n) : land(from, options.dayOff);
  }
  const landed = land(addDays(from, Math.floor(clean(weekCount * 7))), weekSetting);
  return landed && dayCount ? step(landed.date, dayCount) : landed;
}

/**
 * Every step's date. Steps are worked out from what they count from, so their
 * order does not matter. A loop (templateIssues refuses one) gives no date.
 */
export function planDates(plan: DatePlanInput): Map<string, StepDate> {
  const steps = new Map(plan.steps.map((step) => [step.key, step]));
  const inputs = new Map((plan.inputs ?? []).map((input) => [input.key, input]));
  const values = inputValuesOf(plan.inputs, plan.values);
  const work = workCalendar(plan.calendar);
  const out = new Map<string, StepDate>();
  const open = new Set<string>();

  const sourceDate = (key: string): string | null => {
    const step = steps.get(key);
    if (!step) return plan.keyDates[key] ?? null;
    if (!plan.skipped?.has(key)) return dateOf(key).date;
    // A skipped step passes on what it counted from, through as many as were skipped.
    if (open.has(key)) return null;
    open.add(key);
    const from = step.date_rule ? sourceDate(step.date_rule.from) : plan.keyDates[step.anchor ?? ''] ?? null;
    open.delete(key);
    return from;
  };
  const landing = (lag: DateLimit, dayOff: DayOff): Landing => {
    const from = sourceDate(lag.from);
    return from ? lagDate(from, lag, {
      calendar: plan.calendar, dayOff,
      ...(lag.input ? { input: inputs.get(lag.input.key), value: values[lag.input.key] } : {}),
    }) : null;
  };

  function dateOf(key: string): StepDate {
    const known = out.get(key);
    if (known) return known;
    const nothing: StepDate = { date: null, rule_date: null, moved_from: null, on_day_off: false, limit: null, breaks_limit: null, waiting_on: [], out_of_range: false, blank_inputs: [], skipped: false };
    if (open.has(key)) return nothing;
    const step = steps.get(key)!;
    if (plan.skipped?.has(key)) {
      const skipped = { ...nothing, skipped: true };
      out.set(key, skipped);
      return skipped;
    }
    open.add(key);
    const rule = step.date_rule;
    let landed: Landing = null;
    let limit: number | null = null;
    let latest: string | null = null;
    let beyond = false;
    const waiting = new Set<string>();
    if (rule) {
      landed = landing(rule, plan.dayOff);
      const lost = (lag: DateLimit, at: Landing) => {
        if (at) return;
        if (sourceDate(lag.from)) beyond = true;
        else waiting.add(lag.from);
      };
      lost(rule, landed);
      for (const [index, lag] of (rule.not_before ?? []).entries()) {
        if (plan.skipped?.has(lag.from)) continue;
        const at = landing(lag, plan.dayOff === 'keep' ? 'keep' : 'next');
        lost(lag, at);
        if (!at) continue;
        if (!latest || at.date > latest) latest = at.date;
        // A limit alone is not a date: what the step counts from has to be known.
        if (landed && at.date > landed.date) { landed = at; limit = index; }
      }
    } else if (step.due_in_days != null) {
      const from = plan.keyDates[step.anchor ?? ''];
      landed = from ? lagDate(from, { calendar_days: step.due_in_days }, { calendar: plan.calendar, dayOff: plan.dayOff }) : null;
      beyond = !!from && !landed;
    }
    open.delete(key);
    const held = plan.held?.get(key) ?? null;
    const date = held ?? landed?.date ?? null;
    const lags = rule ? [rule, ...(rule.not_before ?? []).filter((lag) => !plan.skipped?.has(lag.from))] : [];
    const result: StepDate = {
      date,
      rule_date: landed?.date ?? null,
      moved_from: held ? null : landed?.moved_from ?? null,
      on_day_off: !!date && !work.isWorkday(date),
      limit,
      breaks_limit: held && latest && held < latest ? latest : null,
      waiting_on: [...waiting],
      out_of_range: beyond,
      blank_inputs: [...new Set(lags.flatMap((lag) => (lag.input && values[lag.input.key] == null ? [lag.input.key] : [])))],
      skipped: false,
    };
    out.set(key, result);
    return result;
  }
  for (const step of plan.steps) dateOf(step.key);
  return out;
}

/** The first of work_days working days that end on the due date. */
export function startFromWorkDays(due: string, workDays: number, calendar: WorkingDays): string | null {
  const work = workCalendar(calendar);
  // A due date that is a day off is not one of the working days.
  const back = work.isWorkday(due) ? workDays - 1 : workDays;
  return back ? work.before(due, back) : due;
}

/**
 * The steps whose own date counts from these, and theirs, and so on (what
 * "skip these too" adds). It goes no further than a step in stop: one with a
 * date of its own, or finished, stays, and so does what counts from it.
 */
export function followersOf(steps: readonly DatedStep[], keys: Iterable<string>, stop?: ReadonlySet<string>): Set<string> {
  const from = new Set(keys);
  const out = new Set<string>();
  for (let grew = true; grew;) {
    grew = false;
    for (const step of steps) {
      if (!step.date_rule || out.has(step.key) || from.has(step.key) || stop?.has(step.key)) continue;
      if (from.has(step.date_rule.from) || out.has(step.date_rule.from)) { out.add(step.key); grew = true; }
    }
  }
  return out;
}

/** The setting that applies: the template's, else the project's, else the workspace's; else next for a template with date rules, and no change for one without. */
export function dayOffFor(settings: { template?: DayOff | null; project?: DayOff | null; workspace?: DayOff | null; hasRules: boolean }): DayOff {
  return settings.template ?? settings.project ?? settings.workspace ?? (settings.hasRules ? 'next' : 'keep');
}
