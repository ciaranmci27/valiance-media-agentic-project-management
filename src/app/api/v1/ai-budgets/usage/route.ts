import { withApi } from '@/lib/api/middleware';
import { paginated } from '@/lib/api/response';
import { badRequest } from '@/lib/api/errors';
import { aiBudgetUsage } from '@/lib/api/ai-budgets';
import { pageFrom } from '@/lib/api/workspace-route';

export const dynamic = 'force-dynamic';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * This month's standing of every AI budget, worst first: { subject, binding,
 * base_usd, extended_usd, limit_usd, used_usd, percent, state (under, near
 * or used_up), period_start, period_end, warned_at, reached_at, told,
 * about: true }. Amounts are about: tokens with no reported cost are priced
 * from a table in code. state near keeps those from 80%, used_up those at
 * 100%; member_id keeps one person (and their assistants) or agent.
 * Paginated (page, limit 1-100, default 25).
 *
 * Permission: agents.budgets, with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, searchParams }) => {
  const state = searchParams.get('state');
  const memberId = searchParams.get('member_id');
  if (state && state !== 'near' && state !== 'used_up') throw badRequest('state is near or used_up', { reason: 'invalid_state' });
  if (memberId && !UUID.test(memberId)) throw badRequest('member_id is a uuid');
  const { page, limit } = pageFrom(searchParams);
  const usage = await aiBudgetUsage(supabase, { state: state as 'near' | 'used_up' | null, memberId, page, limit });
  return paginated(usage.rows, { page, limit, total: usage.total });
}, { permission: 'agents.budgets' });
