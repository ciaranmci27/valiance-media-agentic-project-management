import { withApi } from '@/lib/api/middleware';
import { paginated } from '@/lib/api/response';
import { parsePagination } from '@/lib/api/pagination';
import { templateRunHistory } from '@/lib/api/template-runs';

/**
 * What changed in work started from a template, newest first, paged: who, in
 * words, why, and what it did to the finish.
 *
 * Permission: tasks.read or tasks.manage_all (and the project). Not for guests.
 */
export const GET = withApi<unknown, { runId: string }>(async ({ supabase, params, searchParams, teamMemberId, access, scopes }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const { rows, total } = await templateRunHistory(supabase, { memberId: teamMemberId, access, scopes }, params.runId, { offset, limit });
  return paginated(rows, { page, limit, total });
}, { permission: ['tasks.read', 'tasks.manage_all'] });
