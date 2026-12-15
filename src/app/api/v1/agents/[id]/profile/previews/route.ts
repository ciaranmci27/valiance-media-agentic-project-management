import { profilePreviewSchema } from '@/lib/agent-personalization';
import { assertPersonCaller } from '@/lib/api/people-only';
import { withApi } from '@/lib/api/middleware';
import { startPreview, type PreviewInput } from '@/lib/api/profile-previews';
import { success } from '@/lib/api/response';

export const POST = withApi<PreviewInput, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId, apiKeyId, body }) => {
  assertPersonCaller(access);
  return success(await startPreview(supabase, { memberId: teamMemberId, access, scopes }, params.id, body, apiKeyId));
}, {
  returnsSecret: true, permission: ['team.read', 'tasks.manage_assigned'], schema: profilePreviewSchema, maxBodyBytes: 40_000,
});
