/**
 * An invoice's hourly work, one line per task, grouped by project: the hours
 * and amount each task carries are the invoice's own time allocations
 * (invoice_time_entry_allocations) summed by the tasks their entries are
 * linked to, so the lines always add up to the hourly lines they explain and
 * to the stored time entries those allocations come from. Nothing is split
 * or estimated: an entry linked to two tasks is one line naming both, and
 * time on no task is "Other work".
 *
 * When copies of one agent worked on a line's task in overlapping time, the
 * line says so: "3 copies worked in parallel". Copies are the distinct
 * instance_ids of one member's entries (a person's entries, or an agent's
 * naming no copy, are never copies), and overlap is judged on the time each
 * actually worked: a converted agent entry by its raw clock, never by its
 * billed slot (worked time times the multiplier), which can run past the
 * next entry's start. Each copy's time is its own entry, so the hours are
 * already the sum of what every copy worked.
 *
 * A task in Trash is named "Removed task", never by its title.
 */

import { workedSegments } from '@/lib/time-entry-utils';
import type { TimeEntry } from '@/lib/types';

export interface TaskLineAllocation {
  time_entry_id: string;
  allocated_hours: number;
  allocated_amount: number;
}

export interface TaskLineEntry {
  id: string;
  project_id: string;
  member_id: string;
  start_time: string;
  end_time: string | null;
  segments?: Array<{ start: string; end: string | null }> | null;
  task_ids?: string[] | null;
  /** The agent's copy that logged it; null or missing: not a copy. */
  instance_id?: string | null;
  billing_converted_at?: string | null;
  raw_time_snapshot?: TimeEntry['raw_time_snapshot'];
}

export interface TaskLineTask {
  id: string;
  title: string;
  /** Set for a task in Trash: the line says "Removed task". */
  deleted_at?: string | null;
}

export interface InvoiceTaskLine {
  key: string;
  task_ids: string[];
  title: string;
  hours: number;
  amount: number;
  /** The most copies of one agent that worked on it at the same moment (1: none in parallel). */
  parallel_copies: number;
  /** "3 copies worked in parallel", or null. */
  note: string | null;
}

export interface InvoiceTaskGroup {
  project_id: string;
  project_name: string;
  hours: number;
  amount: number;
  lines: InvoiceTaskLine[];
}

export const OTHER_WORK = 'Other work';
export const REMOVED_TASK = 'Removed task';

type Span = { start: number; end: number };

/** The time an entry was actually worked (a converted agent entry: its raw clock). */
function workedSpansOf(entry: TaskLineEntry): Span[] {
  return workedSegments({
    start_time: entry.start_time,
    end_time: entry.end_time,
    segments: entry.segments ?? [],
    billing_converted_at: entry.billing_converted_at ?? null,
    raw_time_snapshot: entry.raw_time_snapshot ?? null,
  })
    .map((segment) => ({ start: Date.parse(segment.start), end: segment.end ? Date.parse(segment.end) : NaN }))
    .filter((span) => Number.isFinite(span.start) && Number.isFinite(span.end) && span.end > span.start);
}

/**
 * The most distinct copies (instance_ids) of these entries worked at one
 * moment, by worked time (segments touching end to start do not overlap).
 * Entries naming no copy are not counted. 1 when nothing ran in parallel.
 */
export function mostAtOnce(entries: TaskLineEntry[]): number {
  const events: Array<[number, number, string]> = [];
  for (const entry of entries) {
    if (!entry.instance_id) continue;
    for (const span of workedSpansOf(entry)) {
      events.push([span.start, 1, entry.instance_id], [span.end, -1, entry.instance_id]);
    }
  }
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const working = new Map<string, number>();
  let most = entries.length > 0 ? 1 : 0;
  for (const [, delta, copy] of events) {
    const now = (working.get(copy) ?? 0) + delta;
    if (now > 0) working.set(copy, now);
    else working.delete(copy);
    if (working.size > most) most = working.size;
  }
  return most;
}

export function parallelNote(copies: number): string | null {
  return copies >= 2 ? `${copies} copies worked in parallel` : null;
}

export function buildInvoiceTaskLines({
  allocations,
  entries,
  tasks,
  projects,
  fallbackProjectId,
}: {
  allocations: TaskLineAllocation[];
  entries: TaskLineEntry[];
  tasks: TaskLineTask[];
  projects: Array<{ id: string; name: string }>;
  /** The invoice's project, for an allocation whose entry is not given. */
  fallbackProjectId: string;
}): InvoiceTaskGroup[] {
  const entryById = new Map(entries.map((entry) => [entry.id, entry]));
  // A task in Trash is named for what it was, never by its title.
  const titleById = new Map(tasks.map((task) => [task.id, task.deleted_at ? REMOVED_TASK : task.title]));
  const projectName = new Map(projects.map((project) => [project.id, project.name]));

  type Acc = { projectId: string; taskIds: string[]; hours: number; cents: number; entries: Map<string, TaskLineEntry>; first: number };
  const lines = new Map<string, Acc>();
  for (const allocation of allocations) {
    const entry = entryById.get(allocation.time_entry_id);
    const taskIds = [...new Set((entry?.task_ids ?? []).filter((id) => titleById.has(id)))].sort();
    const projectId = entry?.project_id ?? fallbackProjectId;
    const key = `${projectId}:${taskIds.join(',')}`;
    const acc = lines.get(key) ?? { projectId, taskIds, hours: 0, cents: 0, entries: new Map(), first: Number.POSITIVE_INFINITY };
    acc.hours += Number(allocation.allocated_hours) || 0;
    acc.cents += Math.round((Number(allocation.allocated_amount) || 0) * 100);
    if (entry) {
      acc.entries.set(entry.id, entry);
      const start = Date.parse(entry.start_time);
      if (Number.isFinite(start) && start < acc.first) acc.first = start;
    }
    lines.set(key, acc);
  }

  const groups = new Map<string, InvoiceTaskGroup>();
  const ordered = [...lines.entries()].sort(([, a], [, b]) => {
    // Other work last in its project; the rest in the order the work started.
    const aOther = a.taskIds.length === 0 ? 1 : 0;
    const bOther = b.taskIds.length === 0 ? 1 : 0;
    return aOther - bOther || a.first - b.first;
  });
  for (const [key, acc] of ordered) {
    const byMember = new Map<string, TaskLineEntry[]>();
    for (const entry of acc.entries.values()) byMember.set(entry.member_id, [...(byMember.get(entry.member_id) ?? []), entry]);
    const copies = Math.max(1, ...[...byMember.values()].map(mostAtOnce));
    const line: InvoiceTaskLine = {
      key,
      task_ids: acc.taskIds,
      title: acc.taskIds.length ? [...new Set(acc.taskIds.map((id) => titleById.get(id) as string))].join(', ') : OTHER_WORK,
      hours: acc.hours,
      amount: acc.cents / 100,
      parallel_copies: copies,
      note: parallelNote(copies),
    };
    const group = groups.get(acc.projectId) ?? {
      project_id: acc.projectId,
      project_name: projectName.get(acc.projectId) ?? 'Project',
      hours: 0,
      amount: 0,
      lines: [],
    };
    group.hours += line.hours;
    group.amount = Math.round(group.amount * 100 + acc.cents) / 100;
    group.lines.push(line);
    groups.set(acc.projectId, group);
  }
  return [...groups.values()].sort((a, b) => a.project_name.localeCompare(b.project_name));
}
