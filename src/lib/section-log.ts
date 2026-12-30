import type { ProjectSectionEntryView } from './project-sections';
import type { TaskDelay } from './task-delays';

/**
 * A section's Log: what people wrote, and every delay of its work, which
 * writes itself in: who said why, what was late and what moved with it. A
 * delay is never edited here. It follows what is said about it on the task,
 * and leaves when its change is undone.
 */
export interface SectionLogDelay extends Pick<TaskDelay, 'reason' | 'waiting_on' | 'details' | 'has_details' | 'days' | 'due_from' | 'due_to' | 'task_id' | 'run_id'> {
  id: string;
  kind: 'delay';
  automatic: true;
  initiative_id: string;
  /** Null: the whole plan, or a task that has no title to show. */
  task_title: string | null;
  /** Other tasks its change moved later. Null when no change was kept with it, or the reader sees only their own tasks. */
  moved_later: number | null;
  /** Working days the last date of the work moved (negative: earlier). Null as above. */
  finish_days: number | null;
  created_by: string | null;
  created_by_name: string | null;
  /** When it was first said. */
  created_at: string;
}
export type SectionLogRow = ProjectSectionEntryView | SectionLogDelay;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const byDays = (days: number) => `${plural(Math.abs(days), 'working day')} ${days > 0 ? 'later' : 'earlier'}`;

/** "Order the banner, 3 working days later". */
export const delayTitle = (row: SectionLogDelay): string =>
  `${row.task_title ?? (row.task_id ? 'A task' : 'The whole plan')}${row.days ? `, ${byDays(row.days)}` : row.due_to ? '' : ', new date not known yet'}`;

/** "2 later tasks moved. Finish 3 working days later." Null: nothing to say. */
export function delayMoved(row: SectionLogDelay): string | null {
  const parts = [
    row.moved_later ? `${plural(row.moved_later, row.task_id ? 'later task' : 'task')} moved` : null,
    row.finish_days ? `the finish is ${byDays(row.finish_days)}` : row.moved_later && row.finish_days === 0 ? 'the finish stays' : null,
  ].filter(Boolean).join(', ');
  return parts ? `${parts[0].toUpperCase()}${parts.slice(1)}` : null;
}

/** Newest first, one page of both lists as one. `entries` starts at `start` of all entries, which is never later than offset minus the number of delays. */
export function logPage(entries: ProjectSectionEntryView[], start: number, entryTotal: number, delays: SectionLogDelay[], { offset, limit }: { offset: number; limit: number }): SectionLogRow[] {
  const at = (row: SectionLogRow) => Date.parse(row.created_at);
  const placed: { place: number; row: SectionLogRow }[] = [
    ...entries.map((row, i) => ({ place: start + i + delays.filter((delay) => at(delay) > at(row)).length, row })),
    ...delays.map((row, i) => ({ place: i + Math.min(entryTotal, start + entries.filter((entry) => at(entry) >= at(row)).length), row })),
  ];
  return placed.filter(({ place }) => place >= offset && place < offset + limit).sort((a, b) => a.place - b.place).map(({ row }) => row);
}
