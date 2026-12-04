import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { markAppChatRead } from '@/lib/chat/app';
import { appChatReadSchema, type AppChatReadInput } from '@/lib/chat/app-chat';

export const dynamic = 'force-dynamic';

/**
 * Marks the key's person's conversation with an agent read up to now, and
 * on screen now (seen_only: on screen only, nothing read). Being on screen
 * keeps answers in the app: while it is, they are not also sent to the
 * person's linked chat. Answers { agent_id, read_at, seen_at }. An agent's
 * key is refused (403 people_only). Not written to the audit log.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const POST = withApi<AppChatReadInput, { id: string }>(async ({ supabase, access, teamMemberId, params, body }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  return success(await markAppChatRead(supabase, { id: teamMemberId, access, channel: 'api' }, params.id, body?.seen_only === true));
}, { schema: appChatReadSchema, optionalBody: true, permission: 'notifications.manage_own' });
