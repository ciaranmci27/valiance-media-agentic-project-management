import { currentActorVia } from '@/lib/api/request-context';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { changeTemplateRun } from '@/lib/api/template-runs';
import { changeTemplateRunSchema, type ChangeTemplateRunInput } from '@/lib/template-run-view';

/**
 * Changes work already started from a template, and moves what follows by the
 * template's rules: a step's date or when it was really finished, key dates,
 * lead times, skipping or putting back a step, who fills a role, what a step
 * counts from. dry_run true answers the same thing and writes nothing.
 * Writing is one transaction, one history entry and one notice per person.
 *
 * Permission: tasks.manage_assigned for the member's own steps, else tasks.manage_all.
 */
export const POST = withApi<ChangeTemplateRunInput, { runId: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const result = await changeTemplateRun(supabase, { memberId: teamMemberId, access, scopes }, params.runId, body, { via: currentActorVia() === 'mcp' ? 'mcp' : 'api' });
  if (result.change_id) {
    logAudit(supabase, { method: 'POST', endpoint: `/api/v1/task-templates/runs/${params.runId}/change`, entityType: 'task_template_run', entityId: params.runId, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: { change_id: result.change_id, summary: result.summary }, statusCode: 200 });
  }
  return success(result);
}, { schema: changeTemplateRunSchema, permission: ['tasks.manage_assigned', 'tasks.manage_all'] });
