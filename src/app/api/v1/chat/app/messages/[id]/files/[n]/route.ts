import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { fetchPersonChatFile } from '@/lib/chat/app-files';

export const dynamic = 'force-dynamic';

/**
 * One file of your own chat message (n its index in attachments), as bytes
 * with its name and a safe type: a file you sent from the app, read from the
 * app's storage, or one you sent on Telegram, Slack or Discord, fetched from
 * the provider now. Someone else's message reads as missing (404). HTML, SVG
 * and XML always come as a download. Never cached. People only. Off MCP: a
 * file download.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const GET = withApi<unknown, { id: string; n: string }>(async ({ supabase, params, access, teamMemberId }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  return fetchPersonChatFile(supabase, { id: teamMemberId, access, channel: 'api' }, params.id, params.n);
}, { permission: 'notifications.manage_own' });
