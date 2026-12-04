import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { calendarDate } from '@/lib/schemas/shared';
import { ApiError, conflict } from './errors';

/**
 * Finances > Payroll writes over the API (v1 and MCP): a pay rate from a
 * date, a bonus or deduction, and a payout split across what it pays. The
 * same rules as the app's /api/workspace/payroll: the routes check
 * compensation.manage or payouts.manage and that the caller is a person
 * (assertPersonCaller: agents never change anyone's pay), these check the
 * payee (never an Owner or an agent) and write as the caller.
 */

export const payRateSchema = z.object({
  member_id: z.string().uuid(),
  hourly_rate: z.number().min(0).max(100000),
  effective_at: z.string().datetime({ offset: true }).or(calendarDate),
}).strict();

export const payAdjustmentSchema = z.object({
  member_id: z.string().uuid(),
  adjustment_type: z.enum(['bonus', 'deduction']),
  amount: z.number().positive().max(10000000),
  effective_date: calendarDate,
  project_id: z.string().uuid().nullable().optional(),
  description: z.string().max(2000).optional(),
}).strict();

export const payoutSchema = z.object({
  member_id: z.string().uuid(),
  payment_date: calendarDate,
  amount: z.number().positive().max(10000000),
  payment_method: z.string().max(200).optional(),
  reference: z.string().max(200).optional(),
  notes: z.string().max(2000).optional(),
  allocations: z.array(z.object({
    time_entry_id: z.string().uuid().optional(),
    adjustment_id: z.string().uuid().optional(),
    share_earning_id: z.string().uuid().optional(),
    allocated_amount: z.number(),
  }).strict().refine((row) => [row.time_entry_id, row.adjustment_id, row.share_earning_id].filter(Boolean).length === 1,
    'Each allocation names one of time_entry_id, adjustment_id or share_earning_id')).min(1).max(2000),
}).strict();

/** The payee must be a team member who is neither an Owner nor an AI agent (as the app). */
async function requirePayee(service: SupabaseClient, memberId: string, what: string): Promise<void> {
  const { data, error } = await service.from('team_members').select('role').eq('id', memberId).maybeSingle();
  if (error) throw error;
  if (!data) throw new ApiError(404, 'NOT_FOUND', 'Team member not found', { reason: 'member_not_found' });
  if (['owner', 'agent'].includes((data as { role: string }).role)) {
    throw new ApiError(409, 'CONFLICT', `Owners and AI agents cannot receive ${what}`, { reason: 'not_payable' });
  }
}

/** A database rule refused it (the allocations do not add up, a source is over-allocated): 409 with its words. */
function refused(error: { message?: string }): ApiError {
  return conflict(error.message || 'The database refused the change');
}

/** Schedules a pay rate from a date; time from then that is not paid yet takes it. Answers { rate, updated_entries }. */
export async function schedulePayRate(service: SupabaseClient, actorId: string, input: z.infer<typeof payRateSchema>): Promise<unknown> {
  await requirePayee(service, input.member_id, 'compensation rates');
  const { data, error } = await service.rpc('schedule_team_member_hourly_rate', {
    p_member_id: input.member_id,
    p_hourly_rate: input.hourly_rate,
    p_effective_at: input.effective_at,
    p_created_by: actorId,
  });
  if (error) throw refused(error);
  return data;
}

/** Records a bonus or a deduction on a date. Answers the adjustment. */
export async function addPayAdjustment(service: SupabaseClient, actorId: string, input: z.infer<typeof payAdjustmentSchema>): Promise<unknown> {
  await requirePayee(service, input.member_id, 'earnings adjustments');
  const { data, error } = await service.from('team_member_earning_adjustments').insert({
    member_id: input.member_id,
    adjustment_type: input.adjustment_type,
    amount: input.amount,
    effective_date: input.effective_date,
    project_id: input.project_id ?? null,
    description: input.description ?? '',
    created_by: actorId,
  }).select().single();
  if (error) throw refused(error);
  return data;
}

/** Records a payout and how it splits across approved time, adjustments and share earnings, in one transaction. Answers the payout. */
export async function recordPayout(service: SupabaseClient, actorId: string, input: z.infer<typeof payoutSchema>): Promise<unknown> {
  await requirePayee(service, input.member_id, 'team payouts');
  const { data, error } = await service.rpc('record_team_member_payout_for_api', {
    p_created_by: actorId,
    p_member_id: input.member_id,
    p_payment_date: input.payment_date,
    p_amount: input.amount,
    p_payment_method: input.payment_method ?? '',
    p_reference: input.reference ?? '',
    p_notes: input.notes ?? '',
    p_allocations: input.allocations,
  });
  if (error) throw refused(error);
  return data;
}
