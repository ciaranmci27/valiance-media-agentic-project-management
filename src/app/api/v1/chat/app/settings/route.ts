import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { readAppChatSettings, updateAppChatSettings } from '@/lib/chat/app';
import { appChatSettingsSchema, type AppChatSettingsInput } from '@/lib/chat/app-chat';

export const dynamic = 'force-dynamic';

/**
 * The key's person's own in-app chat choices: away_forward (an answer to a
 * message sent from the app also goes to their linked chat while they have
 * not had that conversation on screen for a minute) and away_channel (the
 * chat app it would go to, or null when none is linked). An agent's key is
 * refused (403 people_only).
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  return success(await readAppChatSettings(supabase, { id: teamMemberId, access, channel: 'api' }));
}, { permission: 'notifications.manage_own' });

/**
 * Turns away_forward on or off (409 chat_not_linked to turn it on before
 * linking a chat app). Answers the settings again.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const PATCH = withApi<AppChatSettingsInput>(async ({ supabase, access, teamMemberId, apiKeyId, body }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const { before, after } = await updateAppChatSettings(supabase, { id: teamMemberId, access, channel: 'api' }, body);
  logAudit(supabase, { method: 'PATCH', endpoint: '/api/v1/chat/app/settings', entityType: 'team_member', entityId: teamMemberId, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: after, statusCode: 200 });
  return success(after);
}, { schema: appChatSettingsSchema, permission: 'notifications.manage_own' });
