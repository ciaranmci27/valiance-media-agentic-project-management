import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { answerHabit, answerHabitSchema } from '@/lib/communications/inbox-habits';

export const dynamic = 'force-dynamic';

/**
 * Answer the question a conversation asks about a repeated choice: yes writes a rule in the project's context, no is
 * never asked again, null takes the answer back.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => answerHabit(inbox, params.id, body.answer));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/habits/${params.id}`, entityType: 'inbox_habit', entityId: params.id });
  return success(result);
}, { schema: answerHabitSchema, permission: 'inbound_email.triage' });
