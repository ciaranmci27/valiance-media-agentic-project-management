import type { SupabaseClient } from '@supabase/supabase-js';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { badRequest, notFound } from '@/lib/api/errors';
import { toLocalDateKey } from '@/lib/date-utils';
import { unbilledHours } from '@/lib/invoice-summary';
import { projectBillingTotals } from '@/lib/project-billing';
import { getRegion } from '@/lib/region/server';
import { calendarDate } from '@/lib/schemas/shared';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { fetchAllProjectInvoices, mapTimeEntryRow, TIME_ENTRY_SELECT } from '@/lib/supabase/queries';
import { isKnownZone } from '@/lib/time-zone';
import type { Project } from '@/lib/types';

export const dynamic = 'force-dynamic';

/** Whose days a period means: the person's own zone when they set one, as on the invoice form, else the workspace's. */
async function dayZone(supabase: SupabaseClient, memberId: string): Promise<string> {
  const [{ data: member, error }, { data: workspace, error: zoneError }] = await Promise.all([
    supabase.from('team_members').select('timezone, timezone_set').eq('id', memberId).maybeSingle(),
    supabase.rpc('workspace_timezone'),
  ]);
  if (error) throw error;
  if (zoneError) throw zoneError;
  if (member?.timezone_set && member.timezone && isKnownZone(member.timezone)) return member.timezone;
  return (workspace as string | null) ?? 'UTC';
}

function day(value: string | null, name: string): string | null {
  if (!value) return null;
  const parsed = calendarDate.safeParse(value);
  if (!parsed.success) throw badRequest(`${name} must be a real date as YYYY-MM-DD`);
  return parsed.data;
}

/**
 * The tracked hours a new invoice for the project would offer, with their
 * amount: the invoice form's own calculation (unbilledHours). Everyone's
 * hours count, as totals only, since an invoice bills them all. With them,
 * the project's two figures, as every screen shows them, whatever the period.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, searchParams, teamMemberId, access }) => {
  const from = day(searchParams.get('from'), 'from');
  const to = day(searchParams.get('to'), 'to');
  if (from && to && from > to) throw badRequest('from must be on or before to');

  const [{ data: project, error }, invoices, entries, timezone, region] = await Promise.all([
    supabase.from('projects').select('*').eq('id', params.id).is('deleted_at', null).maybeSingle(),
    fetchAllProjectInvoices(supabase, params.id),
    fetchAllRows((first, last, count) => supabase
      .from('project_time_entries')
      .select(TIME_ENTRY_SELECT, { count })
      .eq('project_id', params.id)
      .is('deleted_at', null)
      .order('start_time')
      .order('id')
      .range(first, last)),
    dayZone(supabase, access.principal_id ?? teamMemberId),
    getRegion(),
  ]);
  if (error) throw error;
  if (!project) throw notFound('Project');

  const time = entries.map(mapTimeEntryRow);
  const { isHourly, draft } = unbilledHours(project as Project, invoices, time, { from, to, timezone });
  const totals = projectBillingTotals(project as Project, invoices, time, region.currency);
  return success({
    project: { id: params.id, name: (project as Project).name },
    bills_by_the_hour: isHourly,
    hours: draft ? Math.round(draft.hours * 10_000) / 10_000 : 0,
    amount: draft?.amount ?? 0,
    unpaid: totals.unpaid,
    overdue: totals.overdue,
    not_invoiced: totals.notInvoiced,
    currency: region.currency,
    sessions: draft?.allocations.length ?? 0,
    first_day: draft ? toLocalDateKey(draft.startDate, timezone) : null,
    last_day: draft ? toLocalDateKey(draft.endDate, timezone) : null,
    from,
    to,
    timezone,
  });
}, { permission: 'invoices.read' });
