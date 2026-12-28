import { withApi } from '@/lib/api/middleware';
import { parsePagination } from '@/lib/api/pagination';
import { paginated } from '@/lib/api/response';
import { listTemplateRuns, runFiltersFrom } from '@/lib/api/template-runs';

/**
 * Work started from templates, across projects, a line each: where it
 * stands, its next step and when it finishes. What needs someone comes
 * first; finished work is newest first. meta.counts has how many there are
 * of each status. Only in projects the key's member can open, never for a guest.
 *
 * Permission: tasks.create or templates.manage.
 */
export const GET = withApi(async ({ supabase, searchParams, teamMemberId, access, scopes }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const { rows, total, counts, complete } = await listTemplateRuns(supabase, { memberId: teamMemberId, access, scopes }, { ...runFiltersFrom(searchParams), offset, limit });
  return paginated(rows, { page, limit, total }, { counts, complete });
}, { permission: ['tasks.create', 'templates.manage'] });
