import { workingDaysBetween } from './template-run';
import type { TaskDelay, WaitingOn } from './task-delays';
import type { WorkingDays } from './work-calendar';

/**
 * What costs started work its time: how many working days later it finishes
 * than first planned, by the reason people gave and by who it waited on.
 *
 * Every change to a run keeps the finish before and after it. Walked in
 * order, each change is worth the working days between the two, and what the
 * finish moved between changes (a date nobody explained, a holiday added) is
 * "not recorded". An undo goes to the change it undid, so an undone delay
 * costs nothing. That way the parts always add up to how much later the
 * work finishes: later = lost - won back + corrected.
 *
 * Pure and client-safe; lib/api/delay-report.ts reads what it needs.
 */

export interface DelayReportChange { id: string; undoes: string | null; /** The step it made later. Null: the whole plan, or nothing. */ late_task: string | null; finish_from: string | null; finish_to: string | null; created_at: string }
export interface DelayReportSaid { reason: { id: string; name: string; correction: boolean } | null; waiting_on: WaitingOn | null }
export interface DelayReportRun {
  id: string;
  name: string;
  calendar: WorkingDays;
  original: string | null;
  finish: string | null;
  changes: readonly DelayReportChange[];
}

/** reason, person: named. none: a change nobody gave one for. unrecorded: the finish moved without a change. */
export interface DelayReportRow {
  kind: 'reason' | 'waiting' | 'none' | 'unrecorded';
  /** A reason's id, a member's id, or null. */
  id: string | null;
  name: string | null;
  /** Working days later these made the work finish. */
  days: number;
  /** How many times. 0 for unrecorded. */
  delays: number;
  /** The work it held up, the most first. days 0: it never moved the finish. */
  runs: { id: string; name: string; days: number }[];
}

export interface DelayReport {
  /** Runs looked at, and how many of them finish later than first planned. */
  runs: number;
  late_runs: number;
  /** Working days lost, all rows together. */
  lost: number;
  won_back: number;
  /** Days that moved because the first date was wrong: nothing was held up. */
  corrected: number;
  /** lost - won_back + corrected: what the finishes moved in all. */
  later: number;
  by_reason: DelayReportRow[];
  by_waiting: DelayReportRow[];
}

/**
 * Why each change came, by its id. A step can be called late before anyone
 * knows its new date: what was said then is why the date that follows moved,
 * unless that date came with a reason of its own.
 */
export function saidAbout(changes: readonly Pick<DelayReportChange, 'id' | 'late_task' | 'created_at'>[], delays: readonly (Pick<TaskDelay, 'change_id' | 'task_id' | 'due_to' | 'created_at' | 'first_said_at'> & DelayReportSaid)[]): Map<string, DelayReportSaid> {
  const said = new Map(delays.flatMap((delay): [string, DelayReportSaid][] => (delay.change_id ? [[delay.change_id, delay]] : [])));
  const at = (delay: (typeof delays)[number]) => delay.first_said_at ?? delay.created_at;
  const waiting = delays.filter((delay) => !delay.change_id && !delay.due_to && delay.task_id).sort((a, b) => at(b).localeCompare(at(a)));
  const dated = new Map<string, string>();
  for (const change of [...changes].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    if (!change.late_task) continue;
    const since = dated.get(change.late_task) ?? '';
    const before = waiting.find((delay) => delay.task_id === change.late_task && at(delay) <= change.created_at && at(delay) > since);
    if (before && !said.has(change.id)) said.set(change.id, before);
    dated.set(change.late_task, change.created_at);
  }
  return said;
}

export const REPORT_STATUSES = ['in_progress', 'finished', 'all'] as const;
/** complete: false when there is more work than one report goes through (the newest is in it). paused: left out. */
export interface DelayReportAnswer extends DelayReport { paused: number; complete: boolean }

const waitingKey = (waiting: WaitingOn) => (waiting.member_id ? `member:${waiting.member_id}` : `name:${waiting.name.trim().toLowerCase()}`);

export function delayReport(runs: readonly DelayReportRun[], said: ReadonlyMap<string, DelayReportSaid>): DelayReport {
  const reasons = new Map<string, DelayReportRow>();
  const waiting = new Map<string, DelayReportRow>();
  const add = (rows: Map<string, DelayReportRow>, key: string, row: Pick<DelayReportRow, 'kind' | 'id' | 'name'>, run: DelayReportRun, days: number, delays: number) => {
    const entry = rows.get(key) ?? { ...row, days: 0, delays: 0, runs: [] };
    entry.days += days;
    entry.delays += delays;
    const at = entry.runs.find((other) => other.id === run.id);
    if (at) at.days += days; else entry.runs.push({ id: run.id, name: run.name, days });
    rows.set(key, entry);
  };
  const total = { won: 0, corrected: 0, later: 0, late: 0 };

  for (const run of runs) {
    const between = (from: string | null, to: string | null) => (from && to ? workingDaysBetween(from, to, run.calendar) : 0);
    const changes = [...run.changes].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
    const worth = new Map<string, number>();
    const undone = new Set(changes.map((change) => change.undoes).filter((id): id is string => !!id));
    let at = run.original ?? changes.find((change) => change.finish_from)?.finish_from ?? changes.find((change) => change.finish_to)?.finish_to ?? null;
    const first = at ?? run.finish;
    let gap = 0;
    for (const change of changes) {
      const from = change.finish_from ?? at;
      const to = change.finish_to ?? from;
      gap += between(at, from);
      const id = change.undoes ?? change.id;
      worth.set(id, (worth.get(id) ?? 0) + between(from, to));
      at = to;
    }
    gap += between(at, run.finish);
    const later = between(first, run.finish ?? at);
    total.later += later;
    if (later > 0) total.late++;

    for (const [id, days] of worth) {
      // What an undo did not give back moved for another reason.
      if (undone.has(id)) { gap += days; continue; }
      const why = said.get(id);
      if (days < 0) { total.won -= days; continue; }
      if (why?.reason?.correction) { total.corrected += days; continue; }
      if (!why && !days) continue;
      if (why?.reason) add(reasons, why.reason.id, { kind: 'reason', id: why.reason.id, name: why.reason.name }, run, days, 1);
      else add(reasons, 'none', { kind: 'none', id: null, name: null }, run, days, 1);
      if (why?.waiting_on) add(waiting, waitingKey(why.waiting_on), { kind: 'waiting', id: why.waiting_on.member_id, name: why.waiting_on.name }, run, days, 1);
      else add(waiting, 'none', { kind: 'none', id: null, name: null }, run, days, 1);
    }
    if (gap < 0) total.won -= gap;
    if (gap > 0) for (const rows of [reasons, waiting]) add(rows, 'unrecorded', { kind: 'unrecorded', id: null, name: null }, run, gap, 0);
  }

  const rowsOf = (rows: Map<string, DelayReportRow>) => [...rows.values()]
    .map((row) => ({ ...row, runs: row.runs.sort((a, b) => b.days - a.days || a.name.localeCompare(b.name)) }))
    // Named ones first, the most days on top; then what nobody named.
    .sort((a, b) => Number(!a.name) - Number(!b.name) || b.days - a.days || b.delays - a.delays || (a.name ?? a.kind).localeCompare(b.name ?? b.kind));
  const by_reason = rowsOf(reasons);
  return {
    runs: runs.length, late_runs: total.late, lost: by_reason.reduce((sum, row) => sum + row.days, 0), won_back: total.won, corrected: total.corrected, later: total.later,
    by_reason, by_waiting: rowsOf(waiting),
  };
}
