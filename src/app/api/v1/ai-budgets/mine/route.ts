import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { myAiBudget } from '@/lib/api/ai-budgets';

export const dynamic = 'force-dynamic';

/**
 * The key's own member's AI budget this month: { member_id, kind (person or
 * agent), budget (the one that binds, or null), budgets (every one that
 * applies: a person's own and each of their assistants' own; an agent's own
 * and its person's), about: true }. Amounts are about.
 *
 * Permission: any API scope the key carries and its member holds: reading
 * your own budget needs nothing more.
 */
export const GET = withApi(async ({ supabase, teamMemberId, access }) => {
  const response = success(await myAiBudget(supabase, teamMemberId, access.role));
  response.headers.set('Cache-Control', 'no-store');
  return response;
}, { permission: [...API_ENDPOINT_PERMISSIONS] });
