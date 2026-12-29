/** Where an open conversation stands, for its card and for the button that jumps to it. Pure but for the ticks it counts. */
import type { ApprovePlanUndo, InboxMessage, InboxReplyDraft, InboxThreadDetail, StartedWork } from '@/lib/communications/inbox-types';
import { detailWaiting } from '@/lib/communications/inbox-optimistic';
import { draftWaiting } from '@/lib/communications/inbox-view';
import { conversationStatus, livePlan, type ConversationStatus } from '@/lib/communications/live-plan';
import { UNREAD_AFTER_MINUTES } from '@/lib/communications/unread';
import { draftFor, planDraft, type PlanDraft } from './plan-store';
import { lineText } from './plan-words';

/** Settled by a person: Done, or an approval that finished it. */
export function isSettled(detail: InboxThreadDetail): boolean {
  return detailWaiting(detail).reviewed;
}

/** The email somebody has to say is real or fake: the newest suspicious one, while nobody has. Null when there is no such question. */
export function doubtedMessage(detail: InboxThreadDetail): InboxMessage | null {
  if (!detail.impostor || isSettled(detail)) return null;
  const newestFirst = [...detail.messages].reverse();
  if (newestFirst.some((message) => message.trust.check)) return null;
  return newestFirst.find((message) => message.trust.standing === 'suspicious') ?? newestFirst[0] ?? null;
}

/** The reply (or the email after a meeting) the agent wrote for how things stand now: one a newer email overtook is not it. */
export function readyReply(detail: InboxThreadDetail): (InboxReplyDraft & { body: string }) | null {
  const draft = detail.reply_draft;
  if (draft?.status !== 'ready' || !draft.body) return null;
  const written = Date.parse(draft.completed_at ?? draft.created_at);
  return detail.messages.some((message) => Date.parse(message.received_at) > written) ? null : { ...draft, body: draft.body };
}

/** Somebody said they answered the newest email from their own mail: here, or before this page was loaded (when the server says so). */
export function isReplied(detail: InboxThreadDetail, repliedTo: string | null): boolean {
  const newest: (InboxMessage & { replied_at?: string | null }) | undefined = detail.messages[detail.messages.length - 1];
  return !!newest && (newest.id === repliedTo || !!newest.replied_at);
}

/**
 * What the agent is doing, in words. Only what is true: something was asked
 * for and nothing came back yet, or an email came in minutes ago to an inbox
 * it reads. One that waits longer than that is unread, not being read.
 */
export function busyWords(detail: InboxThreadDetail, asked: PlanDraft['asked'], now: number = Date.now()): string | null {
  const meeting = detail.channel === 'meeting';
  const recent = (since: string | number) => now - Number(new Date(since)) < UNREAD_AFTER_MINUTES * 60_000;
  const waiting = asked && recent(asked.at) ? asked : null;
  const newest = detail.messages[detail.messages.length - 1];
  if (detail.reply_draft?.status === 'requested' || (waiting?.what === 'draft' && waiting.was === (detail.reply_draft?.id ?? null))) return meeting ? 'Writing an email' : 'Writing a reply';
  if (waiting?.what === 'plan' && waiting.was === livePlan(detail).at) return meeting ? 'Reading the meeting' : 'Reading the email';
  if (newest?.status !== 'new' || detail.unread || detail.inbox.sorting_state !== 'configured') return null;
  if (newest.answer && recent(newest.answer.at)) return 'Making a plan';
  return recent(newest.received_at) ? (meeting ? 'Reading the meeting' : 'Reading the email') : null;
}

/** The receipt of an approval made before this page was loaded, read from what the conversation shows. Null when nobody approved anything. */
export function receiptShown(detail: InboxThreadDetail): ApprovePlanUndo | null {
  const plan = livePlan(detail);
  const approved = plan.added.filter((item) => item.state === 'accepted').map((item) => item.id);
  if (!approved.length) return null;
  const newest = detail.messages[detail.messages.length - 1];
  return {
    approved,
    left_out: plan.left.filter((item) => !item.replaced).map((item) => item.id),
    // Approving finished it, so it waits on a person again.
    handled: isSettled(detail) && newest ? { messages: [{ id: newest.id, status: 'needs_human', unreviewed: true }], reminders: [] } : null,
  };
}

/** The work an Undo would take back that somebody already started. */
export function startedOn(detail: InboxThreadDetail, receipt: ApprovePlanUndo): StartedWork[] {
  const approved = new Set(receipt.approved);
  return livePlan(detail).added.flatMap((item) => (approved.has(item.id) && item.started_by ? [{ item_id: item.id, title: item.title || lineText(item), by: item.started_by }] : []));
}

export function threadStatus(detail: InboxThreadDetail): ConversationStatus {
  const waiting = detailWaiting(detail);
  const plan = livePlan(detail);
  return conversationStatus({
    ...waiting,
    // Reviewed settles it, but for a reply nobody has copied yet.
    draft_ready: draftWaiting(detail.reply_draft ? [detail.reply_draft] : [], detail.messages.map((message) => ({
      received_at: message.received_at, reviewed_at: message.reviewed_at, reviewed_by_person: !!message.reviewed_by,
    }))),
    suggestion_count: plan.count,
    question: !!plan.questionOn,
    impostor: doubtedMessage(detail) ? detail.impostor : null,
    // The question about the sender waits as long as nobody answered it.
    waits_on_you: true,
    unread: detail.unread,
    place: detail.place,
  });
}

/** What the button that jumps to the card says, or null when nothing waits: "3 to approve", "Question", "Reply ready", "Not read yet". */
export function statusWords(detail: InboxThreadDetail): string | null {
  switch (threadStatus(detail)) {
    case 'question': return 'Question';
    case 'plan': {
      const items = livePlan(detail).waiting.flatMap(({ item, steps }) => [item, ...steps]);
      const { off } = draftFor(planDraft(detail.id), items);
      return `${items.length - off.size} to approve`;
    }
    case 'reply': return 'Reply ready';
    case 'reply_needed': return 'Reply needed';
    case 'unread': return 'Not read yet';
    default: return null;
  }
}
