import { assertPersonCaller } from '@/lib/api/people-only';
import { withApi } from '@/lib/api/middleware';
import { readPreview } from '@/lib/api/profile-previews';
import { success } from '@/lib/api/response';

export const GET = withApi<unknown, { id: string; previewId: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  assertPersonCaller(access);
  const result = await readPreview(supabase, { memberId: teamMemberId, access, scopes }, params.id, params.previewId);
  const response = success(result);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}, { returnsSecret: true, permission: ['team.read', 'tasks.manage_assigned'] });
