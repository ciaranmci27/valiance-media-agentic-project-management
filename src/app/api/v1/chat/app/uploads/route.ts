import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { createAppChatUpload } from '@/lib/chat/app-files';

export const dynamic = 'force-dynamic';

/**
 * A link to upload one file of up to 20 MB to, for a message you write to
 * an agent from the app; valid for two hours. PUT the bytes to upload_url,
 * then send the message with files [{ upload_id, name }]. An upload never
 * sent is removed after a day; at most 50 wait at once (429 too_many_uploads).
 * People only (403 people_only): an agent never writes as a person. Off MCP:
 * a binary upload, which a tool call cannot carry.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const POST = withApi(async ({ supabase, access, teamMemberId }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  return created(await createAppChatUpload(supabase, { id: teamMemberId, access, channel: 'api' }));
}, { permission: 'notifications.manage_own' });
