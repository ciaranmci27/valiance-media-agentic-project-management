import { browserTimeZone, dayKeyIn } from './time-zone';
import type { PortalData } from './types';

type ScheduleDates = Pick<PortalData['project'], 'start_date' | 'due_date' | 'status'>;

function calendarDay(value: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : null;
}

/** The API defaults to UTC calendar days, independent of the host's time zone and DST. */
export function portalSchedule(project: ScheduleDates, visible: boolean, today = new Date().toISOString().slice(0, 10)) {
  const start = visible ? calendarDay(project.start_date) : null;
  const due = visible ? calendarDay(project.due_date) : null;
  const status = visible ? project.status : null;
  const reversed = start && due && start > due;
  const dates = { start_date: reversed ? null : start, due_date: reversed ? null : due, status };
  const days_remaining = due && !reversed ? (Date.parse(due) - Date.parse(today)) / 86_400_000 : null;
  const percent = start && due && due > start
    ? Math.min(100, Math.max(0, Math.floor(100 * (Date.parse(today) - Date.parse(start)) / (Date.parse(due) - Date.parse(start)))))
    : null;
  const is_overdue = status !== 'completed' && days_remaining !== null && days_remaining < 0;
  return { dates, progress: { percent, days_remaining, is_overdue } };
}

/** The browser gets only visible dates. Use the visitor's day for date-only deadlines. */
export function visitorProgress(project: ScheduleDates, now = new Date(), zone = browserTimeZone()) {
  return portalSchedule(project, true, dayKeyIn(now, zone)).progress;
}
