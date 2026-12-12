import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { instanceIdSchema } from '@/lib/agent-runs';
import { ApiError } from '@/lib/api/errors';
import { assertChatLease, heldError, messageLease } from './claims';
import { attachmentViews, loadOwn, requireCaller, type ChatCaller } from './messages';

/**
 * Voice note transcripts (20261212600000_chat_transcripts.sql): the words of
 * a chat message's voice notes and audio files, as the agent's runtime heard
 * them, kept with the message. The agent reads them back on its next turns
 * (transcript on the message, its thread and its conversation) and the
 * person sees them under the voice note in the app. Chat retention blanks a
 * transcript with the text. Server only.
 */

/** The most a transcript holds, in characters (the column's check). */
export const CHAT_TRANSCRIPT_MAX = 20000;

/** The attachment kinds the runtime transcribes (runtime/agent_runtime/voice.py, AUDIO_KINDS). */
export const AUDIO_KINDS: readonly string[] = ['voice', 'audio'];

export const chatTranscriptSchema = z.object({
  /** What was said, as heard: every voice note and audio file of the message, in order. Replaces any earlier one. */
  transcript: z.string().trim().min(1, 'transcript is the words heard (at least 1 character)')
    .max(CHAT_TRANSCRIPT_MAX, `transcript is at most ${CHAT_TRANSCRIPT_MAX} characters`),
  /** The worker holding the message, as it claimed or started it; left out, the agent itself. */
  instance_id: instanceIdSchema.optional(),
}).strict();
export type ChatTranscriptInput = z.infer<typeof chatTranscriptSchema>;

export const transcriptPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Transcripts work once the database update 20261212600000_chat_transcripts.sql is applied', {
  reason: 'migration_pending', migration: '20261212600000_chat_transcripts.sql',
});

const missingColumn = (error: { code?: string } | null | undefined) => !!error && (error.code === '42703' || error.code === 'PGRST204');

/** Whether a stored message has a voice note or an audio file. */
export function hasAudio(row: Record<string, unknown>): boolean {
  return attachmentViews(row).some((file) => AUDIO_KINDS.includes(file.kind));
}

/**
 * POST /api/v1/chat/messages/{id}/transcript: the agent the message was
 * routed to keeps what its voice notes said, while it holds the message (a
 * live lease from claim or start, by the same worker). 404 for anyone
 * else's message; 422 no_audio for a message without a voice note or audio
 * file; 409 not_claimed (no lease), claim_expired (it ran out) or
 * claimed_by_other (another agent or worker holds it or its conversation).
 * Replaces any earlier transcript; sending the same again changes nothing.
 */
export async function saveChatTranscript(service: SupabaseClient, caller: ChatCaller, messageId: string, input: ChatTranscriptInput): Promise<{ id: string; transcript: string }> {
  await requireCaller(service, caller);
  const message = await loadOwn(service, caller.memberId, messageId);
  // A database before the update reads messages without the column.
  if (!('transcript' in message)) throw transcriptPending();
  if (!hasAudio(message)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'This message has no voice note or audio file: there is nothing to transcribe', { reason: 'no_audio' });
  }
  const instance = input.instance_id ?? null;
  const lease = messageLease(message);
  if (!lease) {
    if (message.claim_expires_at) throw new ApiError(409, 'CONFLICT', 'Your lease ran out. Start it again.', { reason: 'claim_expired', expired_at: message.claim_expires_at });
    throw new ApiError(409, 'CONFLICT', 'You do not hold this message. Claim or start it first.', { reason: 'not_claimed' });
  }
  if (lease.agent_id !== caller.memberId || lease.instance_id !== instance) {
    const { data } = await service.from('team_members').select('name').eq('id', lease.agent_id).maybeSingle();
    throw heldError('message', { ...lease, agent_name: (data as { name?: string } | null)?.name ?? null });
  }
  // Its conversation too: another worker holding the thread is the one answering.
  await assertChatLease(service, message, caller.memberId, instance);
  if (message.transcript === input.transcript) return { id: message.id, transcript: input.transcript };
  const { error } = await service.from('chat_messages').update({ transcript: input.transcript }).eq('id', message.id).eq('agent_id', caller.memberId);
  if (error) {
    if (missingColumn(error)) throw transcriptPending();
    throw error;
  }
  return { id: message.id, transcript: input.transcript };
}
