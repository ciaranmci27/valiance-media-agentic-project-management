import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { logAudit } from '@/lib/api/audit';
import { success } from '@/lib/api/response';
import { chatTranscriptSchema, saveChatTranscript, type ChatTranscriptInput } from '@/lib/chat/transcripts';

export const dynamic = 'force-dynamic';

/**
 * Keeps what a chat message's voice notes said, as the agent's runtime
 * heard them, with the message: the agent reads it back on its next turns
 * and the person sees it under the voice note in the app. Only the agent
 * the message was routed to, while it holds the message (claim or start; a
 * worker sends its instance_id): 409 not_claimed, claim_expired,
 * claimed_by_other. 422 no_audio for a message without a voice note or an
 * audio file. Replaces any earlier transcript; the same again changes
 * nothing. Answers { id, transcript }. Chat retention blanks it with the
 * text. 503 migration_pending until 20261212600000_chat_transcripts.sql is
 * applied. Never logs the words.
 *
 * Permission: notifications.manage_own, with the AI agents module on. Agents only.
 */
export const POST = withApi<ChatTranscriptInput, { id: string }>(async ({ supabase, params, body, access, teamMemberId, principalId, apiKeyId }) => {
  requireAgentsEnabled(access);
  const saved = await saveChatTranscript(supabase, { memberId: teamMemberId, access, principalId }, params.id, body);
  logAudit(supabase, {
    method: 'POST', endpoint: `/api/v1/chat/messages/${params.id}/transcript`, entityType: 'chat_message', entityId: saved.id, apiKeyId, teamMemberId,
    requestBody: { characters: body.transcript.length, instance_id: body.instance_id ?? null }, statusCode: 200,
  });
  return success(saved);
}, { schema: chatTranscriptSchema, permission: 'notifications.manage_own' });
