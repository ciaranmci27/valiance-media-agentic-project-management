import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { restoreTemplateVersion } from '@/lib/api/template-versions';
import { restoreTemplateVersionSchema } from '@/lib/task-templates';

/**
 * Saves an earlier version's content as the newest version. Where the
 * template is used stays as it is, and people who have left are taken off
 * their steps (named in notes). expected_version refuses a template someone
 * changed since (409 template_changed). Answers the template with notes.
 *
 * Permission: as for changing the template.
 */
export const POST = withApi<{ expected_version?: number }, { id: string; version: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const { before, template, notes } = await restoreTemplateVersion(supabase, { memberId: teamMemberId, access, scopes }, params.id, Number(params.version), body?.expected_version);
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/task-templates/${params.id}/versions/${params.version}/restore`, entityType: 'task_template', entityId: params.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: template, statusCode: 200 });
  return success({ ...template, notes });
}, { schema: restoreTemplateVersionSchema, optionalBody: true, permission: ['templates.manage', 'projects.manage'] });
