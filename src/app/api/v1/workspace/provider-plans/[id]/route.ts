import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertOwnerCaller } from '@/lib/api/people-only';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { removeProviderPlan } from '@/lib/api/provider-plans';

export const dynamic = 'force-dynamic';

/** Removes a provider's plan; Analytics stops estimating its subscription. Owner only, on a key that carries settings.manage. */
export const DELETE = withApi<unknown, { id: string }>(async ({ supabase, access, params, apiKeyId, teamMemberId }) => {
  requireAgentsEnabled(access);
  assertOwnerCaller(access, 'changes provider plans');
  const data = await removeProviderPlan(supabase, params.id);
  logAudit(supabase, { method: 'DELETE', endpoint: `/api/v1/workspace/provider-plans/${params.id}`, entityType: 'provider_plan', entityId: params.id, apiKeyId, teamMemberId, beforeSnapshot: data, statusCode: 200 });
  return success({ id: params.id, removed: true });
}, { permission: 'settings.manage' });
