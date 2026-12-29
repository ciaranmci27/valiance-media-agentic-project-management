import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { changeProject, changeProjectSchema } from '@/lib/communications/inbox-change-project';

export const dynamic = 'force-dynamic';

/**
 * Another project in place of the one shown first: the plan still waiting follows it, suggestions about the old
 * project's tasks come off, and approved work stays where it is.
 * A person's own decision: their own key or connected AI tool; agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => changeProject(inbox, params.threadId, body.project_id));
  auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/change-project`, entityType: 'email_thread', entityId: params.threadId });
  return success(result);
}, { schema: changeProjectSchema, permission: 'inbound_email.triage' });
