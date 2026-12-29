'use client';

import { useEffect, useLayoutEffect, useState } from 'react';
import { useRead, peekRead, peekReadBase, readSettled, warmRead } from '@/lib/query-cache';
import { activeRequest, queueDecision } from '@/lib/chat/chat-queue';
import { readQueue, replaceQueue, useQueues, type Queue } from '@/lib/chat/chat-queue-store';
import { chatThreadRead, pendingChat, postChatMessage, useOutbox, type ChatMeta, type OutboxItem } from '@/lib/chat/app-chat-client';
import type { AppChatMessageView } from '@/lib/chat/app-chat';
import { isDemoAgent } from '@/lib/chat/demo-chat';
import { stopLiveAnswer } from '@/lib/chat/live-subscribe';
import { discardQueueFiles, restoreChatFiles } from '@/lib/chat/app-files-client';
import { toast } from '@/components/ui/Toast';
import { UndoLine } from '@/components/ui/UndoLine';
import { QueuedMessages } from './QueuedMessages';
import type { LiveStop } from './LiveReply';

const QUEUE_LIMIT = 20;
type Removed = { member: string; item: ChatMeta; before: Queue };

/** Release exactly one item. Advance the anchor before publishing the send
 * so a repeated effect or a second chat surface cannot release another. */
function dispatch(member: string, queue: Queue | undefined, item: ChatMeta, guard: { interrupt_of?: string; after_reply_to?: string }) {
  const remaining = queue?.items.filter(row => row !== item) ?? [];
  if (queue && !replaceQueue(member, item.agentId, queue, { items: remaining, after: item.clientId, paused: null })) return false;
  // A clarification typed directly in the composer follows existing drafts if the reply wins the race.
  const index = queue?.items.indexOf(item) ?? -1;
  postChatMessage(member, { ...item, queueIndex: index < 0 ? remaining.length : index }, guard);
  return true;
}

/** Only conversations with pending work have a watcher. All surfaces
 * subscribe to the same thread cache, including when the dock is closed. */
export function ChatQueueHost({ member }: { member: string }) {
  const queues = useQueues(member);
  return Object.entries(queues).map(([agent, queue]) => queue.paused || queue.editing ? null :
    <FollowUp key={agent} member={member} agent={agent} queue={queue} />);
}

function FollowUp({ member, agent, queue }: { member: string; agent: string; queue: Queue }) {
  const { data, failed, settled, reload } = useRead(chatThreadRead(agent));
  const pending = useOutbox(agent);
  useEffect(() => {
    if (!data || failed || !settled || data.agent.id !== agent) return;
    const decision = queueDecision(queue.after, data.messages, pending);
    if (decision.kind === 'pause') {
      replaceQueue(member, agent, queue, { ...queue, paused: decision.reason });
    } else if (decision.kind === 'send') {
      if (data.agent.unavailable || !['ready', 'working'].includes(data.agent.state)) {
        replaceQueue(member, agent, queue, { ...queue, paused: 'Agent unavailable' });
      } else {
        dispatch(member, queue, queue.items[0], { after_reply_to: decision.after });
      }
    }
  }, [data, failed, settled, queue, member, agent, pending]);

  // The queue is shared across tabs, but a send in flight is only in its
  // own tab's outbox. Give it one full polling interval before checking for
  // a lost request. Only a successful, still-current read can pause it.
  useEffect(() => {
    let disposed = false;
    const sync = () => { if (!document.hidden && navigator.onLine) reload(); };
    const timer = window.setInterval(async () => {
      if (document.hidden || !navigator.onLine) return;
      const read = chatThreadRead(agent);
      const thread = await warmRead(read, { force: true });
      if (disposed || !thread || thread.agent.id !== agent || peekReadBase(read) !== thread || !readSettled(read)) return;
      if (queueDecision(queue.after, thread.messages, pendingChat(agent)).kind === 'missing') {
        replaceQueue(member, agent, queue, { ...queue, paused: 'Check this conversation before resuming' });
      }
    }, 30_000);
    document.addEventListener('visibilitychange', sync);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [reload, agent, member, queue]);
  return null;
}

export type QueueEdit = { item: ChatMeta; index: number; count: number; cancel: () => void };

export function useChatQueue(member: string | null, agent: string, messages: readonly AppChatMessageView[], pending: OutboxItem[], live: LiveStop | null, reload: () => void, holdDraft: () => void) {
  const queue = useQueues(member)[agent];
  const active = activeRequest(messages, pending);
  const sending = pending.find(item => item.interruptOf && item.state === 'sending');
  const [stopping, setStopping] = useState<string | null>(null);
  const [editId, setEditId] = useState<string | null>(null);
  const [removed, setRemoved] = useState<Removed | null>(null);
  useEffect(() => {
    if (!removed) return;
    const timer = window.setTimeout(() => setRemoved(null), 5000);
    return () => window.clearTimeout(timer);
  }, [removed]);
  const editing = editId && queue?.editing === editId ? queue.items.find(row => row.clientId === editId) : null;
  // Uploads while editing belong to that queued message. The ordinary tray
  // stays mounted, including any uploads which finish while it is hidden.
  const editKey = editing ? `edit:${agent}:${editing.clientId}` : null;
  const trayKey = editKey ?? agent;

  useLayoutEffect(() => {
    if (!member || !editKey || !editId) return;
    return () => {
      discardQueueFiles(editKey);
      // Navigating away mid-edit must never send the unedited version.
      const value = readQueue(member, agent);
      if (value?.editing === editId) {
        replaceQueue(member, agent, value, { ...value, editing: null, paused: value.paused ?? 'Review before sending' });
      }
    };
  }, [member, agent, editId, editKey]);

  const current = () => activeRequest(peekRead(chatThreadRead(agent))?.messages ?? messages, pendingChat(agent));
  const target = active?.interrupt;
  // The demo's answer is there before a hand reaches Stop.
  const stop: LiveStop | null = target && !sending && !isDemoAgent(agent) ? {
    key: live?.key ?? target,
    stopping: !!live?.stopping || stopping === target,
    async stop() {
      if (!member || target !== current()?.interrupt) return;
      const waiting = readQueue(member, agent);
      if (waiting) replaceQueue(member, agent, waiting, { ...waiting, paused: 'Stopped' });
      setStopping(target);
      try {
        if (live?.key.startsWith(target + ':')) await live.stop();
        else await stopLiveAnswer(target);
        reload();
      } catch (error) {
        toast('error', error instanceof Error ? error.message : 'Could not stop the reply. Try again.');
      } finally {
        setStopping(null);
      }
    },
  } : null;

  const canInterrupt = !!stop && !stop.stopping && !queue?.paused;

  function submit(make: () => ChatMeta | null, interrupt = false) {
    if (!member) return false;
    const waiting = readQueue(member, agent);
    if (editing) {
      if (!waiting || waiting.editing !== editId) return false;
      const replacement = make();
      if (!replacement) return false;
      const items = waiting.items.map(item => item.clientId === editId
        ? { ...replacement, clientId: item.clientId, at: item.at }
        : item);
      if (!replaceQueue(member, agent, waiting, { ...waiting, editing: null, items })) return false;
      setEditId(null);
      return true;
    }
    if (waiting && waiting.items.length >= QUEUE_LIMIT) {
      toast('error', 'Queue full. Remove a message or wait for a reply.');
      return false;
    }
    const request = current();
    // Check the visible and current request before taking files out of the draft.
    // The keyboard shortcut never interrupts a newer request or resumes a paused queue.
    if (interrupt && (active || waiting || request)) {
      if (!canInterrupt || !target || request?.interrupt !== target || waiting !== queue) {
        toast('info', 'Send now is unavailable. Your draft is still here.');
        return false;
      }
      const addition = make();
      return !!addition && dispatch(member, waiting, addition, { interrupt_of: target });
    }
    const item = make();
    if (!item) return false;
    if (waiting || request) {
      const next = waiting ?? { items: [], after: request!.key, paused: stopping || live?.stopping ? 'Stopped' : null };
      return replaceQueue(member, agent, waiting, { ...next, items: [...next.items, item] });
    }
    postChatMessage(member, item);
    return true;
  }

  function update(transform: (value: Queue) => Queue) {
    if (!member) return;
    const existing = readQueue(member, agent);
    if (existing) replaceQueue(member, agent, existing, transform(existing));
  }

  function remove(id: string) {
    const item = queue?.items.find(row => row.clientId === id);
    if (!member || !queue || !item || sending) return;
    const items = queue.items.filter(row => row !== item);
    if (replaceQueue(member, agent, queue, { ...queue, items })) setRemoved({ member, item, before: queue });
  }

  function restore() {
    if (!removed || !member || removed.member !== member || removed.item.agentId !== agent) return;
    const { before, item } = removed;
    const waiting = readQueue(member, agent);
    const items = [...(waiting?.items ?? [])];
    if (items.some(row => row.clientId === item.clientId)) return setRemoved(null);
    if (items.length >= QUEUE_LIMIT) {
      toast('error', 'Queue full. Remove a message or wait for a reply.');
      return;
    }
    // Merge into the current queue. Other rows may have advanced or been edited.
    const ahead = new Set(before.items.slice(0, before.items.indexOf(item)).map(row => row.clientId));
    items.splice(items.filter(row => ahead.has(row.clientId)).length, 0, item);
    const same = current()?.key === before.after && (!waiting || waiting.after === before.after);
    const paused = waiting?.paused ?? before.paused ?? (same && !stop?.stopping ? null : 'Review before sending');
    if (replaceQueue(member, agent, waiting, { ...waiting, items, after: waiting?.after ?? before.after, paused })) setRemoved(null);
  }

  const edit: QueueEdit | null = editing && queue ? {
    item: editing, index: queue.items.indexOf(editing), count: queue.items.length,
    cancel() {
      update(value => ({ ...value, editing: null }));
      setEditId(null);
    },
  } : null;

  const rows = sending ? [...(queue?.items ?? [])] : queue?.items;
  if (sending) rows?.splice(sending.queueIndex ?? 0, 0, sending);
  const messagesList = member && rows ? (
    <QueuedMessages
      key={agent}
      items={rows}
      paused={queue?.paused ?? null}
      busy={sending?.clientId ?? null}
      canInterrupt={canInterrupt}
      onInterrupt={id => {
        const item = queue?.items.find(row => row.clientId === id);
        if (canInterrupt && queue && item && target && current()?.interrupt === target) {
          dispatch(member, queue, item, { interrupt_of: target });
        }
      }}
      onEdit={id => {
        const item = queue?.items.find(row => row.clientId === id);
        if (!item || !queue || !replaceQueue(member, agent, queue, { ...queue, editing: id })) return;
        holdDraft();
        restoreChatFiles(`edit:${agent}:${id}`, item.files ?? [], item.previews);
        setEditId(id);
      }}
      onRemove={remove}
      onResume={() => {
        if (!queue?.paused) return;
        const request = current();
        if (request) replaceQueue(member, agent, queue, { ...queue, after: request.key, paused: null });
        else dispatch(member, queue, queue.items[0], {});
      }}
    />
  ) : null;

  const undo = removed && removed.member === member && removed.item.agentId === agent && (
    <UndoLine className="text-xs" onUndo={restore} busy={!!sending}>Removed from queue.</UndoLine>
  );
  const list = messagesList || undo ? <>{messagesList}{undo}</> : null;
  return { list, edit, trayKey, submit, stop, canInterrupt, queueing: !!(queue || active) };
}
