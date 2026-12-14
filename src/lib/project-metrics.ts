import { toLocalDateString } from '@/lib/date-utils';
import { addDays } from '@/lib/schedules';

/** Visible tasks in one project. Subtasks contribute through their parent. */
export function projectProgress(tasks: readonly { status: string; parent_task_id?: string | null }[]) {
  let done = 0;
  let total = 0;
  for (const task of tasks) {
    if (task.parent_task_id) continue;
    total++;
    if (task.status === 'done') done++;
  }
  return { total, done, pct: total ? Math.round(done / total * 100) : 0 };
}

type DatedTask = { status: string; due_date: string | null };

export function taskIsOverdue(task: DatedTask, today?: string) {
  return !!task.due_date && task.status !== 'done' && task.due_date < (today ?? toLocalDateString());
}

/** Seven calendar dates including today, regardless of daylight saving. */
export function taskDueWindow<T extends DatedTask>(tasks: readonly T[], today: string) {
  const end = addDays(today, 7);
  const upcoming: T[] = [];
  const overdue: T[] = [];
  for (const task of tasks) {
    if (!task.due_date || task.status === 'done') continue;
    if (taskIsOverdue(task, today)) overdue.push(task);
    else if (task.due_date < end) upcoming.push(task);
  }
  return { overdue, upcoming };
}
