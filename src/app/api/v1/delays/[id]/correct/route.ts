import { currentActorVia } from '@/lib/api/request-context';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { correctDelay } from '@/lib/api/task-delays';
import { delayInputSchema, type DelayInput } from '@/lib/task-delays';

/** Replaces what a delay says. What it said before is kept, and its dates never change. Permission: tasks.manage_assigned for your own, else tasks.manage_all. */
export const POST = withApi<DelayInput, { id: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const result = await correctDelay(supabase, { memberId: teamMemberId, access, scopes }, params.id, body, currentActorVia() === 'mcp' ? 'mcp' : 'api');
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/delays/${params.id}/correct`, entityType: 'task_delay', entityId: result.delay_id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: { delay_id: result.delay_id }, statusCode: 200 });
  return success(result);
}, { schema: delayInputSchema, permission: ['tasks.manage_assigned', 'tasks.manage_all'] });
