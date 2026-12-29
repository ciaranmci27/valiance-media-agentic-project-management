import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { reopenThread } from '@/lib/communications/inbox-service';

export const dynamic = 'force-dynamic';

/**
 * Reopen a conversation that is done, without Done's receipt: its newest handled email waits on a person again,
 * unreviewed, with the suggestions and replies owed the last Done set aside. Reminders that closed stay closed.
 * 409 while something already waits.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => reopenThread(inbox, params.threadId));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/reopen`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { permission: 'inbound_email.triage' });
