'use client';

import { useMemo, useSyncExternalStore } from 'react';
import { setReadData, peekRead } from '@/lib/query-cache';
import { cancel, dismissFailure, enqueue, outboxEntries, registerOutboxKind, retry, useOutboxKind, type OutboxEntry } from '@/lib/action-outbox';
import { appChatThreadRead, appChatUnreadRead, appChatsRead, APP_CHAT_TABLES } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import type { AppChatContext, AppChatMessageView, AppChatRef, AppChatRefItem, AppChatSendInput, AppChatThread } from './app-chat';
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
  /** The message it quotes. */
  quoteOf: string | null;
  at: string;
  state: 'sending' | 'failed';
  error?: string;
  /** Files uploaded for it, and how they look until it is saved (local previews). */
  files?: AppChatFileInput[];
  previews?: AppChatFileView[];
  /** Try again on a message with files: that message, whose stored files go again. */
  retryOf?: string;
}

const CHAT_KIND = 'app-chat';
const CHAT_URL = '/api/workspace/app-chat/messages';
type ChatMeta = Omit<OutboxItem, 'state' | 'error'>;

const metaOf = (entry: OutboxEntry) => entry.meta as unknown as ChatMeta;

/** This agent's messages not yet saved, oldest first. */
export function useOutbox(agentId: string | null): OutboxItem[] {
  const entries = useOutboxKind(CHAT_KIND);
  return useMemo(() => (agentId ? entries
    .filter((entry) => metaOf(entry)?.agentId === agentId)
    .map((entry): OutboxItem => ({ ...metaOf(entry), state: entry.state === 'failed' ? 'failed' : 'sending', ...(entry.error ? { error: entry.error } : {}) }))
    : []), [entries, agentId]);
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
  done: (entry, data) => {
    const item = metaOf(entry);
    const sent = data as { message?: AppChatMessageView } | null;
    if (!item || !sent?.message) return;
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
    ...(item.quoteOf ? { quote_of: item.quoteOf } : {}),
    ...(item.files?.length ? { files: item.files } : item.retryOf ? { retry_of: item.retryOf } : {}),
  };
}

/** Sends a message: it shows at once (Sending), then as saved, or Not sent with Retry. */
export function sendAppChat(agentId: string, text: string, context: AppChatContext | null, extra: { refs?: AppChatRef[]; quoteOf?: string | null; files?: AppChatFileInput[]; previews?: AppChatFileView[]; retryOf?: string } = {}): void {
  const refs = extra.refs ?? [];
  // The context shown on it at once: the first task or project it points at, else the one given.
  const first = refs.find((ref) => ref.kind === 'task' || ref.kind === 'project');
  const shown: AppChatContext | null = first ? { kind: first.kind as 'task' | 'project', id: first.id, name: first.name, path: first.path } : context;
  const item: ChatMeta = { clientId: newClientId(), agentId, text, context: shown, refs, quoteOf: extra.quoteOf ?? null, at: new Date().toISOString(),
    ...(extra.files?.length ? { files: extra.files, previews: extra.previews ?? [] } : {}),
    ...(extra.retryOf ? { retryOf: extra.retryOf, previews: extra.previews ?? [] } : {}) };
  // Shown inline as Not sent when refused, so no toast while this screen waits on it.
  enqueue({ kind: CHAT_KIND, action: 'send', targets: [item.clientId], url: CHAT_URL, body: bodyOf(item), tables: [...APP_CHAT_TABLES], label: 'Message', silent: true, meta: item as unknown as Record<string, unknown> });
}

const entryOf = (clientId: string) => outboxEntries().find((entry) => entry.kind === CHAT_KIND && metaOf(entry)?.clientId === clientId);

/** Tries a message that was not sent again, with the same client id, so it is never sent twice. */
export function retryAppChat(clientId: string): void {
  const entry = entryOf(clientId);
  if (entry) void retry(entry.key);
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

// ── Things to point at ───────────────────────────────────────────────────

/** Searches what the person may point a message at (q empty: recent ones); with agentId, each says whether that agent may open it. */
export async function searchChatRefs(q: string, agentId: string | null): Promise<AppChatRefItem[]> {
  const params = new URLSearchParams({ q });
  if (agentId) params.set('agent_id', agentId);
  const data = await workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?${params}`);
  return data.results;
}

/**
 * The records answers point at, for the cards under them: one read for every
 * id on screen not looked up yet (20 at a time), remembered for the session.
 * An id the person cannot open (or that is not a record) stays null: no card.
 */
const refItems = new Map<string, AppChatRefItem | null>();
const refPending = new Set<string>();
const refListeners = new Set<() => void>();
let refVersion = 0;
const refEmit = () => { refVersion++; refListeners.forEach((listener) => listener()); };

export function useChatRefItems(ids: readonly string[]): Map<string, AppChatRefItem | null> {
  useSyncExternalStore((listener) => { refListeners.add(listener); return () => { refListeners.delete(listener); }; }, () => refVersion, () => refVersion);
  const missing = ids.filter((id) => !refItems.has(id) && !refPending.has(id));
  if (missing.length && typeof window !== 'undefined') {
    missing.forEach((id) => refPending.add(id));
    queueMicrotask(() => {
      for (let i = 0; i < missing.length; i += 20) {
        const chunk = missing.slice(i, i + 20);
        workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?ids=${chunk.join(',')}`)
          .then((data) => {
            const byId = new Map(data.results.map((item) => [item.id.toLowerCase(), item]));
            for (const id of chunk) refItems.set(id, byId.get(id) ?? null);
          })
          .catch(() => { for (const id of chunk) refItems.set(id, null); })
          .finally(() => { chunk.forEach((id) => refPending.delete(id)); refEmit(); });
      }
    });
  }
  return refItems;
}

/** These records as the person may open them now, each with whether the agent may (a chip from the page, a restored draft); the rest are left out. */
export async function checkChatRefs(ids: readonly string[], agentId: string | null): Promise<AppChatRefItem[]> {
  if (!ids.length) return [];
  const params = new URLSearchParams({ ids: ids.slice(0, 20).join(',') });
  if (agentId) params.set('agent_id', agentId);
  const data = await workspaceApi<{ results: AppChatRefItem[] }>(`/api/workspace/app-chat/refs?${params}`);
  return data.results;
}
