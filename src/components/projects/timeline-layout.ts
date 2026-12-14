import { daysBetween } from '@/lib/schedules';
import { apiDateOf } from '@/lib/schemas/shared';
import type { ScheduleTask } from '@/lib/project-scheduling';

export function timelineSpan(start: string | null | undefined, due: string | null | undefined, first: string, length: number) {
  const a = apiDateOf(start ?? '');
  const b = apiDateOf(due ?? '');
  if (!a && !b) return null;
  const from = daysBetween(first, (a ?? b)!);
  const to = daysBetween(first, (b ?? a)!);
  const left = Math.max(0, from);
  const width = Math.min(length, to + 1) - left;
  return width > 0 ? { left, width, from, to } : null;
}

export function timelineLanes<T extends ScheduleTask & { initiative_id?: string | null }>(
  tasks: T[], sections: { id: string; name: string }[],
) {
  const lanes = new Map(sections.map(({ id, name }) => [id, { id, name, tasks: [] as T[] }]));
  const none = { id: 'none', name: 'No section', tasks: [] as T[] };
  const unscheduled = { id: 'unscheduled', name: 'Unscheduled', tasks: [] as T[] };
  for (const task of tasks) {
    const lane = !task.due_date && !task.start_date ? unscheduled : lanes.get(task.initiative_id ?? '') ?? none;
    lane.tasks.push(task);
  }
  const key = (t: T) => t.start_date ?? t.due_date ?? '';
  return [...lanes.values(), none, unscheduled].filter(lane => lane.tasks.length).map(lane => ({
    ...lane, tasks: lane.tasks.sort((a, b) => key(a).localeCompare(key(b))),
  }));
}

/** Open on the closest scheduled work instead of an empty week. Explicit
 * navigation (including Today) always wins over this initial choice. */
export function timelineFocus(tasks: Pick<ScheduleTask, 'start_date' | 'due_date'>[], today: string) {
  let best = today;
  let distance = Infinity;
  for (const task of tasks) {
    const start = apiDateOf(task.start_date ?? '');
    const due = apiDateOf(task.due_date ?? '');
    if (start && start <= today && due && due >= today) return today;
    for (const day of [start, due]) {
      if (!day) continue;
      const gap = Math.abs(daysBetween(today, day));
      if (gap < distance || (gap === distance && day > best)) {
        best = day;
        distance = gap;
      }
    }
  }
  return best;
}
