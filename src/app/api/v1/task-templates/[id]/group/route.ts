import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { setTemplateGroup } from '@/lib/api/template-groups';
import { setTemplateGroupSchema, type SetTemplateGroupInput } from '@/lib/template-groups';

/** Puts a template in a group, or takes it out (group_id null). Not a new version of it. Permission: templates.manage. */
export const PUT = withApi<SetTemplateGroupInput, { id: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const { before, template } = await setTemplateGroup(supabase, { memberId: teamMemberId, access, scopes }, params.id, body.group_id);
  logAudit(supabase, { method: 'PUT', endpoint: `/api/v1/task-templates/${params.id}/group`, entityType: 'task_template', entityId: template.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: { group: before.group ?? null }, afterSnapshot: { group: template.group ?? null }, statusCode: 200 });
  return success({ template_id: template.id, group: template.group ?? null });
}, { schema: setTemplateGroupSchema, permission: 'templates.manage' });
