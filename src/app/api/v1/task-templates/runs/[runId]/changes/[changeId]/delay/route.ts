import { currentActorVia } from '@/lib/api/request-context';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { explainTemplateRunChange } from '@/lib/api/template-runs';
import { delayInputSchema, type DelayInput } from '@/lib/task-delays';

/** Says why one change to started work made it later, after the fact. Said already: this puts it right. Permission: tasks.manage_assigned for your own steps and changes, else tasks.manage_all. */
export const PUT = withApi<DelayInput, { runId: string; changeId: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const result = await explainTemplateRunChange(supabase, { memberId: teamMemberId, access, scopes }, params.runId, params.changeId, body, currentActorVia() === 'mcp' ? 'mcp' : 'api');
  logAudit(supabase, { method: 'PUT', endpoint: `/api/v1/task-templates/runs/${params.runId}/changes/${params.changeId}/delay`, entityType: 'task_template_run', entityId: params.runId, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: { delay_id: result.delay_id }, statusCode: 200 });
  return success(result);
}, { schema: delayInputSchema, permission: ['tasks.manage_assigned', 'tasks.manage_all'] });
