import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { listAiBudgets, setAiBudget } from '@/lib/api/ai-budgets';
import { setAiBudgetSchema, type SetAiBudget } from '@/lib/ai-budgets';

export const dynamic = 'force-dynamic';

/**
 * Every AI budget: { roles, people, agents, migration_pending }, each
 * { scope (role, family or member), target, monthly_usd, period, updated_at,
 * updated_by }. A role budget covers each person with that role and their
 * assistants on their own; a person budget (family) one person with their
 * assistants; an agent's (member) its own budget from its limits.
 *
 * Permission: agents.budgets (Owners by role, Admins by default), with the AI agents module on.
 */
export const GET = withApi(async ({ supabase }) => success(await listAiBudgets(supabase)), { permission: 'agents.budgets' });

/**
 * Sets one budget's monthly amount, or removes it with monthly_usd null:
 * { scope role with role, or family or member with member_id }. Then
 * whoever it covers is checked again (80% and 100% notices). 422
 * not_a_person, not_an_agent; 503 migration_pending before the database
 * update. Answers the budget as set.
 *
 * Permission: agents.budgets, people only: an agent's key is refused (403
 * people_only), so an agent never raises its own cap or anyone's.
 */
export const PUT = withApi<SetAiBudget>(async ({ supabase, body, access, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const { budget, before } = await setAiBudget(supabase, { memberId: teamMemberId, access }, body);
  logAudit(supabase, {
    method: 'PUT', endpoint: '/api/v1/ai-budgets', entityType: 'ai_budget', entityId: budget.target.id ?? undefined,
    apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: { monthly_usd: before }, afterSnapshot: budget, statusCode: 200,
  });
  return success(budget);
}, { schema: setAiBudgetSchema, permission: 'agents.budgets' });
