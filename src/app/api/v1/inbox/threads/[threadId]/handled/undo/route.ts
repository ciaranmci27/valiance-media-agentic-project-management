import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { handledUndoSchema, undoThreadHandled } from '@/lib/communications/inbox-service';

export const dynamic = 'force-dynamic';

/**
 * Undo Done with the receipt it answered (undo): each email goes back to how it was, the suggestions and replies
 * owed it set aside wait again, and the person's own "Reply to" reminders it closed open again. Only what is still
 * as Done left it changes. A receipt from before suggestions and replies owed were in it still works.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => undoThreadHandled(inbox, params.threadId, body));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/handled/undo`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: handledUndoSchema, permission: 'inbound_email.triage' });
