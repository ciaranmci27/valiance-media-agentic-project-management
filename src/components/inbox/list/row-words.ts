/**
 * What a list row says, worked out from the row alone: its one pill, the
 * quiet line, its times, and what Done tells you. Pure, so it is tested
 * without a browser.
 */
import type { InboxFilter, InboxTab, InboxThreadSummary } from '@/lib/communications/inbox-types';
import type { sortIssue } from '@/lib/communications/inbox-waiting';
import { conversationStatus } from '@/lib/communications/live-plan';
import { formatAgo, formatElapsed, formatInZone, formatTime } from '@/lib/time-format';
import { appTimeZone, dayKeyIn, yearIn } from '@/lib/time-zone';

/** The views a person switches between; the other places are in the filter. */
export const NAV_VIEWS = ['all', 'updates', 'ignored'] as const satisfies readonly InboxTab[];
export const MORE_PLACES = ['fyi', 'codes', 'everything'] as const satisfies readonly InboxTab[];
export const PLACE_WORDS: Record<(typeof MORE_PLACES)[number], string> = { fyi: 'FYI', codes: 'Codes', everything: 'All email' };

/** What the filter narrows a view to, in the order it lists them. */
export const SHOW_ONLY = ['meetings', 'attachments', 'needs_reply', 'handled', 'unassigned'] as const satisfies readonly InboxFilter[];
const FILTER_WORDS: Record<InboxFilter, string> = {
  meetings: 'Meetings', attachments: 'With attachments', needs_reply: 'Needs reply', handled: 'Done', unassigned: 'No project',
  needs_you: 'Needs you', new: 'New',
};

/** The filter's choices. One an older link turned on (New) is listed while it is on, so it can be turned off. */
export function filterChoices(active: InboxFilter | null, inProject: boolean): { key: InboxFilter; label: string }[] {
  const keys: InboxFilter[] = SHOW_ONLY.filter((key) => !(inProject && key === 'unassigned'));
  if (active && !keys.includes(active)) keys.push(active);
  return keys.map((key) => ({ key, label: FILTER_WORDS[key] }));
}

/** A search result's place, when it is not the Inbox. */
const FOUND_IN: Record<NonNullable<InboxThreadSummary['place']>, string | null> = {
  all: null, fyi: 'In FYI', updates: 'In Updates', codes: 'In Codes', ignored: 'In Filtered',
};

/** What an empty view holds. */
export const VIEW_EMPTY: Partial<Record<InboxTab, { title: string; description: string }>> = {
  all: { title: 'You’re all caught up', description: 'New email and meetings show up here.' },
  fyi: { title: 'Nothing in FYI', description: 'Conversations that need nothing from you land here.' },
  updates: { title: 'No updates', description: 'Automatic mail nobody needs to act on lands here.' },
  codes: { title: 'No codes', description: 'One-time sign-in codes land here. Codes are never read by an agent.' },
  ignored: { title: 'Nothing filtered', description: 'Pitches, bulk mail and mail your rules filter land here.' },
  everything: { title: 'No email yet', description: 'Every email, wherever it was sorted.' },
};

/** Why nobody sorts this inbox, when nobody does. */
export type SortIssue = ReturnType<typeof sortIssue>;

export type PillKind = 'plan' | 'question' | 'reply' | 'reply_needed' | 'unread' | 'project' | 'sorting';
export interface RowPill {
  kind: PillKind;
  label: string;
  /** Said on hover and to screen readers, when the label alone leaves a question. */
  hint: string | null;
}

/** How long it has waited, in its largest whole unit: "45 min", "5 h", "2 days". */
export function waitedFor(since: string, now: Date = new Date()): string {
  const ms = Math.max(0, now.getTime() - new Date(since).getTime());
  const hour = 3_600_000;
  return formatElapsed(ms < hour ? ms : Math.floor(ms / hour) * hour);
}

/** The one pill a row shows, or null when nothing about it waits. */
export function rowPill(row: InboxThreadSummary, waiting: boolean, issue: SortIssue, now: Date = new Date()): RowPill | null {
  switch (conversationStatus(row)) {
    case 'plan': return { kind: 'plan', label: `${row.suggestion_count} to approve`, hint: null };
    case 'question': return { kind: 'question', label: 'Question', hint: null };
    case 'reply': return { kind: 'reply', label: 'Reply ready', hint: null };
    case 'reply_needed': return { kind: 'reply_needed', label: 'Reply needed', hint: row.asked ? `${row.asked.who} asked: ${row.asked.what}` : null };
    case 'unread': return { kind: 'unread', label: `Not read for ${waitedFor(row.unread!.since, now)}`, hint: row.unread!.reason };
    case null: break;
  }
  // The only thing left is the project the agent picked: a bold row always says why it is.
  if (waiting && row.confirm_project) return { kind: 'project', label: 'Confirm project', hint: 'The agent picked the project. Open it to confirm or change it.' };
  if (row.has_new && issue) return { kind: 'sorting', label: issue.label, hint: issue.message };
  return null;
}

/** The quiet third line: only on mail that waits for nobody and is not done. A search says where it found it. */
export function quietLine(row: InboxThreadSummary, quiet: boolean, searching: boolean): string | null {
  const place = searching && row.place ? FOUND_IN[row.place] : null;
  const words = quiet && !row.reviewed ? row.quiet_reason || row.summary || row.snippet : null;
  return [place, words].filter(Boolean).join(' · ') || null;
}

/** When it came in, as short as it reads: "12 min", "5 h", "Yesterday", "Nov 26". */
export function shortAgo(value: string, now: Date = new Date()): string {
  return formatAgo(value, { now }).replace(/ ago$/, '');
}

/** A meeting's second line: "Today, 4:00 PM · 45 min". */
export function meetingLine(startsAt: string | null, endsAt: string | null, now: Date = new Date(), timeZone: string = appTimeZone()): string {
  if (!startsAt) return 'Meeting';
  const start = new Date(startsAt);
  const days = Math.round((Date.parse(dayKeyIn(start, timeZone)) - Date.parse(dayKeyIn(now, timeZone))) / 86_400_000);
  const day = days === 0 ? 'Today' : days === -1 ? 'Yesterday' : days === 1 ? 'Tomorrow'
    : formatInZone(start, { weekday: 'short', month: 'short', day: 'numeric', ...(yearIn(start, timeZone) === yearIn(now, timeZone) ? {} : { year: 'numeric' }) }, timeZone);
  const length = endsAt ? new Date(endsAt).getTime() - start.getTime() : 0;
  return `${day}, ${formatTime(start, timeZone)}${length >= 60_000 ? ` · ${formatElapsed(length)}` : ''}`;
}

/** What the list says after Done: "Done. 5 suggestions weren’t approved", "3 done". */
export function doneWords(count: number, left: number): string {
  const done = count === 1 ? 'Done' : `${count} done`;
  return left ? `${done}. ${left} ${left === 1 ? 'suggestion wasn’t' : 'suggestions weren’t'} approved` : done;
}
