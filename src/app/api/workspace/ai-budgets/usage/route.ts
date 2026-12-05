import { hasPermission } from '@/lib/access-control';
import { badRequest } from '@/lib/api/errors';
import { aiBudgetUsage, assertBudgetManager } from '@/lib/api/ai-budgets';
import { pageFrom, pageMeta, workspaceRoute } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * AI > Budgets, This month: { rows, meta, migration_pending }, rows as GET
 * /api/v1/ai-budgets/usage answers them (worst first; state near or used_up;
 * member_id; page and limit up to 100). For whoever manages AI budgets.
 */
export async function GET(request: Request) {
  return workspaceRoute(request, async ({ service, access }) => {
    assertBudgetManager(hasPermission(access, 'agents.budgets'));
    const searchParams = new URL(request.url).searchParams;
    const state = searchParams.get('state');
    const memberId = searchParams.get('member_id');
    if (state && state !== 'near' && state !== 'used_up') throw badRequest('state is near or used_up', { reason: 'invalid_state' });
    if (memberId && !UUID.test(memberId)) throw badRequest('member_id is a uuid');
    const { page, limit } = pageFrom(searchParams);
    const usage = await aiBudgetUsage(service, { state: state as 'near' | 'used_up' | null, memberId, page, limit });
    return { rows: usage.rows, meta: pageMeta(page, limit, usage.total), migration_pending: usage.migration_pending };
  }, { noStore: true });
}
