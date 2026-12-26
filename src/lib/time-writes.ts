import { amend, cancel, enqueue, outboxEntries, retry, type OutboxEntry, type OutboxOutcome } from '@/lib/action-outbox';
import { applyTimerAction, isRunning, type TimerAction } from '@/lib/time-entry-utils';
import type { TimeEntry } from '@/lib/types';

/**
 * Every change a person makes to their time goes through the action outbox:
 *
 *  - An entry's id is made here and sent, so the entry is the same one before
 *    and after it is saved, and saving it twice is harmless.
 *  - Writes to one entry go in order behind its creation, so Start then Stop
 *    at once is safe. They wait out a lost connection or a closed tab with
 *    the moment they were made, never the moment they arrive.
 *  - What shows is the server's rows with the waiting writes laid over them
 *    (`overlayTime`), so an answer or a refetch never takes back a newer press.
 *  - An entry the server would not take stays on screen, and in this browser,
 *    with everything done to it since, until it is saved or let go.
 */
export const TIME_OUTBOX_KIND = 'time-entry';
export const TIME_URL = '/api/workspace/time-entries';

export type TimeEntryEdit = Partial<Pick<TimeEntry, 'member_id' | 'start_time' | 'end_time' | 'segments' | 'description' | 'work_type' | 'task_ids'>>;

export type TimeWrite =
  /** `typed`: the person picked Client or Internal; otherwise the server decides from the project. */
  | { op: 'create'; entry: TimeEntry; typed: boolean }
  | { op: 'action'; action: TimerAction; at: string; description?: string }
  | { op: 'edit'; fields: TimeEntryEdit };

/** What an outbox entry of this kind changes. `alone`: it starts the clock, which pauses the person's other timer. */
export type TimeWriteMeta = { id: string; write: TimeWrite; alone?: boolean; quiet?: boolean };

const metaOf = (entry: OutboxEntry) => entry.meta as unknown as TimeWriteMeta;
const isTime = (entry: OutboxEntry) => entry.kind === TIME_OUTBOX_KIND && !!entry.meta;

function writeEntry(entry: TimeEntry, write: TimeWrite): TimeEntry {
  if (write.op === 'create') return write.entry;
  if (write.op === 'edit') return { ...entry, ...write.fields };
  const next = applyTimerAction(entry, write.action, write.at);
  return write.description === undefined ? next : { ...next, description: write.description };
}

/** One write on a list of entries; the same list when it changes nothing. */
export function applyTimeWrite(rows: TimeEntry[], meta: TimeWriteMeta): TimeEntry[] {
  const { id, write } = meta;
  const known = rows.some((row) => row.id === id);
  if (!known && write.op !== 'create') return rows;
  // Saved already (a refetch got there first): the server's row is the entry.
  const next = known
    ? write.op === 'create' ? rows : rows.map((row) => (row.id === id ? writeEntry(row, write) : row))
    : [(write as { entry: TimeEntry }).entry, ...rows];
  if (!meta.alone) return next;
  const started = next.find((row) => row.id === id)!;
  const at = write.op === 'create' ? write.entry.start_time : (write as { at: string }).at;
  return isRunning(started) ? next.map((row) => (row !== started && otherTimer(row, started) ? applyTimerAction(row, 'pause', at) : row)) : next;
}

/** Another running timer of the same person. A copy of an agent keeps its own. */
const otherTimer = (row: TimeEntry, started: TimeEntry) => row.id !== started.id && row.member_id === started.member_id && !row.instance_id && isRunning(row);

/** The entries as the person left them: the server's rows with what still waits (or was refused as new) laid over. */
export function overlayTime(rows: TimeEntry[], entries: readonly OutboxEntry[]): TimeEntry[] {
  return entries.reduce((list, entry) => (isTime(entry) && (entry.state !== 'failed' || entry.keep) ? applyTimeWrite(list, metaOf(entry)) : list), rows);
}

/** Answers and refetches laid into the rows: whichever version of an entry is newer stays. */
export function mergeTime(rows: TimeEntry[], answers: TimeEntry[], created?: string): TimeEntry[] {
  let next = rows;
  for (const answer of answers) {
    const at = next.findIndex((row) => row.id === answer.id);
    if (at < 0) {
      if (answer.id === created) next = [answer, ...next];
      continue;
    }
    if (Date.parse(next[at].updated_at) > Date.parse(answer.updated_at)) continue;
    // Over the row, not instead of it: a write's answer does not say what holds the entry's time.
    next = next.map((row, i) => (i === at ? { ...row, ...answer } : row));
  }
  return next;
}

/** A refetch of the list laid into the rows: an entry answered since it was read keeps the answer. */
export function refreshedTime(rows: TimeEntry[], fresh: TimeEntry[]): TimeEntry[] {
  const now = new Map(rows.map((row) => [row.id, row]));
  return fresh.map((row) => {
    const known = now.get(row.id);
    return known && Date.parse(known.updated_at) > Date.parse(row.updated_at) ? { ...known, held: row.held } : row;
  });
}

/** A new entry the server did not take, kept here with why. */
export interface UnsavedTime { key: string; reason: string }

export function unsavedTime(entries: readonly OutboxEntry[]): Map<string, UnsavedTime> {
  return new Map(entries.filter((entry) => isTime(entry) && entry.keep && entry.state === 'failed')
    .map((entry) => [metaOf(entry).id, { key: entry.key, reason: entry.error || 'It did not go through' }]));
}

const keptEntry = (id: string) => outboxEntries().find((entry) => isTime(entry) && !!entry.keep && entry.state === 'failed' && metaOf(entry).id === id);

const createBody = (entry: TimeEntry, typed: boolean) => ({
  id: entry.id, project_id: entry.project_id, member_id: entry.member_id, start_time: entry.start_time, end_time: entry.end_time,
  segments: entry.segments, description: entry.description, task_ids: entry.task_ids ?? [], ...(typed ? { work_type: entry.work_type } : {}),
});

/** Folds later writes into an entry that is not saved yet, so saving it saves all of them at once. */
function foldInto(kept: OutboxEntry, writes: TimeWrite[]): TimeEntry {
  const create = metaOf(kept).write as Extract<TimeWrite, { op: 'create' }>;
  const entry = writes.reduce(writeEntry, create.entry);
  const typed = create.typed || writes.some((write) => write.op === 'edit' && write.fields.work_type !== undefined);
  amend(kept.key, { body: createBody(entry, typed), meta: { ...kept.meta, write: { op: 'create', entry, typed } } });
  return entry;
}

const DONE: OutboxOutcome = { status: 'done', data: null };

/** Saves a new entry: a timer that starts now, or finished time. `others`: the timers it pauses. */
export function createTime(entry: TimeEntry, options: { typed: boolean; alone: boolean; others?: string[]; label: string }): Promise<OutboxOutcome> {
  const meta: TimeWriteMeta = { id: entry.id, write: { op: 'create', entry, typed: options.typed }, alone: options.alone };
  return enqueue({
    kind: TIME_OUTBOX_KIND, action: 'create', targets: [entry.id, ...(options.others ?? [])], url: TIME_URL, method: 'POST',
    body: createBody(entry, options.typed), label: options.label, keep: true, meta: { ...meta },
  }).result;
}

const ACTION_LABELS: Record<TimerAction, string> = { pause: 'Pause', resume: 'Resume', stop: 'Stop', stop_at: 'Stop', reopen: 'Resume' };

/** A timer button, pressed at `at`. */
export function timerWrite(id: string, action: TimerAction, at: string, options: { description?: string; alone?: boolean; others?: string[] } = {}): Promise<OutboxOutcome> {
  const write: TimeWrite = { op: 'action', action, at, ...(options.description === undefined ? {} : { description: options.description }) };
  const kept = keptEntry(id);
  if (kept) {
    // Finished time is whole: try to save it again now. A running one waits for its Stop.
    const entry = foldInto(kept, [write]);
    return entry.end_time !== null ? retry(kept.key) ?? Promise.resolve(DONE) : Promise.resolve(DONE);
  }
  const meta: TimeWriteMeta = { id, write, alone: options.alone };
  return enqueue({
    kind: TIME_OUTBOX_KIND, action, targets: [id, ...(options.others ?? [])], url: TIME_URL, method: 'PATCH',
    body: { id, action, at, ...(options.description === undefined ? {} : { description: options.description }) }, label: ACTION_LABELS[action], meta: { ...meta },
  }).result;
}

/**
 * An edit of an entry. `from` is the entry as it was on screen: an edit of its
 * times is refused when they changed somewhere else meanwhile.
 */
export function editTime(from: TimeEntry, fields: TimeEntryEdit, options: { quiet?: boolean } = {}): Promise<OutboxOutcome> {
  const { id } = from;
  const write: TimeWrite = { op: 'edit', fields };
  const kept = keptEntry(id);
  if (kept) {
    foldInto(kept, [write]);
    return Promise.resolve(DONE);
  }
  const notesOnly = Object.keys(fields).join() === 'description';
  // Typing on: only the newest words still waiting to leave need to go.
  if (notesOnly) {
    const last = [...outboxEntries()].reverse().find((entry) => entry.targets.includes(id));
    const waiting = last && isTime(last) ? metaOf(last).write : null;
    if (last && waiting?.op === 'edit' && Object.keys(waiting.fields).join() === 'description') cancel(last.key);
  }
  const timed = 'segments' in fields || 'start_time' in fields || 'end_time' in fields;
  const meta: TimeWriteMeta = { id, write, quiet: options.quiet };
  return enqueue({
    kind: TIME_OUTBOX_KIND, action: 'edit', targets: [id], url: TIME_URL, method: 'PATCH', label: 'Your change to this entry', meta: { ...meta },
    body: { id, ...fields, ...(timed ? { from: { start_time: from.start_time, end_time: from.end_time, segments: from.segments } } : {}) },
  }).result;
}

/** Moves an entry to Trash, behind anything still being saved on it. */
export function deleteTime(id: string): Promise<OutboxOutcome> {
  return enqueue({ kind: TIME_OUTBOX_KIND, action: 'delete', targets: [id], url: `${TIME_URL}?id=${encodeURIComponent(id)}`, method: 'DELETE', label: 'Delete', silent: true }).result;
}

/**
 * The server refused a new entry: what was done to it since is folded in, and
 * it waits here as one entry. Answers it with whether it is finished time.
 */
export function keepRefused(refused: OutboxEntry): TimeEntry | null {
  if (!isTime(refused) || metaOf(refused).write.op !== 'create') return null;
  const { id } = metaOf(refused);
  const later = outboxEntries().filter((entry) => isTime(entry) && entry.key !== refused.key && metaOf(entry).id === id);
  const writes = later.filter((entry) => cancel(entry.key)).map((entry) => metaOf(entry).write);
  return foldInto(refused, writes);
}
