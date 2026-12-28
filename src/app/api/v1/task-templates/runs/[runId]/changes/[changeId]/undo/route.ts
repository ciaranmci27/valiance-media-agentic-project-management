import { currentActorVia } from '@/lib/api/request-context';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { undoTemplateRunChange } from '@/lib/api/template-runs';

/**
 * Takes one change back: every date, person and step it changed is as it was.
 * Refused (409 changed_since) once any of them changed again.
 *
 * Permission: tasks.manage_assigned for the member's own change, else tasks.manage_all.
 */
export const POST = withApi<unknown, { runId: string; changeId: string }>(async ({ supabase, params, teamMemberId, access, scopes, apiKeyId }) => {
  const result = await undoTemplateRunChange(supabase, { memberId: teamMemberId, access, scopes }, params.runId, params.changeId, currentActorVia() === 'mcp' ? 'mcp' : 'api');
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/task-templates/runs/${params.runId}/changes/${params.changeId}/undo`, entityType: 'task_template_run', entityId: params.runId, apiKeyId, teamMemberId, afterSnapshot: result, statusCode: 200 });
  return success(result);
}, { permission: ['tasks.manage_assigned', 'tasks.manage_all'] });
