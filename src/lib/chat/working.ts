import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError, notFound } from '@/lib/api/errors';
import { afterResponse } from '@/lib/api/after-response';
import { assertChatLease, type ChatClaimAction, type ChatClaimSubject } from './claims';
import { loadConnection, openCredentials } from './connections';
import { chatAdapter, ChatProviderError, type ChatAdapter, type ChatCredentials } from './providers';
import { APP_CHAT_PROVIDER, APP_TYPING_LASTS_SECONDS, APP_TYPING_REPEAT_SECONDS } from './app-chat';

/**
 * "Agent is working" in chat, while a company or personal agent works on a
 * request, so the person does not wait in silence:
 * - Telegram and Discord show a typing indicator. The app sends it once when
 *   an agent claims or extends a message or conversation, and the agent's
 *   worker repeats it through POST /api/v1/chat/conversations/{id}/typing
 *   every repeat_after_seconds while it works (the app runs serverless, so
 *   it cannot keep one going itself). At most one per conversation every
 *   TYPING_MIN_INTERVAL_SECONDS goes out; a call sooner answers sent false.
 * - Slack bots cannot type: the request gets an :eyes: reaction on claim,
 *   swapped for a tick on reply and removed when handled or released.
 * - In the app (lib/chat/app.ts) the person's screen shows "working" while
 *   a lease on the request is live (a claim changes the row, which live
 *   sync hears), and for APP_TYPING_LASTS_SECONDS after each typing call.
 * Everything here is best effort: a provider error never fails the claim,
 * extend, reply or handled it follows. Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export const TYPING_MIN_INTERVAL_SECONDS = 3;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN = new Set(['pending', 'notified']);
const COLUMNS = 'id, connection_id, conversation_id, thread_id, external_message_id, agent_id, member_id, is_request, status, direction, chat_conversation_id, claim_instance, claimed_at, claim_expires_at';

const isOpenRequest = (row: Row) => row.direction === 'inbound' && row.is_request !== false && OPEN.has(row.status);

export type TypingSkip = 'rate_limited' | 'not_supported' | 'provider_refused';

export interface ChatTypingResult {
  conversation_id: string;
  provider: string;
  /** How this provider shows it: a typing indicator, a reaction on the request (Slack, set at claim), or nothing. */
  indicator: 'typing' | 'reaction' | null;
  sent: boolean;
  reason?: TypingSkip;
  /** The provider's error word, when it refused. */
  code?: string;
  /** How long the provider shows one typing indicator. */
  lasts_seconds: number | null;
  /** Call again after this long while you work; null when repeating does nothing. */
  repeat_after_seconds: number | null;
}

/** The requests routed to this agent in one conversation, newest first. */
async function routedIn(service: SupabaseClient, agentId: string, conversationId: string, limit: number): Promise<Row[]> {
  const { data, error } = await service.from('chat_messages').select(COLUMNS)
    .eq('chat_conversation_id', conversationId).eq('direction', 'inbound').eq('agent_id', agentId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) throw error;
  return ((data ?? []) as Row[]).filter((row) => row.is_request !== false);
}

async function messageRow(service: SupabaseClient, agentId: string, messageId: string): Promise<Row | null> {
  const { data, error } = await service.from('chat_messages').select(COLUMNS).eq('id', messageId).maybeSingle();
  if (error) throw error;
  const row = data as Row | null;
  return row && row.agent_id === agentId ? row : null;
}

type Provider = { connection: Row; adapter: ChatAdapter | null; credentials: ChatCredentials | null };

async function providerOf(service: SupabaseClient, connectionId: string): Promise<Provider | null> {
  const connection = await loadConnection(service, connectionId);
  if (!connection || connection.enabled === false) return null;
  const adapter = chatAdapter(connection.provider);
  return { connection, adapter, credentials: adapter ? openCredentials(connection as { id: string; credentials: string }) : null };
}

/** Sends one typing indicator for a request's conversation; with force, even within the interval (a claim or extend). */
async function typingFor(service: SupabaseClient, provider: Provider, row: Row, force: boolean): Promise<{ sent: boolean; reason?: TypingSkip; code?: string }> {
  const typing = provider.adapter?.typing;
  if (!typing || !provider.credentials) return { sent: false, reason: 'not_supported' };
  const key = row.chat_conversation_id ?? `${row.conversation_id}:${row.thread_id ?? ''}`;
  const { data, error } = await service.rpc('consume_chat_rate_limit', {
    p_connection_id: row.connection_id, p_subject: `typing:${key}`.slice(0, 300), p_limit: 1, p_window_seconds: TYPING_MIN_INTERVAL_SECONDS,
  });
  // A limiter that cannot answer never stops the indicator: the provider limits its own.
  if (error) console.error('[chat] typing limiter failed', error.code ?? 'error');
  const window = (Array.isArray(data) ? data[0] : data) as { allowed?: boolean } | null;
  if (!error && window?.allowed !== true && !force) return { sent: false, reason: 'rate_limited' };
  try {
    await typing.send(provider.credentials, { conversationId: row.conversation_id, threadId: row.thread_id ?? null });
    return { sent: true };
  } catch (failure) {
    if (!(failure instanceof ChatProviderError)) throw failure;
    return { sent: false, reason: 'provider_refused', code: failure.code };
  }
}

const logged = (label: string) => (error: unknown) => {
  console.error(`[chat] ${label} failed`, error instanceof ChatProviderError ? `${error.provider} ${error.code}` : (error as { code?: string })?.code ?? 'error');
};

/**
 * After a claim, extend or release succeeds, once the answer is sent: claim
 * and extend send a typing indicator (and on claim, Slack's reaction) for
 * the request; release takes the reaction away. Never throws.
 */
export function signalWorkingAfterLease(service: SupabaseClient, agentId: string, subject: ChatClaimSubject, id: string, action: ChatClaimAction): void {
  afterResponse('chat working signal', async () => {
    try {
      const rows = subject === 'message'
        ? [await messageRow(service, agentId, id)].filter((row): row is Row => !!row)
        : (await routedIn(service, agentId, id, 20)).filter(isOpenRequest).slice(0, action === 'release' ? 5 : 1);
      const open = rows.filter(isOpenRequest);
      if (open.length === 0) return;
      const provider = await providerOf(service, open[0].connection_id);
      if (!provider?.adapter || !provider.credentials) return;
      if (action === 'release') {
        for (const row of open) await clearMark(provider, row, 'released');
        return;
      }
      const row = open[0];
      const typed = await typingFor(service, provider, row, true);
      if (typed.reason === 'provider_refused') console.error('[chat] typing refused', `${provider.connection.provider} ${typed.code}`);
      if (action === 'claim' && provider.adapter.markWorking && row.external_message_id) {
        await provider.adapter.markWorking(provider.credentials, { conversationId: row.conversation_id, messageId: row.external_message_id }).catch(logged('working mark'));
      }
    } catch (error) {
      logged('chat working signal')(error);
    }
  });
}

async function clearMark(provider: Provider, row: Row, outcome: 'replied' | 'handled' | 'released'): Promise<void> {
  if (!provider.adapter?.clearWorking || !provider.credentials || !row.external_message_id) return;
  await provider.adapter.clearWorking(provider.credentials, { conversationId: row.conversation_id, messageId: row.external_message_id }, outcome).catch(logged('clearing the working mark'));
}

/** After a reply or a handled mark, once the answer is sent: Slack's reaction comes off (a reply leaves a tick). Never throws. */
export function clearWorkingAfter(service: SupabaseClient, message: Row, outcome: 'replied' | 'handled'): void {
  if (!message.external_message_id) return;
  afterResponse('chat working mark', async () => {
    try {
      const provider = await providerOf(service, message.connection_id);
      if (provider) await clearMark(provider, message, outcome);
    } catch (error) {
      logged('clearing the working mark')(error);
    }
  });
}

/**
 * POST /api/v1/chat/conversations/{id}/typing: one typing indicator in a
 * conversation with a request routed to this agent, while nobody else
 * leases it. 404 for a conversation with nothing routed to the agent, 409
 * message_done when every request there is answered or handled, 409
 * claimed_by_other, 409 connection_off. A skip (too soon, a provider that
 * cannot type, a provider refusal) is 200 with sent false and its reason.
 */
export async function sendChatTyping(service: SupabaseClient, agentId: string, conversationId: string, instanceId: string | null): Promise<ChatTypingResult> {
  if (!UUID.test(conversationId)) throw notFound('Conversation');
  const routed = await routedIn(service, agentId, conversationId, 20);
  if (routed.length === 0) throw notFound('Conversation');
  const row = routed.find(isOpenRequest);
  if (!row) {
    throw new ApiError(409, 'CONFLICT', 'Every request routed to you in this conversation is already replied or handled: there is nothing to show typing for.', { reason: 'message_done', status: routed[0].status });
  }
  // Leased by someone else (another agent, or another worker of this one): theirs to show.
  // The lease and the connection are read together; the lease answers first.
  const [lease, connection] = await Promise.allSettled([assertChatLease(service, row, agentId, instanceId), providerOf(service, row.connection_id)]);
  if (lease.status === 'rejected') throw lease.reason;
  if (connection.status === 'rejected') throw connection.reason;
  const provider = connection.value;
  if (!provider) throw new ApiError(409, 'CONFLICT', 'This chat connection is switched off or was removed', { reason: 'connection_off' });
  if (provider.connection.provider === APP_CHAT_PROVIDER) {
    const { appTyping } = await import('./app');
    if (row.member_id) await appTyping(service, row.member_id, agentId);
    return {
      conversation_id: conversationId, provider: APP_CHAT_PROVIDER, indicator: 'typing', sent: !!row.member_id,
      lasts_seconds: APP_TYPING_LASTS_SECONDS, repeat_after_seconds: APP_TYPING_REPEAT_SECONDS,
    };
  }
  const typing = provider.adapter?.typing;
  const base = {
    conversation_id: conversationId,
    provider: String(provider.connection.provider),
    indicator: typing ? 'typing' as const : provider.adapter?.markWorking ? 'reaction' as const : null,
    lasts_seconds: typing?.lastsSeconds ?? null,
    repeat_after_seconds: typing?.repeatSeconds ?? null,
  };
  const outcome = await typingFor(service, provider, row, false);
  return { ...base, ...outcome };
}
