import type { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { addPayAdjustment, payAdjustmentSchema } from '@/lib/api/payroll';

export const dynamic = 'force-dynamic';

/**
 * Records a bonus or a deduction for a team member on a date (Finances > Payroll, Adjustment). Answers 201 with the adjustment.
 * People only: a person's own API key (no connected AI tool carries the scope); an agent's key is
 * refused (403 people_only), since an agent never changes anyone's pay.
 * Owners and AI agents are never paid (409 not_payable).
 */
export const POST = withApi<z.infer<typeof payAdjustmentSchema>>(async ({ supabase, body, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  const result = await addPayAdjustment(supabase, teamMemberId, body);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/payroll/adjustments', entityType: 'earning_adjustment', apiKeyId, teamMemberId, requestBody: body, afterSnapshot: result, statusCode: 201 });
  return created(result);
}, { schema: payAdjustmentSchema, permission: 'compensation.manage' });
