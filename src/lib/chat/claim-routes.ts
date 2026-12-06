import type { ApiContext } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { forbidden } from '@/lib/api/errors';
import { aiBudgetStop } from '@/lib/api/ai-budgets';
import { hostedAgent, isHostKey } from '@/lib/api/host-keys';
import { requireCaller } from './messages';
import { chatClaim, type ChatClaimAction, type ChatClaimInput, type ChatClaimSubject } from './claims';
import { signalWorkingAfterLease } from './working';

/**
 * The agent a chat lease or typing call acts for: an agent's own key acts
 * for itself; a host key (agents.host) for the agent it names in agent_id,
 * one it serves.
 */
export async function chatLeaseAgent(
  { supabase, access, scopes, teamMemberId, principalId, apiKeyId }: Pick<ApiContext<unknown, unknown>, 'supabase' | 'access' | 'scopes' | 'teamMemberId' | 'principalId' | 'apiKeyId'>,
  agentIdInput: string | undefined,
): Promise<string> {
  if (isHostKey(scopes)) return (await hostedAgent(supabase, apiKeyId, agentIdInput)).memberId;
  requireAgentsEnabled(access);
  await requireCaller(supabase, { memberId: teamMemberId, access, principalId });
  if (agentIdInput && agentIdInput.toLowerCase() !== teamMemberId) {
    throw forbidden('An agent leases chat for itself: leave agent_id out', { reason: 'own_lease_only', hint: 'agent_id is for a host key (agents.host) leasing for an agent it serves.' });
  }
  return teamMemberId;
}

/**
 * The six chat lease routes, one shape: POST /api/v1/chat/messages/{id}/claim
 * (extend, release) and POST /api/v1/chat/conversations/{id}/claim (extend,
 * release). An agent's own key leases for itself (instance_id names its
 * worker); a host key (agents.host) leases for an agent it serves (agent_id),
 * in that agent's name. Each route file wraps it in withApi with
 * chatClaimSchema and the permissions notifications.manage_own or agents.host.
 * Claim and extend also show the person the agent is working (lib/chat/working.ts).
 */
export function chatClaimHandler(subject: ChatClaimSubject, action: ChatClaimAction) {
  const base = subject === 'message' ? 'messages' : 'conversations';
  return async (ctx: ApiContext<ChatClaimInput, { id: string }>) => {
    const { supabase, params, body, apiKeyId, teamMemberId } = ctx;
    const input = body ?? {};
    const agentId = await chatLeaseAgent(ctx, input.agent_id);
    // Picking up new chat is a new turn: refused while an AI budget that covers the agent is used up (402 ai_budget_used_up).
    // Extend and release go on, so a turn already running finishes.
    if (action === 'claim') await aiBudgetStop(supabase, agentId);
    const result = await chatClaim(supabase, agentId, subject, params.id, action, input);
    // The person sees the agent working (typing, or Slack's reaction), best effort, after the answer.
    signalWorkingAfterLease(supabase, agentId, subject, params.id, action);
    // Extending is a heartbeat: not written to the audit log, as for tasks.
    if (action !== 'extend') {
      logAudit(supabase, {
        method: 'POST', endpoint: `/api/v1/chat/${base}/${params.id}/${action}`, entityType: subject === 'message' ? 'chat_message' : 'chat_conversation',
        entityId: params.id, apiKeyId, teamMemberId, requestBody: { ...input, agent_id: agentId, summary: input.summary ? `${input.summary.length} characters` : undefined }, statusCode: 200,
      });
    }
    return success(result);
  };
}
