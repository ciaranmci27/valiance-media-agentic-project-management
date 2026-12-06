import { withApi } from '@/lib/api/middleware';
import { assertPersonCaller } from '@/lib/api/people-only';
import { success } from '@/lib/api/response';
import { requestFullAutonomy } from '@/lib/api/autonomy';

export const dynamic = 'force-dynamic';

/**
 * Request full autonomy for an agent you manage but cannot make Fully
 * autonomous yourself: every active person who holds agents.autonomy gets one
 * approval (action agent.autonomy) in Needs you; the first to approve makes
 * it Fully autonomous and closes the rest, and you are told. Asking again
 * while one is open asks nobody twice (created false, 200). 201 { created,
 * approval_ids, view }. 409 already_autonomous, can_set_yourself,
 * no_approver; 403 not_your_agent. People only (403 people_only).
 *
 * Permission: team.read.
 */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  assertPersonCaller(access);
  const result = await requestFullAutonomy(supabase, { memberId: teamMemberId, access, channel: 'api', scopes }, params.id);
  return success(result, result.created ? 201 : 200);
}, { permission: 'team.read' });
