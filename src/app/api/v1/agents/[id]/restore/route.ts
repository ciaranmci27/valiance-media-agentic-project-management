import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { restoreAgent } from '@/lib/api/agent-retire';

/**
 * Brings a retired agent back: active again, in AI Agents and pickers. Its
 * keys stay revoked (make new ones), and it is not put back on agent server
 * keys, inboxes or under an orchestrator. 409 not_retired for an agent that
 * is not retired. Answers { agent }.
 *
 * Permission: team.manage, an Owner's own key or connected AI tool (403
 * owner_only for anyone else, 403 people_only for an agent key), with the
 * AI agents module on.
 */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, access, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const { before, after } = await restoreAgent(supabase, { access, memberId: teamMemberId }, params.id);
  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/agents/${params.id}/restore`, entityType: 'team_member', entityId: params.id, apiKeyId, teamMemberId, beforeSnapshot: before, afterSnapshot: after, statusCode: 200 });
  return success({ agent: after });
}, { permission: 'team.manage' });
