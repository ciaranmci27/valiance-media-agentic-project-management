import type { InboxPerson, ThreadHandledResult } from '@/lib/communications/inbox-types';
import { doneWords } from './list/row-words';

/** The few classes the open conversation's own controls share. */
export const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
/** Words that open or go somewhere. */
export const LINK = `rounded font-medium text-brand-300 hover:text-brand-200 ${FOCUS}`;
/** The header's controls: one height, radius and border, side by side. */
export const TOOL = `inline-flex h-8 items-center justify-center rounded-lg border border-white/[0.07] bg-white/[0.02] text-xs font-medium transition-colors hover:bg-white/[0.06] hover:text-white ${FOCUS}`;
/** A line that opens what is under it: an older email, the transcript. It bleeds a little so its words line up with the page's. */
export const FOLD_LINE = `-mx-2 -my-1 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-1 text-left hover:bg-white/[0.04] ${FOCUS}`;

/**
 * Who an email went to, short: "To Dana Lee, Sam Park and 12 more" (Cc
 * counted in the rest; lead is the part before "and"), and the whole list
 * for when it opens. A short list is said in full and does not fold (more is 0).
 */
export function recipientsLine(to: readonly Pick<InboxPerson, 'name' | 'address'>[], cc: readonly Pick<InboxPerson, 'name' | 'address'>[], shown = 2): { short: string; lead: string; full: string; more: number } | null {
  const name = (person: Pick<InboxPerson, 'name' | 'address'>) => person.name?.trim() || person.address;
  const full = [
    to.length ? `To ${to.map(name).join(', ')}` : '',
    cc.length ? `Cc ${cc.map(name).join(', ')}` : '',
  ].filter(Boolean).join(' · ');
  if (!full) return null;
  const everyone = [...to, ...cc];
  // One more name costs less than "and 1 more".
  if (everyone.length <= shown + 1) return { short: full, lead: full, full, more: 0 };
  const more = everyone.length - shown;
  const lead = `${to.length ? 'To' : 'Cc'} ${everyone.slice(0, shown).map(name).join(', ')}`;
  return { short: `${lead} and ${more} more`, lead, full, more };
}

/** What Done says: the suggestions it left, and the person's own reply reminders it closed with it. */
export function doneToast(done: Pick<ThreadHandledResult, 'suggestions_left' | 'closed_reminders'>): string {
  const closed = done.closed_reminders ?? [];
  const title = closed[0] && closed[0].length > 60 ? `${closed[0].slice(0, 57).trimEnd()}...` : closed[0];
  return [
    doneWords(1, done.suggestions_left ?? 0),
    ...(closed.length ? [closed.length === 1 ? `\u201c${title}\u201d is done too` : `${closed.length} reply reminders are done too`] : []),
  ].join('. ');
}
