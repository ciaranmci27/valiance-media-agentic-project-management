import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { undoPlanChange } from '@/lib/communications/plan-changes';

export const dynamic = 'force-dynamic';

/**
 * Take back one change to a conversation's waiting plan. Only suggestions still waiting change, and what a person
 * settled since stays, so an agent asked to undo it may call this too.
 */
export const POST = withApi(async (ctx) => {
  const { params } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => undoPlanChange(inbox, params.id));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/plan-changes/${params.id}/undo`, entityType: 'email_thread', entityId: result.thread_id });
  return success(result);
}, { permission: 'inbound_email.triage' });
