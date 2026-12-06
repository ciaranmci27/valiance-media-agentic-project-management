import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { extendAiBudget, extendAiBudgetSchema, type ExtendAiBudget } from '@/lib/api/ai-budgets';

export const dynamic = 'force-dynamic';

/**
 * Extends one AI budget for this month: { subject_id (an agent with its own
 * budget, or a person with their assistants), amount_usd }. A negative
 * amount takes an extension back (Undo); what was added this month never
 * goes below 0 (422 below_zero). -100000 to 100000, never 0. Next month
 * starts from the monthly amount again. Back under 100%, held chat goes to
 * its agents and the person is told. 422 no_budget when no budget applies to
 * it. Audited. Answers the subject's usage row, as GET
 * /api/v1/ai-budgets/usage has it.
 *
 * Permission: agents.budgets, people only: an agent's key is refused (403
 * people_only), so an agent must never raise its own cap or anyone's.
 */
export const POST = withApi<ExtendAiBudget>(async ({ supabase, body, access, apiKeyId, teamMemberId }) => {
  // An agent must never raise its own cap, or anyone's.
  assertPersonCaller(access);
  const { usage, before } = await extendAiBudget(supabase, { memberId: teamMemberId, access }, body);
  logAudit(supabase, {
    method: 'POST', endpoint: '/api/v1/ai-budgets/extend', entityType: 'ai_budget', entityId: body.subject_id,
    apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: { extended_usd: before }, afterSnapshot: usage, statusCode: 200,
  });
  return success(usage);
}, { schema: extendAiBudgetSchema, permission: 'agents.budgets' });
