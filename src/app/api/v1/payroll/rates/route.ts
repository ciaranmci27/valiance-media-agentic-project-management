import type { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { schedulePayRate, payRateSchema } from '@/lib/api/payroll';

export const dynamic = 'force-dynamic';

/**
 * Schedules a team member's pay rate from a date (Finances > Payroll, Schedule rate): time from then that is not paid out yet takes the new rate. Answers 201 { rate, updated_entries }.
 * People only: a person's own API key (no connected AI tool carries the scope); an agent's key is
 * refused (403 people_only), since an agent never changes anyone's pay.
 * Owners and AI agents are never paid (409 not_payable).
 */
export const POST = withApi<z.infer<typeof payRateSchema>>(async ({ supabase, body, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  const result = await schedulePayRate(supabase, teamMemberId, body);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/payroll/rates', entityType: 'hourly_rate', apiKeyId, teamMemberId, requestBody: body, afterSnapshot: result, statusCode: 201 });
  return created(result);
}, { schema: payRateSchema, permission: 'compensation.manage' });
