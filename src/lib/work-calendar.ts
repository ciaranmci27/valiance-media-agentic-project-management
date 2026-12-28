import { DATE_YEAR_MAX, DATE_YEAR_MIN } from './schemas/shared';

/** Calendar days and working days, as plain dates (YYYY-MM-DD, no time zone). */

const DAY_MS = 86_400_000;

export const dayNumber = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};
export const fromDayNumber = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export function addDays(date: string, days: number): string {
  return fromDayNumber(dayNumber(date) + days);
}

/** Days from a to b (b - a). */
export function daysBetween(a: string, b: string): number {
  return dayNumber(b) - dayNumber(a);
}

/** 0 Sunday to 6 Saturday. */
export function weekdayOf(date: string): number {
  return new Date(dayNumber(date) * DAY_MS).getUTCDay();
}

/** Which days are worked: weekdays (Sunday is 0) less the holidays. */
export interface WorkingDays { weekdays: number[]; holidays: string[] }
export const MONDAY_TO_FRIDAY: WorkingDays = { weekdays: [1, 2, 3, 4, 5], holidays: [] };

// Calendar arithmetic uses date-only UTC days. Whole weeks and a holiday index
// keep even a very distant deadline from requiring a walk through every day.
const built = new WeakMap<WorkingDays, WorkCalendar>();
export type WorkCalendar = ReturnType<typeof buildCalendar>;
/** The arithmetic of one calendar, built once for as long as that object is around. Do not change a calendar after using it. */
export function workCalendar(calendar: WorkingDays): WorkCalendar {
  let made = built.get(calendar);
  if (!made) built.set(calendar, made = buildCalendar(calendar));
  return made;
}

const FIRST_DAY = dayNumber(`${DATE_YEAR_MIN}-01-01`);
const LAST_DAY = dayNumber(`${DATE_YEAR_MAX}-12-31`);
/** Day 0 is Thursday, 1 January 1970. */
const weekdayAt = (day: number) => (((day + 4) % 7) + 7) % 7;

// Dates become day numbers once on the way in and out: a list of started work asks this thousands of times.
function buildCalendar({ weekdays, holidays }: WorkingDays) {
  const week = new Set(weekdays);
  const daysOff = [...new Set(holidays)].map(dayNumber).filter((day) => week.has(weekdayAt(day))).sort((a, b) => a - b);
  const off = new Set(daysOff);
  const worked = (day: number) => week.has(weekdayAt(day)) && !off.has(day);
  function holidaysBefore(day: number) {
    let low = 0;
    let high = daysOff.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (daysOff[mid] < day) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  // Working days in [start, end). Used for both planned gaps and durations.
  function between(start: number, end: number) {
    const span = end - start;
    if (!(span > 0)) return 0;
    let days = Math.floor(span / 7) * week.size;
    const first = weekdayAt(start);
    for (let i = 0; i < span % 7; i++) if (week.has((first + i) % 7)) days++;
    return days - holidaysBefore(end) + holidaysBefore(start);
  }

  // The first offset in [low, high] that has gone through n working days. Null: none has.
  function reach(low: number, high: number, n: number, through: (offset: number) => number) {
    if (!(low <= high) || through(high) < n) return null;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (through(mid) >= n) high = mid;
      else low = mid + 1;
    }
    return low;
  }
  const farthest = (n: number) => Math.ceil((n + daysOff.length) / week.size) * 7;

  // Return the nth working day strictly after the supplied date.
  function after(date: string, n: number) {
    const day = dayNumber(date);
    const offset = reach(n, Math.min(LAST_DAY - day, farthest(n)), n, (offset) => between(day + 1, day + offset + 1));
    return offset === null ? null : fromDayNumber(day + offset);
  }

  // The nth working day strictly before the supplied date.
  function before(date: string, n: number) {
    const day = dayNumber(date);
    const offset = reach(n, Math.min(day - FIRST_DAY, farthest(n)), n, (offset) => between(day - offset, day));
    return offset === null ? null : fromDayNumber(day - offset);
  }

  const count = (start: string, end: string) => between(dayNumber(start), dayNumber(end));
  const isWorkday = (date: string) => worked(dayNumber(date));
  return { after, before, count, isWorkday, weekLength: week.size };
}
