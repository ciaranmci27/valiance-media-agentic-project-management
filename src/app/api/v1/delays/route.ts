import { withApi } from '@/lib/api/middleware';
import { parsePagination } from '@/lib/api/pagination';
import { paginated } from '@/lib/api/response';
import { delayFiltersFrom, listDelays } from '@/lib/api/delay-report';

/**
 * Why work is late, across tasks: each delay once, as it stands, newest
 * first. Only in projects the key's member can open. Permission:
 * delays.view, with tasks.read (a guest gets no details).
 */
export const GET = withApi(async ({ supabase, searchParams, teamMemberId, access, scopes }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const { rows, total } = await listDelays(supabase, { memberId: teamMemberId, access, scopes }, delayFiltersFrom(searchParams), { offset, limit });
  return paginated(rows, { page, limit, total });
}, { permission: 'delays.view' });
