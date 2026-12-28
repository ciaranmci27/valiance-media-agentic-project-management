import { z } from 'zod';
import type { ScheduleCalendar } from './project-scheduling';
import { calendarDate } from './schemas/shared';
import { dayOffSchema, type DayOff } from './template-dates';
import { MONDAY_TO_FRIDAY, type WorkingDays } from './work-calendar';

/**
 * The workspace's working days (business_settings.working_calendar): which
 * weekdays are worked, the holidays, and where a date a template works out
 * goes when it lands on a day off. A project uses them until it sets its own.
 */
export const HOLIDAYS_MAX = 366;
export const weekdaysSchema = z.array(z.number().int().min(0).max(6)).min(1).max(7).refine((days) => new Set(days).size === days.length, 'List each weekday once');
export const holidaysSchema = z.array(calendarDate).max(HOLIDAYS_MAX);

export const workspaceDaysSchema = z.object({
  weekdays: weekdaysSchema,
  holidays: holidaysSchema.default([]).transform((dates) => [...new Set(dates)].sort()),
  /** Null: next working day in a template whose steps have date rules, no change in one without. */
  day_off: dayOffSchema.nullable().default(null),
}).strict();
export type WorkspaceDays = z.output<typeof workspaceDaysSchema>;

/** The answer of GET /api/workspace/working-days and its API twin. calendar is null until someone sets it. */
export interface WorkspaceDaysView { ready: boolean; calendar: WorkspaceDays | null }

export const NO_WORKSPACE_DAYS: WorkspaceDays = { ...MONDAY_TO_FRIDAY, day_off: null };

/** The calendar a project's dates follow: its own days, or the workspace's. Null: nobody set either (Monday to Friday, no holidays). */
export function projectDays(project: ScheduleCalendar | null | undefined, workspace: WorkspaceDays | null | undefined): ScheduleCalendar | null {
  if (!project && !workspace) return null;
  if (!project || project.use_workspace_days) return { ...(workspace ?? NO_WORKSPACE_DAYS), policy: project?.policy ?? 'warn' };
  return { ...project, day_off: project.day_off ?? workspace?.day_off ?? null };
}

export function sameDays(a: WorkingDays & { day_off?: DayOff | null }, b: WorkingDays & { day_off?: DayOff | null }): boolean {
  const key = (value: typeof a) => JSON.stringify([[...value.weekdays].sort(), [...value.holidays].sort(), value.day_off ?? null]);
  return key(a) === key(b);
}

const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** "Monday to Friday, 3 holidays". */
export function daysSummary({ weekdays, holidays }: WorkingDays): string {
  // Monday first, so a week that runs into Sunday reads as one stretch.
  const order = [1, 2, 3, 4, 5, 6, 0].filter((day) => weekdays.includes(day));
  const at = (day: number) => (day + 6) % 7;
  const run = order.length > 2 && order.every((day, i) => !i || at(day) === at(order[i - 1]) + 1);
  const days = order.length === 7 ? 'Every day' : run ? `${NAMES[order[0]]} to ${NAMES[order[order.length - 1]]}`
    : order.map((day) => NAMES[day]).join(', ').replace(/, ([^,]*)$/, ' and $1');
  return holidays.length ? `${days}, ${holidays.length} ${holidays.length === 1 ? 'holiday' : 'holidays'}` : `${days}, no holidays`;
}
