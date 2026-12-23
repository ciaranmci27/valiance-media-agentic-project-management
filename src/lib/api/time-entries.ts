import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import type { TimeSegment } from '@/lib/types';
import { resegmentEntry } from '@/lib/time-entry-utils';
import { apiKeyAllows } from './access';
import { badRequest } from './errors';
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
