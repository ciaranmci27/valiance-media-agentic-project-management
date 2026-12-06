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
import { BUBBLE_AGENT, type ThreadItem } from './MessageBubble';

/**
 * Under your newest message, how it stands: the agent's typing bubble from
 * Send until the answer lands, or one plain line when it cannot answer now.
 * Owns the clock, so its ticks never redraw the thread; tells the thread
 * the kind (the composer's away hint, keeping the bottom in view).
 */
export function ThreadWait({ agent, items, workingUntil: until, onKind, onRetry }: {
  agent: AppChatAgent;
  items: readonly ThreadItem[];
  workingUntil: string | null;
  onKind: (kind: AppChatWait['kind'] | null) => void;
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
  const report = useRef(onKind);
  useLayoutEffect(() => { report.current = onKind; }, [onKind]);
  useLayoutEffect(() => { report.current(kind); }, [kind]);
  useEffect(() => () => report.current(null), []);
  // When the dots go (the answer landed), they fade out for a moment rather than vanish.
  const [leaving, setLeaving] = useState(false);
  const [lastKind, setLastKind] = useState(kind);
  if (kind !== lastKind) {
    setLastKind(kind);
    if (lastKind === 'typing' && !kind) setLeaving(true);
  }
  useEffect(() => {
    if (!leaving) return;
    const timer = window.setTimeout(() => setLeaving(false), 160);
    return () => window.clearTimeout(timer);
  }, [leaving]);
  if (wait) return <WaitRow agent={agent} wait={wait} onRetry={onRetry} />;
  return leaving ? <TypingBubble agent={agent} claimed={false} leaving /> : null;
}

/** The agent's typing bubble: fades and grows in, and fades out when it goes. */
function TypingBubble({ agent, claimed, leaving = false }: { agent: AppChatAgent; claimed: boolean; leaving?: boolean }) {
  return (
    <div className={`${leaving ? 'chat-typing-out' : 'chat-typing-in'} mt-3 flex items-end gap-2`}>
      <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" />
      <div className={`inline-flex h-9 items-center gap-[5px] rounded-2xl rounded-bl-md px-3.5 ${BUBBLE_AGENT}`} aria-hidden="true">
        <span className="chat-dot h-2 w-2 rounded-full bg-zinc-400" />
        <span className="chat-dot h-2 w-2 rounded-full bg-zinc-400" />
        <span className="chat-dot h-2 w-2 rounded-full bg-zinc-400" />
      </div>
      <span className="sr-only" role="status" aria-live="polite">{leaving ? '' : claimed ? `${agent.name} is working on it` : `${agent.name} has your message`}</span>
    </div>
  );
}

const AWAY_WORDS: Record<Exclude<Extract<AppChatWait, { kind: 'away' }>['why'], 'budget'>, string> = {
  paused: 'is paused right now',
  on_hold: 'is on hold right now',
  getting_ready: 'is getting ready',
  offline: 'is offline right now',
};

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
    // This month's AI budget is used up: the server's line ("<Name> has been told."), and
    // Extend for someone who may (a manager). Everyone can still write: it answers once extended.
    // show_line false: the app's own line right above already says it, so Extend stands alone.
    const view = budgetWaitView(wait.budget, viewerId, wait.show_line);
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
  if (wait.kind === 'away') {
    return (
      <div className="animate-fadeIn mt-3 flex items-center gap-2" role="status">
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
        <p className="min-w-0 text-xs leading-relaxed text-zinc-400">
          {agent.name} {AWAY_WORDS[wait.why]}. It will answer when it&apos;s back.
        </p>
      </div>
    );
  }
  return <TypingBubble agent={agent} claimed={wait.claimed} />;
}
