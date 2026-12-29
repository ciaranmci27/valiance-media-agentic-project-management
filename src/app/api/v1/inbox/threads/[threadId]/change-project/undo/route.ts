import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { changeProjectUndoSchema, undoChangeProject } from '@/lib/communications/inbox-change-project';

export const dynamic = 'force-dynamic';

/**
 * Undo a change of project with the receipt it answered (undo): the project before is back, and the suggestions with
 * it, as they were written. Only what is still as this person's change left it.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => undoChangeProject(inbox, params.threadId, body));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/change-project/undo`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: changeProjectUndoSchema, permission: 'inbound_email.triage' });
