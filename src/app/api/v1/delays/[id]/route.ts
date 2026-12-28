import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { getDelay } from '@/lib/api/task-delays';

/** One delay as it stands now, by the id it was given or any correction of it. Permission: delays.view, and the task. */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, teamMemberId, access, scopes }) =>
  success(await getDelay(supabase, { memberId: teamMemberId, access, scopes }, params.id)), { permission: 'delays.view' });
