import type { PillTone } from '@/components/ui/Pill';
import type { TemplateRunRow } from '@/lib/template-run-list';
import type { TemplateRunMove, TemplateRunView } from '@/lib/template-run-view';
import { formatCalendarDay } from '@/lib/time-format';

/** "Fri, Mar 14", with the year when it is another one. */
export const runDay = (date: string): string => formatCalendarDay(date, { weekday: true });

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "5 working days later", "2 working days earlier" or "On plan". */
export function lateness(days: number | null): { text: string; tone: 'good' | 'problem' | 'neutral' } | null {
  if (days === null) return null;
  if (!days) return { text: 'On plan', tone: 'good' };
  return days > 0 ? { text: `${count(days, 'working day')} later`, tone: 'problem' } : { text: `${count(-days, 'working day')} earlier`, tone: 'good' };
}

/** Why dates are out of date: what they count from moved, or nobody is late and the working days changed. */
export const whyToUpdate = (run: Pick<TemplateRunView, 'calendar_changed' | 'dates_to_update' | 'update_needs_reason'>) => (run.calendar_changed && !run.update_needs_reason ? 'Working days changed since this started.' : `What ${run.dates_to_update.length === 1 ? 'it counts' : 'they count'} from changed.`);

/** Steps this change moves to an earlier date that was waiting to be accepted: a longer lead time can still bring one forward. */
export function takenEarlier(run: Pick<TemplateRunView, 'dates_to_update'>, moves: readonly Pick<TemplateRunMove, 'step' | 'from' | 'to'>[]): number {
  const earlier = (move: Pick<TemplateRunMove, 'from' | 'to'>) => !!move.from && !!move.to && move.to < move.from;
  const waiting = new Set(run.dates_to_update.filter(earlier).map((move) => move.step));
  return moves.filter((move) => waiting.has(move.step) && earlier(move)).length;
}

/** A message from the engine, with its days as people write them. */
export const friendlyDays = (message: string) => message.replace(/\b\d{4}-\d{2}-\d{2}\b/g, (date) => runDay(date));

/** Where started work stands, in a list. */
export function standing(row: Pick<TemplateRunRow, 'status' | 'finish'>): { text: string; tone: PillTone } {
  const late = row.finish.days_late ?? 0;
  switch (row.status) {
    case 'late': return { text: `${count(late, 'working day')} late`, tone: 'problem' };
    case 'needs_date': return { text: 'Needs a date', tone: 'waiting' };
    case 'paused': return { text: 'Paused', tone: 'neutral' };
    case 'finished': return late > 0 ? { text: `${count(late, 'working day')} late`, tone: 'neutral' } : { text: 'Finished', tone: 'neutral' };
    default: return late < 0 ? { text: `${count(-late, 'working day')} early`, tone: 'good' } : { text: 'On time', tone: 'good' };
  }
}
