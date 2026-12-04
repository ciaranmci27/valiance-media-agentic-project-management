'use client';

import { useSyncExternalStore } from 'react';
import { invalidateTables, setReadData, peekRead } from '@/lib/query-cache';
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

let outbox: OutboxItem[] = [];
const listeners = new Set<() => void>();
const emit = () => { outbox = [...outbox]; listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** This agent's messages not yet saved, oldest first. */
export function useOutbox(agentId: string | null): OutboxItem[] {
  const all = useSyncExternalStore(subscribe, () => outbox, () => outbox);
  return agentId ? all.filter((item) => item.agentId === agentId) : [];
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

async function deliver(item: OutboxItem): Promise<void> {
  const body: AppChatSendInput = {
    agent_id: item.agentId, text: item.text, client_id: item.clientId,
    // With refs, the server takes the first task or project as the context too; old callers send context alone.
    ...(item.refs.length
      ? { refs: item.refs.map((ref) => ({ kind: ref.kind, id: ref.id })) }
      : item.context ? { context: item.context.kind === 'task' ? { task_id: item.context.id } : { project_id: item.context.id } } : {}),
    ...(item.quoteOf ? { quote_of: item.quoteOf } : {}),
    ...(item.files?.length ? { files: item.files } : item.retryOf ? { retry_of: item.retryOf } : {}),
  };
  try {
    const sent = await workspaceApi<{ message: AppChatMessageView }>('/api/workspace/app-chat/messages', { method: 'POST', body });
    // Its photos keep their local previews until the thread brings their links.
    placeSaved(item.agentId, { ...sent.message, attachments: sent.message.attachments.map((file) => (file.url ? file : { ...file, url: item.previews?.[file.index]?.url ?? null })) });
    outbox = outbox.filter((entry) => entry.clientId !== item.clientId);
    emit();
    invalidateTables([...APP_CHAT_TABLES]);
  } catch (error) {
    outbox = outbox.map((entry) => (entry.clientId === item.clientId
      ? { ...entry, state: 'failed', error: error instanceof Error ? error.message : 'Not sent' }
      : entry));
    emit();
  }
}

/** Sends a message: it shows at once (Sending), then as saved, or Not sent with Retry. */
export function sendAppChat(agentId: string, text: string, context: AppChatContext | null, extra: { refs?: AppChatRef[]; quoteOf?: string | null; files?: AppChatFileInput[]; previews?: AppChatFileView[]; retryOf?: string } = {}): void {
  const refs = extra.refs ?? [];
  // The context shown on it at once: the first task or project it points at, else the one given.
  const first = refs.find((ref) => ref.kind === 'task' || ref.kind === 'project');
  const shown: AppChatContext | null = first ? { kind: first.kind as 'task' | 'project', id: first.id, name: first.name, path: first.path } : context;
  const item: OutboxItem = { clientId: newClientId(), agentId, text, context: shown, refs, quoteOf: extra.quoteOf ?? null, at: new Date().toISOString(), state: 'sending',
    ...(extra.files?.length ? { files: extra.files, previews: extra.previews ?? [] } : {}),
    ...(extra.retryOf ? { retryOf: extra.retryOf, previews: extra.previews ?? [] } : {}) };
  outbox = [...outbox, item];
  emit();
  void deliver(item);
}

/** Tries a message that was not sent again, with the same id, so it is never sent twice. */
export function retryAppChat(clientId: string): void {
  const item = outbox.find((entry) => entry.clientId === clientId);
  if (!item) return;
  const again: OutboxItem = { ...item, state: 'sending', error: undefined };
  outbox = outbox.map((entry) => (entry.clientId === clientId ? again : entry));
  emit();
  void deliver(again);
}

/** Drops a message that was not sent. */
export function discardAppChat(clientId: string): void {
  outbox = outbox.filter((entry) => entry.clientId !== clientId);
  emit();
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
