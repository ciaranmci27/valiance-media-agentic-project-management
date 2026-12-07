'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { APP_CHAT_UNCLAIMED_TYPING_MS, chatWait, type AppChatAgent, type AppChatWait } from '@/lib/chat/app-chat';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { ExtendBudget } from '@/components/ai/budgets/ExtendBudget';
import { aiBudgetMonth } from '@/lib/ai-budgets';
import { budgetWaitView } from '@/lib/ai-budgets-ui';
import { useAuth } from '@/lib/auth-context';
import { chatPresence } from './chat-ui';
import type { ThreadItem } from './MessageBubble';

/**
 * Under your newest message, how it stands: the agent's typing dots from
 * Send until it picks the message up, a line when it could not answer, or
 * Extend for a used-up AI budget. Once the agent holds it (its claim is
 * live) the thread's live row says Thinking instead (LiveReply): this tells
 * the thread (onThinking) and shows nothing. Away says nothing here: the
 * composer says it once. Owns the clock, so its ticks never redraw the
 * thread; tells the thread the kind (onKind), so it keeps the bottom in
 * view as the row changes.
 */
export function ThreadWait({ agent, items, workingUntil: until, onKind, onThinking, onRetry }: {
  agent: AppChatAgent;
  items: readonly ThreadItem[];
  workingUntil: string | null;
  onKind: (kind: AppChatWait['kind'] | null) => void;
  /** The agent holds one of your messages now (from the database's claim): the live row shows Thinking. */
  onThinking: (thinking: boolean) => void;
  onRetry: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const workingUntil = until ? Date.parse(until) : 0;
  useEffect(() => {
    if (!(workingUntil > Date.now())) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(workingUntil - Date.now() + 50, 60_000));
    return () => window.clearTimeout(timer);
  }, [workingUntil, now]);
  const working = workingUntil > now;
  const wait = useMemo(() => chatWait({ messages: items, working, agent, now }), [items, working, agent, now]);
  // Unclaimed dots end APP_CHAT_UNCLAIMED_TYPING_MS after you send: one timer to that moment.
  const newestMineAt = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].from === 'me') return items[i].at;
    return null;
  }, [items]);
  useEffect(() => {
    if (wait?.kind !== 'typing' || wait.claimed || !newestMineAt) return;
    const left = Date.parse(newestMineAt) + APP_CHAT_UNCLAIMED_TYPING_MS - Date.now();
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, left) + 50);
    return () => window.clearTimeout(timer);
  }, [wait, newestMineAt]);
  const kind = wait?.kind ?? null;
  const thinking = wait?.kind === 'typing' && wait.claimed;
  const report = useRef(onKind);
  const reportThinking = useRef(onThinking);
  useLayoutEffect(() => { report.current = onKind; reportThinking.current = onThinking; }, [onKind, onThinking]);
  useLayoutEffect(() => { report.current(kind); }, [kind]);
  useLayoutEffect(() => { reportThinking.current(thinking); }, [thinking]);
  useEffect(() => () => { report.current(null); reportThinking.current(false); }, []);
  // When the dots go (the answer landed), they fade out for a moment rather than vanish (Thinking goes with its row).
  const [leaving, setLeaving] = useState(false);
  const shownDots = kind === 'typing' && !thinking ? 'dots' : kind;
  const [lastKind, setLastKind] = useState(shownDots);
  if (shownDots !== lastKind) {
    setLastKind(shownDots);
    if (lastKind === 'dots' && !kind) setLeaving(true);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(false), 160);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  if (wait) return <WaitRow agent={agent} wait={wait} onRetry={onRetry} />;
  return leaving ? <TypingBubble agent={agent} claimed={false} leaving /> : null;
}

/** The agent's typing dots beside its avatar, where its answer will start: fade and grow in, and fade out when they go. */
function TypingBubble({ agent, claimed, leaving = false }: { agent: AppChatAgent; claimed: boolean; leaving?: boolean }) {
  return (
    <div className={`${leaving ? 'chat-typing-out' : 'chat-typing-in'} mt-2 flex items-center gap-3`}>
      <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" />
      <div className="inline-flex h-7 items-center gap-[5px]" aria-hidden="true">
        <span className="chat-dot h-1.5 w-1.5 rounded-full bg-zinc-400" />
        <span className="chat-dot h-1.5 w-1.5 rounded-full bg-zinc-400" />
        <span className="chat-dot h-1.5 w-1.5 rounded-full bg-zinc-400" />
      </div>
      <span className="sr-only" role="status" aria-live="polite">{leaving ? '' : claimed ? `${agent.name} is working on it` : `${agent.name} has your message`}</span>
    </div>
  );
}

function WaitRow({ agent, wait, onRetry }: { agent: AppChatAgent; wait: AppChatWait; onRetry: () => void }) {
  const viewerId = useAuth().teamMemberId || null;
  if (wait.kind === 'unanswered') {
    return (
      <div className="animate-fadeIn mt-3 flex items-center gap-2" role="status">
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
        <p className="min-w-0 text-xs leading-relaxed text-zinc-400">{agent.name} couldn&apos;t answer this.</p>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={13} />} onClick={onRetry}>Try again</Button>
      </div>
    );
  }
  if (wait.kind === 'away' && wait.why === 'budget') {
    // This month's AI budget is used up: the line above the message box says so once (awayLine,
    // with who was told), so this row is Extend alone, for someone who may (a manager).
    // Everyone can still write: it answers once extended.
    const view = budgetWaitView(wait.budget, viewerId, false);
    if (!view.line && !view.extend) return null;
    return (
      <div className="animate-fadeIn mt-3 flex flex-wrap items-center gap-2" role="status">
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
        {view.line && <p className="min-w-0 text-xs leading-relaxed text-zinc-400">{view.line}</p>}
        {view.extend && (
          <ExtendBudget undo="toast" target={{ subjectId: view.extend.subjectId, name: view.extend.name, periodStart: aiBudgetMonth().start.toISOString(), stepUsd: view.extend.amountUsd }} />
        )}
      </div>
    );
  }
  // Away: the line above the message box says it once (Composer); nothing here repeats it.
  if (wait.kind === 'away') return null;
  // Picked up: the live row under the thread says Thinking (LiveReply).
  if (wait.claimed) return null;
  return <TypingBubble agent={agent} claimed={false} />;
}
