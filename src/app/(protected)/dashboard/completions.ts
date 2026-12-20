import { addDays } from '@/lib/schedules';
import type { Task } from '@/lib/types';

/** Seven calendar days in the member's zone, including today. */
export function dashboardWeek(today: string, timeZone: string) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i - 6));
  const date = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const indexOf = (iso: string) => {
    const time = Date.parse(iso);
    if (!Number.isFinite(time)) return -1;
    const parts = date.formatToParts(time);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value;
    return days.indexOf(`${get('year')}-${get('month')}-${get('day')}`);
  };
  return { days, indexOf };
}

export function dashboardCompletions(
  tasks: Pick<Task, 'status' | 'completed_at' | 'updated_at'>[] | null,
  week: ReturnType<typeof dashboardWeek>,
) {
  if (!tasks) return null;
  const daily = week.days.map(() => 0);
  let total = 0;
  for (const task of tasks) {
    if (task.status !== 'done') continue;
    total++;
    // Legacy and demo tasks predate the completed_at trigger.
    const index = week.indexOf(task.completed_at ?? task.updated_at);
    if (index >= 0) daily[index]++;
  }
  const recent = daily.reduce((sum, count) => sum + count, 0);
  return { total, daily, recent, context: `${recent} in the last 7 days` };
}
