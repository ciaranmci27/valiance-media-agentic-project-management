import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { reportDelays, reportFiltersFrom } from '@/lib/api/delay-report';

/**
 * How many working days later started work finishes than first planned, by
 * reason and by who it waited on. Permission: delays.view, with tasks.read;
 * never for a guest.
 */
export const GET = withApi(async ({ supabase, searchParams, teamMemberId, access, scopes }) =>
  success(await reportDelays(supabase, { memberId: teamMemberId, access, scopes }, reportFiltersFrom(searchParams))),
{ permission: 'delays.view' });
