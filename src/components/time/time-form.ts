import { resegmentEntry } from '@/lib/time-entry-utils';
import { dayKeyIn, momentIn } from '@/lib/time-zone';
import { toLocalTimeString } from '@/lib/date-utils';
import type { Task, TimeEntry } from '@/lib/types';

/**
 * What the time forms type and show, both ways in the person's own zone.
 * A date field is YYYY-MM-DD, a time field HH:MM.
 */

/** "1h 20m", "45m", "2h". */
export function formatHM(hours: number): string {
  const minutes = Math.round(hours * 60);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/** A running clock: "0:42:10". */
export function formatClock(ms: number): string {
  const seconds = Math.floor(Math.max(0, ms) / 1000);
  const two = (value: number) => String(value).padStart(2, '0');
  return `${Math.floor(seconds / 3600)}:${two(Math.floor((seconds % 3600) / 60))}:${two(seconds % 60)}`;
}

export const dateOf = (iso: string, zone: string) => dayKeyIn(new Date(iso), zone);
export const timeOf = (iso: string, zone: string) => toLocalTimeString(iso, zone);

const DAY = 86_400_000;
const moveDay = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
/** Whole calendar days from one moment to another, as the zone's calendar counts them. */
const daysBetween = (from: string, to: string, zone: string) => Math.round((Date.parse(dateOf(to, zone)) - Date.parse(dateOf(from, zone))) / DAY);

/** The moment a field says. One left as it was keeps its own seconds, so saving a form never moves a time by itself. */
function fieldMoment(date: string, time: string, zone: string, was?: string): number {
  if (was && dateOf(was, zone) === date && timeOf(was, zone) === time) return Date.parse(was);
  const typed = momentIn(`${date}T${time}`, zone);
  return was && timeOf(was, zone) === time ? typed + (Date.parse(was) % 60_000) : typed;
}

export type Range = { start: number; end: number } | { error: string };

/**
 * A start and an end typed on one date. The form says only one day, so an end
 * that reads before the start is on the next one, and one left as it was
 * keeps the day it was on.
 */
export function typedRange(fields: { date: string; startTime: string; endTime: string }, zone: string, was?: { start: string; end: string }): Range {
  const start = fieldMoment(fields.date, fields.startTime, zone, was?.start);
  const endKept = !!was && timeOf(was.end, zone) === fields.endTime;
  const endDate = endKept ? moveDay(fields.date, daysBetween(was.start, was.end, zone)) : fields.date;
  let end = fieldMoment(endDate, fields.endTime, zone, endKept ? was.end : undefined);
  if (Number.isNaN(start) || Number.isNaN(end)) return { error: 'Set a date, a start and an end' };
  if (!endKept && end < start) end = fieldMoment(moveDay(fields.date, 1), fields.endTime, zone);
  return end > start ? { start, end } : { error: 'The end must be after the start' };
}

/** New bounds for a finished entry, its breaks kept (resegmentEntry); null when the fields say what it already is. */
export function editedTimes(entry: TimeEntry, fields: { date: string; startTime: string; endTime: string }, zone: string):
  Pick<TimeEntry, 'start_time' | 'end_time' | 'segments'> | { error: string } | null {
  if (!entry.end_time) return null;
  const range = typedRange(fields, zone, { start: entry.start_time, end: entry.end_time });
  if ('error' in range) return range;
  if (range.start === Date.parse(entry.start_time) && range.end === Date.parse(entry.end_time)) return null;
  const next = resegmentEntry({
    segments: entry.segments ?? [], previousStart: entry.start_time, newStart: range.start, newEnd: range.end,
    dayShifted: fields.date !== dateOf(entry.start_time, zone),
  });
  // The bounds the segments justify: an edge moved into a break settles on the work beside it.
  return { start_time: new Date(next.start).toISOString(), end_time: new Date(next.end).toISOString(), segments: next.segments };
}

/** One worked stretch with new times, its neighbors and the entry's own bounds kept in line. */
export function editedSegment(entry: TimeEntry, index: number, fields: { startTime: string; endTime: string }, zone: string, now: number = Date.now()):
  Pick<TimeEntry, 'start_time' | 'segments'> & { end_time?: string } | { error: string } {
  const was = entry.segments[index];
  const date = dateOf(was.start, zone);
  let next: { start: number; end: number | null };
  if (was.end === null) {
    const start = fieldMoment(date, fields.startTime, zone, was.start);
    if (Number.isNaN(start)) return { error: 'Set a start' };
    if (start > now) return { error: 'The start cannot be in the future' };
    next = { start, end: null };
  } else {
    const range = typedRange({ date, ...fields }, zone, { start: was.start, end: was.end });
    if ('error' in range) return range;
    next = range;
  }
  const before = entry.segments[index - 1];
  const after = entry.segments[index + 1];
  if (before?.end && Date.parse(before.end) > next.start) return { error: 'This overlaps the stretch before it' };
  if (after && next.end !== null && Date.parse(after.start) < next.end) return { error: 'This overlaps the stretch after it' };
  return withSegments(entry, entry.segments.map((segment, i) => (i === index
    ? { start: new Date(next.start).toISOString(), end: next.end === null ? null : new Date(next.end).toISOString() } : segment)));
}

/** An entry's new stretches with the bounds they give it. A paused timer's last pause is not its end. */
export function withSegments(entry: TimeEntry, segments: TimeEntry['segments']): Pick<TimeEntry, 'start_time' | 'segments'> & { end_time?: string } {
  const last = segments[segments.length - 1].end;
  return { segments, start_time: segments[0].start, ...(entry.end_time !== null && last ? { end_time: last } : {}) };
}

/** A task time can be linked to. */
export interface TaskChoice {
  value: string;
  label: string;
  /** The section it is in. */
  detail?: string;
  done?: boolean;
  /** Offered in one tap. */
  suggested?: boolean;
}

/** A finished task closed or worked on within this still counts as what someone is working on: time is often logged right after. */
const JUST_DONE_MS = 14 * DAY;

/**
 * A project's tasks for linking time, likeliest first: what this person last
 * worked on or finished, their open tasks, what others just finished, the
 * other open tasks, then everything finished longer ago.
 */
export function timeTaskChoices(tasks: Task[], entries: TimeEntry[], memberId: string | null | undefined, now: number, sections: ReadonlyMap<string, string> = new Map()): TaskChoice[] {
  const worked = new Map<string, number>();
  for (const entry of entries) {
    if (!memberId || entry.member_id !== memberId) continue;
    for (const id of entry.task_ids ?? []) worked.set(id, Math.max(worked.get(id) ?? 0, Date.parse(entry.start_time)));
  }
  return tasks.map((task) => {
    const done = task.status === 'done';
    const finished = done ? Date.parse(task.completed_at ?? '') || 0 : 0;
    const mine = !!memberId && !!task.assignee_ids?.includes(memberId);
    const current = !done || now - Math.max(finished, worked.get(task.id) ?? 0) < JUST_DONE_MS;
    const theirs = current && (worked.has(task.id) || (mine && done));
    const going = task.status === 'in_progress';
    return {
      task, done,
      rank: theirs ? 4 : !current ? 0 : done ? 2 : mine ? 3 : 1,
      at: theirs ? Math.max(worked.get(task.id) ?? 0, finished) : done ? finished : Number(going),
      suggested: theirs || (mine && going),
    };
  }).sort((a, b) => b.rank - a.rank || b.at - a.at)
    .map(({ task, done, suggested }) => ({ value: task.id, label: task.title, ...(task.initiative_id && sections.has(task.initiative_id) ? { detail: sections.get(task.initiative_id) } : {}), ...(done ? { done } : {}), ...(suggested ? { suggested } : {}) }));
}
