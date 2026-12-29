'use client';

import { useCallback, useEffect, useState } from 'react';
import { MessageSquarePlus, X } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { formatDay, formatTime } from '@/lib/time-format';
import { offerNewTopic, topicHasMessages, type AppChatMessageView, type AppChatTopic } from '@/lib/chat/app-chat';
import { chatThreadRead, listAppChatTopics, startAppChatTopic } from '@/lib/chat/app-chat-client';
import { isDemoAgent } from '@/lib/chat/demo-chat';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { IconButton } from '@/components/ui/IconButton';
import type { RowAction } from '@/components/ui/RowActionsMenu';
import { toast } from '@/components/ui/Toast';

/**
 * New topic (lib/chat/topics.ts): the agent starts fresh from a divider,
 * one conversation per person and agent stays. Here: the divider in the
 * thread, New topic in the header's More menu, the quiet "New topic?" chip after
 * a long silence, and the topic list Jump to topic shows in search.
 */

/** Starts a new topic, once at a time; says so when it fails. */
export function useNewTopic(agentId: string | null) {
  const { data: thread } = useRead(agentId ? chatThreadRead(agentId) : null);
  const [starting, setStarting] = useState(false);
  // A demo agent remembers nothing between messages, so there is nothing to start fresh from.
  const canStart = !!thread && !isDemoAgent(agentId) && topicHasMessages(thread.messages);
  const start = useCallback(async () => {
    if (!agentId || starting) return;
    setStarting(true);
    try {
      await startAppChatTopic(agentId);
    } catch {
      toast('error', 'A new topic did not start. Try again.');
    } finally {
      setStarting(false);
    }
  }, [agentId, starting]);
  return { canStart: canStart && !starting, start };
}

/**
 * New topic as the first item of a conversation header's More menu (Ask
 * panel, AI > Chats). Null while the topic is still empty or the agent can't
 * connect (there is nothing to start fresh from, or no one to talk to).
 */
export function useNewTopicAction(agentId: string | null, unavailable: boolean): RowAction | null {
  const { canStart, start } = useNewTopic(agentId);
  if (!agentId || unavailable || !canStart) return null;
  return { label: 'New topic', icon: <MessageSquarePlus size={14} aria-hidden="true" className="text-zinc-400" />, onClick: () => void start() };
}

/** Where a new topic starts: a hairline like the day label's, the time, and who starts fresh. */
export function TopicDivider({ message, agentName }: { message: Pick<AppChatMessageView, 'id' | 'at'>; agentName: string | null }) {
  const label = `New topic · ${formatTime(message.at)}`;
  return (
    <div data-message-id={message.id} data-from="app" data-topic="" className="my-4 chat-msg-new" role="separator" aria-label={`${label}. ${agentName ?? 'The agent'} starts fresh from here.`}>
      <div className="flex items-center gap-3">
        <span className="h-px flex-1 bg-white/[0.06]" />
        <span className="text-[11px] font-medium text-zinc-300">{label}</span>
        <span className="h-px flex-1 bg-white/[0.06]" />
      </div>
      <p className="mt-1 text-center text-[11px] text-zinc-400">{agentName ?? 'The agent'} starts fresh from here.</p>
    </div>
  );
}

const chipKey = (agentId: string) => `pm:chat-topic-chip:${agentId}`;

/**
 * After a week of silence, a quiet "New topic?" above the message box: one
 * click starts one, x puts it away until the conversation moves again.
 * Never starts one by itself.
 */
export function NewTopicChip({ agentId, items }: { agentId: string; items: readonly Pick<AppChatMessageView, 'id' | 'at' | 'topic'>[] }) {
  const { canStart, start } = useNewTopic(agentId);
  const last = items[items.length - 1] ?? null;
  // The thread is keyed by its agent, so this is read once per conversation.
  const [dismissed, setDismissed] = useState<string | null>(() => {
    try { return typeof window === 'undefined' ? null : window.localStorage.getItem(chipKey(agentId)); } catch { return null; }
  });
  // Checked once a minute is plenty for a week-long silence.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  if (!last || !canStart || dismissed === last.id || !offerNewTopic(items, now)) return null;
  const dismiss = () => {
    setDismissed(last.id);
    try { window.localStorage.setItem(chipKey(agentId), last.id); } catch { /* kept for this visit only */ }
  };
  return (
    <div className="chat-chip-in flex justify-center px-4 pb-1 sm:px-5">
      <span className="inline-flex items-center gap-0.5 rounded-full bg-white/[0.04] py-0.5 pl-3 pr-0.5 text-xs text-zinc-300 ring-1 ring-inset ring-white/[0.08]">
        <button type="button" onClick={() => void start()} className="rounded-full py-0.5 pr-1 text-left transition-colors hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          New topic?
        </button>
        <IconButton size="sm" icon={<X />} label="Not now" onClick={dismiss} className="rounded-full" />
      </span>
    </div>
  );
}

/**
 * Jump to topic: shown in search while nothing is typed. Each topic by day
 * and time with the first thing said after it; picking one brings it into
 * view (loading the history around it when it is not loaded).
 */
export function TopicList({ agentId, onPick }: { agentId: string; onPick: (messageId: string) => void }) {
  const [topics, setTopics] = useState<AppChatTopic[] | null>(null);
  useEffect(() => {
    let live = true;
    listAppChatTopics(agentId).then((data) => { if (live) setTopics(data.topics); }).catch(() => { if (live) setTopics([]); });
    return () => { live = false; };
  }, [agentId]);
  if (!topics?.length) return null;
  return (
    <div className="max-h-56 flex-shrink-0 overflow-y-auto border-b border-white/[0.06] px-2 py-2 sm:px-3">
      <GroupLabel className="px-2 pb-1">Jump to topic</GroupLabel>
      <ul aria-label="Topics">
        {topics.map((topic) => (
          <li key={topic.id}>
            <button
              type="button"
              onClick={() => onPick(topic.id)}
              className="flex w-full items-baseline gap-3 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-white/[0.04] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <span className="w-24 flex-shrink-0 text-[11px] tabular-nums text-zinc-400">{formatDay(topic.at)}, {formatTime(topic.at)}</span>
              <span className="min-w-0 flex-1 truncate text-xs text-zinc-300">{topic.first?.text || 'Nothing said yet'}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
