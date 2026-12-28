import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { deleteTemplateGroup, getTemplateGroup, renameTemplateGroup } from '@/lib/api/template-groups';
import { templateGroupSchema, type TemplateGroupInput } from '@/lib/template-groups';

/** One group. Its templates: GET /task-templates?group_id=. Permission: tasks.create or templates.manage. */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, teamMemberId, access, scopes }) =>
  success(await getTemplateGroup(supabase, { memberId: teamMemberId, access, scopes }, params.id)), { permission: ['tasks.create', 'templates.manage'] });

/** Renames it. Permission: templates.manage. */
export const PATCH = withApi<TemplateGroupInput, { id: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const { before, group } = await renameTemplateGroup(supabase, { memberId: teamMemberId, access, scopes }, params.id, body.name);
  logAudit(supabase, { method: 'PATCH', endpoint: `/api/v1/template-groups/${params.id}`, entityType: 'template_group', entityId: group.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: group, statusCode: 200 });
  return success(group);
}, { schema: templateGroupSchema, permission: 'templates.manage', idempotentPatch: true });

/** Deletes it. Its templates stay, listed on their own; restore brings the group back with them. Permission: templates.manage. */
export const DELETE = withApi<unknown, { id: string }>(async ({ supabase, params, teamMemberId, access, scopes, apiKeyId }) => {
  const group = await deleteTemplateGroup(supabase, { memberId: teamMemberId, access, scopes }, params.id);
  logAudit(supabase, { method: 'DELETE', endpoint: `/api/v1/template-groups/${params.id}`, entityType: 'template_group', entityId: group.id, apiKeyId, teamMemberId, beforeSnapshot: group, statusCode: 200 });
  return success({ id: group.id, deleted: true });
}, { permission: 'templates.manage' });
