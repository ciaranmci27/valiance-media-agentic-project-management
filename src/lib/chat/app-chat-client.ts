'use client';

import { useSyncExternalStore } from 'react';
import { invalidateTables, setReadData, peekRead } from '@/lib/query-cache';
import { appChatThreadRead, appChatUnreadRead, appChatsRead, APP_CHAT_TABLES } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import type { AppChatContext, AppChatMessageView, AppChatSendInput, AppChatThread } from './app-chat';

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
  at: string;
  state: 'sending' | 'failed';
  error?: string;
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
    ...(item.context ? { context: item.context.kind === 'task' ? { task_id: item.context.id } : { project_id: item.context.id } } : {}),
  };
  try {
    const sent = await workspaceApi<{ message: AppChatMessageView }>('/api/workspace/app-chat/messages', { method: 'POST', body });
    placeSaved(item.agentId, sent.message);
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
export function sendAppChat(agentId: string, text: string, context: AppChatContext | null): void {
  const item: OutboxItem = { clientId: newClientId(), agentId, text, context, at: new Date().toISOString(), state: 'sending' };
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
