import { withApi } from '@/lib/api/middleware';
import { ApiError } from '@/lib/api/errors';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { undoApprove, undoApproveSchema } from '@/lib/communications/inbox-approve';

export const dynamic = 'force-dynamic';

/**
 * Undo an approval with the receipt it answered (undo): what it added goes to Trash, or back to how it was, and
 * every suggestion waits again. Somebody else already on one of the tasks: 409 work_started names them and nothing
 * changes, until started says to keep those or undo everything.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => undoApprove(inbox, params.threadId, body));
  if (result.started.length) {
    throw new ApiError(409, 'CONFLICT', 'Somebody already started on this. Say what to do with their tasks: started keep or undo.', { reason: 'work_started', started: result.started });
  }
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/approve/undo`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: undoApproveSchema, permission: 'inbound_email.triage' });
