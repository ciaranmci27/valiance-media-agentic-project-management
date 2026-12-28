import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { restoreTemplateGroup } from '@/lib/api/template-groups';

/** Brings a deleted group back, with the templates that were in it and are in no other. Permission: templates.manage. */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, teamMemberId, access, scopes, apiKeyId }) => {
  const group = await restoreTemplateGroup(supabase, { memberId: teamMemberId, access, scopes }, params.id);
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/template-groups/${params.id}/restore`, entityType: 'template_group', entityId: group.id, apiKeyId, teamMemberId, afterSnapshot: group, statusCode: 200 });
  return success(group);
}, { permission: 'templates.manage' });
