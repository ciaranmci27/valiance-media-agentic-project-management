import { timingSafeEqual } from 'node:crypto';
import type { ChatProblem } from '@/lib/agent-trouble';
import type { ChatAttachmentKind, ChatConnectionKind } from '../types';

/**
 * One chat provider, in one file: how its requests are verified and read,
 * how a reply goes out, and what connecting it does. A new provider is a new
 * adapter in this folder plus its entry in index.ts and its credential form
 * in lib/chat/types.ts; nothing else changes. Server only.
 *
 * Every outbound call goes through chatHttp.fetch, so tests swap it for a
 * mock and nothing reaches a real provider. Tokens never appear in a log or
 * an error message: a failure names the provider's error code only.
 */

export type ChatCredentials = Record<string, string>;

/**
 * A file sent with an inbound message, as stored (chat_messages.attachments).
 * ref is how the provider finds it again: Telegram's file_id, Slack's
 * url_private_download (on files.slack.com), Discord's CDN url. The app
 * never downloads it on its own: the agent fetches it through the app,
 * which proxies it, so a bot token never leaves the server. ref is never
 * shown to an agent.
 */
export interface InboundAttachment {
  kind: ChatAttachmentKind;
  ref: string;
  name: string | null;
  mime_type: string | null;
  size: number | null;
  duration_seconds: number | null;
}

/** A fetched file: its bytes as a stream (capped), and what the provider said of it. */
export interface FetchedAttachment {
  body: ReadableStream<Uint8Array>;
  size: number | null;
  mimeType: string | null;
}

/** The words a message replies to or quotes, as the provider sent them with it. */
export interface InboundQuote {
  text: string;
  /** The provider user who wrote them; null when the provider does not say. */
  authorId: string | null;
  authorName: string | null;
  bot: boolean;
}

export type ParsedInbound =
  | { kind: 'challenge'; challenge: string }
  /**
   * A person pressed one of the app's answer buttons (Telegram
   * callback_query, Slack block_actions): token is the button's single-use
   * token (lib/chat/answers.ts), never trusted by itself.
   */
  | {
    kind: 'button';
    /** The provider's id for this press: a retry carries the same one. */
    dedupeKey: string;
    workspaceId: string | null;
    userId: string;
    conversationId: string | null;
    messageId: string | null;
    token: string;
    /** Telegram's callback_query id, answered so the button stops spinning. */
    callbackId: string | null;
  }
  /** A verified hello from a relay (Discord's, when it connects): the connection is heard; nothing is recorded. */
  | { kind: 'ping'; heartbeat?: true }
  | { kind: 'ignore'; reason: string }
  | {
    kind: 'message';
    /** The provider's id for this delivery: a retry carries the same one. */
    dedupeKey: string;
    /** The provider workspace (a Slack team), or null where there is none. */
    workspaceId: string | null;
    userId: string;
    userHandle: string | null;
    conversationId: string;
    threadId: string | null;
    messageId: string | null;
    text: string;
    /** A one-to-one chat with the bot (a Slack DM, a private Telegram chat): the only place a link is sent. */
    direct: boolean;
    /**
     * Spoken to the bot: always in a direct chat; in a shared one, a Slack
     * mention, or a Telegram reply to a bot or command. Inbound also counts a
     * mention of the connection's bot handle. Only then does the app send
     * its own "can't answer right now" line there.
     */
    addressed?: boolean;
    /** Provider user ids mentioned in the text (Slack <@U...>), so inbound can tell a mention of its own bot. */
    mentions?: string[];
    /** Files sent with it. A message with files and no text is still a message. */
    attachments?: InboundAttachment[];
    /** Set when this is one file of several sent together (a Telegram album): the same on each part. */
    albumId?: string | null;
    /** The provider message this one quotes or replies to (Telegram reply_to_message, Discord message_reference), when any. */
    replyToMessageId?: string | null;
    /** What it quotes, when the provider sends the words (Telegram, Discord). Never part of text: those words are not the sender's. */
    quote?: InboundQuote | null;
  };

export interface OutboundMessage {
  conversationId: string;
  threadId: string | null;
  text: string;
  /**
   * The message to answer under, when the answer should start a thread on
   * it (a company reply in a channel): Slack threads on its ts, Telegram
   * replies to it. Used only when threadId is null.
   */
  replyTo?: string | null;
  /** Slack: a threaded reply also shows in the channel (reply_broadcast). */
  broadcast?: boolean;
  /**
   * Who it appears from, where the provider lets a bot say (Slack
   * chat:write.customize; a Discord channel webhook, else the name in bold).
   * Telegram keeps the bot's name.
   */
  as?: { username: string; iconUrl: string | null } | null;
  /** A one-to-one chat with the bot (Discord: no channel webhook there). */
  direct?: boolean;
  /** The sender of the message answered (Discord: a webhook reply cannot reference a message, so it mentions them instead). */
  replyToUser?: string | null;
  /** A link shown the provider's way: a Slack <url|label>, a Telegram url button, a Discord [label](<url>). */
  link?: { url: string; label: string } | null;
  /**
   * Answer buttons (Telegram inline keyboard, Slack actions): the label and
   * the single-use token the press sends back. Only providers with
   * supportsButtons draw them (not Discord).
   */
  buttons?: { label: string; token: string; style?: 'primary' | 'danger' }[];
  /** One button per row (a question's choices); left out, the buttons share a row (Approve and Reject). */
  buttonsStacked?: boolean;
}

export interface SendResult {
  externalMessageId: string | null;
  /** Credentials the send changed (Discord caches a channel's webhook): the caller stores them sealed. */
  credentials?: ChatCredentials;
  /**
   * How the first message went out: through a channel webhook under the
   * agent's name (Discord), or as the bot (every other send). A streamed
   * draft keeps it (chat_messages.stream_draft.via) so its edits go the
   * same way. Left out: bot.
   */
  via?: 'bot' | 'webhook';
}

/**
 * A reply being streamed: the message the app sent with the first text,
 * which later text edits in place. conversationId and threadId are where it
 * was sent (after openDirect, for a private answer); messageId is the
 * provider's id for it (SendResult.externalMessageId); via is SendResult.via.
 * Never a token: a Discord webhook's token stays in the sealed credentials.
 */
export interface StreamDraft {
  conversationId: string;
  threadId: string | null;
  messageId: string;
  via: 'bot' | 'webhook';
  /** The message it was sent under (OutboundMessage.replyTo), when it started a thread or replied to one. */
  replyTo?: string | null;
}

/**
 * Editing a reply in place while an agent writes it (lib/chat/stream.ts).
 * The first text goes out with send (exactly where the reply goes); edit
 * then replaces the draft's text, formatted exactly as send formats the same
 * message (Slack's quiet broadcasts, Discord's bold name line as the bot),
 * so pass the same OutboundMessage as the send, with the new text.
 *
 * Calls never wait out a rate limit and give up after
 * STREAM_EDIT_TIMEOUT_MS. A refusal is a ChatProviderError: code
 * 'rate_limited' (with retryAfterMs when the provider said how long) or the
 * provider's own code; the caller stops streaming and falls back to one
 * final message. An edit to the same text the message already has
 * (Telegram's "message is not modified") is success, and so is removing a
 * draft that is already gone.
 */
export interface StreamEdit {
  /**
   * The most text one edited message holds, with room for what send adds
   * (Discord's name line): longer text goes as this much in the draft and
   * the rest as new messages.
   */
  maxChars: number;
  /** The least time between two edits of one message, in ms (Telegram waits longer in a group). */
  gapMs(direct: boolean): number;
  /** Replaces the draft's text with message.text. */
  edit(credentials: ChatCredentials, draft: StreamDraft, message: OutboundMessage): Promise<void>;
  /** Deletes the draft (best effort for the caller: a failure is a ChatProviderError it may swallow). */
  remove(credentials: ChatCredentials, draft: StreamDraft): Promise<void>;
}

/** A stream edit or removal gives up after this long: nothing waits on a slow provider. */
export const STREAM_EDIT_TIMEOUT_MS = 3_000;

export interface ConnectResult {
  credentials: ChatCredentials;
  /** The provider workspace or bot id: one connection per workspace and kind. */
  workspaceId: string | null;
  /** The bot's own id (Slack's bot user, Telegram's bot): one connection per bot. */
  botId: string | null;
  botHandle: string | null;
  displayName: string;
  /** A secret the Owner copies now and never sees again (Discord's relay secret). */
  relaySecret?: string;
}

export interface ChatAdapter {
  provider: 'slack' | 'telegram' | 'discord';
  /** The linked-identity provider senders are known by (member_identities.provider). */
  identityProvider: string;
  /**
   * Whether senders belong to a provider workspace (a Slack team). Then an
   * event from another workspace is ignored and a sender is known only by an
   * identity in this connection's workspace; without (Telegram), by one with
   * no workspace.
   */
  hasWorkspaces: boolean;
  /** Whether the request really came from the provider, for this connection. */
  verify(input: { headers: Headers; body: string; credentials: ChatCredentials; now?: number }): boolean;
  parse(body: string, headers: Headers): ParsedInbound;
  send(credentials: ChatCredentials, message: OutboundMessage): Promise<SendResult>;
  /** The one-to-one conversation with a person (a private reply): Slack opens the DM (im:write), Telegram's is the user id. */
  openDirect(credentials: ChatCredentials, userId: string): Promise<string>;
  /**
   * A channel an Owner typed, as an id or a name: its id and, when the
   * provider tells, its name. A name the provider cannot find is a
   * ChatProviderError that says to paste the id.
   */
  resolveChannel(credentials: ChatCredentials, input: string): Promise<{ id: string; name: string | null }>;
  /**
   * Checks the pasted credentials with the provider and does its one-time setup (Telegram's webhook).
   * With expectedBotId (a token being replaced), a token for another bot does no setup at all and
   * comes back with that bot's id, so the caller refuses it before anything changes at the provider.
   */
  connect(input: { credentials: ChatCredentials; inboundUrl: string; displayName?: string; kind?: ChatConnectionKind; expectedBotId?: string | null }): Promise<ConnectResult>;
  /**
   * Whether the provider still sends this bot's messages here (lib/chat/health.ts
   * asks every 15 minutes): what is wrong, or null when nothing is. A provider
   * that cannot be reached, is rate limiting or answers anything else says
   * nothing about the bot: that is a ChatProviderError, never a problem.
   * inboundPath is where this connection receives (chatInboundPath); heardAt
   * is its last verified request, in ms.
   */
  checkReceiving(credentials: ChatCredentials, input: { inboundPath: string; heardAt: number | null; now: number }): Promise<ChatProblem | null>;
  /** Undoes connect's setup when the connection is removed. Never throws. */
  disconnect(credentials: ChatCredentials): Promise<void>;
  /** A link that opens a chat with the bot, when there is one. */
  openUrl(input: { botHandle: string | null; workspaceId: string | null; botId?: string | null }): string | null;
  /**
   * Fetches a stored inbound file through the provider with the bot's
   * credentials, never past maxBytes (ChatProviderError too_large). The
   * answer is the bytes only: no provider address or token goes with it.
   */
  fetchAttachment(credentials: ChatCredentials, attachment: InboundAttachment, maxBytes: number): Promise<FetchedAttachment>;
  /** Whether send draws answer buttons and presses come back (Telegram, Slack). */
  supportsButtons?: boolean;
  /** The longest text a message with buttons may carry in one piece (Telegram 4096, Slack's section 3000), with room to spare. */
  buttonTextMax?: number;
  /**
   * Whether presses can come back on this connection now. Slack: only once
   * the Owner turned answer buttons on after pasting the Interactivity
   * Request URL (credentials.buttons). Left out: ready (Telegram turns
   * presses on itself, enableButtons).
   */
  buttonsReady?(credentials: ChatCredentials): boolean;
  /**
   * Turns button presses on for a connection made before they existed
   * (Telegram: the webhook asks for callback_query too). Answers new
   * credentials to store, or null when nothing changed.
   */
  enableButtons?(credentials: ChatCredentials): Promise<ChatCredentials | null>;
  /** Reads a press from the provider's interactivity request (Slack sends those to their own address). */
  parseAction?(body: string): ParsedInbound;
  /** Tells the provider the press was seen, with a short line the person sees (Telegram's callback answer). */
  acknowledge?(credentials: ChatCredentials, callbackId: string, text: string): Promise<void>;
  /** Replaces a sent message's text and takes its buttons away. */
  editMessage?(credentials: ChatCredentials, input: { conversationId: string; messageId: string; text: string }): Promise<void>;
  /**
   * "Agent is working", the provider's way, while an agent works on a
   * request (lib/chat/working.ts). Every call is best effort: a refusal is a
   * ChatProviderError the caller swallows.
   * typing: a typing indicator in the conversation that the provider shows
   * for typing.lastsSeconds; the agent's worker repeats it every
   * typing.repeatSeconds while it works (Telegram's chat action, Discord's
   * typing). markWorking and clearWorking: a mark on the person's message
   * that stays until cleared, for a provider whose bots cannot type (Slack:
   * an :eyes: reaction). clearWorking answers whether a mark was there, and
   * on a reply swaps it for a done mark.
   */
  typing?: {
    lastsSeconds: number;
    repeatSeconds: number;
    send(credentials: ChatCredentials, target: { conversationId: string; threadId: string | null }): Promise<void>;
  };
  markWorking?(credentials: ChatCredentials, target: { conversationId: string; messageId: string }): Promise<void>;
  clearWorking?(credentials: ChatCredentials, target: { conversationId: string; messageId: string }, outcome: 'replied' | 'handled' | 'released'): Promise<boolean>;
  /** Streaming a reply by editing one message as the agent writes it. Left out: the reply goes once, whole. */
  streamEdit?: StreamEdit;
}

/**
 * A provider refused or failed: code is the provider's own error word, never
 * a token. A rate limit is code 'rate_limited', with retryAfterMs when the
 * provider said how long to wait (stream edits; other calls may leave it out).
 */
export class ChatProviderError extends Error {
  constructor(public provider: string, public code: string, message: string, public retryAfterMs: number | null = null) {
    super(message);
  }
}

/** The one door to the network for every adapter: tests replace fetch. */
export const chatHttp: { fetch: typeof fetch } = {
  fetch: (input, init) => fetch(input, init),
};

const TIMEOUT_MS = 10_000;

/** POSTs JSON and reads JSON back; a network failure is a ChatProviderError, never the raw error. */
export async function postJson(provider: string, url: string, body: unknown, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  return post(provider, url, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8', ...headers });
}

/** POSTs a form (Slack's read methods take no JSON body) and reads JSON back. */
export async function postForm(provider: string, url: string, params: Record<string, string>, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
  return post(provider, url, new URLSearchParams(params).toString(), { 'Content-Type': 'application/x-www-form-urlencoded', ...headers });
}

async function post(provider: string, url: string, body: string, headers: Record<string, string>): Promise<Record<string, unknown>> {
  return (await postFull(provider, url, body, headers, TIMEOUT_MS)).json;
}

/**
 * POSTs JSON for a stream edit: it gives up after STREAM_EDIT_TIMEOUT_MS and
 * keeps the HTTP status and Retry-After, so a rate limit (Slack answers
 * HTTP 429) is told apart. Never retries.
 */
export async function postJsonQuick(provider: string, url: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; json: Record<string, unknown>; retryAfterMs: number | null }> {
  return postFull(provider, url, JSON.stringify(body), { 'Content-Type': 'application/json; charset=utf-8', ...headers }, STREAM_EDIT_TIMEOUT_MS);
}

/** Seconds as a provider gives them (a number or a header), in whole ms; null when it gave none. */
export function secondsToMs(value: unknown): number | null {
  const seconds = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : Number.NaN;
  return Number.isFinite(seconds) && seconds >= 0 ? Math.ceil(seconds * 1000) : null;
}

async function postFull(provider: string, url: string, body: string, headers: Record<string, string>, timeoutMs: number) {
  let response: Response;
  try {
    response = await chatHttp.fetch(url, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new ChatProviderError(provider, 'network', `Could not reach ${provider}`);
  }
  const json = await response.json().catch(() => null) as Record<string, unknown> | null;
  if (!json) {
    if (response.status === 429) throw new ChatProviderError(provider, 'rate_limited', `${provider} is rate limiting this bot`, secondsToMs(response.headers.get('retry-after')));
    throw new ChatProviderError(provider, `http_${response.status}`, `${provider} answered ${response.status}`);
  }
  return { status: response.status, json, retryAfterMs: secondsToMs(response.headers.get('retry-after')) };
}

/** Equal strings, in constant time. */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// -- Inbound files ------------------------------------------------------------

/** What a file is from its MIME type, when the provider does not say (a voice note is told by the provider). */
export function attachmentKindFor(mimeType: string | null | undefined): ChatAttachmentKind {
  const mime = (mimeType ?? '').toLowerCase();
  if (mime.startsWith('image/')) return 'photo';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  return 'document';
}

/** A provider's MIME type, or null when it is not one (it becomes the answer's Content-Type). */
export function cleanMimeType(value: unknown): string | null {
  return typeof value === 'string' && /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/i.test(value) ? value.toLowerCase() : null;
}

/** A file name as the sender gave it, one line, at most 255 characters. */
export function cleanFileName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  // eslint-disable-next-line no-control-regex -- control characters never reach a header or a reader
  const name = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255);
  return name || null;
}

/** A non-negative whole number, or null. */
export function countOrNull(value: unknown): number | null {
  const number = typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(number) && number >= 0 ? Math.round(number) : null;
}

/**
 * GETs a file and streams it back, never past maxBytes: a Content-Length
 * over the cap is refused before any byte is read, and a body that grows
 * past it stops with too_large. Redirects are not followed blindly: each
 * hop must pass allowRedirect, and the headers (a bot token) go only where
 * headersFor gives them. A failure never names the address, which may hold
 * a token (Telegram's file links do).
 */
export async function downloadCapped(
  provider: string,
  url: string,
  options: { maxBytes: number; headersFor?: (url: URL) => Record<string, string>; allowRedirect?: (url: URL) => boolean },
): Promise<{ status: number; body: ReadableStream<Uint8Array> | null; size: number | null; mimeType: string | null }> {
  let target = new URL(url);
  for (let hop = 0; hop < 3; hop++) {
    let response: Response;
    try {
      response = await chatHttp.fetch(target.toString(), {
        method: 'GET',
        headers: options.headersFor?.(target) ?? {},
        redirect: 'manual',
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new ChatProviderError(provider, 'network', `Could not reach ${provider} for the file`);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      let next: URL | null = null;
      try { next = location ? new URL(location, target) : null; } catch { next = null; }
      if (!next || next.protocol !== 'https:' || !options.allowRedirect?.(next)) {
        throw new ChatProviderError(provider, 'redirected', `${provider} sent the file somewhere the app does not fetch from`);
      }
      target = next;
      continue;
    }
    if (response.status < 200 || response.status >= 300) {
      await response.body?.cancel().catch(() => undefined);
      return { status: response.status, body: null, size: null, mimeType: null };
    }
    const length = response.headers.get('content-length');
    const size = length !== null && /^\d+$/.test(length) ? Number(length) : null;
    if (size !== null && size > options.maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      throw tooLarge(provider, options.maxBytes);
    }
    const mimeType = cleanMimeType((response.headers.get('content-type') ?? '').split(';')[0].trim());
    if (!response.body) return { status: response.status, body: new ReadableStream({ start: (controller) => controller.close() }), size: 0, mimeType };
    return { status: response.status, body: capStream(response.body, options.maxBytes, provider), size, mimeType };
  }
  throw new ChatProviderError(provider, 'redirected', `${provider} redirected the file too many times`);
}

export const tooLarge = (provider: string, maxBytes: number) =>
  new ChatProviderError(provider, 'too_large', `The file is larger than ${Math.round(maxBytes / (1024 * 1024))} MB, the most the app fetches`);

/** Passes bytes through until maxBytes, then stops with too_large. */
function capStream(body: ReadableStream<Uint8Array>, maxBytes: number, provider: string): ReadableStream<Uint8Array> {
  let seen = 0;
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        controller.error(tooLarge(provider, maxBytes));
        return;
      }
      controller.enqueue(chunk);
    },
  }));
}
