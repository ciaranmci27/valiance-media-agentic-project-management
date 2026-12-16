'use client';

import { ChevronDown, ChevronRight } from 'lucide-react';
import { memo, useId, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { AppChatAgent } from '@/lib/chat/app-chat';
import { observeAnswer } from '@/lib/chat/chat-timings';
import { liveView, type LiveEntry } from '@/lib/chat/live-stream';
import { stopLiveAnswer, type LiveStore } from '@/lib/chat/live-subscribe';
import { formatWorked, stepWords } from '@/lib/chat/live-steps';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { toast } from '@/components/ui/Toast';
import { ChatMarkdown } from './ChatMarkdown';
import { StepItems, StepsFold, streamedHere } from './StepList';
import type { ThreadItem } from './MessageBubble';

/**
 * The agent's answer while it is being written, as the last row of the
 * thread. Like a saved answer, the words sit beside the avatar and any
 * steps follow them. While thinking, only the active line needs space.
 *
 * - Thinking: from the database's claim (thinking, so a late joiner sees it
 *   too), pulsing, with the seconds since the claim when the thread knows
 *   when it was claimed. Also between steps, while nothing is running and
 *   no words have come yet.
 * - Steps: each real tool call as it starts (StepList), the words written
 *   before it as its note.
 * - Words: the answer as it arrives, as Markdown (an unclosed code block or
 *   table draws safely: the sanitizer and parser take any prefix).
 * - The composer offers Stop while it streams and shows Stopping once asked.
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

export type LiveStop = { key: string; stopping: boolean; stop: () => Promise<void> };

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
    if (item.interrupt_of) answered.add(item.interrupt_of);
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

export const LiveReply = memo(function LiveReply({ agent, store, waiting, thinking, workingSince, items, onStopChange }: {
  agent: AppChatAgent;
  store: LiveStore;
  waiting: boolean;
  /** The database says the agent holds one of your messages now (its claim is live). */
  thinking: boolean;
  /** When that claim was taken, when the thread knows it. */
  workingSince: string | null;
  items: readonly ThreadItem[];
  /** Expose just the current attempt to the composer. */
  onStopChange: (control: LiveStop | null) => void;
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

  // Share just the active attempt with the composer. New words never redraw
  // it, and a typing indicator alone cannot identify a request to cancel.
  const attempt = entry?.attempt;
  const phase = interrupted ? null : entry?.phase;
  useLayoutEffect(() => {
    if (!key || !requestId || attempt === undefined || !phase || phase === 'final') return;
    onStopChange({
      key, stopping: phase === 'stopping',
      async stop() {
        const current = store.getSnapshot().entries[requestId];
        if (current?.attempt !== attempt || current.phase !== 'live') return;
        try {
          await stopLiveAnswer(requestId);
          // Like a remote stop, a delayed response belongs only to this attempt.
          store.dispatch({ type: 'event', payload: { kind: 'stop', message_id: requestId, attempt } });
        } catch (error) {
          toast('error', error instanceof Error && error.message ? error.message : 'Could not stop it. Try again.');
        }
      },
    });
    return () => onStopChange(null);
  }, [key, requestId, attempt, phase, store, onStopChange]);

  if (!entry && !waiting) return null;

  const view = entry ? liveView(entry) : null;
  const request = interrupted && items.find((item) => item.id === requestId);
  const line = interrupted
    ? (request && request.status === 'waiting' && entry?.phase !== 'stopping' ? `Stopped. ${agent.name} is trying again.` : 'Stopped')
    : phase === 'stopping' ? 'Stopping' : null;
  const active = !line && phase !== 'final';
  return (
    <div className="flex justify-start gap-3" data-live-reply={requestId ?? ''} aria-busy={active}>
      <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" className="-mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col items-stretch gap-1.5">
        {view?.answer && (
          <div ref={answerRef} className={`min-w-0 max-w-full select-text rounded-md text-sm leading-relaxed text-zinc-200 ${interrupted ? 'opacity-60' : ''}`}>
            <ChatMarkdown text={view.answer} streaming />
          </div>
        )}
        {active && (!view?.answer || view.steps.length > 0)
          ? <ActivityLine entry={entry} thinking={thinking} since={workingSince} />
          : entry && <StepsFold steps={entry.steps} />}
        {line && <span className="flex min-h-6 items-center text-xs text-zinc-500" role="status">{line}</span>}
      </div>
    </div>
  );
});

/** Keep one indicator in place. A claim or progress confirms work. Until
 * then the dots acknowledge the send without starting a fictional clock. */
function ActivityLine({ entry, thinking, since }: { entry: LiveEntry | null; thinking: boolean; since: string | null }) {
  const [open, setOpen] = useState(false);
  const list = useId();
  const steps = entry?.steps ?? [];
  const current = steps.findLast(step => step.status === 'running');
  const started = thinking || !!entry;
  const elapsed = useSecondsSince(since, started);
  const words = current ? stepWords(current) : started ? 'Thinking' : '';
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div data-chat-activity="" className="min-w-0 text-sm text-zinc-400">
      <div className="flex h-6 items-center gap-2">
        <span className="inline-flex shrink-0 gap-1" aria-hidden="true">
          {[0, 1, 2].map(i => <span key={i} className="chat-dot h-1.5 w-1.5 rounded-full bg-brand-300" />)}
        </span>
        <span role="status" className={words ? 'truncate' : 'sr-only'}>{words || 'Sending'}</span>
        {elapsed !== null && elapsed >= 1000 && <span className="shrink-0 text-xs tabular-nums text-zinc-500" aria-hidden="true">{formatWorked(elapsed)}</span>}
        {steps.length > 0 && (
          <button type="button" aria-expanded={open} aria-controls={list} onClick={() => setOpen(value => !value)}
            className="inline-flex min-h-6 shrink-0 items-center gap-1 rounded text-xs text-zinc-400 hover:text-zinc-200 focus-visible:ring-2 focus-visible:ring-brand-500">
            {steps.length} {steps.length === 1 ? 'step' : 'steps'}<Chevron size={12} aria-hidden="true" />
          </button>
        )}
      </div>
      {open && entry && steps.length > 0 && (
        <div id={list} className="pt-1.5"><StepItems steps={steps} notes={liveView(entry).steps.map(step => step.note)} /></div>
      )}
    </div>
  );
}
