import { withApi } from '@/lib/api/middleware';
import { assertPersonCaller } from '@/lib/api/people-only';
import { success } from '@/lib/api/response';
import { dismissTrustHint } from '@/lib/api/autonomy';

export const dynamic = 'force-dynamic';

/**
 * Not now: hides an agent's Trust more hint for 30 days. Its managers (and
 * whoever holds agents.autonomy) only; people only. Answers the view.
 *
 * Permission: team.read.
 */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  assertPersonCaller(access);
  return success(await dismissTrustHint(supabase, { memberId: teamMemberId, access, channel: 'api', scopes }, params.id));
}, { permission: 'team.read' });
