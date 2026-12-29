import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { approvePlan } from '@/lib/communications/inbox-approve';
import { approvePlanSchema } from '@/lib/communications/plan-schemas';

export const dynamic = 'force-dynamic';

/**
 * Approve a conversation's plan in one go: the kept lines are added as the person's, each with its changes, the
 * ones left out are set aside, and the conversation is done when nothing else on it waits.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => approvePlan(inbox, params.threadId, body));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/approve`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: approvePlanSchema, permission: 'inbound_email.triage' });
