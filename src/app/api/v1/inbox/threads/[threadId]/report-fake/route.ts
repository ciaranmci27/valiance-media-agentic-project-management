import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { setSenderCheck, senderCheckSchema } from '@/lib/communications/sender-checks';

export const dynamic = 'force-dynamic';

/**
 * "Report as fake": the email (the newest when message_id is left out) becomes suspicious, so the agent's plans for it only propose and nothing applies on its own. Answers { message_ids, standing, verdict }; POST .../sender-check/undo takes it back.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only),
 * since an agent vouching for a sender would let a fake email vouch for itself.
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => setSenderCheck(inbox, params.threadId, body.message_id, 'fake'));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/report-fake`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: senderCheckSchema, optionalBody: true, permission: 'inbound_email.triage' });
