import { profileSaveSchema, type ProfileSave } from '@/lib/agent-personalization';
import { readAgentProfile, saveAgentProfile } from '@/lib/api/agent-personalization';
import { withApi } from '@/lib/api/middleware';
import { assertPersonCaller } from '@/lib/api/people-only';
import { success } from '@/lib/api/response';

export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access, teamMemberId, scopes }) => {
  assertPersonCaller(access);
  return success(await readAgentProfile(supabase, { memberId: teamMemberId, access, scopes }, params.id));
}, { permission: ['team.read', 'tasks.read', 'tasks.manage_assigned'], returnsSecret: true });

export const PATCH = withApi<ProfileSave, { id: string }>(async ({ supabase, params, access, teamMemberId, scopes, body, apiKeyId }) => {
  assertPersonCaller(access);
  const door = { endpoint: `/api/v1/agents/${params.id}/profile`, apiKeyId };
  return success(await saveAgentProfile(supabase, { memberId: teamMemberId, access, scopes }, params.id, body, door));
}, { permission: ['team.read', 'tasks.manage_assigned'], schema: profileSaveSchema, maxBodyBytes: 400_000, returnsSecret: true });
