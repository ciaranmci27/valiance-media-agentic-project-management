'use client';

import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Square } from 'lucide-react';
import type { AppChatAgent } from '@/lib/chat/app-chat';
import { observeAnswer } from '@/lib/chat/chat-timings';
import { liveView, type LiveEntry } from '@/lib/chat/live-stream';
import { stopLiveAnswer, type LiveStore } from '@/lib/chat/live-subscribe';
import { formatWorked } from '@/lib/chat/live-steps';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { toast } from '@/components/ui/Toast';
import { ChatMarkdown } from './ChatMarkdown';
import { StepItems, StepsFold, streamedHere } from './StepList';
import type { ThreadItem } from './MessageBubble';

/**
 * The agent's answer while it is being written, as the last row of the
 * thread, laid out exactly like a saved answer (avatar, words, a 28px row
 * under them), so the saved reply takes its place without a jump.
 *
 * - Thinking: from the database's claim (thinking, so a late joiner sees it
 *   too), pulsing, with the seconds since the claim when the thread knows
 *   when it was claimed. Also between steps, while nothing is running and
 *   no words have come yet.
 * - Steps: each real tool call as it starts (StepList), the words written
 *   before it as its note.
 * - Words: the answer as it arrives, as Markdown (an unclosed code block or
 *   table draws safely: the sanitizer and parser take any prefix).
 * - Stop while it streams; Stopping once asked.
 * - Interrupted (the claim ended with no final): the words stay, greyed,
 *   with "Stopped. <Agent> is trying again." when the request went back in
 *   the queue, "Stopped" otherwise (an error row under it says when it
 *   failed). A new try clears them.
 * - Done (final): the thread reads the saved reply at once; when it shows,
 *   this row goes in the same frame.
 * Only this row redraws as words arrive (useSyncExternalStore on the live
 * store, one update per animation frame); the thread around it does not.
 */

/** The claim may end a moment before the final reaches us (the finish call does both): wait this long before calling it interrupted. */
const INTERRUPTED_AFTER_MS = 1500;

const META_ACTION = 'inline-flex items-center gap-1 rounded px-1 font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';

/** The entry to show: the newest one whose saved reply is not in the thread yet. */
export function liveEntryToShow(entries: Readonly<Record<string, LiveEntry>>, saved: { ids: ReadonlySet<string>; answered: ReadonlySet<string> }): LiveEntry | null {
  const list = Object.values(entries);
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i];
    if (saved.answered.has(entry.messageId) || (entry.replyId && saved.ids.has(entry.replyId))) continue;
    return entry;
  }
  return null;
}

/** The ids of saved messages and the messages saved answers reply to: the live row steps aside for either. */
export function savedOf(items: readonly ThreadItem[]): { ids: ReadonlySet<string>; answered: ReadonlySet<string> } {
  const ids = new Set<string>();
  const answered = new Set<string>();
  for (const item of items) {
    if (item.delivery) continue;
    ids.add(item.id);
    if (item.from === 'agent' && item.reply_to) answered.add(item.reply_to);
  }
  return { ids, answered };
}

function useSecondsSince(since: string | null, on: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!since || !on) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since, on]);
  if (!since || !on) return null;
  const at = Date.parse(since);
  return Number.isFinite(at) ? Math.max(0, now - at) : null;
}

export const LiveReply = memo(function LiveReply({ agent, store, thinking, workingSince, items, onFinal }: {
  agent: AppChatAgent;
  store: LiveStore;
  /** The database says the agent holds one of your messages now (its claim is live). */
  thinking: boolean;
  /** When that claim was taken, when the thread knows it. */
  workingSince: string | null;
  items: readonly ThreadItem[];
  /** A final arrived: read the thread now, so the saved reply replaces these words at once. */
  onFinal: () => void;
}) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const answerRef = useRef<HTMLDivElement>(null);
  const saved = useMemo(() => savedOf(items), [items]);
  const entry = liveEntryToShow(state.entries, saved);

  const requestId = entry?.messageId ?? null;
  const answer = entry?.segments[entry.segment];
  useEffect(() => observeAnswer(requestId, answerRef.current), [requestId, answer]);

  // The saved reply is in: the entry goes (and every later event for it).
  useEffect(() => {
    for (const id of Object.keys(state.entries)) {
      const known = state.entries[id];
      if (saved.answered.has(id) || (known.replyId && saved.ids.has(known.replyId))) store.dispatch({ type: 'saved', messageId: id });
    }
  }, [state.entries, saved, store]);

  // Streamed here: the saved reply arrives without its entrance motion and unfolded (no jump at the swap).
  // Marked as soon as words show, so even a missed final swaps quietly.
  const shown = !!entry && (entry.segments.some(Boolean) || entry.steps.length > 0);
  if (shown) {
    streamedHere.add(entry.messageId);
    if (entry.replyId) streamedHere.add(entry.replyId);
  }

  const finals = useRef(new Set<string>());
  const finalKey = entry?.phase === 'final' ? `${entry.messageId}:${entry.attempt}` : null;
  useEffect(() => {
    if (!finalKey || finals.current.has(finalKey)) return;
    finals.current.add(finalKey);
    onFinal();
  }, [finalKey, onFinal]);

  // Interrupted: no claim and no final for a moment.
  const key = entry ? `${entry.messageId}:${entry.attempt}` : null;
  const gone = !!entry && entry.phase !== 'final' && !thinking;
  const [lost, setLost] = useState<string | null>(null);
  useEffect(() => {
    if (!gone || !key) return;
    const timer = window.setTimeout(() => setLost(key), INTERRUPTED_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [gone, key]);
  const interrupted = gone && lost === key;
  // Claimed again after an interruption: a new try is starting, its words replace these.
  // You wrote again since: the stopped words would sit under your newer message, so they go (the saved state stands).
  const wroteSince = useMemo(() => {
    if (!entry) return false;
    const at = items.findIndex((item) => item.id === entry.messageId);
    return at >= 0 && items.slice(at + 1).some((item) => item.from === 'me');
  }, [entry, items]);
  useEffect(() => {
    if (entry && lost === key && (thinking || wroteSince)) store.dispatch({ type: 'clear', messageId: entry.messageId });
  }, [entry, lost, key, thinking, wroteSince, store]);

  const [stopping, setStopping] = useState<string | null>(null);
  const stop = async (messageId: string) => {
    setStopping(messageId);
    try {
      await stopLiveAnswer(messageId);
      store.dispatch({ type: 'stopping', messageId });
    } catch (error) {
      setStopping(null);
      toast('error', error instanceof Error && error.message ? error.message : 'Could not stop it. Try again.');
    }
  };

  if (!entry) return thinking ? <ThinkingRow agent={agent} since={workingSince} withAvatar /> : null;

  const view = liveView(entry);
  const running = view.steps.some((s) => s.step.status === 'running');
  const live = entry.phase === 'live' && !interrupted;
  const asked = entry.phase === 'stopping' || stopping === entry.messageId;
  const between = live && !running && !view.answer;
  const request = items.find((item) => item.id === entry.messageId);
  const line = interrupted
    ? (request?.status === 'waiting' && entry.phase !== 'stopping' ? `Stopped. ${agent.name} is trying again.` : 'Stopped')
    : asked && entry.phase !== 'final' ? 'Stopping' : null;
  const dim = interrupted ? 'opacity-60' : '';
  return (
    <div className="chat-typing-in flex justify-start gap-3" data-live-reply={entry.messageId} aria-busy={entry.phase !== 'final' && !interrupted}>
      <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" className="-mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col items-stretch">
        <div className="flex min-w-0 max-w-full flex-col items-stretch gap-1.5">
          {view.steps.length > 0 && (
            entry.phase === 'final'
              ? <StepsFold steps={entry.steps} />
              : <div className={dim}><StepItems steps={entry.steps} notes={view.steps.map((s) => s.note)} /></div>
          )}
          {view.answer && (
            <div ref={answerRef} className={`min-w-0 max-w-full select-text rounded-md text-sm leading-relaxed text-zinc-200 ${dim}`}>
              <ChatMarkdown text={view.answer} streaming />
            </div>
          )}
          {between && <ThinkingLine key={workingSince} since={view.steps.length ? null : workingSince} />}
          <div className="flex h-7 min-w-0 items-center gap-2 text-[11px] text-zinc-500">
            {line && <span role="status">{line}</span>}
            {live && !asked && (
              <button type="button" onClick={() => void stop(entry.messageId)} className={META_ACTION} aria-label={`Stop ${agent.name}'s answer`}>
                <Square size={10} className="fill-current" aria-hidden="true" /> Stop
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});

/** "Thinking", pulsing (steady under reduced motion), and the seconds since the claim when known. */
function ThinkingLine({ since }: { since: string | null }) {
  const ms = useSecondsSince(since, true);
  return (
    <span className="flex h-6 items-center gap-1.5 text-sm text-zinc-400">
      <span className="motion-safe:animate-pulse">Thinking</span>
      {ms !== null && ms >= 1000 && <span className="tabular-nums text-xs text-zinc-500" aria-hidden="true">{formatWorked(ms)}</span>}
    </span>
  );
}

/** Thinking on its own, from the claim, before anything streams (or for an agent that does not stream). */
function ThinkingRow({ agent, since, withAvatar }: { agent: AppChatAgent; since: string | null; withAvatar: boolean }) {
  return (
    <div className="chat-typing-in flex items-center gap-3" aria-busy="true">
      {withAvatar && <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" />}
      <span className="flex h-7 items-center"><ThinkingLine key={since} since={since} /></span>
      <span className="sr-only" role="status" aria-live="polite">{agent.name} is thinking</span>
    </div>
  );
}
