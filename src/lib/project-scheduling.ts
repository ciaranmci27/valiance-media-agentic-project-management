import { addDays, daysBetween, weekdayOf } from './schedules';
import { DATE_YEAR_MAX, isApiDate as isDate } from './schemas/shared';
import type { Task } from './types';

export type ScheduleTask = Pick<Task, 'id' | 'title' | 'status' | 'due_date' | 'blocked_by_ids' | 'start_date' | 'fixed_date' | 'buffer_days' | 'milestone'>;
export interface ScheduleCalendar {
  /** Sunday is 0, as in recurring schedules. */
  weekdays: number[];
  holidays: string[];
  policy: 'warn' | 'consume' | 'preserve';
}

export const defaultCalendar: ScheduleCalendar = { weekdays: [1, 2, 3, 4, 5], holidays: [], policy: 'warn' };

type Dates = { id: string; start_date: string | null; due_date: string | null };
type Issue = { id: string; reason: string };
type Preview = { moves: (Dates & Issue)[]; conflicts: Issue[] };

export function taskReadiness(task: ScheduleTask, tasks: ScheduleTask[], today: string): 'ready' | 'blocked' | 'waiting' | 'done' | 'unknown' {
  if (task.status === 'done') return 'done';
  if (task.blocked_by_ids.length) {
    const pending = new Set(task.blocked_by_ids);
    for (const other of tasks) {
      if (!pending.delete(other.id)) continue;
      if (other.status !== 'done') return 'blocked';
      if (!pending.size) break;
    }
    if (pending.size) return 'unknown';
  }
  if (task.start_date && (!isDate(task.start_date) || !isDate(today))) return 'unknown';
  return task.start_date && task.start_date > today ? 'waiting' : 'ready';
}

// Calendar arithmetic uses date-only UTC days. Whole weeks and a holiday index
// keep even a very distant deadline from requiring a walk through every day.
function workCalendar({ weekdays, holidays }: ScheduleCalendar) {
  const week = new Set(weekdays);
  const daysOff = [...new Set(holidays)].filter(date => week.has(weekdayOf(date))).sort();
  function holidaysBefore(date: string) {
    let low = 0;
    let high = daysOff.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (daysOff[mid] < date) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  // Working days in [start, end). Used for both planned gaps and durations.
  function count(start: string, end: string) {
    const span = daysBetween(start, end);
    if (span <= 0) return 0;
    let days = Math.floor(span / 7) * week.size;
    const first = weekdayOf(start);
    for (let i = 0; i < span % 7; i++) if (week.has((first + i) % 7)) days++;
    return days - holidaysBefore(end) + holidaysBefore(start);
  }

  // Return the nth working day strictly after the supplied date.
  function after(date: string, n: number) {
    const limit = daysBetween(date, `${DATE_YEAR_MAX}-12-31`);
    let low = n;
    let high = Math.min(limit, Math.ceil((n + daysOff.length) / week.size) * 7);
    const through = (offset: number) => {
      const end = addDays(date, offset);
      return count(date, end) + Number(isWorkday(end)) - Number(isWorkday(date));
    };
    if (low > high || through(high) < n) return null;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (through(mid) >= n) high = mid;
      else low = mid + 1;
    }
    return addDays(date, low);
  }

  const off = new Set(daysOff);
  const isWorkday = (date: string) => week.has(weekdayOf(date)) && !off.has(date);
  function duration(task: ScheduleTask) {
    return task.start_date && task.due_date
      ? count(task.start_date, task.due_date) + Number(isWorkday(task.due_date)) : 1;
  }
  return { after, count, isWorkday, duration };
}

function validRange({ start_date: start, due_date: end }: Pick<ScheduleTask, 'start_date' | 'due_date'>) {
  return (start == null || isDate(start)) && (end === null || isDate(end)) && (!start || !end || start <= end);
}

// A drag and a keyboard nudge both move the visible anchor, preserving
// working duration. Explicit deadlines may fall on nonworking days.
export function shiftTaskDates(task: ScheduleTask, target: string, calendar: ScheduleCalendar) {
  if (!validRange(task) || !isDate(target) || !calendar.weekdays.length || (!task.start_date && !task.due_date)) return null;
  if (!task.start_date) return { start_date: null, due_date: target };
  if (!task.due_date) return { start_date: target, due_date: null };
  const work = workCalendar(calendar);
  const duration = work.duration(task);
  if (!duration && task.start_date !== task.due_date) return null;
  const remaining = duration - Number(work.isWorkday(target));
  const due = remaining > 0 ? work.after(target, remaining) : target;
  return due ? { start_date: target, due_date: due } : null;
}

/**
 * Preview one explicit date edit plus downstream changes, in dependency order.
 * Pass only current, accessible tasks from one project. Missing predecessors
 * stay unknown. A warning never authorizes a downstream write.
 */
export function previewSchedule(tasks: ScheduleTask[], change: Dates, calendar: ScheduleCalendar): Preview {
  const { id } = change;
  const reject = (reason: string): Preview => ({ moves: [], conflicts: [{ id, reason }] });
  const byId = new Map(tasks.map(task => [task.id, task]));
  const root = byId.get(id);
  if (!root) return reject('This task is unavailable.');
  if (byId.size !== tasks.length) return reject('The schedule contains duplicate tasks.');
  if (root.fixed_date) return reject('This date is fixed. Remove the hold before changing it.');
  if (root.status === 'done') return reject('Completed work stays on its original dates.');
  if (!validRange(change)) return reject('Choose valid dates with the finish on or after the start.');
  if (!calendar.weekdays.length || calendar.weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)
    || !calendar.holidays.every(isDate) || !['warn', 'consume', 'preserve'].includes(calendar.policy)) {
    return reject('Check the working days, holidays and scheduling policy.');
  }
  const work = workCalendar(calendar);
  const dependents = new Map<string, ScheduleTask[]>();
  for (const task of tasks) {
    for (const blocker of new Set(task.blocked_by_ids)) {
      const next = dependents.get(blocker) ?? [];
      next.push(task);
      dependents.set(blocker, next);
    }
  }

  // Only predecessors inside the affected graph have to be visited. An
  // outside predecessor still constrains the dates at a join.
  const affected = new Set([id]);
  for (const key of affected) for (const child of dependents.get(key) ?? []) affected.add(child.id);
  const waiting = new Map<string, number>();
  const queue: ScheduleTask[] = [];
  for (const key of affected) {
    const task = byId.get(key)!;
    const count = new Set(task.blocked_by_ids.filter(parent => affected.has(parent))).size;
    waiting.set(key, count);
    if (!count) queue.push(task);
  }
  for (const task of queue) {
    for (const child of dependents.get(task.id) ?? []) {
      const left = waiting.get(child.id)! - 1;
      waiting.set(child.id, left);
      if (!left) queue.push(child);
    }
  }
  if (queue.length !== affected.size) return reject('A dependency loop prevents scheduling. Check the blocking tasks.');

  const preview: Preview = { moves: [{ id, start_date: change.start_date, due_date: change.due_date, reason: 'Requested dates' }], conflicts: [] };
  const proposed = new Map<string, Dates>([[id, change]]);
  for (const task of queue) {
    if (!task.blocked_by_ids.length) continue;
    const conflict = (reason: string) => preview.conflicts.push({ id: task.id, reason });
    const current = task === root ? change : task;
    const first = current.start_date ?? current.due_date;
    const buffer = task.buffer_days ?? 0;
    if (!validRange(current) || !first || !Number.isSafeInteger(buffer) || buffer < 0) {
      conflict('Check the task dates and required waiting days.');
      continue;
    }

    let before = '';
    let finish = '';
    for (const parent of task.blocked_by_ids) {
      const prior = byId.get(parent);
      const next = proposed.get(parent) ?? prior;
      if (!next?.due_date || !validRange(next)) {
        finish = '';
        break;
      }
      if (next.due_date > finish) finish = next.due_date;
      if (prior?.due_date && isDate(prior.due_date) && prior.due_date > before) before = prior.due_date;
    }
    if (!finish) {
      conflict('A prerequisite is unavailable or has no valid finish date.');
      continue;
    }

    // The buffer is a required wait on the receiving task. Preserving slack
    // keeps any longer gap after the latest predecessor, without adding it twice.
    const gap = before && before < first ? work.count(before, first) - Number(work.isWorkday(before)) : 0;
    const wait = calendar.policy === 'preserve' ? Math.max(buffer, gap) : buffer;
    const earliest = work.after(finish, wait + 1);
    if (!earliest) {
      conflict('The next working day is beyond the calendar range.');
      continue;
    }
    if (first >= earliest) continue;
    if (task === root) {
      conflict('A prerequisite requires a start on or after ' + earliest + '.');
      continue;
    }

    // One-sided dates stay one-sided. A deadline alone sets no task duration.
    const duration = work.duration(task);
    if (!duration && task.start_date !== task.due_date) {
      conflict('This range contains no working days. Check the intended duration.');
      continue;
    }
    const last = duration > 1 ? work.after(earliest, duration - 1) : earliest;
    if (!last) {
      conflict('The finish is beyond the calendar range.');
      continue;
    }
    const hold = task.fixed_date ? 'Fixed date' : task.status === 'done' ? 'Completed work'
      : task.status === 'in_progress' || task.status === 'in_review' ? 'Work already started' : null;
    if (hold) {
      conflict(hold + '. Earliest feasible ' + (task.due_date ? 'finish ' : 'start ') + last + '.');
      continue;
    }
    const move = {
      id: task.id, start_date: task.start_date ? earliest : null, due_date: task.due_date ? last : null,
      reason: 'After ' + finish + (wait ? ' with ' + wait + (wait === 1 ? ' working day' : ' working days') + ' between tasks.' : ' on the next working day.'),
    };
    proposed.set(task.id, move);
    if (calendar.policy === 'warn') conflict('Check the handoff. Earliest feasible ' + (task.due_date ? 'finish ' : 'start ') + last + '.');
    else preview.moves.push(move);
  }
  return preview;
}

export function wouldBlockItself(id: string, predecessors: string[], tasks: Pick<ScheduleTask, 'id' | 'blocked_by_ids'>[]) {
  if (!predecessors.length) return false;
  const byId = new Map(tasks.map(task => [task.id, task]));
  const pending = new Set(predecessors);
  for (const key of pending) {
    if (key === id) return true;
    for (const blocker of byId.get(key)?.blocked_by_ids ?? []) pending.add(blocker);
  }
  return false;
}

export function readinessWarning(targets: ScheduleTask[], status: ScheduleTask['status'], tasks: ScheduleTask[], today: string) {
  if (status === 'todo' || status === 'backlog') return 0;
  return targets.filter(task => task.status !== status && task.status !== 'done'
    && taskReadiness(task, tasks, today) !== 'ready').length;
}
