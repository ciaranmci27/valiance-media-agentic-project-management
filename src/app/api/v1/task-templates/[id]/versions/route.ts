import { withApi } from '@/lib/api/middleware';
import { paginated } from '@/lib/api/response';
import { parsePagination } from '@/lib/api/pagination';
import { listTemplateVersions } from '@/lib/api/template-versions';

/**
 * Every version of a template, newest first, paged: version, current, name,
 * item_count, task_count, saved_by, saved_by_name, saved_at.
 *
 * Permission: tasks.create or templates.manage, as for reading the template.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, searchParams, teamMemberId, access, scopes }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const { rows, total } = await listTemplateVersions(supabase, { memberId: teamMemberId, access, scopes }, params.id, { offset, limit });
  return paginated(rows, { page, limit, total });
}, { permission: ['tasks.create', 'templates.manage'] });
