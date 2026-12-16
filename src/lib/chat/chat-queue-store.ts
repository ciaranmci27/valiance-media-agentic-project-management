'use client';

import { useSyncExternalStore } from 'react';
import type { ChatMeta } from './app-chat-client';

export type Queue = {
  /** The preceding request's client id, or server id for an older client. */
  after: string;
  items: ChatMeta[];
  paused: string | null;
  editing?: string | null;
};
type Queues = Record<string, Queue>;
const empty: Queues = {};
const prefix = 'pm:chat-queue:';
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(fn => fn());
const stores = new Map<string, { raw: string | null; data: Queues; memoryOnly?: boolean }>();

function load(member: string, refresh = false): Queues {
  const cached = stores.get(member);
  if (cached && (!refresh || cached.memoryOnly)) return cached.data;
  let raw: string | null = null;
  const data: Queues = {};
  try {
    raw = localStorage.getItem(prefix + member);
    if (cached && raw === cached.raw) return cached.data;
    const stored: Queues = JSON.parse(raw ?? '{}');
    for (const [agent, queue] of Object.entries(stored)) {
      if (!queue?.items?.length || !Array.isArray(queue.items) || typeof queue.after !== 'string') continue;
      if (!queue.items.every(item => item?.agentId === agent && typeof item.clientId === 'string' && typeof item.text === 'string' && Array.isArray(item.refs))) continue;
      // Never send a long-forgotten draft, or one left open for editing, by surprise.
      if (queue.editing || Date.now() - Date.parse(queue.items[0].at) > 24 * 60 * 60 * 1000) {
        queue.paused ||= 'Review before sending';
        queue.editing = null;
      }
      data[agent] = queue;
    }
  } catch { return cached?.data ?? empty; }
  stores.set(member, { raw, data });
  return data;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const sync = (event: StorageEvent) => {
    if (!event.key?.startsWith(prefix)) return;
    const member = event.key.slice(prefix.length);
    if (stores.has(member)) { load(member, true); fn(); }
  };
  window.addEventListener('storage', sync);
  return () => { listeners.delete(fn); window.removeEventListener('storage', sync); };
}

export function useQueues(member: string | null) {
  return useSyncExternalStore(subscribe, () => member ? load(member) : empty, () => empty);
}

export function readQueue(member: string, agent: string): Queue | undefined {
  return load(member, true)[agent];
}

/** Synchronous check and swap keeps duplicate effects and stale handlers
 * from dispatching the next row. The server also deduplicates by client id. */
export function replaceQueue(member: string, agent: string, expected: Queue | undefined, next: Queue): boolean {
  const all = load(member, true);
  if (all[agent] !== expected) return false;
  const data = { ...all };
  if (next.items.length) data[agent] = next;
  else delete data[agent];
  const raw = Object.keys(data).length ? JSON.stringify(data) : null;
  try {
    if (raw) localStorage.setItem(prefix + member, raw);
    else localStorage.removeItem(prefix + member);
    stores.set(member, { raw, data });
  } catch {
    // Storage disabled or full: the queue still works for this tab.
    stores.set(member, { raw, data, memoryOnly: true });
  }
  emit();
  return true;
}

/** A guarded send lost a race. Preserve the follow-up and require an
 * explicit choice before treating it as a new standalone request. */
export function returnToQueue(member: string, item: ChatMeta, reason: string) {
  const queue = readQueue(member, item.agentId);
  if (queue?.items.some(row => row.clientId === item.clientId)) return;
  const items = [...(queue?.items ?? [])];
  const { queueIndex = 0, ...draft } = item;
  items.splice(queueIndex, 0, draft);
  replaceQueue(member, item.agentId, queue, {
    after: queue?.after ?? item.clientId, items, paused: reason,
  });
}
