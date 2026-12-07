import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { success } from '@/lib/api/response';
import { stopChatMessage } from '@/lib/chat/stream';

export const dynamic = 'force-dynamic';

/**
 * Stops the answer to a chat request you sent (Stop in the app). While an
 * agent's worker is on it, the worker hears chat.stop on its event feed and
 * finishes with what it has or lets it go; open screens show Stopped. It is
 * never picked up again. With nobody on it yet, it is marked handled now.
 * Answers { id, stopped, status, running, stop_requested_at }; stopped false
 * for one already answered or handled. 404 for a request that is not yours.
 * An agent's key is refused (403 people_only): only the person stops it.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const POST = withApi<Record<string, never>, { id: string }>(async ({ supabase, params, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  const stopped = await stopChatMessage(supabase, { id: teamMemberId, access }, params.id);
  if (stopped.stopped) {
    logAudit(supabase, {
      method: 'POST', endpoint: `/api/v1/chat/messages/${params.id}/stop`, entityType: 'chat_message', entityId: params.id, apiKeyId, teamMemberId,
      afterSnapshot: { running: stopped.running, status: stopped.status }, statusCode: 200,
    });
  }
  return success(stopped);
}, { schema: z.object({}).strict(), optionalBody: true, permission: 'notifications.manage_own' });
