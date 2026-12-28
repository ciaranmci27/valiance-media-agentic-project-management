import { withApi } from '@/lib/api/middleware';
import { created, paginated } from '@/lib/api/response';
import { parsePagination } from '@/lib/api/pagination';
import { logAudit } from '@/lib/api/audit';
import { createTemplateGroup, listTemplateGroups } from '@/lib/api/template-groups';
import { templateGroupSchema, type TemplateGroupInput } from '@/lib/template-groups';

/** Groups of templates by name, with how many templates and how much started work the key's member can see in each. Permission: tasks.create or templates.manage. */
export const GET = withApi(async ({ supabase, searchParams, teamMemberId, access, scopes }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const groups = await listTemplateGroups(supabase, { memberId: teamMemberId, access, scopes });
  return paginated(groups.slice(offset, offset + limit), { page, limit, total: groups.length });
}, { permission: ['tasks.create', 'templates.manage'] });

/** Makes an empty group. Permission: templates.manage. */
export const POST = withApi<TemplateGroupInput>(async ({ supabase, body, teamMemberId, access, scopes, apiKeyId }) => {
  const group = await createTemplateGroup(supabase, { memberId: teamMemberId, access, scopes }, body.name);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/template-groups', entityType: 'template_group', entityId: group.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: group, statusCode: 201 });
  return created(group);
}, { schema: templateGroupSchema, permission: 'templates.manage' });
