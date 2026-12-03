/**
 * Idempotency keys and a message sent back. A key replays the answer to the
 * same request; once a message went back to New for the agent (a person sent
 * it back, or answered its question), a plan or triage stored before that is
 * not the answer to a request made after it. Both submit paths (plans.ts and
 * the older triage route) release such a key and treat the request as new.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { comms } from './db';
import { isMissingSchema } from './inbox-handlers';

/** The message went back to New for the agent (messages.requeued_at) after `since`. */
export async function requeuedSince(db: SupabaseClient, messageId: string, since: string): Promise<boolean> {
  const { data, error } = await comms(db).from('messages').select('requeued_at').eq('id', messageId).maybeSingle();
  if (error) {
    if (isMissingSchema(error)) return false;
    throw error;
  }
  const requeued = (data as { requeued_at?: string | null } | null)?.requeued_at;
  return !!requeued && Date.parse(requeued) > Date.parse(since);
}


/** The API paths an agent answers a message on, whose stored Idempotency-Key answers a requeue clears. */
export function answerPaths(messageId: string): string[] {
  return [
    `/api/v1/inbox/messages/${messageId}/plan`,
    `/api/v1/inbox/messages/${messageId}/triage`,
    `/api/v1/inbound-emails/${messageId}/triage`,
  ];
}

/**
 * The message went back to New: answers stored under an Idempotency-Key
 * header (lib/api/idempotency.ts) for its plan and triage paths are dropped,
 * so a request after the requeue runs as new work instead of replaying the
 * plan from before. One still running is left to finish. Bookkeeping: a
 * failure is logged, never thrown, since the message already went back.
 */
export async function forgetStoredAnswers(service: SupabaseClient, messageId: string): Promise<void> {
  try {
    const { error } = await service.from('api_idempotency_keys').delete().in('path', answerPaths(messageId)).eq('state', 'completed');
    if (error && !isMissingSchema(error)) throw error;
  } catch (error) {
    console.error('[inbox] requeue: clearing stored answers failed:', error);
  }
}
