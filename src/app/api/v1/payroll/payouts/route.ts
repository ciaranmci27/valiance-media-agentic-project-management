import type { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { recordPayout, payoutSchema } from '@/lib/api/payroll';

export const dynamic = 'force-dynamic';

/**
 * Records a payout to a team member and how it splits across their approved time, adjustments and share earnings (Finances > Payroll, Record payout), in one transaction: the allocations must add up to the amount. Answers 201 with the payout.
 * People only: a person's own API key (no connected AI tool carries the scope); an agent's key is
 * refused (403 people_only), since an agent never changes anyone's pay.
 * Owners and AI agents are never paid (409 not_payable).
 */
export const POST = withApi<z.infer<typeof payoutSchema>>(async ({ supabase, body, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  const result = await recordPayout(supabase, teamMemberId, body);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/payroll/payouts', entityType: 'payout', apiKeyId, teamMemberId, requestBody: body, afterSnapshot: result, statusCode: 201 });
  return created(result);
}, { schema: payoutSchema, permission: 'payouts.manage' });
