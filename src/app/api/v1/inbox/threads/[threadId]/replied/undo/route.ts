import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { repliedUndoSchema, undoReplied } from '@/lib/communications/inbox-replied';

export const dynamic = 'force-dynamic';

/**
 * Undo "I replied" with the receipt it answered (undo): the emails wait for a reply again, and what it settled or
 * finished is as it was. Only what this person's "I replied" still holds changes.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => undoReplied(inbox, params.threadId, body));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/replied/undo`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: repliedUndoSchema, permission: 'inbound_email.triage' });
