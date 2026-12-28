import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, type AccessContext } from '@/lib/access-control';
import type { Project, TimeSegment } from '@/lib/types';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { withBillsClient } from '@/lib/api/bills-client';
import { defaultWorkType } from '@/lib/project-billing';
import { applyTimerAction, resegmentEntry, runningSince } from '@/lib/time-entry-utils';
import { entryHold, type EntryHold, type EntryHoldRows } from '@/lib/time-entry-lock';
import { apiKeyAllows, resolveMemberAccess } from './access';
import { badRequest, conflict } from './errors';
import { standingPerson } from './reminders';

/**
 * Whose time a key keeps. A personal assistant on its own standing key keeps
 * its person's: what it starts or logs is theirs, and it changes only theirs
 * and what is under its own name, whatever its person may do to other
 * people's time. Every other caller, X-Act-For included, keeps its member's
 * own, or anyone's with time.manage_all.
 */
export function timeReach(access: AccessContext, scopes: string[], memberId: string) {
  const person = standingPerson(access);
  const own = person ? [person, memberId] : [memberId];
  const managesOthers = !person && apiKeyAllows(access, scopes, 'time.manage_all');
  return {
    person,
    own,
    /** Who new time belongs to. */
    ownerId: person ?? memberId,
    managesOthers,
    canChange: (entry: { member_id: string }) => managesOthers || own.includes(entry.member_id),
  };
}

export const OTHERS_TIME_MESSAGE = 'A personal assistant keeps only its person\'s time.';

const iso = (ms: number) => new Date(ms).toISOString();

function instant(value: string, field: string): number {
  const ms = Date.parse(value);
  if (Number.isNaN(ms)) throw badRequest(`${field} is not a valid time`);
  return ms;
}

type EntryTimes = { start_time: string; end_time: string | null; segments: TimeSegment[] | null };

/**
 * A new start or end for an entry, sent without its segments. Pauses are kept
 * as the time screens keep them (resegmentEntry): no edit bills a break. Null
 * when neither bound really moves. An open timer takes a new start only and
 * stays running or paused.
 */
export function retimeEntry(
  before: EntryTimes,
  change: { start_time?: string; end_time?: string | null },
  now: number = Date.now(),
): EntryTimes | null {
  const segments: TimeSegment[] = before.segments?.length ? before.segments : [{ start: before.start_time, end: before.end_time }];
  const open = before.end_time === null;
  const oldStart = Date.parse(before.start_time);
  const start = change.start_time === undefined ? oldStart : instant(change.start_time, 'start_time');
  const startMoved = start !== oldStart;

  if (open) {
    if (change.end_time) throw badRequest('This timer is still open. Stop it first, then correct its end_time (or send segments with it).');
    if (!startMoved) return null;
    const last = segments[segments.length - 1];
    // A running timer is worked up to now; a paused one up to its pause.
    const until = last.end === null ? Math.max(now, Date.parse(last.start) + 1) : Date.parse(last.end);
    if (last.end === null && start > now) throw badRequest('start_time cannot be in the future');
    if (start >= until) throw badRequest('start_time must be before the timer was paused');
    const next = resegmentEntry({ segments, previousStart: before.start_time, newStart: start, newEnd: until, dayShifted: false });
    if (last.end === null) next.segments[next.segments.length - 1].end = null;
    return { start_time: iso(next.start), end_time: null, segments: next.segments };
  }

  if (change.end_time === null) {
    throw badRequest('Reopening a finished entry needs its segments, the last one open. To keep working, start a new timer.');
  }
  const oldEnd = Date.parse(before.end_time as string);
  const end = change.end_time === undefined ? oldEnd : instant(change.end_time, 'end_time');
  const endMoved = end !== oldEnd;
  if (!startMoved && !endMoved) return null;
  // A bound that stays keeps what its segments say, so nothing is added there.
  const from = startMoved ? start : Date.parse(segments[0].start);
  const to = endMoved ? end : Date.parse(segments[segments.length - 1].end ?? before.end_time as string);
  if (end <= start || to <= from) throw badRequest('end_time must be after start_time');
  // Both bounds moved by the same amount, or to a time the entry never
  // touched: the whole session moved, so its pauses move with it.
  const moved = startMoved && endMoved && (start - oldStart === end - oldEnd || start >= oldEnd || end <= oldStart);
  const next = resegmentEntry({ segments, previousStart: before.start_time, newStart: from, newEnd: to, dayShifted: moved });
  return {
    start_time: startMoved ? iso(next.start) : before.start_time,
    end_time: endMoved ? iso(next.end) : before.end_time,
    segments: next.segments,
  };
}

/** An agent's own billing rate stays on its entries whatever their times (apply_agent_billing_settings). */
export async function hasOwnBillingRate(supabase: SupabaseClient, memberId: string): Promise<boolean> {
  const { data } = await supabase.from('agent_billing_settings').select('hourly_rate').eq('agent_id', memberId).maybeSingle();
  return data?.hourly_rate != null;
}

/** What new time on a project is when the caller does not say (pm.default_work_type; the same rule here for a database before it). */
export async function newTimeWorkType(service: SupabaseClient, projectId: string): Promise<'client' | 'internal'> {
  const { data, error } = await service.rpc('default_work_type', { p_project_id: projectId });
  if (!error && (data === 'client' || data === 'internal')) return data;
  const { data: project, error: projectError } = await service.from('projects').select('*').eq('id', projectId).is('deleted_at', null).maybeSingle();
  if (projectError) throw projectError;
  return defaultWorkType(project && (await withBillsClient(service, [project]))[0] as unknown as Project);
}

type TimerRow = Record<string, unknown> & {
  id: string; project_id: string; member_id: string; start_time: string; end_time: string | null; segments: TimeSegment[]; instance_id?: string | null;
};

/**
 * One running timer for a person without "Run several timers" (time.run_several,
 * the person's own, whoever or whatever started it). Called after a write that
 * starts the clock: every other running timer of theirs is paused at the moment
 * the newest one began, so no minute counts twice. Two starts at once (two
 * tabs, a phone) each look after their own write, so both agree which one is
 * newest. Agents keep their own rules (a timer per project and copy). Answers
 * what it paused.
 */
export async function keepOneRunning(service: SupabaseClient, memberId: string, now: number = Date.now()): Promise<TimerRow[]> {
  const { data: member, error: memberError } = await service.from('team_members').select('role').eq('id', memberId).maybeSingle();
  if (memberError) throw memberError;
  if (!member || member.role === 'agent') return [];
  const paused: TimerRow[] = [];
  for (let attempt = 0; attempt < 4; attempt++) {
    const { data, error } = await service.from('project_time_entries').select('*').eq('member_id', memberId).is('end_time', null).is('deleted_at', null);
    if (error) throw error;
    const running = ((data ?? []) as TimerRow[]).filter((row) => !row.instance_id && runningSince(row) !== null)
      .sort((a, b) => runningSince(b)! - runningSince(a)! || (a.id < b.id ? 1 : -1));
    if (running.length < 2) break;
    if (attempt === 0) {
      const access = await resolveMemberAccess(service, memberId);
      // When their access cannot be read, nobody's timer is touched.
      if (!access || hasPermission(access, 'time.run_several')) break;
    }
    const startedAt = Math.min(runningSince(running[0])!, now);
    for (const row of running.slice(1)) {
      const { segments } = applyTimerAction(row, 'pause', iso(Math.max(startedAt, runningSince(row)!)));
      // Paused, stopped or edited since it was read: look again.
      const { data: saved, error: saveError } = await service.from('project_time_entries').update({ segments })
        .eq('id', row.id).eq('segments', JSON.stringify(row.segments)).is('end_time', null).is('deleted_at', null).select('*').maybeSingle();
      if (saveError) throw saveError;
      if (saved) paused.push(saved as TimerRow);
    }
  }
  return paused;
}

/** What a v1 answer says about the timers a start or resume paused. */
export const pausedTimers = (rows: TimerRow[]) => (rows.length ? { paused_timers: rows.map(({ id, project_id }) => ({ id, project_id })) } : {});

const HOLD_INVOICES = 'time_entry_id, project_invoices ( invoice_number, status, deleted_at )';
const HOLD_PAYOUTS = 'time_entry_id, team_member_payouts ( payment_date, voided_at )';

/** Why one entry's time can no longer change (on an invoice, paid out), or null. */
export async function readEntryHold(service: SupabaseClient, entryId: string): Promise<EntryHold | null> {
  const [invoices, payouts] = await Promise.all([
    service.from('invoice_time_entry_allocations').select(HOLD_INVOICES).eq('time_entry_id', entryId),
    service.from('team_member_payout_allocations').select(HOLD_PAYOUTS).eq('time_entry_id', entryId),
  ]);
  if (invoices.error) throw invoices.error;
  if (payouts.error) throw payouts.error;
  return entryHold({ invoices: invoices.data, payouts: payouts.data } as unknown as EntryHoldRows);
}

/** Every hold at once, by entry, for the list the app loads. */
export async function readEntryHolds(service: SupabaseClient): Promise<Map<string, EntryHold>> {
  type Row = { time_entry_id: string | null };
  const [invoices, payouts] = await Promise.all([
    fetchAllRows<Row>((from, to, count) => service.from('invoice_time_entry_allocations').select(HOLD_INVOICES, { count }).order('id').range(from, to).returns<Row[]>()),
    fetchAllRows<Row>((from, to, count) => service.from('team_member_payout_allocations').select(HOLD_PAYOUTS, { count }).not('time_entry_id', 'is', null).order('id').range(from, to).returns<Row[]>()),
  ]);
  const rows = new Map<string, { invoices: unknown[]; payouts: unknown[] }>();
  const at = (id: string) => rows.get(id) ?? rows.set(id, { invoices: [], payouts: [] }).get(id)!;
  for (const row of invoices) if (row.time_entry_id) at(row.time_entry_id).invoices.push(row);
  for (const row of payouts) if (row.time_entry_id) at(row.time_entry_id).payouts.push(row);
  const holds = new Map<string, EntryHold>();
  for (const [id, held] of rows) {
    const hold = entryHold(held as unknown as EntryHoldRows);
    if (hold) holds.set(id, hold);
  }
  return holds;
}

/** Whether a hold binds this caller: what was paid out binds the person themselves, an invoice binds everyone. */
export const holdBinds = (hold: EntryHold | null, own: boolean, managesAll: boolean): hold is EntryHold => !!hold && (hold.by !== 'payout' || own || !managesAll);

/** "On invoice INV-012. Only the description and linked tasks can change." */
export const holdMessage = (hold: EntryHold) => `${hold.reason}. Only the description and linked tasks can change.`;

type ApprovedRow = { id: string; approval_status: string | null; approved_at: string | null; approved_by: string | null; submitted_at: string | null };

/**
 * A person correcting their own approved time. The database only takes a new
 * start from an entry nobody has approved, so approval is taken back first,
 * then the entry is written, and the workspace's own rule decides again:
 * approved at once where people's hours approve by themselves, else waiting
 * for whoever approves time. Billed or paid in between, or a write that
 * fails, leaves it approved as it was.
 */
export async function correctApproved<T>(service: SupabaseClient, before: ApprovedRow, write: (approval: Record<string, unknown>) => Promise<T>): Promise<T> {
  const now = new Date().toISOString();
  const { data: opened, error } = await service.from('project_time_entries')
    .update({ approval_status: 'pending', submitted_at: now, approved_at: null, approved_by: null })
    .eq('id', before.id).eq('approval_status', 'approved').is('deleted_at', null).select('id').maybeSingle();
  if (error) throw error;
  if (!opened) throw conflict('This entry changed while it was being edited. Read it again, then retry.', { reason: 'entry_changed' });
  try {
    const hold = await readEntryHold(service, before.id);
    if (hold) throw conflict(holdMessage(hold), { reason: 'time_locked' });
    const { data: settings } = await service.from('business_settings').select('auto_approve_human_hours').limit(1).maybeSingle();
    const auto = settings?.auto_approve_human_hours ?? true;
    return await write(auto ? { approval_status: 'approved', approved_at: now, approved_by: null } : {});
  } catch (failure) {
    const { approval_status, approved_at, approved_by, submitted_at } = before;
    // includes-deleted: the approval goes back even if the entry was deleted in between
    const { error: restoreError } = await service.from('project_time_entries')
      .update({ approval_status, approved_at, approved_by, submitted_at }).eq('id', before.id).eq('approval_status', 'pending');
    if (restoreError) console.error('[time] an entry stayed pending after a failed correction', restoreError);
    throw failure;
  }
}
