/**
 * "I replied": a person answered from their own mail. Nobody waits for a
 * reply on the conversation any more: its replies owed are settled, the
 * person's own "Reply to ..." reminders close, and a written draft counts as
 * used. When nothing else waits on it (a suggestion, a question, an email the
 * agent has still to read), the conversation is done. One receipt, one Undo.
 */
import { z } from 'zod';
import { comms } from './db';
import { stillWaiting } from './inbox-approve';
import { ifMissing } from './inbox-handlers';
import {
  assertId, closeReplyReminders, handledUndoSchema, InboxError, loadTriageableThread, many, markThreadHandled, one, reopenReplyPoints, reopenReplyReminders,
  syncWaitingOn, undoThreadHandled, type InboxContext,
} from './inbox-service';
import type { ThreadRepliedResult } from './inbox-types';

const ids = z.array(z.uuid()).max(500);

/** "I replied"'s receipt, sent back to undo it (the app and the API). */
export const repliedUndoSchema = z.object({
  messages: ids,
  reply_points: ids,
  handled: handledUndoSchema.nullable(),
  /** The person's own "Reply to" reminders it closed, and the draft it marked as used. */
  reminders: ids.default([]),
  draft_id: z.uuid().nullable().default(null),
});
export type ThreadRepliedUndo = z.infer<typeof repliedUndoSchema>;

export async function markReplied(ctx: InboxContext, threadId: string): Promise<ThreadRepliedResult & { undo: ThreadRepliedUndo }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const db = comms(ctx.service);
  const now = new Date().toISOString();
  const [all, draft] = await Promise.all([
    many<{ id: string }>(db.from('messages').select('id').eq('thread_id', thread.id).neq('status', 'receiving')),
    one<{ id: string; status: string; copied_at: string | null }>(db.from('reply_drafts').select('id, status, copied_at')
      .eq('thread_id', thread.id).order('created_at', { ascending: false }).limit(1).maybeSingle()),
  ]);
  const messageIds = all.map((row) => row.id);
  const [messages, points, reminders, used] = await Promise.all([
    many<{ id: string }>(db.from('messages').update({ replied_at: now, replied_by: ctx.memberId })
      .eq('thread_id', thread.id).neq('status', 'receiving').is('replied_at', null).select('id')).catch(ifMissing([])),
    many<{ id: string; message_id: string | null }>(db.from('reply_points').update({ state: 'resolved', resolved_by: ctx.memberId, resolved_at: now })
      .eq('conversation_id', thread.id).eq('state', 'open').eq('to_agent', false).select('id, message_id')),
    closeReplyReminders(ctx, messageIds, now),
    draft?.status === 'ready' && !draft.copied_at
      ? many<{ id: string }>(db.from('reply_drafts').update({ copied_at: now }).eq('id', draft.id).is('copied_at', null).select('id'))
      : [],
  ]);
  const waits = await stillWaiting(ctx, thread.id);
  const finished = !waits.plan && !waits.reply && !waits.other;
  const handled = finished ? (await markThreadHandled(ctx, thread.id)).undo : null;
  await syncWaitingOn(ctx, thread.inbox_id, points.map((point) => point.message_id).filter((id): id is string => !!id));
  return {
    finished,
    undo: {
      messages: messages.map((row) => row.id), reply_points: points.map((row) => row.id), handled,
      reminders: reminders.map((row) => row.id), draft_id: used[0]?.id ?? null,
    },
  };
}

/**
 * Takes "I replied" back with its receipt: the emails wait for a reply again,
 * the replies owed and the reminders open again, the draft counts as unused,
 * and the conversation is no longer done when this had finished it. Only what
 * this person's "I replied" still holds changes.
 */
export async function undoReplied(ctx: InboxContext, threadId: string, undo: ThreadRepliedUndo): Promise<{ undone: boolean }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const db = comms(ctx.service);
  const messageIds = [...new Set(undo.messages)].map((id) => assertId(id, 'message id'));
  const [all, points] = await Promise.all([
    many<{ id: string }>(db.from('messages').select('id').eq('thread_id', thread.id)),
    undo.reply_points.length ? many<{ id: string }>(db.from('reply_points').select('id').in('id', undo.reply_points).eq('conversation_id', thread.id)) : [],
  ]);
  const here = new Set(all.map((row) => row.id));
  if (messageIds.some((id) => !here.has(id))) throw new InboxError(422, 'Those emails are not in this conversation');
  if (points.length !== new Set(undo.reply_points).size) throw new InboxError(422, 'Those replies are not in this conversation');
  // Done first: it was the last thing this did.
  if (undo.handled) await undoThreadHandled(ctx, thread.id, undo.handled);
  const [back, owedOn, reminders, drafts] = await Promise.all([
    messageIds.length
      ? many<{ id: string }>(db.from('messages').update({ replied_at: null, replied_by: null }).in('id', messageIds).eq('replied_by', ctx.memberId).select('id')).catch(ifMissing([]))
      : [],
    reopenReplyPoints(ctx, thread.id, points.map((row) => row.id)),
    reopenReplyReminders(ctx, [...here], undo.reminders),
    undo.draft_id
      ? many<{ id: string }>(db.from('reply_drafts').update({ copied_at: null }).eq('id', undo.draft_id).eq('thread_id', thread.id).not('copied_at', 'is', null).select('id'))
      : [],
  ]);
  await syncWaitingOn(ctx, thread.inbox_id, owedOn);
  return { undone: back.length + owedOn.length + reminders + drafts.length > 0 };
}
