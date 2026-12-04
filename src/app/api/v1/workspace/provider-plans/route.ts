import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { forbidden } from '@/lib/api/errors';
import { assertOwnerCaller } from '@/lib/api/people-only';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { PROVIDER_PLAN_COLUMNS, providerPlanSchema, saveProviderPlan, type ProviderPlanBody } from '@/lib/api/provider-plans';

export const dynamic = 'force-dynamic';

const COLUMNS = PROVIDER_PLAN_COLUMNS;

/**
 * AI provider plans (AI Agents > Company AI > Analytics): what a provider's
 * subscription costs a month, per seat. That report shows it beside measured
 * model cost as an estimate, never added to it. Any member but a guest
 * reads them; only an Owner saves, on a key that carries settings.manage.
 * With the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access }) => {
  requireAgentsEnabled(access);
  if (access.role === 'guest') throw forbidden('A guest does not see provider plans', { reason: 'guest' });
  const { data, error } = await supabase.from('provider_plans').select(COLUMNS).order('provider');
  if (error) throw error;
  return success(data ?? []);
}, { permission: 'tasks.read' });

/**
 * Saves a provider's plan: a provider already listed (matched without
 * regard to case) has its plan changed, as in Settings. Answers the plan.
 */
export const PUT = withApi<ProviderPlanBody>(async ({ supabase, access, body, apiKeyId, teamMemberId }) => {
  requireAgentsEnabled(access);
  assertOwnerCaller(access, 'changes provider plans');
  const { before: existing, plan: data, created: isNew } = await saveProviderPlan(supabase, teamMemberId, body);
  logAudit(supabase, { method: 'PUT', endpoint: '/api/v1/workspace/provider-plans', entityType: 'provider_plan', entityId: data.id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: existing, afterSnapshot: data, statusCode: 200 });
  return success({ ...data, created: isNew });
}, { schema: providerPlanSchema, permission: 'settings.manage' });
