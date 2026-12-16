'use client';

import { useEffect, useMemo, useRef } from 'react';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { createClient } from '@/lib/supabase/client';
import { LIVE_EMPTY, liveReduce, liveReduceAll, type LiveAction, type LivePayload, type LiveState } from './live-stream';

/**
 * The open conversation's live answers: one private Realtime topic per
 * person and agent (pm:chat:<member>:<agent>), joined on the app's one
 * Supabase browser client (its existing socket; no new connection), only
 * while the thread is on screen, and left when it closes.
 *
 * - Events land in a queue and apply once per animation frame (liveReduce),
 *   so 20 deltas a second redraw the live row at most once a frame, and
 *   only the live row (useSyncExternalStore in the thread).
 * - Two screens on one conversation (the Ask panel and AI > Chats) share
 *   one channel; a quick leave and join (React's dev double mount, a panel
 *   re-render) reuses it instead of tearing it down.
 * - Reconnected after a drop: the saved state is read again once
 *   (onRefresh), since a final may have landed meanwhile.
 * - Refused (no private policy on this install, or Realtime off): left at
 *   once and not tried again this session; the thread works as before.
 */

export const liveTopic = (memberId: string, agentId: string) => `pm:chat:${memberId}:${agentId}`;

export interface LiveStore {
  getSnapshot: () => LiveState;
  subscribe: (listener: () => void) => () => void;
  /** Applied at once (a local action: Stop accepted, Try again, the saved row seen). */
  dispatch: (action: LiveAction) => void;
}

type Listener = () => void;

interface TopicRecord {
  state: LiveState;
  queue: LiveAction[];
  frame: number | null;
  listeners: Set<Listener>;
  refreshers: Set<() => void>;
  channel: RealtimeChannel | null;
  users: number;
  leaveTimer: number | null;
  joinedOnce: boolean;
  dropped: boolean;
}

const topics = new Map<string, TopicRecord>();
/** Topics this install refused (no policy): never retried in this page's life. */
const refused = new Set<string>();
/** A leave waits this long, so a remount right after keeps the channel. */
const LEAVE_AFTER_MS = 1500;

function recordFor(topic: string): TopicRecord {
  let record = topics.get(topic);
  if (!record) {
    record = { state: LIVE_EMPTY, queue: [], frame: null, listeners: new Set(), refreshers: new Set(), channel: null, users: 0, leaveTimer: null, joinedOnce: false, dropped: false };
    topics.set(topic, record);
  }
  return record;
}

function notify(record: TopicRecord) {
  for (const listener of record.listeners) listener();
}

function flush(record: TopicRecord) {
  record.frame = null;
  if (!record.queue.length) return;
  const next = liveReduceAll(record.state, record.queue);
  // A final can arrive without any streamed words, including after Stop.
  // Refresh once per frame even if there is no live row on screen.
  const finished = record.queue.some(action => action.type === 'event' && action.payload.kind === 'final');
  record.queue = [];
  if (next === record.state) return;
  record.state = next;
  notify(record);
  if (finished) for (const refresh of record.refreshers) refresh();
}

function enqueue(record: TopicRecord, action: LiveAction) {
  record.queue.push(action);
  if (record.frame !== null) return;
  // A hidden tab runs no frames: apply on a timer instead, so the words are there when it comes back.
  record.frame = typeof document !== 'undefined' && document.visibilityState === 'hidden'
    ? window.setTimeout(() => flush(record), 250) as unknown as number
    : requestAnimationFrame(() => flush(record));
}

function storeOf(record: TopicRecord): LiveStore {
  return {
    getSnapshot: () => record.state,
    subscribe: (listener) => { record.listeners.add(listener); return () => { record.listeners.delete(listener); }; },
    dispatch: (action) => {
      // Whatever is queued goes first, so a local action never jumps ahead of the words before it.
      if (record.queue.length) {
        if (record.frame !== null) { cancelAnimationFrame(record.frame); window.clearTimeout(record.frame); }
        flush(record);
      }
      const next = liveReduce(record.state, action);
      if (next === record.state) return;
      record.state = next;
      notify(record);
    },
  };
}

const EMPTY_STORE: LiveStore = { getSnapshot: () => LIVE_EMPTY, subscribe: () => () => {}, dispatch: () => {} };

function join(topic: string, client: SupabaseClient, record: TopicRecord) {
  if (record.channel || refused.has(topic)) return;
  const channel = client.channel(topic, { config: { private: true, broadcast: { self: false } } });
  record.channel = channel;
  channel
    .on('broadcast', { event: 'progress' }, ({ payload }) => {
      if (payload && typeof payload === 'object') enqueue(record, { type: 'event', payload: payload as LivePayload });
    })
    .subscribe((status, error) => {
      if (status === 'SUBSCRIBED') {
        // Back after a drop: what was missed is in the saved state (a final is a DB write).
        if (record.joinedOnce && record.dropped) for (const reconnect of record.refreshers) reconnect();
        record.joinedOnce = true;
        record.dropped = false;
        return;
      }
      if (status === 'CHANNEL_ERROR' && /unauthori[sz]ed|not authori[sz]ed|permission/i.test(error?.message ?? '')) {
        // This install has no private policy for it (or Realtime is off): stop, the thread works as before.
        refused.add(topic);
        leaveNow(topic, client, record);
        return;
      }
      if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') record.dropped = true;
    });
}

function leaveNow(topic: string, client: SupabaseClient, record: TopicRecord) {
  const channel = record.channel;
  record.channel = null;
  record.joinedOnce = false;
  record.dropped = false;
  if (channel) void client.removeChannel(channel);
  if (!record.users) {
    // Nobody shows it: what streamed is stale by the next visit, which starts from the next checkpoint (closed ids stay).
    if (record.frame !== null) { cancelAnimationFrame(record.frame); window.clearTimeout(record.frame); record.frame = null; }
    record.queue = [];
    if (Object.keys(record.state.entries).length) { record.state = { entries: {}, closed: record.state.closed }; notify(record); }
  }
}

/**
 * The live store for one conversation, joined while `enabled` (the thread is
 * on screen, not the demo). onRefresh runs on completion or reconnection.
 */
export function useLiveChat({ memberId, agentId, enabled, onRefresh }: {
  memberId: string | null | undefined;
  agentId: string;
  enabled: boolean;
  onRefresh: () => void;
}): LiveStore {
  const topic = memberId && agentId ? liveTopic(memberId, agentId) : null;
  const reconnect = useRef(onRefresh);
  useEffect(() => { reconnect.current = onRefresh; }, [onRefresh]);
  const store = useMemo(() => (topic ? storeOf(recordFor(topic)) : EMPTY_STORE), [topic]);
  useEffect(() => {
    if (!topic || !enabled) return;
    const client = createClient();
    const record = recordFor(topic);
    record.users++;
    if (record.leaveTimer !== null) { window.clearTimeout(record.leaveTimer); record.leaveTimer = null; }
    const onBack = () => reconnect.current();
    record.refreshers.add(onBack);
    join(topic, client, record);
    return () => {
      record.users--;
      record.refreshers.delete(onBack);
      if (record.users > 0) return;
      record.leaveTimer = window.setTimeout(() => {
        record.leaveTimer = null;
        if (record.users === 0) leaveNow(topic, client, record);
      }, LEAVE_AFTER_MS);
    };
  }, [topic, enabled]);
  return store;
}

/**
 * Asks the agent to stop the answer it is writing for `messageId` (the
 * person who sent it): the server marks it, tells the agent's host, and the
 * agent finishes with what it has. The workspace route first; an app
 * without it takes the v1 route with the session.
 */
export async function stopLiveAnswer(messageId: string): Promise<void> {
  const id = encodeURIComponent(messageId);
  const post = (url: string) => fetch(url, { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  let response = await post(`/api/workspace/app-chat/messages/${id}/stop`);
  if (response.status === 404 || response.status === 405) response = await post(`/api/v1/chat/messages/${id}/stop`);
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string | { message?: string } } | null;
    const error = body?.error;
    throw new Error((typeof error === 'string' ? error : error?.message) || `Could not stop (${response.status})`);
  }
}
