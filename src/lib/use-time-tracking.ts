'use client';

import { useEffect, useMemo, useRef, type RefObject, type SetStateAction } from 'react';
import { toast } from '@/components/ui/Toast';
import { dismissFailure, outboxEntries, registerOutboxKind, retry, useOutboxKind, type OutboxEntry } from '@/lib/action-outbox';
import { clientUuid } from '@/lib/client-uuid';
import { defaultWorkType } from '@/lib/project-billing';
import { getWorkedMs, isRunning, isStalePause, type TimerAction } from '@/lib/time-entry-utils';
import { formatElapsed } from '@/lib/time-format';
import { profileTimeZone } from '@/lib/time-zone';
import {
  applyTimeWrite, createTime, deleteTime, editTime, keepRefused, mergeTime, overlayTime, TIME_OUTBOX_KIND, timerWrite, unsavedTime,
  type TimeEntryEdit, type TimeWrite, type TimeWriteMeta, type UnsavedTime,
} from '@/lib/time-writes';
import type { Project, TeamMember, TimeEntry } from '@/lib/types';

/** Finished time typed in by hand. The type is left out unless the person picked one. */
export type NewTimeEntry = Pick<TimeEntry, 'project_id' | 'member_id' | 'start_time' | 'description'> & { end_time: string; work_type?: 'client' | 'internal'; task_ids?: string[] };

export interface TimeTracking {
  /** Every entry as the person left it, saved or on its way. */
  timeEntries: TimeEntry[];
  /** New entries the server would not take: still here, with why. */
  unsavedTime: Map<string, UnsavedTime>;
  retryTimeEntry: (id: string) => void;
  /** Lets an entry that was never saved go. */
  discardTimeEntry: (id: string) => void;
  /** Starts the person's own timer; their other one pauses unless they run several. An open timer on the project resumes instead. */
  startTimer: (projectId: string, options?: { description?: string; taskIds?: string[]; workType?: 'client' | 'internal' }) => void;
  pauseTimer: (id: string, description?: string) => void;
  resumeTimer: (id: string) => void;
  stopTimer: (id: string, description?: string) => void;
  /** Ends a forgotten timer when the work really ended; time after it is taken off. */
  stopTimerAt: (id: string, at: string) => void;
  /** Resume on a stopped entry: the gap becomes a pause. */
  resumeStoppedTimer: (id: string) => void;
  addTimeEntry: (entry: NewTimeEntry) => void;
  updateTimeEntry: (id: string, fields: TimeEntryEdit, options?: { quiet?: boolean }) => Promise<boolean>;
  deleteTimeEntry: (id: string) => Promise<boolean>;
}

interface Workspace {
  /** The server's rows. The ref is what they are now, ahead of the next render. */
  rows: TimeEntry[];
  rowsRef: RefObject<TimeEntry[]>;
  setRows: (value: SetStateAction<TimeEntry[]>) => void;
  projects: Project[];
  team: TeamMember[];
  memberId: string | null | undefined;
  /** The signed-in person keeps timers on several projects running at once. */
  runsSeveral: boolean;
  demo: boolean;
  refresh: () => void;
  /** Tells the team in their bell. */
  announce: (entry: TimeEntry, what: 'logged' | 'updated' | 'trashed') => void;
  /** Times changed on the project: its budget may have reached an alert. */
  timeChanged: (projectId: string) => void;
  trashInDemo: (entry: TimeEntry, restore: () => void) => void;
}

const metaOf = (entry: OutboxEntry) => entry.meta as unknown as TimeWriteMeta | undefined;
const nameOf = (projects: Project[], id: string) => projects.find((project) => project.id === id)?.name || 'this project';
const changesTime = (write: TimeWrite) => write.op !== 'edit' || 'segments' in write.fields || 'start_time' in write.fields || 'end_time' in write.fields;

/** The store's time tracking. Every change shows at once and goes through the outbox (lib/time-writes). */
export function useTimeTracking(workspace: Workspace): TimeTracking {
  const { rows, demo } = workspace;
  const waiting = useOutboxKind(TIME_OUTBOX_KIND);
  const timeEntries = useMemo(() => (demo ? rows : overlayTime(rows, waiting)), [demo, rows, waiting]);
  const unsaved = useMemo(() => unsavedTime(waiting), [waiting]);

  // Answers land here, also for what a reload replays: the handlers read the newest workspace.
  const latest = useRef(workspace);
  useEffect(() => { latest.current = workspace; });

  useEffect(() => {
    registerOutboxKind(TIME_OUTBOX_KIND, {
      done: (entry, data) => {
        const { rowsRef, setRows, announce, timeChanged } = latest.current;
        const id = metaOf(entry)?.id ?? entry.targets[0];
        const before = rowsRef.current.find((row) => row.id === id);
        if (entry.action === 'delete') {
          setRows((list) => list.filter((row) => row.id !== id));
          if (before) announce(before, 'trashed');
          return;
        }
        const { paused_timers: paused = [], ...saved } = data as TimeEntry & { paused_timers?: TimeEntry[] };
        setRows((list) => mergeTime(list, [saved, ...paused], id));
        const meta = metaOf(entry);
        if (!meta) return;
        if (entry.action === 'create') announce(saved, 'logged');
        else if (!meta.quiet && !['pause', 'resume', 'reopen'].includes(entry.action)) announce(saved, 'updated');
        if (changesTime(meta.write)) timeChanged(saved.project_id);
      },
      // It changed somewhere else first, or it is on an invoice now: show how it is, and say why.
      handled: (_entry, message) => {
        toast('error', message);
        latest.current.refresh();
      },
      failed: (entry, message) => {
        const kept = keepRefused(entry);
        if (!kept) {
          latest.current.refresh();
          return false;
        }
        // The person moved on to this timer, saved or not: the ones it paused stay paused.
        if (metaOf(entry)?.alone) {
          for (const row of latest.current.rowsRef.current) {
            if (row.id !== kept.id && row.member_id === kept.member_id && !row.instance_id && isRunning(row)) void timerWrite(row.id, 'pause', kept.start_time);
          }
        }
        toast('error', `Your time on ${nameOf(latest.current.projects, kept.project_id)} is not saved: ${message}. It is kept here.`, {
          action: { label: 'Try again', onClick: () => { void retry(entry.key); } },
        });
        return true;
      },
    });
  }, []);

  /** The entries at this moment, not at the last render: two quick presses see each other. */
  const current = () => (demo ? workspace.rowsRef.current : overlayTime(workspace.rowsRef.current, outboxEntries()));
  const find = (id: string) => current().find((entry) => entry.id === id);
  /** Starting pauses their other timer. Someone else's rule is not known here: the answer says what it paused. */
  const runsOne = (memberId: string) => memberId === workspace.memberId && !workspace.runsSeveral;
  const runningBesides = (memberId: string, id?: string) =>
    current().filter((entry) => entry.id !== id && entry.member_id === memberId && !entry.instance_id && isRunning(entry));
  const inDemo = (meta: TimeWriteMeta) => workspace.setRows((list) => applyTimeWrite(list, meta));
  const pausedWords = (others: TimeEntry[]) => (others.length ? ` ${others.map((entry) => nameOf(workspace.projects, entry.project_id)).join(' and ')} paused.` : '');

  /** Saves an entry and says so once the server has it. False when it did not take it. */
  const create = async (entry: TimeEntry, typed: boolean, live: boolean): Promise<boolean> => {
    const alone = live && runsOne(entry.member_id);
    const others = alone ? runningBesides(entry.member_id, entry.id) : [];
    if (demo) inDemo({ id: entry.id, write: { op: 'create', entry: { ...entry, approval_status: undefined }, typed }, alone });
    else {
      const outcome = await createTime(entry, { typed, alone, others: others.map((other) => other.id), label: live ? 'Start' : 'Your time' });
      if (outcome.status !== 'done') return false;
    }
    toast('success', live ? `Timer started.${pausedWords(others)}` : 'Time added');
    return true;
  };

  const press = async (id: string, action: TimerAction, options: { at?: string; description?: string } = {}): Promise<boolean> => {
    const entry = find(id);
    if (!entry) return false;
    const alone = (action === 'resume' || action === 'reopen') && runsOne(entry.member_id);
    const others = alone ? runningBesides(entry.member_id, id) : [];
    const at = options.at ?? new Date().toISOString();
    const description = options.description === entry.description ? undefined : options.description;
    if (demo) inDemo({ id, write: { op: 'action', action, at, ...(description === undefined ? {} : { description }) }, alone });
    else {
      const outcome = await timerWrite(id, action, at, { description, alone, others: others.map((other) => other.id) });
      if (outcome.status !== 'done') return false;
    }
    if (others.length) toast('success', `Timer resumed.${pausedWords(others)}`);
    const saved = find(id);
    if ((action === 'stop' || action === 'stop_at') && saved?.end_time) toast('success', `Timer stopped: ${formatElapsed(getWorkedMs(saved))} on ${nameOf(workspace.projects, saved.project_id)}.`);
    return true;
  };

  const newEntry = (fields: NewTimeEntry | (Omit<NewTimeEntry, 'end_time'> & { end_time: null })): TimeEntry => {
    const project = workspace.projects.find((one) => one.id === fields.project_id);
    const now = new Date().toISOString();
    return {
      id: clientUuid(),
      hourly_rate: project?.hourly_rate ?? 0,
      segments: [{ start: fields.start_time, end: fields.end_time }],
      // Nothing counts it as money until the server has it.
      approval_status: 'draft',
      created_at: now,
      updated_at: now,
      ...fields,
      work_type: fields.work_type ?? defaultWorkType(project),
      task_ids: fields.task_ids ?? [],
    };
  };

  const resumeTimer = (id: string) => {
    const entry = find(id);
    const pausedAt = entry?.end_time === null ? entry.segments[entry.segments.length - 1]?.end : null;
    if (!entry || !pausedAt) return;
    // A pause from another day ends that session where it paused; the click
    // still starts the clock, on a new entry with the same details.
    if (isStalePause(pausedAt, profileTimeZone(workspace.team.find((member) => member.id === entry.member_id)))) {
      if (demo) inDemo({ id, write: { op: 'action', action: 'stop', at: pausedAt } });
      else void timerWrite(id, 'stop', pausedAt);
      const { project_id, member_id, description, work_type, task_ids } = entry;
      void create(newEntry({ project_id, member_id, description, work_type, task_ids, start_time: new Date().toISOString(), end_time: null }), true, true)
        .then((started) => { if (started) toast('info', 'The last session was from another day, so it was saved and a new one started'); });
      return;
    }
    void press(id, 'resume');
  };

  return {
    timeEntries,
    unsavedTime: unsaved,
    retryTimeEntry: (id) => {
      const kept = unsaved.get(id);
      if (kept) void retry(kept.key)?.then((outcome) => { if (outcome.status === 'done') toast('success', 'Time saved'); });
    },
    discardTimeEntry: (id) => {
      const kept = unsaved.get(id);
      if (kept) dismissFailure(kept.key);
    },
    startTimer: (projectId, { description = '', taskIds = [], workType } = {}) => {
      const { memberId } = workspace;
      if (!memberId) return;
      const open = current().find((entry) => entry.project_id === projectId && entry.member_id === memberId && !entry.instance_id && entry.end_time === null);
      // A second click finds the timer the first one started.
      if (open) {
        if (!isRunning(open)) resumeTimer(open.id);
        return;
      }
      void create(newEntry({
        project_id: projectId, member_id: memberId, start_time: new Date().toISOString(), end_time: null, description, task_ids: taskIds, work_type: workType,
      }), workType !== undefined, true);
    },
    pauseTimer: (id, description) => { void press(id, 'pause', { description }); },
    resumeTimer,
    stopTimer: (id, description) => { void press(id, 'stop', { description }); },
    stopTimerAt: (id, at) => { void press(id, 'stop_at', { at }); },
    resumeStoppedTimer: (id) => { void press(id, 'reopen'); },
    addTimeEntry: (entry) => { void create(newEntry(entry), entry.work_type !== undefined, false); },
    updateTimeEntry: async (id, fields, options) => {
      const entry = find(id);
      if (!entry) return false;
      if (demo) {
        inDemo({ id, write: { op: 'edit', fields } });
        return true;
      }
      return (await editTime(entry, fields, options)).status === 'done';
    },
    deleteTimeEntry: async (id) => {
      const entry = find(id);
      if (!entry) return false;
      if (demo) {
        workspace.setRows((list) => list.filter((row) => row.id !== id));
        workspace.trashInDemo(entry, () => workspace.setRows((list) => (list.some((row) => row.id === id) ? list : [entry, ...list])));
        return true;
      }
      const outcome = await deleteTime(id);
      if (outcome.status === 'failed') toast('error', outcome.message);
      return outcome.status === 'done';
    },
  };
}
