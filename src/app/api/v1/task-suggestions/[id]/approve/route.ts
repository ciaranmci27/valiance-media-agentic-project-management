import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { approveSuggestionSchema } from '@/lib/schemas';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { notFound, badRequest, forbidden } from '@/lib/api/errors';
import { approveSuggestionAtomically, otherAssignees, type ApproveOverrides } from '@/lib/api/suggestion-approve';
import { logAudit } from '@/lib/api/audit';
import { accessAllowsProject, apiKeyAllows } from '@/lib/api/access';
import { linkApprovedSuggestionEmail } from '@/lib/api/suggestion-email';
import { gateSuggestionApproval } from '@/lib/api/agent-access';

export const POST = withApi<any, { id: string }>(async ({ supabase, params, body, apiKeyId, teamMemberId, access, scopes }) => {
  requireAgentsEnabled(access);

  const { data: before } = await supabase
    .from('task_suggestions')
    .select('*')
    .eq('id', params.id)
    .maybeSingle();
  if (!before) throw notFound('Suggestion');
  // A suggestion in a project in Trash is out of reach with it.
  const { data: liveProject } = await supabase.from('projects').select('id').eq('id', before.project_id).is('deleted_at', null).maybeSingle();
  if (!liveProject) throw notFound('Suggestion');
  if (!accessAllowsProject(access, before.project_id, 'api')) throw forbidden('Project scope denied');
  if (before.status !== 'pending' && before.status !== 'needs_info') {
    throw badRequest(`Cannot approve a suggestion with status "${before.status}"`);
  }

  // The agent it would go to, for the approver: refused (403) or waiting on its managers (202) before any task is made.
  const pending = await gateSuggestionApproval(supabase, access, teamMemberId, before, (body as { assigned_to?: string | null } | null)?.assigned_to);
  if (pending) return success(pending, 202);

  const reviewedBy = teamMemberId || apiKeyId;
  // One transaction: never approved with no task (lib/api/suggestion-approve.ts).
  const overrides = (body || {}) as ApproveOverrides;
  const others = await otherAssignees(supabase, access, teamMemberId, before, overrides, apiKeyAllows(access, scopes, 'tasks.manage_all'));
  const result = await approveSuggestionAtomically(supabase, params.id, overrides, reviewedBy, { suggestion: before, others });
  // Made from an email: the email is linked to the new task, when the approver reads its inbox.
  if (teamMemberId) await linkApprovedSuggestionEmail(supabase, { suggestionId: params.id, memberId: teamMemberId, access, channel: 'api' })
    .catch((error) => console.error('[suggestions] approve: linking the email failed:', error));

  logAudit(supabase, {
    method: 'POST',
    endpoint: `/api/v1/task-suggestions/${params.id}/approve`,
    entityType: 'suggestion',
    entityId: params.id,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    beforeSnapshot: before,
    afterSnapshot: result.suggestion,
    statusCode: 200,
  });

  return success({ suggestion: result.suggestion, task: result.task, ...(result.assignees_left_off ? { assignees_left_off: result.assignees_left_off } : {}) });
}, { schema: approveSuggestionSchema, permission: 'suggestions.manage' });
