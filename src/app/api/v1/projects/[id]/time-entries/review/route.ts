import { after, NextResponse } from 'next/server';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isModuleEnabled } from '@/lib/access-control';
import { withApi } from '@/lib/api/middleware';
import { badRequest } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { budgetAlertsEnabled } from '@/lib/api/budget-alerts';
import { evaluateBudgetAlerts } from '@/lib/email/client-notifications';

const reviewSchema = z.object({
  entry_ids: z.array(z.string().uuid()).min(1),
  decision: z.enum(['approved', 'rejected']),
  reason: z.string().max(2000).nullable().optional(),
});

type ReviewRow = { id: string; member_id: string; start_time: string; end_time: string | null; approval_status: string };

/** Why a review leaves an entry as it is, or null when it decides it. */
function skipReason(row: ReviewRow): { reason: string; message: string } | null {
  if (row.end_time === null) return { reason: 'still_running', message: 'The timer is not stopped yet, so there is no finished time to review.' };
  if (row.approval_status === 'approved') return { reason: 'already_approved', message: 'Already approved. A review does not change approved time.' };
  return null;
}

/** Approving a person's time needs the pay rate in force when it began, while Team pay is on. */
async function assertPayRates(supabase: SupabaseClient, rows: ReviewRow[]) {
  const memberIds = [...new Set(rows.map((row) => row.member_id))];
  const [members, rates] = await Promise.all([
    supabase.from('team_members').select('id, role').in('id', memberIds),
    supabase.from('team_member_hourly_rates').select('member_id, effective_at').in('member_id', memberIds),
  ]);
  if (members.error) throw members.error;
  if (rates.error) throw rates.error;
  const unpaid = new Set(members.data.filter((member) => member.role === 'owner' || member.role === 'agent').map((member) => member.id));
  const rated = (row: ReviewRow) => unpaid.has(row.member_id)
    || rates.data.some((rate) => rate.member_id === row.member_id && Date.parse(rate.effective_at) <= Date.parse(row.start_time));
  if (!rows.every(rated)) throw badRequest('Compensation rate missing for one or more time entries');
}

export const POST = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId, access }) => {
  const review = body as z.infer<typeof reviewSchema>;
  const entryIds = [...new Set(review.entry_ids)];
  const { data: found, error: findError } = await supabase
    .from('project_time_entries')
    .select('id, member_id, start_time, end_time, approval_status')
    .eq('project_id', params.id)
    .in('id', entryIds)
    .is('deleted_at', null)
    .returns<ReviewRow[]>();
  if (findError) throw findError;
  const rows = found ?? [];
  if (rows.length !== entryIds.length) throw badRequest('One or more time entries were not found in this project');
  if (rows.some((row) => row.member_id === teamMemberId)) throw badRequest('Time entries cannot be self-approved');

  // As in the app, rejected time can be decided again. The database function
  // decides pending time only, so it is made pending first, and put back if
  // the review then fails.
  const rejected = rows.filter((row) => row.approval_status === 'rejected' && !skipReason(row));
  if (rejected.length && review.decision === 'approved' && isModuleEnabled(access, 'team_pay')) await assertPayRates(supabase, rows.filter((row) => skipReason(row) === null));
  const moveRejected = (from: string, to: string) => supabase
    .from('project_time_entries')
    .update({ approval_status: to })
    .in('id', rejected.map((row) => row.id))
    .eq('approval_status', from)
    .is('deleted_at', null);
  if (rejected.length) {
    const { error: reopenError } = await moveRejected('rejected', 'pending');
    if (reopenError) throw reopenError;
  }

  const { data, error } = await supabase.rpc('review_time_entries_api', {
    p_project_id: params.id,
    p_entry_ids: entryIds,
    p_decision: review.decision,
    p_reason: review.reason || null,
    p_reviewer_id: teamMemberId,
  });

  if (error) {
    if (rejected.length) {
      const { error: restoreError } = await moveRejected('pending', 'rejected');
      if (restoreError) console.error('[time review] rejected entries left pending', restoreError);
    }
    if (error.message.includes('not found')
      || error.message.includes('project')
      || error.message.includes('self-approved')
      || error.message.includes('Compensation rate missing')) {
      throw badRequest(error.message);
    }
    throw error;
  }

  const skipped = rows.flatMap((row) => {
    const why = skipReason(row);
    return why ? [{ entry_id: row.id, ...why }] : [];
  });

  logAudit(supabase, {
    method: 'POST',
    endpoint: `/api/v1/projects/${params.id}/time-entries/review`,
    entityType: 'time_entry_review',
    entityId: params.id,
    apiKeyId,
    teamMemberId,
    requestBody: review,
    afterSnapshot: data,
    statusCode: 200,
  });
  // Client alerts count approved hours only, so approving is what moves them. After the answer: it never delays or fails a review.
  if (review.decision === 'approved' && skipped.length < rows.length && budgetAlertsEnabled(access)) after(() => evaluateBudgetAlerts(params.id));

  // data as before; meta says what was decided and what was left, and why.
  return NextResponse.json({ success: true, data: data || [], meta: { reviewed: rows.length - skipped.length, skipped } });
}, { schema: reviewSchema, permission: 'time.approve' });
