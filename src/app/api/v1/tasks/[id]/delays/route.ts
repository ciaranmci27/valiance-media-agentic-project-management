import { currentActorVia } from '@/lib/api/request-context';
import { withApi } from '@/lib/api/middleware';
import { created, success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { listTaskDelays, reportTaskDelay } from '@/lib/api/task-delays';
import { reportDelaySchema, type ReportDelayInput } from '@/lib/task-delays';

/** Why a task was late, each time someone said so, newest first. A guest never gets the details. Permission: delays.view, and the task. */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, teamMemberId, access, scopes }) =>
  success(await listTaskDelays(supabase, { memberId: teamMemberId, access, scopes }, params.id)), { permission: 'delays.view' });

/**
 * Says why a task is late, with its new date when that is known. What follows
 * a step of started work moves by the template's rules.
 * Permission: tasks.manage_assigned for the member's own tasks, else tasks.manage_all.
 */
export const POST = withApi<ReportDelayInput, { id: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const result = await reportTaskDelay(supabase, { memberId: teamMemberId, access, scopes }, params.id, body, currentActorVia() === 'mcp' ? 'mcp' : 'api');
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/tasks/${params.id}/delays`, entityType: 'task', entityId: params.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: { delay_id: result.delay_id, due_date: result.due_date }, statusCode: 201 });
  return created(result);
}, { schema: reportDelaySchema, permission: ['tasks.manage_assigned', 'tasks.manage_all'] });
