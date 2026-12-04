import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assertPersonCaller } from '@/lib/api/people-only';
import { auditInboxDecision, inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { moveThreadTasks, moveThreadTasksSchema } from '@/lib/communications/inbox-links';

export const dynamic = 'force-dynamic';

/**
 * The conversation moved to another project: the tasks the agent made from it follow, as in the app.
 * dry_run true lists them first, with who would lose them; then send the same call without it (task_ids
 * to move only some, lost_access unassign or add_to_project for whoever cannot open the new project).
 * A person's own decision with their own API key (no connected AI tool carries inbound_email.triage); agents, company or personal, are refused (403 people_only).
 */
export const POST = withApi(async (ctx) => {
  assertPersonCaller(ctx.access);
  const { params, body } = ctx;
  const inbox = inboxContextOf(ctx);
  const result = await inboxApi(() => moveThreadTasks(inbox, params.threadId, body as Parameters<typeof moveThreadTasks>[2]));
  if (!(body as { dry_run?: boolean }).dry_run) {
    auditInboxDecision(ctx, { method: 'POST', endpoint: `/api/v1/inbox/threads/${params.threadId}/move-tasks`, entityType: 'email_thread', entityId: params.threadId });
  }
  return success(result);
}, { schema: moveThreadTasksSchema, permission: 'inbound_email.triage' });
