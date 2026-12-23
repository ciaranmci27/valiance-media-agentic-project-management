'use client';

import { useMemo } from 'react';
import { setReadData, peekRead } from '@/lib/query-cache';
import { cancel, dismissFailure, enqueue, outboxEntries, registerOutboxKind, retry, useOutboxKind, type OutboxEntry } from '@/lib/action-outbox';
import { appChatThreadRead, appChatUnreadRead, appChatsRead, APP_CHAT_TABLES } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { returnToQueue } from './chat-queue-store';
import { chatTimings } from './chat-timings';
import { excerptInMessageWords } from './plain-text';
import type { AppChatContext, AppChatMessageView, AppChatRef, AppChatRefItem, AppChatSendInput, AppChatThread, AppChatTopicStart, AppChatTopics } from './app-chat';
import type { QuoteDraft } from './compose';
import type { AppChatFileInput, AppChatFileView } from './app-files-shared';

/**
 * In-app chat in the browser: opening the Ask panel from anywhere, and the
 * outbox (a message shows at once, Sending, then Sent once the server has
 * it, or Not sent with Retry). The outbox is shared by the panel and the
 * full page, so a message sent in one shows in the other. Reads come from
 * lib/reads (the one cache), refreshed by live sync.
 */

// ── Opening the panel ────────────────────────────────────────────────────

export const OPEN_ASK_EVENT = 'pm:open-ask';

export interface OpenAskDetail {
  /** Open this agent's conversation; left out, the last one (or the assistant). */
  agentId?: string | null;
  /** What it is about: a task or a project. Left out, the page's own (the task or project on screen). */
  context?: { kind: 'task' | 'project'; id: string; name: string } | null;
  /** Open on the agent chooser (with agentId, or the current agent, picked out), as a task's Ask AI does. */
  choose?: boolean;
  /** Words already in the message box (a guide's example prompt), for the person to change or send. */
  text?: string;
}

/** Opens the Ask panel over the current page. */
export function openAsk(detail: OpenAskDetail = {}) {
  window.dispatchEvent(new CustomEvent<OpenAskDetail>(OPEN_ASK_EVENT, { detail }));
}

// ── The outbox ───────────────────────────────────────────────────────────

/**
 * Messages go through the app's one action outbox (lib/action-outbox.ts):
 * saved in this browser before they are sent, so a message typed and sent
 * just before the tab closes still arrives (on the next load), sent again
 * with the same client_id when the connection drops (the server keeps one).
 */

export interface OutboxItem {
  clientId: string;
  agentId: string;
  text: string;
  context: AppChatContext | null;
  /** What it points at (@-mentions and the page chip), shown on it at once. */
  refs: AppChatRef[];
  /** Deprecated (older saved entries and the files retry): the message it quotes whole. New sends carry quotes. */
  quoteOf: string | null;
  /** What it quotes, in order, each with the reply tied to it (shown on it at once; sent as the server's quotes). */
  quotes?: QuoteDraft[];
  at: string;
  state: 'sending' | 'failed';
  error?: string;
  /** For a failed one: the server's HTTP status (0 when it never got there), for sendFailure. */
  status?: number;
  /** Files uploaded for it, and how they look until it is saved (local previews). */
  files?: AppChatFileInput[];
  previews?: AppChatFileView[];
  /** Try again on a message with files: that message, whose stored files go again. */
  retryOf?: string;
  /** An explicit Send now is being applied to this request. */
  interruptOf?: string;
  /** Keep an interrupted follow-up in its original position until accepted. */
  queueIndex?: number;
  memberId?: string;
}

const CHAT_KIND = 'app-chat';
const CHAT_URL = '/api/workspace/app-chat/messages';
export type ChatMeta = Omit<OutboxItem, 'state' | 'error' | 'status'>;

const metaOf = (entry: OutboxEntry) => entry.meta as unknown as ChatMeta;

/** This agent's messages not yet saved, oldest first. */
export function useOutbox(agentId: string | null): OutboxItem[] {
  const entries = useOutboxKind(CHAT_KIND);
  return useMemo(() => (agentId ? entries
    .filter((entry) => metaOf(entry)?.agentId === agentId)
    .map((entry): OutboxItem => ({ ...metaOf(entry), state: entry.state === 'failed' ? 'failed' : 'sending', ...(entry.error ? { error: entry.error } : {}), ...(entry.state === 'failed' ? { status: entry.status ?? 0 } : {}) }))
    : []), [entries, agentId]);
}

/** Included synchronously, even before React has painted the first Enter. */
export function pendingChat(agentId: string) {
  return outboxEntries().filter(entry => entry.kind === CHAT_KIND && metaOf(entry)?.agentId === agentId)
    .map(entry => ({ clientId: metaOf(entry).clientId, state: entry.state === 'failed' ? 'failed' as const : 'sending' as const }));
}

const newClientId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(36).slice(2)}`);

/** Puts a saved message into the cached thread, so it shows Sent without waiting for the refresh. */
function placeSaved(agentId: string, message: AppChatMessageView) {
  const read = appChatThreadRead(agentId);
  if (!peekRead(read)) return;
  setReadData<AppChatThread>(read, (thread) => (thread && !thread.messages.some((m) => m.id === message.id)
    ? { ...thread, messages: [...thread.messages, message] }
    : thread!));
}

registerOutboxKind(CHAT_KIND, {
  handled(entry, message) {
    const item = metaOf(entry);
    if (item?.memberId) returnToQueue(item.memberId, { ...item, interruptOf: undefined }, message || 'Conversation changed');
  },
  done: (entry, data) => {
    const item = metaOf(entry);
    const sent = data as { message?: AppChatMessageView } | null;
    if (!item || !sent?.message) return;
    chatTimings.ack(item.clientId, sent.message.id, performance.now());
    // Its photos keep their local previews until the thread brings their links.
    placeSaved(item.agentId, { ...sent.message, attachments: sent.message.attachments.map((file) => (file.url ? file : { ...file, url: item.previews?.[file.index]?.url ?? null })) });
  },
});

function bodyOf(item: ChatMeta): AppChatSendInput {
  return {
    agent_id: item.agentId, text: item.text, client_id: item.clientId,
    // With refs, the server takes the first task or project as the context too; old callers send context alone.
    ...(item.refs.length
      ? { refs: item.refs.map((ref) => ({ kind: ref.kind, id: ref.id })) }
      : item.context ? { context: item.context.kind === 'task' ? { task_id: item.context.id } : { project_id: item.context.id } } : {}),
    // The server takes quotes or quote_of, never both.
    ...(item.quotes?.length
      ? { quotes: item.quotes.map((quote) => ({ message_id: quote.message_id, excerpt: quote.excerpt, note: quote.note.trim() })) }
      : item.quoteOf ? { quote_of: item.quoteOf } : {}),
    ...(item.files?.length ? { files: item.files } : item.retryOf ? { retry_of: item.retryOf } : {}),
  };
}

/** Freeze the text, selected sources and uploads together, even when waiting. */
export function makeChatMessage(agentId: string, text: string, context: AppChatContext | null, extra: { refs?: AppChatRef[]; quoteOf?: string | null; quotes?: QuoteDraft[]; files?: AppChatFileInput[]; previews?: AppChatFileView[]; retryOf?: string } = {}): ChatMeta {
  const refs = extra.refs ?? [];
  // The context shown on it at once: the first task or project it points at, else the one given.
  const first = refs.find((ref) => ref.kind === 'task' || ref.kind === 'project');
  const shown: AppChatContext | null = first ? { kind: first.kind as 'task' | 'project', id: first.id, name: first.name, path: first.path } : context;
  return { clientId: newClientId(), agentId, text, context: shown, refs, quoteOf: extra.quotes?.length ? null : extra.quoteOf ?? null, at: new Date().toISOString(),
    ...(extra.quotes?.length ? { quotes: extra.quotes.map((quote) => ({ ...quote, note: quote.note.trim() })) } : {}),
    ...(extra.files?.length ? { files: extra.files, previews: extra.previews ?? [] } : {}),
    ...(extra.retryOf ? { retryOf: extra.retryOf, previews: extra.previews ?? [] } : {}) };
}

export function postChatMessage(member: string, draft: ChatMeta, guard: Pick<AppChatSendInput, 'interrupt_of' | 'after_reply_to'> = {}) {
  const item = { ...draft, memberId: member, interruptOf: guard.interrupt_of, at: new Date().toISOString() };
  // Shown inline as Not sent when refused, so no toast while this screen waits on it.
  if (!document.hidden) chatTimings.send(item.clientId, performance.now());
  enqueue({ kind: CHAT_KIND, action: 'send', targets: [item.clientId], url: CHAT_URL, body: { ...bodyOf(item), ...guard }, tables: [...APP_CHAT_TABLES], label: 'Message', silent: true, meta: item as unknown as Record<string, unknown> });
}

const entryOf = (clientId: string) => outboxEntries().find((entry) => entry.kind === CHAT_KIND && metaOf(entry)?.clientId === clientId);

/** Tries a message that was not sent again, with the same client id, so it is never sent twice. */
export function retryAppChat(clientId: string): void {
  const entry = entryOf(clientId);
  if (entry) {
    if (!document.hidden) chatTimings.send(clientId, performance.now());
    void retry(entry.key);
  }
}

/** A message the server refused, taken back out of the thread to edit: its words, quotes and chips. Null when it is gone. */
export function takeBackAppChat(clientId: string): Pick<OutboxItem, 'text' | 'refs' | 'quotes' | 'files' | 'previews' | 'retryOf'> | null {
  const entry = entryOf(clientId);
  const item = entry ? metaOf(entry) : null;
  if (!entry || !item) return null;
  discardAppChat(clientId);
  return { text: item.text, refs: item.refs, quotes: item.quotes ?? [], files: item.files, previews: item.previews, retryOf: item.retryOf };
}

/** Drops a message that was not sent. */
export function discardAppChat(clientId: string): void {
  const entry = entryOf(clientId);
  if (!entry) return;
  if (entry.state === 'failed') dismissFailure(entry.key);
  else cancel(entry.key);
}

// ── Read state ───────────────────────────────────────────────────────────

/** Marks the conversation read (or only on screen), and clears its unread count everywhere at once. */
export async function markAppChatRead(agentId: string, seenOnly = false): Promise<void> {
  if (!seenOnly) {
    setReadData(appChatsRead(false), (chats) => (chats ?? []).map((chat) => (chat.agent.id === agentId ? { ...chat, unread: 0 } : chat)));
    const unread = peekRead(appChatUnreadRead(false));
    if (unread && unread.agents.includes(agentId)) {
      const left = unread.agents.filter((id) => id !== agentId);
      setReadData(appChatUnreadRead(false), () => ({ ...unread, agents: left, unread: left.length ? unread.unread : 0 }));
    }
  }
  try {
    await workspaceApi(`/api/workspace/app-chat/conversations/${agentId}/read`, { method: 'POST', body: seenOnly ? { seen_only: true } : {} });
  } catch {
    // Read state is a convenience: the next refresh puts it right.
  }
}

// ── Topics ───────────────────────────────────────────────────────────────

/** Starts a new topic with the agent: its divider shows at once (live sync brings the rest). Throws when the server refuses. */
export async function startAppChatTopic(agentId: string): Promise<AppChatTopicStart> {
  const result = await workspaceApi<AppChatTopicStart>(`/api/workspace/app-chat/conversations/${agentId}/topics`, { method: 'POST', body: {} });
  if (result.message) placeSaved(agentId, result.message);
  return result;
}

/** The conversation's topics, newest first (Jump to topic). */
export function listAppChatTopics(agentId: string): Promise<AppChatTopics> {
  return workspaceApi<AppChatTopics>(`/api/workspace/app-chat/conversations/${agentId}/topics`);
}

// ── Things to point at ───────────────────────────────────────────────────

/** Searches what the person may point a message at (q empty: recent ones); with agentId, each says whether that agent may open it. */
export async function searchChatRefs(q: string, agentId: string | null): Promise<AppChatRefItem[]> {
  const params = new URLSearchParams({ q });
  if (agentId) params.set('agent_id', agentId);
  const data = await workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?${params}`);
  return data.results;
}

/** These records as the person may open them now, each with whether the agent may (a chip from the page, a restored draft); the rest are left out. */
export async function checkChatRefs(ids: readonly string[], agentId: string | null): Promise<AppChatRefItem[]> {
  if (!ids.length) return [];
  const params = new URLSearchParams({ ids: ids.slice(0, 20).join(',') });
  if (agentId) params.set('agent_id', agentId);
  const data = await workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?${params}`);
  return data.results;
}

// ── Quotes in a draft ────────────────────────────────────────────────────

/** What a quote is checked against: a message's text and the replies under its quotes. */
type OwnWords = { text: string; quotes?: unknown };

/** Who wrote a message on screen in this conversation (the thread in the cache), or null when it is not loaded. */
export function chatMessageFrom(agentId: string, messageId: string): 'me' | 'agent' | null {
  const from = peekRead(appChatThreadRead(agentId))?.messages.find((message) => message.id === messageId)?.from;
  return from === 'me' || from === 'agent' ? from : null;
}

/**
 * The quotes of a restored draft whose words are no longer in this
 * conversation (the message is gone, emptied by retention, or not yours):
 * checked against the thread on screen first, then one read around each
 * message that is not loaded. A read that fails keeps the quote (sending
 * says if it is gone).
 */
export async function goneChatQuotes<T extends Pick<QuoteDraft, 'message_id' | 'excerpt'>>(agentId: string, quotes: readonly T[]): Promise<T[]> {
  const loaded = new Map<string, OwnWords>((peekRead(appChatThreadRead(agentId))?.messages ?? []).map((message) => [message.id.toLowerCase(), message]));
  const ids = [...new Set(quotes.map((quote) => quote.message_id.toLowerCase()))].filter((id) => !loaded.has(id));
  const fetched = new Map<string, OwnWords | null>();
  await Promise.all(ids.map(async (id) => {
    try {
      const page = await workspaceApi<AppChatThread>(`/api/workspace/app-chat/conversations/${agentId}?around=${encodeURIComponent(id)}`);
      fetched.set(id, page.messages.find((message) => message.id.toLowerCase() === id) ?? null);
    } catch (error) {
      if ((error as { status?: number })?.status === 404) fetched.set(id, null);
    }
  }));
  return quotes.filter((quote) => {
    const id = quote.message_id.toLowerCase();
    const message = loaded.has(id) ? loaded.get(id) : fetched.get(id);
    if (message === undefined) return false;
    // Your own messages show as typed, so their raw text counts too; a reply under one of its quotes is its words as well.
    return message === null || !excerptInMessageWords(quote.excerpt, message, (quote as { from?: string }).from === 'me');
  });
}
