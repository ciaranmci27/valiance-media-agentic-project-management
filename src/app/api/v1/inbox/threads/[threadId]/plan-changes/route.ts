import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { inboxApi, inboxContextOf } from '@/lib/api/inbox-api';
import { logInboxAudit } from '@/lib/communications/inbox-audit';
import { comms } from '@/lib/communications/db';
import { changePlan } from '@/lib/communications/plan-changes';
import { planChangesSchema, type PlanChangesRequest } from '@/lib/communications/plan-schemas';

export const dynamic = 'force-dynamic';

/**
 * Change the plan waiting on a conversation because a person asked in the chat: suggestions to add, waiting ones to
 * change or take off. Everything it leaves waits for a person's OK: nothing is approved here, so agents may call it.
 * Asking for what is already there adds nothing and points at it.
 */
export const POST = withApi<PlanChangesRequest, { threadId: string }>(async (ctx) => {
  const { params, body } = ctx;
  const result = await inboxApi(() => changePlan(inboxContextOf(ctx), params.threadId, body, { apiKeyId: ctx.apiKeyId }));
  const { receipt } = result;
  const { data: thread } = await comms(ctx.supabase).from('conversations').select('inbox_id').eq('id', receipt.thread_id).single();
  // A personal inbox's audit line keeps ids and counts, never the suggestions' words.
  await logInboxAudit(ctx.supabase, (thread as { inbox_id: string }).inbox_id, {
    method: 'POST',
    endpoint: `/api/v1/inbox/threads/${params.threadId}/plan-changes`,
    entityType: 'email_thread',
    entityId: receipt.thread_id,
    apiKeyId: ctx.apiKeyId,
    teamMemberId: ctx.teamMemberId,
    requestBody: body,
    afterSnapshot: result,
    statusCode: 200,
  }, { change_id: receipt.id, added: receipt.added.length, changed: receipt.changed.length, removed: receipt.removed.length, already: receipt.already.length });
  return success(result);
}, { schema: planChangesSchema, permission: 'inbound_email.triage' });
