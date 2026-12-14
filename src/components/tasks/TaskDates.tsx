import { taskDates } from '@/lib/project-rows';
import { taskIsOverdue } from '@/lib/project-metrics';
import { formatCalendarDay } from '@/lib/time-format';
import type { Task } from '@/lib/types';

/** Keep start dates neutral even when the deadline has passed. */
export function TaskDates({ task }: { task: Pick<Task, 'start_date' | 'due_date' | 'status'> }) {
  return taskDates(task).map(({ kind, date }) => {
    const overdue = kind !== 'Start' && taskIsOverdue(task);
    return (
      <time key={kind} dateTime={date} className={`block text-xs tabular-nums ${overdue ? 'text-red-400 font-medium' : 'text-zinc-400'}`}>
        {kind} {formatCalendarDay(date)}{overdue && <span className="sr-only">, overdue</span>}
      </time>
    );
  });
}
