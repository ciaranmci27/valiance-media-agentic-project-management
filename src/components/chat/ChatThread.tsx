'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowDown, ArrowUp, CheckSquare, FolderKanban, RefreshCw, X } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { appChatThreadRead, useOpenQuestions } from '@/lib/reads';
import { workspaceApi } from '@/lib/agent-workspace';
import { formatDay, formatFull, formatTime } from '@/lib/time-format';
import {
  APP_CHAT_SEEN_EVERY_MS, APP_CHAT_TEXT_MAX, APP_CHAT_UNCLAIMED_TYPING_MS, chatWait, contextLabel, noticeParts, groupChatMessages, idsIn,
  type AppChatAgent, type AppChatContext, type AppChatMessageView, type AppChatThread, type AppChatWait,
} from '@/lib/chat/app-chat';
import { discardAppChat, markAppChatRead, retryAppChat, sendAppChat, useOutbox } from '@/lib/chat/app-chat-client';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { MARKDOWN_PROSE, markdownToHtml } from '@/components/ui/Markdown';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { Textarea } from '@/components/ui/inputs/Textarea';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { chatProviderLabel } from '@/lib/chat/types';
import { chatPresence } from './chat-ui';

/**
 * One conversation with an agent, as an IM thread: grouped bubbles per
 * sender (yours on the right in the brand tint, the agent's on the left on
 * glass, lines the app itself says centred), day labels, the channel each
 * came through when it was not the app, the agent's answers as safe
 * Markdown whose links into the app open in place, a question or approval
 * it points at as the one question card (Approve, Reject, answer), a
 * working row while it holds your message, and the composer. Anchored to
 * the bottom; scrolled up, new answers wait behind a "New messages" button.
 * Shared by the Ask panel and AI > Chats.
 */

type Item = AppChatMessageView & { delivery?: 'sending' | 'failed'; error?: string; key: string };

const NEAR_BOTTOM = 96;

export function ChatThread({ agentId, agentHint, context, onClearContext, autoFocus = false, onNavigate }: {
  agentId: string;
  /** The agent as the list already knows it, to paint the header and empty state before the thread loads. */
  agentHint?: AppChatAgent | null;
  /** What the next message is about (shown as a chip above the composer). */
  context?: AppChatContext | null;
  onClearContext?: () => void;
  autoFocus?: boolean;
  /** A link into the app was opened (the panel may stay over the page it opens). */
  onNavigate?: () => void;
}) {
  const { data: thread, loading, failed, reload } = useRead(appChatThreadRead(agentId));
  const outbox = useOutbox(agentId);
  const agent = thread?.agent ?? agentHint ?? null;
  const [older, setOlder] = useState<AppChatMessageView[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  useEffect(() => { setOlder([]); setOlderMore(null); }, [agentId]);

  const items: Item[] = useMemo(() => {
    const saved = [...older, ...(thread?.messages ?? [])];
    const seen = new Set(saved.map((m) => m.id));
    const savedClients = new Set(saved.map((m) => m.client_id).filter(Boolean));
    const list: Item[] = saved.filter((m, i) => saved.findIndex((x) => x.id === m.id) === i).map((m) => ({ ...m, key: m.client_id ?? m.id }));
    for (const item of outbox) {
      if (savedClients.has(item.clientId) || seen.has(item.clientId)) continue;
      list.push({
        id: item.clientId, key: item.clientId, from: 'me', text: item.text, at: item.at, provider: 'app', status: null, hold: null, context: item.context,
        reply_to: null, client_id: item.clientId, attachments: [], delivery: item.state, error: item.error,
      });
    }
    return list;
  }, [older, thread?.messages, outbox]);

  const groups = useMemo(() => groupChatMessages(items), [items]);
  const hasMore = olderMore ?? thread?.has_more ?? false;

  // ── Scrolling: anchored to the bottom, a button for news while scrolled up.
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [unseen, setUnseen] = useState(0);
  const lastAgentKey = useRef<string | null>(null);
  const firstPaint = useRef(true);
  const scrollToBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    atBottom.current = true;
    setUnseen(0);
  }, []);
  useEffect(() => { firstPaint.current = true; lastAgentKey.current = null; }, [agentId]);
  useLayoutEffect(() => {
    if (!items.length) return;
    const newestAgent = [...items].reverse().find((m) => m.from !== 'me')?.key ?? null;
    const newAnswer = !firstPaint.current && newestAgent !== lastAgentKey.current && newestAgent !== null;
    lastAgentKey.current = newestAgent;
    if (firstPaint.current || atBottom.current) {
      firstPaint.current = false;
      scrollToBottom(false);
    } else if (newAnswer) {
      setUnseen((n) => n + 1);
    }
  }, [items, scrollToBottom]);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM;
    if (atBottom.current) setUnseen(0);
  };

  // ── Read and seen: while this conversation is on screen.
  const newestAnswerAt = useMemo(() => [...items].reverse().find((m) => m.from !== 'me' && !m.delivery)?.at ?? null, [items]);
  const readAt = thread?.read_at ?? null;
  const loaded = !!thread;
  useEffect(() => {
    // Only when something new is unread: marking read is itself a change live sync hears.
    if (!loaded || document.visibilityState !== 'visible') return;
    if (newestAnswerAt && (!readAt || newestAnswerAt > readAt)) void markAppChatRead(agentId);
  }, [agentId, loaded, readAt, newestAnswerAt]);
  useEffect(() => {
    // On screen: a quiet heartbeat (kept out of live sync), so answers stay here instead of also going to the person's chat app.
    const visible = () => document.visibilityState === 'visible';
    if (visible()) void markAppChatRead(agentId, true);
    const timer = window.setInterval(() => { if (visible()) void markAppChatRead(agentId, true); }, APP_CHAT_SEEN_EVERY_MS);
    const onVisible = () => { if (visible()) void markAppChatRead(agentId, true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [agentId]);

  // ── Working: while the agent holds one of yours, or shows typing.
  const [now, setNow] = useState(() => Date.now());
  const workingUntil = thread?.working_until ? Date.parse(thread.working_until) : 0;
  useEffect(() => {
    if (!(workingUntil > Date.now())) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(workingUntil - Date.now() + 50, 60_000));
    return () => window.clearTimeout(timer);
  }, [workingUntil, now]);
  const working = workingUntil > now;
  // How your newest message stands: the typing bubble from Send until the answer lands, or why it waits.
  const wait = useMemo(() => chatWait({ messages: items, working, agent, now }), [items, working, agent, now]);
  // Unclaimed dots end APP_CHAT_UNCLAIMED_TYPING_MS after you send: one timer to that moment.
  const newestMineAt = useMemo(() => [...items].reverse().find((m) => m.from === 'me')?.at ?? null, [items]);
  useEffect(() => {
    if (wait?.kind !== 'typing' || wait.claimed || !newestMineAt) return;
    const left = Date.parse(newestMineAt) + APP_CHAT_UNCLAIMED_TYPING_MS - Date.now();
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, left) + 50);
    return () => window.clearTimeout(timer);
  }, [wait, newestMineAt]);
  const waitKind = wait?.kind ?? null;
  // When the dots go (the answer landed), they fade out for a moment rather than vanish.
  const [leavingTyping, setLeavingTyping] = useState(false);
  const wasTyping = useRef(false);
  useEffect(() => {
    const typing = waitKind === 'typing';
    if (wasTyping.current && !typing && !waitKind) {
      setLeavingTyping(true);
      const timer = window.setTimeout(() => setLeavingTyping(false), 160);
      wasTyping.current = false;
      return () => window.clearTimeout(timer);
    }
    wasTyping.current = typing;
  }, [waitKind]);
  useLayoutEffect(() => { if (waitKind && atBottom.current) scrollToBottom(true); }, [waitKind, scrollToBottom]);

  const showOlder = async () => {
    const first = items.find((m) => !m.delivery);
    if (!first) return;
    setLoadingOlder(true);
    try {
      const page = await workspaceApi<AppChatThread>(`/api/workspace/app-chat/conversations/${agentId}?before=${first.id}`);
      const el = scroller.current;
      const before = el ? el.scrollHeight - el.scrollTop : 0;
      setOlder((current) => [...page.messages, ...current]);
      setOlderMore(page.has_more);
      requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - before; });
    } finally {
      setLoadingOlder(false);
    }
  };

  const empty = !loading && !failed && items.length === 0;

  return (
    <div className="relative flex h-full min-h-0 flex-col">
      <div ref={scroller} onScroll={onScroll} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2 pt-3 sm:px-5" aria-live="polite" aria-relevant="additions">
        {loading && outbox.length === 0 && <ThreadSkeleton />}
        {failed && !thread && (
          <EmptyState variant="error" compact title="This conversation did not load" description="Check your connection and try again." onRetry={reload} />
        )}
        {empty && agent && <AgentIntro agent={agent} examples={thread?.examples ?? []} onPick={(text) => sendAppChat(agentId, text, context ?? null)} />}
        {hasMore && (
          <div className="mb-3 flex justify-center">
            <Button variant="ghost" size="sm" onClick={() => void showOlder()} disabled={loadingOlder}>{loadingOlder ? 'Loading' : 'Show earlier messages'}</Button>
          </div>
        )}
        <ol className="space-y-3">
          {groups.map((group) => (
            <li key={group.key}>
              {group.day && <DayLabel day={group.day} />}
              {group.from === 'app'
                ? <AppLine message={group.messages[0]} onNavigate={onNavigate} />
                : <Group from={group.from} messages={group.messages} agent={agent} onNavigate={onNavigate} />}
            </li>
          ))}
        </ol>
        {wait && agent && (
          <WaitRow
            agent={agent}
            wait={wait}
            // Try again sends the same words and what they were about as a new request; the old one stays as it was.
            onRetry={() => {
              const mine = [...items].reverse().find((m) => m.from === 'me');
              if (mine) { sendAppChat(agentId, mine.text, mine.context ?? null); requestAnimationFrame(() => scrollToBottom(true)); }
            }}
          />
        )}
        {!wait && agent && leavingTyping && <TypingBubble agent={agent} claimed={false} leaving />}
      </div>

      {unseen > 0 && (
        <div className="pointer-events-none absolute inset-x-0 flex justify-center" style={{ bottom: 'var(--composer-height, 96px)' }}>
          <Button variant="secondary" size="sm" className="pointer-events-auto mb-2 shadow-[var(--shadow-overlay)]" icon={<ArrowDown size={14} />} onClick={() => scrollToBottom(true)}>
            New messages
          </Button>
        </div>
      )}

      <Composer
        agent={agent}
        away={wait?.kind === 'away' || items[items.length - 1]?.from === 'app'}
        context={context ?? null}
        onClearContext={onClearContext}
        autoFocus={autoFocus}
        onSend={(text) => { sendAppChat(agentId, text, context ?? null); requestAnimationFrame(() => scrollToBottom(true)); }}
      />
    </div>
  );
}

// ── Pieces ───────────────────────────────────────────────────────────────

function ThreadSkeleton() {
  return (
    <div className="space-y-4 py-2" aria-hidden="true">
      <div className="h-10 w-2/3 animate-pulse rounded-2xl bg-white/[0.05]" />
      <div className="ml-auto h-8 w-1/2 animate-pulse rounded-2xl bg-white/[0.05]" />
      <div className="h-16 w-3/4 animate-pulse rounded-2xl bg-white/[0.05]" />
    </div>
  );
}

function DayLabel({ day }: { day: string }) {
  const [y, m, d] = day.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const label = same(date, today) ? 'Today' : same(date, yesterday) ? 'Yesterday' : formatDay(date);
  return (
    <div className="my-3 flex items-center gap-3" role="separator" aria-label={label}>
      <span className="h-px flex-1 bg-white/[0.06]" />
      <GroupLabel as="span" className="">{label}</GroupLabel>
      <span className="h-px flex-1 bg-white/[0.06]" />
    </div>
  );
}

/** A line the app itself said (held, not available, asks its managers first). */
function AppLine({ message, onNavigate }: { message: AppChatMessageView; onNavigate?: () => void }) {
  // With a link, the path on its last line is the link: the words alone are shown.
  const words = message.link ? noticeParts(message.text).text : message.text;
  return (
    <p className="mx-auto max-w-[85%] text-center text-xs leading-relaxed text-zinc-400">
      {words}
      {message.link && (
        <>
          {' '}
          <Link href={message.link.path} onClick={onNavigate} className="whitespace-nowrap font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-500">
            {message.link.label}
          </Link>
        </>
      )}
    </p>
  );
}

function Group({ from, messages, agent, onNavigate }: { from: 'me' | 'agent'; messages: Item[]; agent: AppChatAgent | null; onNavigate?: () => void }) {
  const mine = from === 'me';
  const last = messages[messages.length - 1];
  const channel = messages.find((m) => m.provider !== 'app')?.provider ?? null;
  return (
    <div className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
      {!mine && agent && <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" className="mb-5" />}
      <div className={`flex min-w-0 max-w-[min(85%,44rem)] flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
        {messages.map((message, index) => (
          <Bubble key={message.key} message={message} mine={mine} first={index === 0} last={index === messages.length - 1} onNavigate={onNavigate} />
        ))}
        <GroupMeta mine={mine} last={last} channel={channel} agentName={agent?.name ?? null} />
      </div>
    </div>
  );
}

/** Under a group: who and when, the channel when it was not the app, and for your newest message how it stands. */
function GroupMeta({ mine, last, channel, agentName }: { mine: boolean; last: Item; channel: string | null; agentName: string | null }) {
  const state = last.delivery === 'sending' ? 'Sending'
    : last.delivery === 'failed' ? 'Not sent'
      : mine && last.hold === 'approval' ? 'Needs approval'
      : mine && last.status === 'not_sent' ? 'Not sent'
        : mine && last.status === 'waiting' ? 'Sent'
          : null;
  return (
    <div className={`flex items-center gap-1.5 px-1 text-[11px] text-zinc-500 ${mine ? 'flex-row-reverse' : ''}`}>
      {!mine && agentName && <span className="font-medium text-zinc-400">{agentName}</span>}
      <time dateTime={last.at} className="tabular-nums">{formatTime(last.at)}</time>
      {channel && (
        <span className="inline-flex items-center gap-1">
          <ProviderLogo provider={channel} size="xs" decorative />
          <span>via {chatProviderLabel(channel)}</span>
        </span>
      )}
      {state && <span className={last.delivery === 'failed' || state === 'Not sent' ? 'text-red-300' : ''}>{state}</span>}
      {last.delivery === 'failed' && (
        <>
          <button type="button" onClick={() => retryAppChat(last.key)} className="inline-flex items-center gap-1 rounded px-1 font-medium text-zinc-300 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            <RefreshCw size={11} aria-hidden="true" /> Retry
          </button>
          <button type="button" onClick={() => discardAppChat(last.key)} className="rounded px-1 text-zinc-400 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
            Remove
          </button>
        </>
      )}
    </div>
  );
}

const BUBBLE_MINE = 'bg-brand-500/[0.22] text-zinc-100 ring-1 ring-inset ring-brand-400/20';
const BUBBLE_AGENT = 'bg-white/[0.05] text-zinc-200 ring-1 ring-inset ring-white/[0.07]';

/** Answer prose, a touch tighter inside a bubble. */
const BUBBLE_PROSE = `${MARKDOWN_PROSE} [&_a[href^='/']]:rounded-md [&_a[href^='/']]:bg-white/[0.06] [&_a[href^='/']]:px-1.5 [&_a[href^='/']]:py-px [&_a[href^='/']]:no-underline [&_a[href^='/']]:text-zinc-100 [&_a[href^='/']:hover]:bg-white/[0.1]`;

function Bubble({ message, mine, first, last, onNavigate }: { message: Item; mine: boolean; first: boolean; last: boolean; onNavigate?: () => void }) {
  const router = useRouter();
  const questions = useOpenQuestions();
  const html = useMemo(() => (mine ? '' : markdownToHtml(internalLinks(message.text))), [mine, message.text]);
  const pointsAt = useMemo(() => {
    if (mine) return [];
    const ids = new Set(idsIn(message.text));
    return questions.filter((q) => ids.has(q.id.toLowerCase()));
  }, [mine, message.text, questions]);
  // A tight stack: the corners between bubbles of one group are small.
  const shape = mine
    ? `rounded-2xl ${first ? '' : 'rounded-tr-md'} ${last ? 'rounded-br-md' : 'rounded-br-md'}`
    : `rounded-2xl ${first ? '' : 'rounded-tl-md'} ${last ? 'rounded-bl-md' : 'rounded-bl-md'}`;
  const openInApp = (event: React.MouseEvent<HTMLDivElement>) => {
    const anchor = (event.target as HTMLElement).closest('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href') ?? '';
    const url = (() => { try { return new URL(href, window.location.origin); } catch { return null; } })();
    if (!url || url.origin !== window.location.origin) return;
    event.preventDefault();
    router.push(`${url.pathname}${url.search}`);
    onNavigate?.();
  };
  return (
    <div className="group/bubble flex min-w-0 max-w-full flex-col gap-1.5">
      {message.context && first && <ContextTag context={message.context} mine={mine} />}
      <Tooltipless at={message.at} mine={mine}>
        <div
          tabIndex={0}
          className={`min-w-0 max-w-full px-3.5 py-2 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${shape} ${mine ? BUBBLE_MINE : BUBBLE_AGENT} ${message.delivery === 'sending' ? 'opacity-70' : ''} ${message.delivery === 'failed' ? 'ring-red-400/40' : ''}`}
        >
          {mine
            ? <p className="whitespace-pre-wrap break-words">{message.text}</p>
            // Links inside are real anchors; this only routes the ones into the app.
            : <div className={`${BUBBLE_PROSE} text-zinc-200`} onClick={openInApp} dangerouslySetInnerHTML={{ __html: html }} />}
          {message.attachments.length > 0 && (
            <p className="mt-1 text-xs text-zinc-400">{message.attachments.map((file) => file.name ?? file.kind).join(', ')}</p>
          )}
        </div>
      </Tooltipless>
      {pointsAt.map((question) => (
        <div key={question.id} className="w-full min-w-[260px] max-w-full">
          <QuestionCard question={question} variant="card" dense />
        </div>
      ))}
    </div>
  );
}

/** The exact time beside a bubble, shown on hover, focus or tap (never a native title). */
function Tooltipless({ at, mine, children }: { at: string; mine: boolean; children: React.ReactNode }) {
  return (
    <div className={`flex items-center gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
      {children}
      <time dateTime={at} className="hidden flex-shrink-0 whitespace-nowrap text-[11px] tabular-nums text-zinc-500 opacity-0 transition-opacity group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 sm:block" aria-label={formatFull(at)}>
        {formatTime(at)}
      </time>
    </div>
  );
}

/** Links an agent writes to the app's own address read as links in place. */
function internalLinks(text: string): string {
  if (typeof window === 'undefined') return text;
  const origin = window.location.origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return text.replace(new RegExp(`${origin}(/[^\\s)\\]]*)`, 'g'), '$1');
}

function ContextTag({ context, mine }: { context: AppChatContext; mine: boolean }) {
  const Icon = context.kind === 'task' ? CheckSquare : FolderKanban;
  return (
    <span className={`inline-flex max-w-full items-center gap-1.5 ${mine ? 'self-end' : 'self-start'} rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-zinc-400`}>
      <Icon size={11} aria-hidden="true" className="flex-shrink-0" />
      <span className="truncate">{contextLabel(context)}</span>
    </span>
  );
}

/** The agent's typing bubble: fades and grows in, and fades out when it goes (TypingRow keeps it a moment for that). */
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

const AWAY_WORDS: Record<Extract<AppChatWait, { kind: 'away' }>['why'], string> = {
  paused: 'is paused right now',
  on_hold: 'is on hold right now',
  getting_ready: 'is getting ready',
  offline: 'is offline right now',
};

/**
 * Under your newest message: the agent's typing bubble from the moment you
 * send until its answer lands, as in any messaging app; or, when it truly
 * cannot answer now, one plain line saying so (it answers when it is back).
 */
function WaitRow({ agent, wait, onRetry }: { agent: AppChatAgent; wait: AppChatWait; onRetry: () => void }) {
  if (wait.kind === 'unanswered') {
    return (
      <div className="animate-fadeIn mt-3 flex items-center gap-2" role="status">
        <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" {...chatPresence(agent)} />
        <p className="min-w-0 text-xs leading-relaxed text-zinc-400">{agent.name} couldn&apos;t answer this.</p>
        <Button variant="ghost" size="sm" icon={<RefreshCw size={13} />} onClick={onRetry}>Try again</Button>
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

/** The first look at an agent: who it is and three ways to start. */
function AgentIntro({ agent, examples, onPick }: { agent: AppChatAgent; examples: string[]; onPick: (text: string) => void }) {
  return (
    <div className="flex min-h-full flex-col items-center justify-center px-2 py-8 text-center">
      <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="lg" {...chatPresence(agent)} />
      <h3 className="mt-3 text-base font-semibold text-white">{agent.name}</h3>
      <p className="mt-0.5 text-xs text-zinc-400">{agent.role ?? (agent.kind === 'assistant' ? 'Your assistant' : 'Company AI')}{agent.state_words ? ` · ${agent.state_words}` : ''}</p>
      <p className="mt-3 max-w-xs text-sm text-zinc-400">
        {agent.kind === 'assistant'
          ? 'Ask about your work, or have it remember and remind. It answers right here.'
          : `Ask ${agent.name} anything it can help with. It answers right here, for you.`}
      </p>
      {examples.length > 0 && (
        <ul className="mt-5 w-full max-w-sm space-y-2">
          {examples.slice(0, 3).map((example) => (
            <li key={example}>
              <button
                type="button"
                onClick={() => onPick(example)}
                className="w-full rounded-xl bg-white/[0.03] px-3.5 py-2.5 text-left text-sm text-zinc-300 ring-1 ring-inset ring-white/[0.07] transition-colors hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {example}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

// ── The composer ─────────────────────────────────────────────────────────

function Composer({ agent, away, context, onClearContext, onSend, autoFocus }: {
  agent: AppChatAgent | null;
  /** The thread already says the agent is away (the line under your message, or the app's own notice). */
  away: boolean;
  context: AppChatContext | null;
  onClearContext?: () => void;
  onSend: (text: string) => void;
  autoFocus: boolean;
}) {
  const [text, setText] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const trimmed = text.trim();
  const tooLong = trimmed.length > APP_CHAT_TEXT_MAX;
  const send = () => {
    if (!trimmed || tooLong || !agent) return;
    onSend(trimmed);
    setText('');
    box.current?.focus();
  };
  useEffect(() => { if (autoFocus) box.current?.focus(); }, [autoFocus, agent?.id]);
  // The "New messages" button sits just above the composer, whatever its height.
  useLayoutEffect(() => {
    const el = holder.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const parent = el.parentElement;
    const observer = new ResizeObserver(() => parent?.style.setProperty('--composer-height', `${el.offsetHeight}px`));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const quiet = agent && !away && agent.state !== 'ready' && agent.state !== 'working' ? agent.state_words : null;
  return (
    <div ref={holder} className="flex-shrink-0 border-t border-white/[0.06] px-4 pb-4 pt-3 sm:px-5">
      {(context || quiet) && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {context && (
            <span className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-white/[0.04] py-0.5 pl-1.5 pr-0.5 text-xs font-medium text-zinc-300 ring-1 ring-inset ring-white/[0.07]">
              {context.kind === 'task' ? <CheckSquare size={12} aria-hidden="true" className="flex-shrink-0 text-zinc-400" /> : <FolderKanban size={12} aria-hidden="true" className="flex-shrink-0 text-zinc-400" />}
              <span className="truncate">{contextLabel(context)}</span>
              {onClearContext && (
                <button type="button" onClick={onClearContext} aria-label={`Stop asking about ${context.name}`} className="rounded p-0.5 text-zinc-500 hover:bg-white/[0.06] hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
                  <X size={12} aria-hidden="true" />
                </button>
              )}
            </span>
          )}
          {quiet && agent && <span className="text-xs text-zinc-400">{agent.name}: {quiet.toLowerCase()}. It gets your message when it&apos;s back.</span>}
        </div>
      )}
      <form
        className="flex items-end gap-2"
        onSubmit={(event) => { event.preventDefault(); send(); }}
      >
        <Textarea
          ref={box}
          aria-label={agent ? `Message ${agent.name}` : 'Message'}
          placeholder={agent ? `Message ${agent.name}` : 'Message'}
          value={text}
          onChange={setText}
          rows={1}
          autoResize
          maxHeight={176}
          className="min-w-0 flex-1"
          error={tooLong ? `At most ${APP_CHAT_TEXT_MAX} characters` : undefined}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              send();
            }
          }}
        />
        <Button type="submit" variant="primary" aria-label="Send" disabled={!trimmed || tooLong || !agent} className="h-9 w-9 flex-shrink-0 px-0!">
          <ArrowUp size={16} aria-hidden="true" />
        </Button>
      </form>
    </div>
  );
}
