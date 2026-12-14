import { formatCalendarDay } from '@/lib/time-format';
import type { Task } from '@/lib/types';

type Links = Pick<Task, 'id' | 'project_id' | 'blocked_by_ids'>;

export function relatedTasks<T extends Links>(task: Links, tasks: T[]) {
  const ids = new Set(task.blocked_by_ids);
  const before: T[] = [];
  const after: T[] = [];
  for (const other of tasks) {
    if (other.project_id !== task.project_id || other.id === task.id) continue;
    if (ids.has(other.id)) before.push(other);
    if (other.blocked_by_ids.includes(task.id)) after.push(other);
  }
  return { before, after, unavailable: before.length < ids.size };
}

export function scheduleNote(text: string) {
  const value = text.trim();
  return value.length && value.length <= 1000 ? value : null;
}

// The API uses calendar dates. Format only its generated explanations, never a person's note.
export function scheduleExplanation(explanation: string) {
  return explanation.replace(/\b\d{4}-\d{2}-\d{2}\b/g, date => formatCalendarDay(date));
}

export function scheduleSummary({ start_date: start, due_date: due }: Pick<Task, 'start_date' | 'due_date'>) {
  if (start && due) return formatCalendarDay(start) + ' to ' + formatCalendarDay(due);
  if (start) return 'Starts ' + formatCalendarDay(start);
  return due ? 'Due ' + formatCalendarDay(due) : 'No dates';
}
