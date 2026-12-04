import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { retireAgent } from '@/lib/api/agent-retire';

/**
 * Retires a company agent: it leaves AI Agents and pickers, and its history
 * (time, comments, runs, activity, audit) stays. In one step it is
 * suspended, its keys and delegations are revoked, it leaves agent server
 * keys, inbox handling and the org chart, its open questions are withdrawn,
 * its runs stopped, its claims and chat leases freed and its timers
 * finished now. 409 orchestrates_agents while it still directs agents
 * (naming them); 422 personal_agent for a personal assistant. Retiring it
 * again changes nothing (already_retired true).
 *
 * Permission: team.manage, an Owner's own key or connected AI tool (403
 * owner_only for anyone else, 403 people_only for an agent key), with the
 * AI agents module on.
 */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, params, access, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const { before, after, answer } = await retireAgent(supabase, { access, memberId: teamMemberId }, params.id);
  if (!answer.already_retired) {
    logAudit(supabase, { method: 'POST', endpoint: `/api/v1/agents/${params.id}/retire`, entityType: 'team_member', entityId: params.id, apiKeyId, teamMemberId, beforeSnapshot: before, afterSnapshot: { ...after, retire: answer }, statusCode: 200 });
  }
  return success(answer);
}, { permission: 'team.manage' });
