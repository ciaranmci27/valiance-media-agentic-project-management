'use client';

import { createContext } from 'react';
import { appLocale } from '@/lib/region';
import { INBOX_TAB_LABELS } from '@/lib/communications/inbox-types';
import type { AgentWorkUndo, InboxLinkedTask, InboxMeeting, InboxMessage, InboxPerson, InboxPlanItem, InboxReminder, ThreadState } from '@/lib/communications/inbox-types';
import { warningSubject, warningText } from '@/lib/communications/sender-standing';
import { formatElapsed, formatInZone } from '@/lib/time-format';
import { appTimeZone } from '@/lib/time-zone';
import type { PlanItemEdits } from '@/lib/communications/inbox-client';
import type { MovableTask } from '@/components/tasks/MoveTaskDialog';

/**
 * "Not a task" on a task the agent created from an email: it goes to Trash
 * (restorable), and the receipt stays with an Undo until the thread is left,
 * though the thread itself no longer lists a trashed task.
 */
export interface TaskUndo {
  /** Trashed from this thread, by task id, with the email it was linked from. */
  trashed: Record<string, { messageId: string; task: InboxLinkedTask }>;
  /** Absent for members who cannot change tasks. */
  notATask?: (messageId: string, task: InboxLinkedTask) => Promise<void>;
  undo: (taskId: string) => Promise<void>;
  /** The same for a reminder the agent set: "Not needed" to Trash, Undo back. */
  trashedReminders: Record<string, { messageId: string; reminder: InboxReminder }>;
  /** Null when this member cannot move that reminder to Trash, or an agent did not set it. */
  notNeeded: (reminder: InboxReminder) => ((messageId: string) => Promise<void>) | null;
  undoReminder: (reminderId: string) => Promise<void>;
  /** A link the agent made to existing work, taken off here, by linkKey, with what ties it again. */
  unlinked: Record<string, { messageId: string; task: InboxLinkedTask; link: AgentWorkUndo['links'][number] }>;
  /** Absent for members who cannot triage. */
  unlink?: (messageId: string, task: InboxLinkedTask) => Promise<void>;
  relink: (key: string) => Promise<void>;
  pending: string | null;
}
export const TaskUndoContext = createContext<TaskUndo>({
  trashed: {}, undo: async () => {}, trashedReminders: {}, notNeeded: () => null, undoReminder: async () => {},
  unlinked: {}, relink: async () => {}, pending: null,
});
/** One link of an email to a task, as a key: the same task can be linked more than one way. */
export function linkKey(messageId: string, task: { task_id: string; relation: string }): string {
  return `${messageId}:${task.task_id}:${task.relation}`;
}

/** True when the thread is filed on several projects: each linked task then names its own. */
export const ProjectLabelsContext = createContext(false);
/** Opens Move to project for a task the agent made; absent where the member cannot move it. */
export const MoveTaskContext = createContext<((task: MovableTask) => void) | null>(null);

/**
 * What a person does with the agent's plan from the thread: accept or dismiss
 * a proposal, undo one item or the whole plan, mark a reply owed as done.
 * Absent (undefined) for members who only view the inbox.
 */
export type PlanAction = 'accept' | 'dismiss' | 'undo' | 'undo_plan' | 'resolve';
export interface PlanActions {
  act?: (action: PlanAction, id: string) => Promise<void>;
  /**
   * A suggestion added (as it is, or changed first) or skipped, and an undo
   * or a skip taken back: through the outbox, so each shows at once and the
   * rest of the card stays live. `add` answers false when it was refused.
   */
  add?: (item: InboxPlanItem, edits?: PlanItemEdits) => Promise<boolean>;
  skip?: (item: InboxPlanItem) => Promise<void>;
  restore?: (item: InboxPlanItem) => Promise<void>;
  /** A card's waiting suggestions (all, or the ones selected) added or skipped in one request; edits carry each one's Ungroup. */
  addAll?: (cardKey: string, items: InboxPlanItem[], edits?: Record<string, PlanItemEdits>) => Promise<void>;
  skipAll?: (items: InboxPlanItem[]) => Promise<void>;
  /** Everything the agent did in a card taken back (Undo all), and put back (Restore all). */
  undoAll?: (cardKey: string, messageIds: string[] | null) => Promise<void>;
  restoreAll?: (cardKey: string) => Promise<void>;
  /** What each card's Undo all took back, while this thread stays open. */
  undone: Record<string, AgentWorkUndo>;
  /** An item id (replies owed, a plan's undo), or a card's bulk action ("undo-all:<card>"), while it runs. Suggestions show their own Saving dot instead. */
  pending: string | null;
  /** A meeting's Nothing to do, while it runs. */
  bulk: 'nothing' | null;
}
export const PlanActionsContext = createContext<PlanActions>({ pending: null, undone: {}, bulk: null });

export function shortDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric' }).format(new Date(year, month - 1, day));
}

/**
 * The thread's one state in its header, said once: Urgent wins while it
 * waits on someone, then Needs you or Needs reply, then Handled. New (the
 * agent is still reading) and Filtered say nothing here.
 */
export interface HeaderState {
  label: string;
  tone: 'problem' | 'waiting' | 'good';
  hint: string;
}
export function headerState(state: ThreadState, urgent: boolean): HeaderState | null {
  const waiting = state === 'needs_you' || state === 'needs_reply' || state === 'new';
  if (urgent && waiting) return { label: 'Urgent', tone: 'problem', hint: 'The agent read this as urgent' };
  if (state === 'needs_you') return { label: INBOX_TAB_LABELS.needs_you, tone: 'waiting', hint: 'A decision only you can make' };
  if (state === 'needs_reply') return { label: 'Needs reply', tone: 'waiting', hint: 'Someone is waiting on your reply' };
  if (state === 'handled') return { label: 'Handled', tone: 'good', hint: 'Dealt with' };
  return null;
}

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

/**
 * A meeting's details in one line: "Tue, Nov 11, 3:00 PM, 45 min, 4 people".
 * Null when it knows none of them.
 */
export function meetingLine(meeting: Pick<InboxMeeting, 'starts_at' | 'ends_at' | 'attendees'>, timeZone: string = appTimeZone()): string | null {
  const start = meeting.starts_at ? Date.parse(meeting.starts_at) : NaN;
  const end = meeting.ends_at ? Date.parse(meeting.ends_at) : NaN;
  const people = meeting.attendees.length;
  const parts = [
    Number.isFinite(start) ? formatInZone(start, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }, timeZone) : null,
    Number.isFinite(start) && Number.isFinite(end) && end > start ? formatElapsed(end - start) : null,
    people ? `${people} ${people === 1 ? 'person' : 'people'}` : null,
  ].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

/**
 * Whether an email leaves anyone something to act on: it waits on someone,
 * or the agent did or suggests work from it. A filtered email, a pitch, or a
 * notification nobody acts on does not.
 */
export function leavesSomethingToDo(message: Pick<InboxMessage, 'status' | 'triage' | 'plan' | 'linked_tasks' | 'reminders' | 'reply_points'>): boolean {
  if (message.status === 'ignored') return false;
  if (message.status === 'new' || message.status === 'needs_human') return true;
  if (message.triage?.category === 'outreach') return false;
  const live = (message.plan?.items ?? []).some((item) => item.type !== 'ask' && !['dismissed', 'expired', 'skipped', 'undone'].includes(item.state));
  return live || message.linked_tasks.length > 0 || message.reminders.length > 0 || (message.reply_points ?? []).some((point) => point.state === 'open');
}

/**
 * The small shield after a sender's name, only when it matters:
 * - suspicious, with something to act on: problem (red);
 * - suspicious, with nothing to act on (a promo, a notification): muted grey;
 * - a person confirmed it ("This is really them"): a quiet confirmed shield, so Undo stays in reach;
 * - verified, known or plain unverified: none.
 * The check is on the outer sender (From): on a teammate's forward that is
 * the forwarder, so the words say so and name who wrote the original.
 */
export interface SenderShield {
  tone: 'problem' | 'muted' | 'confirmed';
  /** Whom it is about: the sender shown, or the teammate who forwarded it. */
  about: 'sender' | 'forwarder';
  /** One line: "May not be from Dana Lee", "About the forwarder, Sarah Chen". */
  headline: string;
  /** Why, in plain words. */
  reason: string;
  /** For a forward: who wrote the original, whom the warning is not about. */
  notAbout: string | null;
}
export function senderShield(message: Pick<InboxMessage, 'trust' | 'from' | 'original_sender' | 'routing_basis' | 'forwarded_by' | 'status' | 'triage' | 'plan' | 'linked_tasks' | 'reminders' | 'reply_points'>): SenderShield | null {
  const standing = message.trust.standing ?? (message.trust.level === 'trusted' ? 'verified' : 'unverified');
  const check = message.trust.check ?? null;
  // The same words the list row's pill uses (senderWarning), so the two agree.
  const { about, forwarderName, headline, notAbout } = warningSubject(message.from,
    message.routing_basis === 'forwarded_original' ? message.original_sender : null, message.forwarded_by?.name);
  if (standing === 'suspicious') {
    return {
      tone: leavesSomethingToDo(message) ? 'problem' : 'muted',
      about,
      headline,
      reason: warningText(message.trust.signals ?? []) ?? 'Something about this email does not add up.',
      notAbout,
    };
  }
  if (check?.verdict === 'real') {
    return { tone: 'confirmed', about, headline: forwarderName ? `The forwarder, ${forwarderName}, is confirmed` : 'Confirmed as really them', reason: `${check.by} said this is really them.`, notAbout };
  }
  return null;
}

/** A request held back for a toast's Undo window (heldSend). */
export interface HeldSend {
  /** Sends it now, if it still waits: the thread closes, or the page goes away. */
  flush: () => void;
  /** Takes it off before it goes; false once it went (or was already taken off). */
  cancel: () => boolean;
  /** True while it waits to go. */
  readonly waiting: boolean;
}

/**
 * Holds a request back for `ms` so a toast's Undo can take it off. It goes
 * once: when the window ends, when the page goes away (pagehide, with
 * `leaving` true, so the caller can send it with keepalive), or on flush.
 */
export function heldSend(send: (leaving: boolean) => void, ms: number,
  page: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null = typeof window === 'undefined' ? null : window): HeldSend {
  let state: 'waiting' | 'sent' | 'cancelled' = 'waiting';
  const settle = (next: 'sent' | 'cancelled') => {
    state = next;
    clearTimeout(timer);
    page?.removeEventListener('pagehide', onHide);
  };
  const go = (leaving: boolean) => {
    if (state !== 'waiting') return;
    settle('sent');
    send(leaving);
  };
  const onHide = () => go(true);
  const timer = setTimeout(() => go(false), ms);
  page?.addEventListener('pagehide', onHide);
  return {
    flush: () => go(true),
    cancel: () => {
      if (state !== 'waiting') return false;
      settle('cancelled');
      return true;
    },
    get waiting() { return state === 'waiting'; },
  };
}
