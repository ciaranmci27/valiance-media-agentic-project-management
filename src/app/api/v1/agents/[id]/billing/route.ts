import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { agentBillingPatchSchema, getAgentBilling, setAgentBilling, type AgentBillingPatch } from '@/lib/api/agent-billing';

/**
 * How an agent's time is billed: may_bill, hourly_rate (its own rate; null
 * bills at each project's rate), billing_multiplier, projects ('all' or
 * 'selected') with project_ids, and agent_projects to choose from. New
 * time follows it; stored entries keep their rate and kind.
 *
 * Permission: billing.manage, with Client invoicing and AI agents on. An
 * agent never reads its own (403 own_billing), and only a person changes
 * any agent's (PUT: 403 people_only for every agent key).
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  return success(await getAgentBilling(supabase, { memberId: teamMemberId, access, scopes }, params.id));
}, { permission: 'billing.manage' });

/** Changes the fields sent (null hourly_rate: the project's rate). Answers the settings as GET does. */
export const PUT = withApi<AgentBillingPatch, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId }) => {
  const { before, after } = await setAgentBilling(supabase, { memberId: teamMemberId, access, scopes }, params.id, body);
  logAudit(supabase, { method: 'PUT', endpoint: `/api/v1/agents/${params.id}/billing`, entityType: 'team_member', entityId: params.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: after, statusCode: 200 });
  return success(after);
}, { schema: agentBillingPatchSchema, permission: 'billing.manage' });
