import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { AccessContext } from '@/lib/access-control';
import { instanceIdSchema } from '@/lib/agent-runs';
import { apiKeyAllows } from '@/lib/api/access';
import { afterResponse } from '@/lib/api/after-response';
import { aiBudgetStop } from '@/lib/api/ai-budgets';
import { logAudit } from '@/lib/api/audit';
import { autonomyStatus, markOutsideContent } from '@/lib/api/autonomy';
import { mintForIdentity } from '@/lib/api/delegation';
import { ApiError, notFound } from '@/lib/api/errors';
import { MAX_LEASE_MINUTES } from '@/lib/api/claims';
import { probeNow } from '@/lib/api/long-poll';
import { getServiceClient } from '@/lib/api/supabase-service';
import { APP_CHAT_PROVIDER } from './app-chat';
import { chatClaim, chatRuntimePending, CONVERSATION_MESSAGES_DEFAULT, CONVERSATION_MESSAGES_MAX, getChatConversation, heldError } from './claims';
import { loadConnection } from './connections';
import {
  dispatchRequest, dropStreamDraftFor, editStreamDraft, loadOwn, markMessageHandled, recordChatReply, recordStreamDraft, removeStreamDraft, requireCaller, sendStreamDraft,
  streamDraftOf, streamTarget,
  type ChatCaller, type StreamTarget,
} from './messages';
import { chatAdapter, ChatProviderError } from './providers';
import type { StreamDraft } from './providers/adapter';
import { chatStepsSchema, normalizeSteps, type ChatStep } from './steps';
import { signalWorkingAfterLease } from './working';

/**
 * Live chat (2026-12-07): an agent's answer streams to the person as it is
 * written, with the real steps it takes, and the person can stop it.
 *
 * - start (POST /api/v1/chat/messages/{id}/start): claims the request for a
 *   worker (the message and its conversation, pm.chat_start, one write to
 *   the person's timeline), and answers in the same call what the runtime
 *   read in four: the status, the conversation's history, the act-for pass
 *   (a company agent answering a person) and whether the answer may stream.
 * - progress (POST .../progress): the text so far (a delta at an offset, or
 *   a checkpoint with the whole segment and the steps), broadcast on the
 *   person's private Realtime topic pm:chat:<member>:<agent>. Never written
 *   to a table. The same gates as a reply: an answer that would be held or
 *   refused never streams (409 not_streaming). The agent's key and the
 *   lease are cached in memory, so a warm server reads nothing per post.
 * - finish (POST .../finish): the reply, exactly /reply's rules, with the
 *   steps it took and how long it worked stored on the reply row, the lease
 *   let go, and a final broadcast so open screens swap to the saved row.
 * - stop (POST .../stop): the person who sent it asks to stop; its worker
 *   hears chat.stop on its event feed and the open screens hear it live.
 *
 * In the app's own chat an answer streams only where Realtime is set up
 * (pm.chat_live_ready). In a chat app (Telegram, Slack, Discord) it streams
 * by editing one message (2026-12-12): a runtime that asks for it
 * (stream_modes ["edit"]) gets stream_mode edit when the adapter can edit
 * and the agent's stream_replies setting is on. Its first checkpoint sends
 * the draft where the reply goes (one guarded write keeps it on the
 * request, chat_messages.stream_draft); later checkpoints edit it, at most
 * once per the platform's gap and within a budget per connection (over
 * either, a post is skipped quietly); finish edits it to the final text. A
 * refused or rate limited edit answers 409 not_streaming (why edit_failed)
 * and finish falls back to one new message. Anywhere else start answers
 * stream false and everything works as before. Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OPEN = new Set(['pending', 'notified']);

/** Code config for live chat: change here, never per install. */
export const LIVE_CHAT = {
  /** Progress posts per message per second, per server. */
  progressPerSecond: 4,
  /** How long a lease check is trusted (at most 5 seconds: a lost lease stops streaming within this). */
  leaseCacheMs: 5_000,
  /** How long an agent key's check is trusted on the progress route. */
  keyCacheMs: 30_000,
  /** Entries each in-memory cache keeps at most. */
  cacheEntries: 5_000,
  /** How long a broadcast may take before it is given up (the post still answers). */
  broadcastTimeoutMs: 1_500,
  /** How long "Realtime is set up here" is trusted: yes, then no. */
  readyCacheMs: 5 * 60_000,
  notReadyCacheMs: 60_000,
  /** The longest text one segment, delta or checkpoint carries. */
  textMax: 20_000,
  /** Edit mode: how long the runtime holds the first post for a sentence to end. */
  firstHoldMs: 1_500,
  /** Edit mode: edits of streamed replies a minute per connection, per server (Slack allows about 50 a minute per workspace); past it a post is skipped. */
  editsPerMinute: { slack: 40, telegram: 120, discord: 120 } as Record<string, number>,
  editsPerMinuteDefault: 60,
  /**
   * Edit mode: how much sooner than the platform's gap an edit is still
   * taken. The runtime posts exactly edit_every_ms after its previous post
   * started, and the gap here is measured when a post arrives, so network
   * jitter would otherwise drop every other edit. The platform limits have
   * room for this (Telegram's own limit is about one edit a second).
   */
  editGapToleranceMs: 300,
  /** Edit mode: how long a streamed answer's draft and opened connection are kept on a server. */
  draftCacheMs: 10 * 60_000,
} as const;

export type StreamReason = 'realtime_off' | 'held' | 'act_for_required' | 'connection_off' | 'channel' | 'stream_replies_off';

/** How a streaming answer is shown: live on the app's screens, or by editing one message in a chat app. */
export type StreamMode = 'realtime' | 'edit';

// ── Small bounded caches ─────────────────────────────────────────────────

/** A map that forgets entries after ttl and keeps at most max (the oldest go first). */
export class TtlCache<V> {
  private readonly entries = new Map<string, { value: V; at: number }>();
  constructor(private readonly max: number, private readonly ttl: number) {}
  get(key: string): V | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (Date.now() - hit.at > this.ttl) {
      this.entries.delete(key);
      return undefined;
    }
    return hit.value;
  }
  set(key: string, value: V): void {
    this.entries.delete(key);
    this.entries.set(key, { value, at: Date.now() });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value as string);
  }
  delete(key: string): void {
    this.entries.delete(key);
  }
  clear(): void {
    this.entries.clear();
  }
  get size(): number {
    return this.entries.size;
  }
}

/** An agent key the progress route checked in full (withApi) lately: its hash to the agent it is. */
export interface CachedAgentKey { memberId: string; keyId: string }
const agentKeys = new TtlCache<CachedAgentKey>(LIVE_CHAT.cacheEntries, LIVE_CHAT.keyCacheMs);

export const keyHash = (key: string) => createHash('sha256').update(key).digest('hex');

export function cachedAgentKey(key: string | null): CachedAgentKey | null {
  return key ? agentKeys.get(keyHash(key)) ?? null : null;
}

export function rememberAgentKey(key: string | null, value: CachedAgentKey): void {
  if (key) agentKeys.set(keyHash(key), value);
}

/** What a progress post checks about its request, read at most every leaseCacheMs. */
interface StreamState {
  status: string;
  memberId: string | null;
  agentId: string;
  conversationId: string | null;
  instance: string | null;
  claimedAt: string | null;
  expiresAt: string | null;
  stopRequested: boolean;
  /** Why it may not stream; null when it may. */
  refusal: StreamReason | null;
  /** Whether a step may name what it read (a person's own chat). */
  personal: boolean;
  /** Edit mode: where the draft goes and what edits it (opened credentials). Null in the app's own chat. */
  target: StreamTarget | null;
  /** Edit mode: the draft recorded on the request when this was read. */
  storedDraft: StreamDraft | null;
}
const states = new TtlCache<StreamState>(LIVE_CHAT.cacheEntries, LIVE_CHAT.leaseCacheMs);

/** Edit mode: a streamed answer's draft on this server, kept across lease checks. */
interface DraftState {
  target: StreamTarget;
  draft: StreamDraft | null;
  /** When the last send or edit started, and its text. */
  lastAt: number;
  lastText: string;
  /** A send or edit is under way: a post meanwhile is skipped. */
  busy: boolean;
  /** An edit was refused or rate limited: later posts are refused; finish falls back. */
  broken: boolean;
  /** finish is under way: a late post never overwrites the reply. */
  finishing: boolean;
  /**
   * The first draft's guarded write, while it is under way. finish waits
   * for it (one database write, never the provider's send), so it reads
   * the draft when the write wins and the draft is never recorded after.
   */
  recording: Promise<unknown> | null;
}
const drafts = new TtlCache<DraftState>(LIVE_CHAT.cacheEntries, LIVE_CHAT.draftCacheMs);
/** Edit mode: each connection's recent edits, for its budget. */
const edits = new TtlCache<number[]>(LIVE_CHAT.cacheEntries, 60_000);
/** Requests finished on this server: a late post is refused at once. */
const finished = new TtlCache<true>(LIVE_CHAT.cacheEntries, 10 * 60_000);
/** Each message's recent progress posts, for the rate limit. */
const posts = new TtlCache<number[]>(LIVE_CHAT.cacheEntries, 2_000);

/** For tests: forget every cached key, lease and limit. */
export function resetLiveChatCaches(): void {
  agentKeys.clear();
  states.clear();
  finished.clear();
  posts.clear();
  drafts.clear();
  edits.clear();
  ready = null;
}

/** The attempt number of a lease: its claim time in milliseconds (a new claim is a larger number; a renewal keeps it). */
export const attemptOf = (claimedAt: string | null | undefined): number => (claimedAt ? Date.parse(claimedAt) : 0);

export const chatTopic = (memberId: string, agentId: string) => `pm:chat:${memberId}:${agentId}`;

// ── Realtime ─────────────────────────────────────────────────────────────

let ready: { ok: boolean; at: number } | null = null;

/**
 * Whether answers can stream here: the server can broadcast (the service
 * key) and the private topic's policy is in place (pm.chat_live_ready).
 * One read, then trusted for a while.
 */
export async function liveChatReady(service: SupabaseClient): Promise<boolean> {
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return false;
  if (ready && Date.now() - ready.at < (ready.ok ? LIVE_CHAT.readyCacheMs : LIVE_CHAT.notReadyCacheMs)) return ready.ok;
  const { data, error } = await service.rpc('chat_live_ready');
  if (error && !['PGRST202', '42883'].includes(error.code ?? '')) console.error('[chat] live chat check failed', error.code ?? 'error');
  ready = { ok: !error && data === true, at: Date.now() };
  return ready.ok;
}

/**
 * Sends one event on a private topic through Realtime's HTTP broadcast
 * endpoint, with the service key (no socket). Gives up after
 * broadcastTimeoutMs. Answers whether Realtime took it; never throws.
 */
export async function broadcastChat(topic: string, event: string, payload: Record<string, unknown>): Promise<boolean> {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return false;
  try {
    const response = await fetch(`${url.replace(/\/+$/, '')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messages: [{ topic, event, payload, private: true }] }),
      signal: AbortSignal.timeout(LIVE_CHAT.broadcastTimeoutMs),
    });
    // No Realtime behind this address: stop offering streams until the next check.
    if (response.status === 404) ready = { ok: false, at: Date.now() };
    return response.ok;
  } catch (error) {
    console.error('[chat] live broadcast failed', (error as { name?: string })?.name ?? 'error');
    return false;
  }
}

// ── Gates ────────────────────────────────────────────────────────────────

/**
 * Why an answer may not stream (null: it may), from what the reply would
 * meet: a channel that cannot stream (a chat app streams only by editing,
 * when the runtime asked for it and the adapter can), the agent's
 * stream_replies off, a connection switched off, a reply an approval would
 * hold (the agent's autonomy asks before internal writes), a company agent
 * answering a person with no pass, or (in the app) no Realtime.
 */
function streamRefusal(input: {
  provider: string | null; enabled: boolean; memberId: string | null; asksBeforeReply: boolean; needsPass: boolean; hasPass: boolean; live: boolean;
  /** A chat app: the runtime asked for edit mode and the adapter edits. */
  editable: boolean;
  /** The agent's stream_replies (null: a database without it, so a chat app never streams). */
  streamReplies: boolean | null;
}): StreamReason | null {
  const app = input.provider === APP_CHAT_PROVIDER;
  if (app ? !input.memberId : !input.editable || input.streamReplies === null) return 'channel';
  if (!app && !input.streamReplies) return 'stream_replies_off';
  if (!input.enabled) return 'connection_off';
  if (input.asksBeforeReply) return 'held';
  if (input.needsPass && !input.hasPass) return 'act_for_required';
  if (app && !input.live) return 'realtime_off';
  return null;
}

/** The agent's stream_replies, name and avatar (one read beside start's others); stream_replies null on a database before 20261212300000. */
async function agentStreamSettings(service: SupabaseClient, agentId: string): Promise<{ streamReplies: boolean | null; me: Row | null }> {
  const { data, error } = await service.from('team_members').select('name, avatar, agent_stream_replies').eq('id', agentId).maybeSingle();
  if (error) {
    if (error.code === '42703' || error.code === 'PGRST204') return { streamReplies: null, me: null };
    throw error;
  }
  const row = data as Row | null;
  return { streamReplies: row ? row.agent_stream_replies !== false : null, me: row };
}

const askedBeforeReply = (level: string | null | undefined) => level === 'ask_all';

// ── Start ────────────────────────────────────────────────────────────────

export const chatStartSchema = z.object({
  /** The worker answering (the runtime's claim instance). */
  instance: instanceIdSchema,
  lease_minutes: z.number().int().min(1).max(MAX_LEASE_MINUTES).optional(),
  /** How many of the conversation's newest messages to answer with (default 50, at most 200). */
  history_limit: z.number().int().min(1).max(CONVERSATION_MESSAGES_MAX).optional(),
  /** A feed wake asks for the request as well, only when first in its conversation. */
  dispatch: z.boolean().optional(),
  /** The ways this runtime can stream besides the app's own: "edit" (a chat app's message edited as it writes). Unknown ones are ignored. */
  stream_modes: z.array(z.string().min(1).max(32)).max(8).optional(),
}).strict();
export type ChatStartInput = z.infer<typeof chatStartSchema>;

export interface ChatStartCaller extends ChatCaller {
  keyId: string;
  scopes: string[];
}

const pendingLive = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Live chat works once the database update 20261211000000_live_chat.sql is applied', { reason: 'migration_pending' });
const missingFunction = (error: { code?: string } | null) => !!error && ['PGRST202', '42883'].includes(error.code ?? '');

/** The act-for body for a request from a person (as its act_for on GET /chat/messages/{id}), or null. */
async function actForBody(service: SupabaseClient, message: Row, provider: string): Promise<{ provider: string; external_id: string; workspace_id: string | null } | null> {
  if (!message.member_id) return null;
  if (provider === APP_CHAT_PROVIDER) return { provider: APP_CHAT_PROVIDER, external_id: message.member_id, workspace_id: null };
  if (!message.identity_id) return null;
  const { data } = await service.from('member_identities').select('provider, external_id, workspace_id').eq('id', message.identity_id).maybeSingle();
  const identity = data as Row | null;
  return identity ? { provider: identity.provider, external_id: identity.external_id, workspace_id: identity.workspace_id ?? null } : null;
}

/**
 * POST /api/v1/chat/messages/{id}/start. One call where the runtime made
 * four: the claim (409 claimed_by_other, message_done as /claim; 409
 * message_stopped when the person stopped it, which marks it handled), the
 * status, the conversation (as GET /chat/conversations/{id}) and, for a
 * company agent answering a person, the act-for pass (as POST /delegations
 * mints; null with act_for_error when it cannot). stream says whether
 * progress posts are taken for this answer.
 */
export async function startChatMessage(service: SupabaseClient, caller: ChatStartCaller, messageId: string, input: ChatStartInput) {
  await requireCaller(service, caller);
  const agentId = caller.memberId;
  // Picking up new chat is a new turn: refused while an AI budget that covers the agent is used up (402), as /claim.
  const [budget, loaded] = await Promise.allSettled([aiBudgetStop(service, agentId), loadOwn(service, agentId, messageId)]);
  if (loaded.status === 'rejected') throw loaded.reason;
  if (budget.status === 'rejected') throw budget.reason;
  const message = loaded.value;
  if (message.is_request === false) {
    throw new ApiError(409, 'CONFLICT', 'This message is context from a channel you listen to, not a request: it is never answered', { reason: 'not_a_request' });
  }
  const request = input.dispatch ? await dispatchRequest(service, message) : null;
  const { data, error } = await service.rpc('chat_start', {
    p_message: messageId, p_agent: agentId, p_instance: input.instance, p_lease_minutes: input.lease_minutes ?? 30,
  });
  if (error) {
    if (missingFunction(error)) throw pendingLive();
    if (/chat_conversations|claim_instance/.test(error.message ?? '')) throw chatRuntimePending();
    throw error;
  }
  const claim = (data ?? {}) as Row;
  switch (claim.outcome) {
    case 'not_found': throw notFound('Chat message');
    case 'held':
      // Dispatch retries an earlier request once the stopping worker releases its conversation.
      if (input.dispatch && message.turn_guard?.interrupt_of && claim.subject === 'conversation') {
        throw new ApiError(409, 'CONFLICT', 'The previous turn is still stopping.', { reason: 'earlier_request' });
      }
      throw heldError(claim.subject === 'conversation' ? 'conversation' : 'message', claim.holder);
    case 'done':
      throw new ApiError(409, 'CONFLICT', `This message was already ${claim.status}: there is nothing left to claim.`, { reason: 'message_done', status: claim.status });
    case 'stopped':
      throw new ApiError(409, 'CONFLICT', 'The person stopped this request: it is marked handled and is not answered.', { reason: 'message_stopped', stop_requested_at: claim.stop_requested_at ?? null });
    default:
  }
  const conversationId = (claim.conversation_id as string | null) ?? null;
  const limit = input.history_limit ?? CONVERSATION_MESSAGES_DEFAULT;
  const wantsEdit = input.stream_modes?.includes('edit') === true;
  // Everything else the answer needs, together.
  const [connection, conversation, autonomy, live, settings] = await Promise.all([
    loadConnection(service, message.connection_id),
    conversationId ? getChatConversation(service, agentId, conversationId, limit) : Promise.resolve(null),
    autonomyStatus(service, agentId),
    liveChatReady(service),
    wantsEdit ? agentStreamSettings(service, agentId) : Promise.resolve({ streamReplies: null, me: null }),
  ]);
  // The replacement already carries each earlier message. Do not repeat those
  // requests as standalone instructions in the model's history.
  if (conversation && message.turn_guard?.prior?.length) {
    const combined = new Set<string>(message.turn_guard.prior);
    conversation.messages = conversation.messages.filter((item) => !combined.has(item.id));
  }
  const provider = String(connection?.provider ?? '');
  const company = connection?.kind === 'company';
  const personalAgent = !!caller.access.principal_id;
  // A company agent answering a person acts for them: the pass, minted here as POST /delegations would.
  const needsPass = company && !!message.member_id && !personalAgent;
  let actFor: Row | null = null;
  let actForError: { reason: string; message: string } | null = null;
  if (needsPass) {
    if (!apiKeyAllows(caller.access, caller.scopes, 'agents.act_for')) {
      actForError = { reason: 'missing_key_scope', message: 'Acting for a person needs agents.act_for on this key and its agent' };
    } else {
      const body = await actForBody(service, message, provider);
      if (!body) {
        actForError = { reason: 'identity_not_verified', message: 'This person\'s account is not linked, so nobody can act for them' };
      } else {
        try {
          const grant = await mintForIdentity(service, { memberId: agentId, access: caller.access, keyId: caller.keyId }, body as never);
          actFor = grant as unknown as Row;
          logAudit(service, {
            method: 'POST', endpoint: '/api/v1/delegations', entityType: 'delegation', entityId: (grant as unknown as Row).id, apiKeyId: caller.keyId, teamMemberId: agentId,
            requestBody: body, afterSnapshot: { principal_id: (grant as unknown as Row).principal?.id ?? null, expires_at: (grant as unknown as Row).expires_at ?? null, via: 'chat_start' }, statusCode: 201,
          });
        } catch (failure) {
          if (!(failure instanceof ApiError)) throw failure;
          actForError = { reason: String((failure.details as Row | undefined)?.reason ?? failure.code), message: failure.message };
        }
      }
    }
  }
  const asksBeforeReply = autonomy.asks_for.includes(2);
  const editable = wantsEdit && provider !== APP_CHAT_PROVIDER && !!chatAdapter(provider)?.streamEdit;
  let refusal = streamRefusal({
    provider, enabled: !!connection && connection.enabled !== false, memberId: message.member_id ?? null,
    asksBeforeReply, needsPass, hasPass: !!actFor, live, editable, streamReplies: settings.streamReplies,
  });
  // A chat app's answer streams by editing: where its draft goes, and the opened credentials, now.
  const target = refusal === null && editable && connection ? await streamTarget(connection, message, settings.me) : null;
  if (refusal === null && editable && !target) refusal = 'channel';
  // This server takes the answer's progress posts without reading again for a while.
  states.set(messageId, {
    status: String(claim.status ?? message.status), memberId: message.member_id ?? null, agentId, conversationId,
    instance: input.instance, claimedAt: claim.claimed_at ?? null, expiresAt: claim.expires_at ?? null, stopRequested: false,
    refusal, personal: !company || message.is_direct === true, target, storedDraft: streamDraftOf(message.stream_draft),
  });
  if (target) adoptDraft(messageId, target, streamDraftOf(message.stream_draft));
  finished.delete(messageId);
  // As /claim: the person sees the agent working on a chat app (typing, Slack's reaction), after the answer.
  // In the app, chat_start already set the timeline's Thinking in its one write.
  if (provider !== APP_CHAT_PROVIDER) signalWorkingAfterLease(service, agentId, 'message', messageId, 'claim');
  // Claiming a chat from someone who is not a member: the agent is about to read outside content.
  if (!message.member_id) afterResponse('outside content mark', () => markOutsideContent(service, agentId));
  logAudit(service, {
    method: 'POST', endpoint: `/api/v1/chat/messages/${messageId}/start`, entityType: 'chat_message', entityId: messageId, apiKeyId: caller.keyId, teamMemberId: agentId,
    requestBody: { instance: input.instance, lease_minutes: input.lease_minutes ?? 30, ...(input.stream_modes ? { stream_modes: input.stream_modes } : {}) },
    afterSnapshot: { stream: refusal === null, stream_reason: refusal, ...(target ? { stream_mode: 'edit' } : {}) }, statusCode: 200,
  });
  const lease = { agent_id: agentId, instance_id: input.instance, claimed_at: claim.claimed_at ?? null, expires_at: claim.expires_at };
  const status = String(claim.status ?? message.status);
  return {
    claimed: true as const,
    ...(request ? { message: { ...request, chat_conversation_id: conversationId, claim: lease, status } } : {}),
    renewed: claim.outcome === 'renewed',
    attempt: attemptOf(claim.claimed_at),
    instance: input.instance,
    claim: lease,
    status,
    conversation,
    act_for: actFor,
    ...(actForError ? { act_for_error: actForError } : {}),
    stream: refusal === null,
    ...(refusal ? { stream_reason: refusal } : {}),
    // Edit mode: checkpoints only, the first held for a sentence (first_hold_ms), then at most one every edit_every_ms.
    ...(target ? { stream_mode: 'edit' as StreamMode, edit_every_ms: target.edit.gapMs(target.direct), first_hold_ms: LIVE_CHAT.firstHoldMs } : {}),
  };
}

// ── Progress ─────────────────────────────────────────────────────────────

export const chatProgressSchema = z.object({
  instance: instanceIdSchema,
  attempt: z.number().int().min(0),
  seq: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
  kind: z.enum(['delta', 'checkpoint']),
  /** delta: where in the current segment's text it goes. */
  offset: z.number().int().min(0).max(1_000_000).optional(),
  delta: z.string().max(LIVE_CHAT.textMax).optional(),
  /** checkpoint: the current segment's whole text. */
  text: z.string().max(LIVE_CHAT.textMax).optional(),
  steps: chatStepsSchema.optional(),
  /** Goes up by one when a tool call starts (the text before it is that step's note). */
  segment: z.number().int().min(0).max(10_000).optional(),
}).strict().superRefine((body, ctx) => {
  if (body.kind === 'delta' && (body.delta === undefined || body.offset === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'A delta carries delta and offset', path: ['delta'] });
  }
  if (body.kind === 'checkpoint' && body.text === undefined) {
    ctx.addIssue({ code: 'custom', message: 'A checkpoint carries text (the whole current segment) and steps', path: ['text'] });
  }
});
export type ChatProgressInput = z.infer<typeof chatProgressSchema>;

const notStreaming = (reason: StreamReason | 'stopped' | 'edit_failed', extra: Row = {}) => new ApiError(409, 'CONFLICT', reason === 'stopped'
  ? 'The person stopped this answer: stop the turn and finish with what you have, or release it.'
  : reason === 'edit_failed'
    ? 'The chat app refused or rate limited the edit: stop posting progress and send the whole reply with finish.'
    : 'This answer does not stream: send the whole reply with finish (or /reply).', { reason: 'not_streaming', why: reason, ...extra });

/** The request's stream state: cached for at most leaseCacheMs, else one read (pm.chat_stream_state). */
async function streamState(service: SupabaseClient, agentId: string, messageId: string): Promise<StreamState | null> {
  const cached = states.get(messageId);
  if (cached && cached.agentId === agentId) return cached;
  const [{ data, error }, live] = await Promise.all([
    service.rpc('chat_stream_state', { p_message: messageId, p_agent: agentId }),
    liveChatReady(service),
  ]);
  if (error) {
    if (missingFunction(error)) throw pendingLive();
    throw error;
  }
  const row = data as Row | null;
  if (!row) return null;
  const company = row.kind === 'company';
  // A chat app streams by editing (a database before 20261212300000 answers no stream_replies: it never does).
  const app = row.provider === APP_CHAT_PROVIDER;
  const editable = !app && !!chatAdapter(String(row.provider ?? ''))?.streamEdit;
  const streamReplies = typeof row.stream_replies === 'boolean' ? row.stream_replies : null;
  let refusal = streamRefusal({
    provider: row.provider ?? null, enabled: row.enabled !== false, memberId: row.member_id ?? null,
    asksBeforeReply: askedBeforeReply(row.autonomy), needsPass: company && !!row.member_id && row.personal_agent !== true, hasPass: row.pass === true, live,
    editable, streamReplies,
  });
  const storedDraft = streamDraftOf(row.stream_draft);
  // The draft's connection is opened once per answer on this server, not at every lease check.
  let target: StreamTarget | null = null;
  if (refusal === null && editable) {
    target = drafts.get(messageId)?.target ?? await streamTarget(
      { id: row.connection_id, provider: row.provider, kind: row.kind, credentials: row.credentials },
      { conversation_id: row.conversation_id, thread_id: row.thread_id ?? null, external_message_id: row.external_message_id ?? null, external_user_id: row.external_user_id ?? null, is_direct: row.is_direct },
      { name: row.agent_name, avatar: row.agent_avatar },
    );
    if (!target) refusal = 'channel';
  }
  const state: StreamState = {
    status: String(row.status), memberId: row.member_id ?? null, agentId, conversationId: row.chat_conversation_id ?? null,
    instance: row.claim_instance ?? null, claimedAt: row.claimed_at ?? null, expiresAt: row.claim_expires_at ?? null,
    stopRequested: !!row.stop_requested_at,
    refusal,
    // The app's own chat is always the person's own (a DM); elsewhere a company channel is everyone's.
    personal: app || !company,
    target,
    storedDraft,
  };
  states.set(messageId, state);
  if (target) adoptDraft(messageId, target, storedDraft);
  return state;
}

/** This server's draft state for a streamed answer, taking the draft recorded on the request when it has none yet. */
function adoptDraft(messageId: string, target: StreamTarget, stored: StreamDraft | null): DraftState {
  const known = drafts.get(messageId);
  if (known) {
    if (!known.draft && stored) known.draft = stored;
    drafts.set(messageId, known);
    return known;
  }
  const fresh: DraftState = { target, draft: stored, lastAt: 0, lastText: '', busy: false, broken: false, finishing: false, recording: null };
  drafts.set(messageId, fresh);
  return fresh;
}

/** Edit mode: takes one edit from the connection's budget a minute, or answers false when it is spent. */
function spendEdit(target: StreamTarget): boolean {
  const now = Date.now();
  const limit = LIVE_CHAT.editsPerMinute[target.provider] ?? LIVE_CHAT.editsPerMinuteDefault;
  const recent = (edits.get(target.connectionId) ?? []).filter((at) => now - at < 60_000);
  if (recent.length >= limit) return false;
  recent.push(now);
  edits.set(target.connectionId, recent);
  return true;
}

/**
 * Edit mode: a checkpoint's text into the chat app. The first non-empty
 * text sends the draft where the reply goes; later text edits it, at most
 * once per the platform's gap (less editGapToleranceMs), within the
 * connection's budget, and only when the text changed (otherwise skipped:
 * sent false). Deltas and steps are not shown there. A refused or rate
 * limited send or edit is 409 not_streaming (why edit_failed); finish then
 * falls back to a new message. A first draft that lands after its answer
 * finished is removed and never recorded.
 */
async function postEditProgress(service: SupabaseClient, messageId: string, state: StreamState, input: ChatProgressInput) {
  const skipped = { ok: true as const, sent: false };
  const text = input.kind === 'checkpoint' ? input.text ?? '' : '';
  if (!text.trim()) return skipped;
  const target = state.target!;
  const entry = adoptDraft(messageId, target, state.storedDraft);
  if (entry.finishing || entry.busy) return skipped;
  if (entry.broken) throw notStreaming('edit_failed');
  const now = Date.now();
  const gap = target.edit.gapMs(target.direct) - LIVE_CHAT.editGapToleranceMs;
  if (entry.draft && (text === entry.lastText || now - entry.lastAt < gap || !spendEdit(target))) return skipped;
  entry.busy = true;
  entry.lastAt = now;
  let answered = false;
  try {
    if (entry.draft) {
      await editStreamDraft(entry.target, entry.draft, text);
    } else {
      const sent = await sendStreamDraft(service, entry.target, text);
      // The answer finished on this server while the draft was on its way (finish saw no draft): it goes, never recorded.
      if (entry.finishing || finished.get(messageId)) {
        await removeStreamDraft(entry.target, sent);
        return skipped;
      }
      // Set in the same tick as the check above: a finish from now on waits for this write.
      const recording = recordStreamDraft(service, entry.target, messageId, sent);
      entry.recording = recording;
      try {
        const recorded = await recording;
        if (recorded) entry.draft = recorded;
        else answered = true;
      } finally {
        entry.recording = null;
      }
    }
    if (!answered) entry.lastText = text;
  } catch (error) {
    entry.broken = true;
    const provider = error instanceof ChatProviderError ? { code: error.code, ...(error.retryAfterMs !== null ? { retry_after_ms: error.retryAfterMs } : {}) } : { code: 'error' };
    if (!(error instanceof ChatProviderError)) console.error('[chat] stream edit failed', (error as { code?: string })?.code ?? 'error');
    throw notStreaming('edit_failed', { provider });
  } finally {
    entry.busy = false;
    if (!finished.get(messageId)) drafts.set(messageId, entry);
  }
  // Answered on another server meanwhile: the draft was removed; nothing is left to stream.
  if (answered) throw new ApiError(409, 'CONFLICT', 'This message is answered: there is nothing left to stream.', { reason: 'message_done' });
  return { ok: true as const, sent: true };
}

/** At most progressPerSecond posts per message per second on this server; how long to wait, or 0. */
function rateWait(messageId: string): number {
  const now = Date.now();
  const recent = (posts.get(messageId) ?? []).filter((at) => now - at < 1000);
  if (recent.length >= LIVE_CHAT.progressPerSecond) return Math.max(1, 1000 - (now - recent[0]));
  recent.push(now);
  posts.set(messageId, recent);
  return 0;
}

let labels: Map<string, string> | null = null;
/** Each PM tool's progress_label, by name (the MCP definitions are the one source), loaded once. */
export async function progressLabels(): Promise<Map<string, string>> {
  if (labels) return labels;
  const { PM_TOOLS } = await import('@/lib/mcp/tools');
  labels = new Map(PM_TOOLS.map((tool) => [tool.name, tool.progressLabel]));
  return labels;
}

/**
 * POST /api/v1/chat/messages/{id}/progress: checks the lease (cached),
 * the gates and the rate, then broadcasts. Never writes a table.
 */
export async function postChatProgress(service: SupabaseClient, agentId: string, messageId: string, input: ChatProgressInput) {
  if (!UUID.test(messageId)) throw notFound('Chat message');
  if (finished.get(messageId)) throw new ApiError(409, 'CONFLICT', 'This message is answered: there is nothing left to stream.', { reason: 'message_done' });
  const wait = rateWait(messageId);
  if (wait > 0) {
    throw new ApiError(429, 'RATE_LIMIT_EXCEEDED', `At most ${LIVE_CHAT.progressPerSecond} progress posts a second for one message: send the text so far in fewer, larger posts.`, {
      reason: 'progress_rate_limited', retry_after_ms: wait, limit: LIVE_CHAT.progressPerSecond,
    });
  }
  const state = await streamState(service, agentId, messageId);
  if (!state) throw notFound('Chat message');
  if (state.stopRequested && state.instance === input.instance && attemptOf(state.claimedAt) === input.attempt) throw notStreaming('stopped');
  if (!OPEN.has(state.status)) throw new ApiError(409, 'CONFLICT', `This message was already ${state.status}: there is nothing left to stream.`, { reason: 'message_done', status: state.status });
  const live = !!state.expiresAt && Date.parse(state.expiresAt) > Date.now();
  if (!live) throw new ApiError(409, 'CONFLICT', 'Your lease ran out. Start it again.', { reason: 'claim_expired' });
  if (state.instance !== input.instance) throw heldError('message', { agent_id: agentId, instance_id: state.instance, claimed_at: state.claimedAt, expires_at: state.expiresAt });
  if (attemptOf(state.claimedAt) !== input.attempt) {
    throw new ApiError(409, 'CONFLICT', 'This is not the current attempt at this message: start it again.', { reason: 'stale_attempt', attempt: attemptOf(state.claimedAt) });
  }
  if (state.stopRequested) throw notStreaming('stopped');
  if (state.refusal) throw notStreaming(state.refusal);
  if (state.target) return postEditProgress(service, messageId, state, input);
  const steps = input.steps ? normalizeSteps(input.steps, { personal: state.personal, labels: await progressLabels() }) : undefined;
  const sent = await broadcastChat(chatTopic(state.memberId!, agentId), 'progress', {
    message_id: messageId, conversation_id: state.conversationId, attempt: input.attempt, seq: input.seq, kind: input.kind,
    ...(input.kind === 'delta' ? { offset: input.offset, delta: input.delta } : { text: input.text }),
    ...(steps ? { steps } : {}),
    segment: input.segment ?? 0,
    at: new Date().toISOString(),
  });
  return { ok: true as const, sent };
}

// ── Finish ───────────────────────────────────────────────────────────────

export const chatFinishSchema = z.object({
  instance: instanceIdSchema,
  attempt: z.number().int().min(0).optional(),
  /** The answer; may be left out only with outcome failed (then nothing is posted and the request is marked handled). */
  text: z.string().trim().min(1).max(20000).optional(),
  steps: chatStepsSchema.optional(),
  worked_ms: z.number().int().min(0).max(604_800_000).optional(),
  outcome: z.enum(['answered', 'failed']).optional(),
  /** As /reply, for a chat app. */
  in_thread: z.boolean().optional(),
  also_send_to_channel: z.boolean().optional(),
  private: z.boolean().optional(),
}).strict().superRefine((body, ctx) => {
  if (!body.text && body.outcome !== 'failed') ctx.addIssue({ code: 'custom', message: 'text is required (leave it out only with outcome failed)', path: ['text'] });
});
export type ChatFinishInput = z.infer<typeof chatFinishSchema>;

/**
 * POST /api/v1/chat/messages/{id}/finish: the reply (/reply's rules, gates
 * and holds), with steps and worked_ms stored on the reply row and the
 * worker's lease let go, then the final broadcast (after the answer). With
 * outcome failed and no text, nothing is posted: the request is marked
 * handled. Usage stays with POST /api/v1/agents/usage, as before.
 */
export async function finishChatMessage(service: SupabaseClient, caller: ChatCaller, messageId: string, input: ChatFinishInput) {
  const labelsMap = input.steps?.length ? await progressLabels() : null;
  let replyId: string | null = null;
  let sent: { id: string } & Row;
  let message: Row;
  let provider: string;
  let stepsSaved: ChatStep[] | null = null;
  // A progress post on this server never edits over the reply from here on.
  const draft = drafts.get(messageId);
  if (draft) draft.finishing = true;
  // A first draft being recorded right now: the reply waits for that one write, then reads it and edits it.
  if (draft?.recording) await draft.recording.catch(() => null);
  try {
    if (input.text) {
      // The object a step names is kept only in a person's own chat: known once the reply knows where it goes.
      const recorded = await recordChatReply(service, caller, messageId, {
        text: input.text, instance_id: input.instance,
        ...(input.in_thread !== undefined ? { in_thread: input.in_thread } : {}),
        ...(input.also_send_to_channel !== undefined ? { also_send_to_channel: input.also_send_to_channel } : {}),
        ...(input.private !== undefined ? { private: input.private } : {}),
      }, {
        steps: input.steps ? (stepsSaved = await stepsFor(service, messageId, input.steps, labelsMap)) : null,
        workedMs: input.worked_ms ?? null,
        release: true,
        // An edit failed or timed out here: a late one could still land, so the reply never goes into the draft.
        ...(draft?.broken ? { dropDraft: true } : {}),
      });
      sent = recorded.sent;
      message = recorded.message;
      provider = recorded.provider;
      replyId = recorded.sent.id;
    } else {
      sent = await markMessageHandled(service, caller, messageId, input.instance);
      message = await loadOwn(service, caller.memberId, messageId);
      provider = '';
    }
  } catch (error) {
    // Not finished (refused, held by a lease): progress may go on.
    if (draft) draft.finishing = false;
    throw error;
  }
  finished.set(messageId, true);
  states.delete(messageId);
  drafts.delete(messageId);
  // The app's reply let its lease go in the same write; anywhere else it goes now.
  if (provider !== APP_CHAT_PROVIDER) await releaseLeases(service, caller.memberId, message, input.instance);
  if (message.member_id) {
    const topic = chatTopic(message.member_id, caller.memberId);
    const payload = {
      message_id: messageId, conversation_id: message.chat_conversation_id ?? null, attempt: input.attempt ?? attemptOf(message.claimed_at),
      kind: 'final', reply_id: replyId, outcome: input.outcome ?? 'answered',
    };
    afterResponse('live chat final', async () => {
      if (await liveChatReady(getServiceClient())) await broadcastChat(topic, 'progress', payload);
    });
  }
  return { ...sent, steps_saved: stepsSaved?.length ?? 0, released: true };
}

/**
 * An approval held a finish (202): the reply is not posted yet, so a
 * streamed draft goes (after the answer) and this server stops editing it.
 * When the approval passes, the held finish sends the reply as a new message.
 */
export function finishHeld(agentId: string, messageId: string): void {
  if (!UUID.test(messageId) || !UUID.test(agentId)) return;
  const entry = drafts.get(messageId);
  if (entry) entry.finishing = true;
  const recording = entry?.recording ?? null;
  afterResponse('stream draft after a held finish', async () => {
    // A first draft being recorded right now is removed with the rest.
    if (recording) await recording.catch(() => null);
    await dropStreamDraftFor(getServiceClient(), agentId, messageId);
  });
}

/** The steps as stored: the request's own chat decides whether a step may name what it read. */
async function stepsFor(service: SupabaseClient, messageId: string, steps: ChatStep[], labelsMap: Map<string, string> | null): Promise<ChatStep[]> {
  const { data } = await service.from('chat_messages').select('is_direct, connection_id').eq('id', messageId).maybeSingle();
  const row = data as Row | null;
  let personal = row?.is_direct === true;
  if (!personal && row?.connection_id) personal = (await loadConnection(service, row.connection_id))?.kind !== 'company';
  return normalizeSteps(steps, { personal, labels: labelsMap }) ?? [];
}

/** Lets go of the worker's lease on a request and its conversation; one held by someone else stays theirs. */
async function releaseLeases(service: SupabaseClient, agentId: string, message: Row, instance: string): Promise<void> {
  const release = (subject: 'message' | 'conversation', id: string) => chatClaim(service, agentId, subject, id, 'release', { instance_id: instance })
    .catch((error: unknown) => {
      if (!(error instanceof ApiError)) console.error('[chat] release after finish failed', (error as { code?: string })?.code ?? 'error');
    });
  await Promise.all([
    release('message', message.id as string),
    message.chat_conversation_id ? release('conversation', message.chat_conversation_id as string) : null,
  ]);
}

// ── Stop ─────────────────────────────────────────────────────────────────

export interface ChatStopPerson { id: string; access: AccessContext }

/**
 * POST /api/v1/chat/messages/{id}/stop (people only): the person who sent
 * a request asks to stop its answer. Marks it stop_requested_at. While a
 * worker holds it, the worker hears chat.stop on its event feed (and open
 * screens hear it live) and finishes with what it has or lets it go; it is
 * never claimed again. With nobody on it, it is marked handled now. An
 * answered request changes nothing (stopped false).
 */
export async function stopChatMessage(service: SupabaseClient, person: ChatStopPerson, messageId: string) {
  if (!UUID.test(messageId)) throw notFound('Chat message');
  const { data, error } = await service.from('chat_messages')
    .select('id, direction, status, member_id, agent_id, is_request, chat_conversation_id, conversation_id, claim_instance, claimed_at, claim_expires_at, stop_requested_at')
    .eq('id', messageId).maybeSingle();
  if (error) {
    if (error.code === '42703' || error.code === 'PGRST204') throw pendingLive();
    throw error;
  }
  const row = data as Row | null;
  // Only the person who sent it; anyone else reads it as missing.
  if (!row || row.direction !== 'inbound' || row.member_id !== person.id || row.is_request === false || !row.agent_id) throw notFound('Chat message');
  if (!OPEN.has(row.status)) return { id: messageId, stopped: false, status: row.status as string, running: false, stop_requested_at: row.stop_requested_at ?? null };
  const now = new Date().toISOString();
  const running = !!row.claim_expires_at && Date.parse(row.claim_expires_at) > Date.now();
  const at = row.stop_requested_at ?? now;
  // Nobody is on it: it is not answered. Someone is: they stop and finish (or let it go; then start refuses it).
  const update: Row = running ? { stop_requested_at: at } : { stop_requested_at: at, status: 'handled', handled_at: now };
  const { error: updateError } = await service.from('chat_messages').update(update).eq('id', messageId).in('status', [...OPEN]);
  if (updateError) {
    if (updateError.code === '42703' || updateError.code === 'PGRST204') throw pendingLive();
    throw updateError;
  }
  if (running && !row.stop_requested_at) {
    const { error: feedError } = await service.from('event_feed').insert({
      event_type: 'chat.stop', member_id: row.agent_id, agent_id: row.agent_id, subject_type: 'chat_message', subject_id: messageId,
      data: { message: { id: messageId, conversation_id: row.chat_conversation_id ?? null, instance_id: row.claim_instance ?? null }, stop_requested_at: at },
    });
    if (feedError) console.error('[chat] chat.stop could not be added to the feed', feedError.code ?? 'error');
  }
  notifyChatStop(person.id, row.agent_id, messageId, row.chat_conversation_id, row.claimed_at, at);
  return { id: messageId, stopped: true, status: running ? row.status as string : 'handled', running, stop_requested_at: at };
}

/** Tell open screens and the feed listener about a committed stop. */
export function notifyChatStop(personId: string, agentId: string, messageId: string, conversationId: string | null, claimedAt: string | null, at: string) {
  states.delete(messageId);
  probeNow(agentId);
  const topic = chatTopic(personId, agentId);
  const payload = { message_id: messageId, conversation_id: conversationId ?? null, attempt: attemptOf(claimedAt), kind: 'stop', at };
  afterResponse('live chat stop', async () => {
    if (await liveChatReady(getServiceClient())) await broadcastChat(topic, 'progress', payload);
  });
}
