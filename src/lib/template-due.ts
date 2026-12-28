import { workCalendar, MONDAY_TO_FRIDAY, addDays, type WorkingDays } from './work-calendar';
import { dateSource, type Draft, type DraftLag, type DraftRule, type DraftSource, type DraftSub } from './template-editor';

/**
 * "When is it due?" as one control. A step is due on, before or after a key
 * date or another step, by weeks, working days, calendar days or a lead time,
 * or several of them added up. The control edits these parts whichever way the
 * template stores them:
 *
 * - days from a key date (anchor and due_in_days), as every template had
 *   before date rules. A step that needs nothing more is still saved so.
 * - a date rule, for everything else.
 *
 * Pure: the screen shows what is here, and the tests check it.
 */

export type LagUnit = 'weeks' | 'days' | 'calendar_days' | 'input';
/** One amount of a lag. count is signed (negative is before); for a lead time it is 1 or -1. */
export interface LagPart { unit: LagUnit; count: number; inputUid?: string }
export type Direction = 'on' | 'after' | 'before';

export const LAG_UNIT_LABEL: Record<Exclude<LagUnit, 'input'>, readonly [string, string]> = {
  weeks: ['week', 'weeks'], days: ['working day', 'working days'], calendar_days: ['calendar day', 'calendar days'],
};

/** Every amount a lag adds up, in the order the engine does: weeks, then days; the lead time last. */
export function partsOf(lag: Pick<DraftLag, 'weeks' | 'days' | 'calendar_days' | 'input'>): LagPart[] {
  return [
    ...(lag.weeks ? [{ unit: 'weeks' as const, count: lag.weeks }] : []),
    ...(lag.days ? [{ unit: 'days' as const, count: lag.days }] : []),
    ...(lag.calendar_days ? [{ unit: 'calendar_days' as const, count: lag.calendar_days }] : []),
    ...(lag.input ? [{ unit: 'input' as const, count: lag.input.sign, inputUid: lag.input.uid }] : []),
  ];
}

/** The lag these amounts make, from this source. Amounts of 0 are left out. */
export function lagOf(from: DraftSource, parts: readonly LagPart[], calendar = false): DraftLag {
  const lag: DraftLag = { from };
  for (const part of parts) {
    if (part.unit === 'input') { if (part.inputUid) lag.input = { uid: part.inputUid, sign: part.count < 0 ? -1 : 1 }; }
    else if (part.count) lag[part.unit] = part.count;
  }
  // A lead time counted in calendar days says so, even with nothing beside it.
  if (calendar && lag.input && lag.weeks === undefined && lag.days === undefined) lag.calendar_days ??= 0;
  return lag;
}

/** Which way it goes, read from its first amount. */
export const directionOf = (parts: readonly LagPart[]): Direction => (parts.length ? (parts[0].count < 0 ? 'before' : 'after') : 'on');

/** The units another amount could be: each once, and calendar days never beside weeks or working days (the engine refuses it). */
export function unitsLeft(parts: readonly LagPart[], own: LagPart | null, inputs: readonly { uid: string; unit: 'weeks' | 'days' }[]): LagUnit[] {
  const others = parts.filter((part) => part !== own);
  const has = (unit: LagUnit) => others.some((part) => part.unit === unit);
  const lead = others.find((part) => part.unit === 'input');
  const leadInDays = !lead || inputs.find((input) => input.uid === lead.inputUid)?.unit === 'days';
  return (['weeks', 'days', 'calendar_days', 'input'] as const).filter((unit) => {
    if (has(unit)) return false;
    if (unit === 'calendar_days') return !has('weeks') && !has('days') && leadInDays;
    if (unit === 'input') return inputsFor(others, inputs).length > 0;
    return !has('calendar_days');
  });
}

/** The lead times that can be added to these amounts: only one in days goes with calendar days. */
export function inputsFor<T extends { unit: 'weeks' | 'days' }>(others: readonly LagPart[], inputs: readonly T[]): T[] {
  return others.some((part) => part.unit === 'calendar_days') ? inputs.filter((input) => input.unit === 'days') : [...inputs];
}

// ── The step ────────────────────────────────────────────────────────────

export interface Due {
  /** What it counts from. Null: no due date. */
  from: DraftSource | null;
  parts: LagPart[];
  /** Lead times count calendar days here (a rule with calendar_days, 0 included). */
  calendar: boolean;
  limits: DraftLag[];
  /** Working days it takes, its due date included. */
  workDays: number | null;
  /** Days from its key date that it starts, on a step dated that way. */
  startInDays: number | null;
}

export function dueOf(step: DraftSub, keyDates: Draft['keyDates']): Due {
  const rule = step.date_rule;
  if (rule) {
    return { from: rule.from, parts: partsOf(rule), calendar: rule.calendar_days !== undefined, limits: rule.not_before ?? [], workDays: rule.work_days ?? null, startInDays: null };
  }
  const anchor = keyDates.find((k) => k.uid === step.anchorUid) ?? keyDates[0];
  const from = dateSource(anchor?.uid ?? '');
  return {
    from: step.due_in_days == null ? null : from,
    parts: step.due_in_days ? [{ unit: 'calendar_days', count: step.due_in_days }] : [],
    calendar: false, limits: [], workDays: null, startInDays: step.start_in_days ?? null,
  };
}

/** Whether days from a key date say all of it. */
const isPlain = (due: Due) => !!due.from?.startsWith('date:') && !due.limits.length && !due.workDays
  && due.parts.every((part) => part.unit === 'calendar_days');

/**
 * The change to the step that makes it due so. A start given as days from a
 * key date only exists on a step dated that way: one that becomes a rule takes
 * the working days there were from its start to its due date.
 */
export function duePatch(step: DraftSub, due: Due, calendar: WorkingDays = MONDAY_TO_FRIDAY): Partial<DraftSub> {
  if (!due.from) return { date_rule: null, due_in_days: null, start_in_days: due.startInDays, anchorUid: anchorOf(step) };
  if (isPlain(due)) {
    return { date_rule: null, anchorUid: due.from.slice(5), due_in_days: due.parts[0]?.count ?? 0, start_in_days: due.startInDays };
  }
  const workDays = due.workDays ?? workDaysOf(step, due.startInDays, calendar);
  const rule: DraftRule = {
    ...lagOf(due.from, due.parts, due.calendar),
    ...(due.limits.length ? { not_before: due.limits } : {}),
    ...(workDays ? { work_days: workDays } : {}),
  };
  return { date_rule: rule, due_in_days: null, start_in_days: null, anchorUid: null };
}

/** The key date a step without a due date keeps for its start. */
const anchorOf = (step: DraftSub) => (step.date_rule?.from.startsWith('date:') ? step.date_rule.from.slice(5) : step.anchorUid);

/** About how many working days lie between a start and a due date given as days from the same key date. */
function workDaysOf(step: DraftSub, start: number | null, calendar: WorkingDays): number | null {
  if (start == null || step.due_in_days == null || step.due_in_days < start) return null;
  // Any Monday will do: the template has no dates of its own.
  const monday = '2031-01-06';
  return Math.max(1, Math.min(365, workCalendar({ weekdays: calendar.weekdays, holidays: [] }).count(monday, addDays(monday, step.due_in_days - start + 1))));
}

// ── In words ────────────────────────────────────────────────────────────

export interface Names {
  source: (from: DraftSource) => string;
  input: (uid: string) => string;
}

const amount = (part: LagPart, names: Names) => {
  if (part.unit === 'input') return `${names.input(part.inputUid ?? '')} lead time`;
  const n = Math.abs(part.count);
  return `${n} ${LAG_UNIT_LABEL[part.unit][n === 1 ? 0 : 1]}`;
};

/** "2 weeks and 3 working days after Sample approved", "Freight lead time less 2 working days before Launch", "Same day as Kickoff". */
export function lagText(lag: { from: DraftSource; parts: readonly LagPart[] }, names: Names): string {
  const [first, ...rest] = lag.parts;
  if (!first) return `Same day as ${names.source(lag.from)}`;
  const sign = Math.sign(first.count);
  const words = rest.reduce((text, part) => `${text} ${Math.sign(part.count) === sign ? 'and' : 'less'} ${amount(part, names)}`, amount(first, names));
  return `${words} ${sign < 0 ? 'before' : 'after'} ${names.source(lag.from)}`;
}

/** The whole rule: when, then its limits. */
export function dueText(due: Due, names: Names): string {
  if (!due.from) return 'No due date';
  const limits = due.limits.map((limit) => {
    const parts = partsOf(limit);
    return parts.length ? lagText({ from: limit.from, parts }, names) : names.source(limit.from);
  });
  return `${lagText({ from: due.from, parts: due.parts }, names)}${limits.length ? `, not before ${limits.join(' or ')}` : ''}`;
}

/** What a step is offered to count from first: the step before it when that one has a date, else the main key date. */
export function suggestedSource(draft: Draft, index: number): DraftSource {
  const before = draft.items[index - 1];
  if (before && (before.date_rule || before.due_in_days != null)) return `step:${before.key}`;
  return dateSource((draft.keyDates.find((k) => k.main) ?? draft.keyDates[0]).uid);
}

/** Steps a step cannot count from: itself, and those that count from it, through limits too. */
export function countsFrom(draft: Draft, key: string): Set<string> {
  const out = new Set([key]);
  for (let grew = true; grew;) {
    grew = false;
    for (const task of draft.items) {
      if (out.has(task.key) || !task.date_rule) continue;
      if ([task.date_rule, ...(task.date_rule.not_before ?? [])].some((lag) => lag.from.startsWith('step:') && out.has(lag.from.slice(5)))) { out.add(task.key); grew = true; }
    }
  }
  return out;
}
