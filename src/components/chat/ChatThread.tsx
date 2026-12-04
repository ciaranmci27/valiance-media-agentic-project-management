'use client';

import { forwardRef, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ArrowDown, ChevronDown, ChevronUp, RefreshCw, Search, X } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { appChatThreadRead, useOpenQuestions } from '@/lib/reads';
import { useAuth } from '@/lib/auth-context';
import { workspaceApi } from '@/lib/agent-workspace';
import { formatDay, formatFull, formatTime } from '@/lib/time-format';
import {
  APP_CHAT_SEEN_EVERY_MS, APP_CHAT_UNCLAIMED_TYPING_MS, chatWait, noticeParts, groupChatMessages, idsIn, plainPreview,
  type AppChatAgent, type AppChatAroundPage, type AppChatContext, type AppChatMessageView, type AppChatRef, type AppChatSearchHit, type AppChatThread, type AppChatWait,
} from '@/lib/chat/app-chat';
import { discardAppChat, markAppChatRead, retryAppChat, sendAppChat, useOutbox } from '@/lib/chat/app-chat-client';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { CountBadge } from '@/components/ui/CountBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { IconButton } from '@/components/ui/IconButton';
import { ProviderLogo } from '@/components/ui/ProviderLogo';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { QuestionCard } from '@/components/questions/QuestionCard';
import { chatProviderLabel } from '@/lib/chat/types';
import { chatPresence } from './chat-ui';
import { Composer, type ComposerHandle } from './Composer';
import { ChatMarkdown, copyText } from './ChatMarkdown';
import { ActionSheet, HoverActions, messageActions, useActionSheet, useLongPress } from './MessageActions';
import { AttachButton, AttachTray, ChatDropZone, MessageFiles } from './Attachments';
import { addChatFiles, takeChatFiles, trayStatus, useChatTray } from '@/lib/chat/app-files-client';
import { APP_CHAT_FILES_GONE } from '@/lib/chat/app-files-shared';
import { RefCards } from './RefCard';
import { RefIcon } from './RefPicker';

/**
 * One conversation with an agent, as an IM thread: grouped bubbles per
 * sender (yours on the right in the brand tint, the agent's on the left on
 * glass, lines the app itself says centred), day labels, the channel each
 * came through when it was not the app, the agent's answers as safe
 * Markdown whose links into the app open in place, cards for the tasks and
 * projects an answer points at, a question or approval it points at as the
 * one question card (Approve, Reject, answer), a working row while it holds
 * your message, and the composer (@ to mention, / for actions). Each message
 * can be copied or quoted (hover bar, or a long press on a phone). Anchored
 * to the bottom; scrolled up more than a screen, Jump to latest shows how
 * many answers came since. Search finds a message in this conversation and
 * brings it into view. Shared by the Ask panel and AI > Chats.
 */

type Item = AppChatMessageView & { delivery?: 'sending' | 'failed'; error?: string; key: string };

const NEAR_BOTTOM = 96;

const byTime = (a: AppChatMessageView, b: AppChatMessageView) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1);

export function ChatThread({ agentId, agentHint, context, pageContext, onClearContext, autoFocus = false, onNavigate, onOpenRecord, searchOpen = false, onSearchClose }: {
  agentId: string;
  /** The agent as the list already knows it, to paint the header and empty state before the thread loads. */
  agentHint?: AppChatAgent | null;
  /** What the next message is about from the start (opened from it with Ask AI): a chip already added. */
  context?: AppChatContext | null;
  /** The task or project on screen: offered as a dashed chip. */
  pageContext?: AppChatContext | null;
  onClearContext?: () => void;
  autoFocus?: boolean;
  /** A link into the app was opened (the panel may stay over the page it opens). */
  onNavigate?: () => void;
  /** A card's Open was used: the record opens in its own side panel (the Ask panel steps aside). */
  onOpenRecord?: () => void;
  /** The header's search is open. */
  searchOpen?: boolean;
  onSearchClose?: () => void;
}) {
  const { teamMemberId } = useAuth();
  const { data: thread, loading, failed, reload } = useRead(appChatThreadRead(agentId));
  const outbox = useOutbox(agentId);
  const agent = thread?.agent ?? agentHint ?? null;
  const [older, setOlder] = useState<AppChatMessageView[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** Showing a stretch of older history that does not reach the newest (a search hit far back). */
  const [windowed, setWindowed] = useState(false);
  useEffect(() => { setOlder([]); setOlderMore(null); setWindowed(false); }, [agentId]);
  const composer = useRef<ComposerHandle>(null);

  const items: Item[] = useMemo(() => {
    const merged = windowed ? [...older] : [...older, ...(thread?.messages ?? [])];
    const unique = [...new Map(merged.map((m) => [m.id, m])).values()].sort(byTime);
    const seen = new Set(unique.map((m) => m.id));
    const savedClients = new Set(unique.map((m) => m.client_id).filter(Boolean));
    const list: Item[] = unique.map((m) => ({ ...m, refs: m.refs ?? [], quote_of: m.quote_of ?? null, key: m.client_id ?? m.id }));
    if (windowed) return list;
    for (const item of outbox) {
      if (savedClients.has(item.clientId) || seen.has(item.clientId)) continue;
      list.push({
        id: item.clientId, key: item.clientId, from: 'me', text: item.text, at: item.at, provider: 'app', status: null, hold: null, context: item.context,
        refs: item.refs, quote_of: item.quoteOf, reply_to: null, client_id: item.clientId, attachments: item.previews ?? [], delivery: item.state, error: item.error,
      });
    }
    return list;
  }, [older, thread?.messages, outbox, windowed]);

  const groups = useMemo(() => groupChatMessages(items), [items]);
  const hasMore = olderMore ?? thread?.has_more ?? false;

  // ── Scrolling: anchored to the bottom; Jump to latest once more than a screen up.
  const scroller = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const [farUp, setFarUp] = useState(false);
  const [unseen, setUnseen] = useState(0);
  const lastAgentKey = useRef<string | null>(null);
  const firstPaint = useRef(true);
  const [announce, setAnnounce] = useState('');
  const scrollToBottom = useCallback((smooth = false) => {
    const el = scroller.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    atBottom.current = true;
    setUnseen(0);
    setFarUp(false);
  }, []);
  useEffect(() => { firstPaint.current = true; lastAgentKey.current = null; }, [agentId]);
  useLayoutEffect(() => {
    if (!items.length || windowed) return;
    const newest = [...items].reverse().find((m) => m.from !== 'me');
    const newestAgent = newest?.key ?? null;
    const newAnswer = !firstPaint.current && newestAgent !== lastAgentKey.current && newestAgent !== null;
    lastAgentKey.current = newestAgent;
    // A screen reader hears a new answer once (the log itself stays quiet: your own words are not read back).
    if (newAnswer && newest && newest.from === 'agent') setAnnounce(`${agent?.name ?? 'Agent'}: ${plainPreview(newest.text).slice(0, 240)}`);
    if (firstPaint.current || atBottom.current) {
      firstPaint.current = false;
      scrollToBottom(false);
    } else if (newAnswer) {
      setUnseen((n) => n + 1);
    }
  }, [items, scrollToBottom, windowed, agent?.name]);
  // The box growing (a long message, chips, the keyboard) keeps the newest in view when you were there.
  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    let height = el.clientHeight;
    const observer = new ResizeObserver(() => {
      if (el.clientHeight === height) return;
      height = el.clientHeight;
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    atBottom.current = distance < NEAR_BOTTOM && !windowed;
    setFarUp(windowed || distance > el.clientHeight);
    if (atBottom.current) setUnseen(0);
  };
  const jumpToLatest = () => {
    if (windowed) {
      setOlder([]);
      setOlderMore(null);
      setWindowed(false);
      firstPaint.current = true;
      return;
    }
    scrollToBottom(true);
  };

  // ── Read and seen: while this conversation is on screen.
  const newestAnswerAt = useMemo(() => [...items].reverse().find((m) => m.from !== 'me' && !m.delivery)?.at ?? null, [items]);
  const readAt = thread?.read_at ?? null;
  const loaded = !!thread;
  useEffect(() => {
    // Only when something new is unread: marking read is itself a change live sync hears.
    if (!loaded || windowed || document.visibilityState !== 'visible') return;
    if (newestAnswerAt && (!readAt || newestAnswerAt > readAt)) void markAppChatRead(agentId);
  }, [agentId, loaded, readAt, newestAnswerAt, windowed]);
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
  const wait = useMemo(() => (windowed ? null : chatWait({ messages: items, working, agent, now })), [items, working, agent, now, windowed]);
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

  // ── Search in this conversation: a hit on screen is scrolled to; one further back is loaded around it.
  const [flash, setFlash] = useState<string | null>(null);
  const reveal = useCallback(async (messageId: string) => {
    const show = () => {
      const el = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${messageId}"]`);
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      atBottom.current = false;
      setFlash(messageId);
      window.setTimeout(() => setFlash((current) => (current === messageId ? null : current)), 1700);
      return true;
    };
    if (show()) return;
    const page = await workspaceApi<AppChatAroundPage>(`/api/workspace/app-chat/conversations/${agentId}?around=${messageId}`);
    setOlder(page.messages);
    setOlderMore(page.has_more);
    setWindowed(page.has_newer);
    firstPaint.current = false;
    atBottom.current = false;
    requestAnimationFrame(() => requestAnimationFrame(() => { show(); setFarUp(true); }));
  }, [agentId]);

  const [composerRefs, setComposerRefs] = useState<AppChatRef[]>([]);
  const trayFiles = useChatTray(agentId);
  const trayState = trayStatus(trayFiles);
  const empty = !loading && !failed && items.length === 0;
  const pageRef = useMemo<AppChatRef | null>(() => (pageContext ? { ...pageContext, agent_can_open: true } : null), [pageContext]);
  const initialRef = useMemo<AppChatRef | null>(() => (context ? { ...context, agent_can_open: true } : null), [context]);
  const about = composerRefs.find((ref) => ref.kind === 'task' || ref.kind === 'project') ?? null;
  const quote = useCallback((message: Item) => composer.current?.quote({ id: message.id, text: message.text }), []);

  return (
    <ChatDropZone agentId={agent?.id ?? null} agentName={agent?.name ?? null} className="relative flex h-full min-h-0 flex-col">
      {searchOpen && <ThreadSearch agentId={agentId} onPick={(id) => void reveal(id)} onClose={() => onSearchClose?.()} />}
      <div
        ref={scroller}
        onScroll={onScroll}
        role="log"
        aria-live="off"
        aria-label={agent ? `Conversation with ${agent.name}` : 'Conversation'}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2 pt-3 sm:px-5"
      >
        {loading && outbox.length === 0 && <ThreadSkeleton />}
        {failed && !thread && (
          <EmptyState variant="error" compact title="This conversation did not load" description="Check your connection and try again." onRetry={reload} />
        )}
        {empty && agent && (
          <AgentIntro
            agent={agent}
            examples={about ? [`What's the latest on "${about.name}"?`, ...(thread?.examples ?? [])] : thread?.examples ?? []}
            onPick={(text) => composer.current?.sendNow(text)}
          />
        )}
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
                : <Group from={group.from} messages={group.messages} agent={agent} onNavigate={onNavigate} onOpenRecord={onOpenRecord} onQuote={quote} flash={flash} />}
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
              // With files, the same stored files go again (the server says "Attach the files again to retry" when one is gone).
              if (mine) {
                sendAppChat(agentId, mine.text, mine.context ?? null, {
                  refs: mine.refs, quoteOf: mine.quote_of, ...(mine.attachments.length ? { retryOf: mine.id, previews: mine.attachments } : {}),
                });
                requestAnimationFrame(() => scrollToBottom(true));
              }
            }}
          />
        )}
        {!wait && agent && leavingTyping && <TypingBubble agent={agent} claimed={false} leaving />}
        {windowed && (
          <p className="mt-4 text-center text-xs text-zinc-500">Older messages. Newer ones are below Jump to latest.</p>
        )}
      </div>
      <p className="sr-only" role="status" aria-live="polite">{announce}</p>

      {(farUp || unseen > 0) && (
        <div className="pointer-events-none absolute right-4 sm:right-5" style={{ bottom: 'calc(var(--composer-height, 96px) + 12px)' }}>
          <span className="pointer-events-auto relative inline-flex rounded-full bg-surface-overlay shadow-[var(--shadow-overlay)] ring-1 ring-inset ring-white/[0.08]">
            <IconButton icon={<ArrowDown />} label={unseen > 0 ? `Jump to latest, ${unseen} new` : 'Jump to latest'} tooltipPosition="left" onClick={jumpToLatest} className="rounded-full" />
            <CountBadge count={unseen} label={`${unseen} new ${unseen === 1 ? 'message' : 'messages'}`} placement="icon" />
          </span>
        </div>
      )}

      <Composer
        ref={composer}
        agent={agent}
        memberId={teamMemberId}
        away={wait?.kind === 'away' || items[items.length - 1]?.from === 'app'}
        initialRef={initialRef}
        pageRef={pageRef}
        onClearContext={onClearContext}
        onRefsChange={setComposerRefs}
        autoFocus={autoFocus}
        tray={<AttachTray agentId={agent?.id ?? null} />}
        attach={<AttachButton agentId={agent?.id ?? null} />}
        files={{ count: trayFiles.length, ready: trayState.ready, blocked: trayState.uploading || trayState.failed }}
        onFiles={(files) => { if (agent) addChatFiles(agent.id, files, { pasted: true }); }}
        onSend={({ text, refs, quoteOf }) => {
          // Every file is uploaded (Send waits otherwise): they go with this message and leave the tray.
          const attached = takeChatFiles(agentId);
          if (!attached) return;
          if (windowed) jumpToLatest();
          sendAppChat(agentId, text, null, { refs, quoteOf, ...attached });
          requestAnimationFrame(() => scrollToBottom(true));
        }}
      />
    </ChatDropZone>
  );
}

// ── Search ───────────────────────────────────────────────────────────────

/** Search in this conversation: newest match first, Up for older, Down for newer, each brought into view. */
function ThreadSearch({ agentId, onPick, onClose }: { agentId: string; onPick: (messageId: string) => void; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ q: string; hits: AppChatSearchHit[] } | null>(null);
  const [index, setIndex] = useState(0);
  const term = query.trim();
  useEffect(() => {
    if (term.length < 2) return;
    const timer = window.setTimeout(() => {
      workspaceApi<{ results: AppChatSearchHit[] }>(`/api/workspace/app-chat/search?q=${encodeURIComponent(term)}&agent_id=${agentId}`)
        .then((data) => { setFound({ q: term, hits: data.results.filter((hit) => hit.agent.id === agentId) }); setIndex(0); if (data.results[0]) onPick(data.results[0].message.id); })
        .catch(() => setFound({ q: term, hits: [] }));
    }, 250);
    return () => window.clearTimeout(timer);
    // onPick is stable for this conversation; a new term searches again.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [term, agentId]);
  const hits = found?.q === term ? found.hits : [];
  const go = (next: number) => {
    if (!hits.length) return;
    const at = (next + hits.length) % hits.length;
    setIndex(at);
    onPick(hits[at].message.id);
  };
  const status = term.length < 2 ? '' : found?.q !== term ? 'Searching' : hits.length ? `${index + 1} of ${hits.length}` : 'No matches';
  return (
    <div className="flex flex-shrink-0 items-center gap-1.5 border-b border-white/[0.06] px-3 py-2 sm:px-4">
      <TextInput
        aria-label="Search this conversation"
        placeholder="Search this conversation"
        value={query}
        onChange={setQuery}
        leftIcon={Search}
        size="sm"
        autoFocus
        className="min-w-0 flex-1"
        inputClassName="max-sm:text-base"
        onKeyDown={(event) => {
          if (event.key === 'Enter') { event.preventDefault(); go(event.shiftKey ? index - 1 : index + 1); }
          if (event.key === 'Escape') { event.preventDefault(); onClose(); }
        }}
      />
      <span className="min-w-[4.5rem] text-right text-[11px] tabular-nums text-zinc-400" role="status" aria-live="polite">{status}</span>
      <IconButton size="sm" icon={<ChevronUp />} label="Older match" disabled={hits.length < 2} onClick={() => go(index + 1)} />
      <IconButton size="sm" icon={<ChevronDown />} label="Newer match" disabled={hits.length < 2} onClick={() => go(index - 1)} />
      <IconButton size="sm" icon={<X />} label="Close search" onClick={onClose} />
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

function Group({ from, messages, agent, onNavigate, onOpenRecord, onQuote, flash }: {
  from: 'me' | 'agent'; messages: Item[]; agent: AppChatAgent | null; onNavigate?: () => void; onOpenRecord?: () => void; onQuote: (message: Item) => void; flash: string | null;
}) {
  const mine = from === 'me';
  const last = messages[messages.length - 1];
  const channel = messages.find((m) => m.provider !== 'app')?.provider ?? null;
  return (
    <div className={`flex items-end gap-2 ${mine ? 'justify-end' : 'justify-start'}`}>
      {!mine && agent && <AgentAvatar id={agent.id} name={agent.name} src={agent.avatar} tone={agent.avatar_tone} size="sm" className="mb-5" />}
      <div className={`flex min-w-0 max-w-[min(85%,44rem)] flex-col gap-1 ${mine ? 'items-end' : 'items-start'}`}>
        {messages.map((message, index) => (
          <Bubble
            key={message.key}
            message={message}
            mine={mine}
            first={index === 0}
            last={index === messages.length - 1}
            onNavigate={onNavigate}
            onOpenRecord={onOpenRecord}
            onQuote={message.delivery ? undefined : () => onQuote(message)}
            flash={flash === message.id}
          />
        ))}
        <GroupMeta mine={mine} last={last} channel={channel} agentName={agent?.name ?? null} />
      </div>
    </div>
  );
}

/** Under a group: who and when, the channel when it was not the app, and for your newest message how it stands. */
function GroupMeta({ mine, last, channel, agentName }: { mine: boolean; last: Item; channel: string | null; agentName: string | null }) {
  const state = last.delivery === 'sending' ? 'Sending'
    : last.delivery === 'failed' ? (last.error === APP_CHAT_FILES_GONE ? `Not sent. ${APP_CHAT_FILES_GONE}.` : 'Not sent')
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

/** Your words that start with a quote: the quoted lines and the rest. */
function splitQuote(text: string): { quote: string | null; rest: string } {
  const match = /^((?:>.*(?:\n|$))+)\n?/.exec(text);
  if (!match) return { quote: null, rest: text };
  return { quote: match[1].split('\n').map((line) => line.replace(/^>\s?/, '')).join('\n').trim(), rest: text.slice(match[0].length) };
}

function Bubble({ message, mine, first, last, onNavigate, onOpenRecord, onQuote, flash }: {
  message: Item; mine: boolean; first: boolean; last: boolean; onNavigate?: () => void; onOpenRecord?: () => void; onQuote?: () => void; flash: boolean;
}) {
  const questions = useOpenQuestions();
  const pointsAt = useMemo(() => {
    if (mine) return [];
    const ids = new Set(idsIn(message.text));
    return questions.filter((q) => ids.has(q.id.toLowerCase()));
  }, [mine, message.text, questions]);
  const questionIds = useMemo(() => new Set(pointsAt.map((q) => q.id.toLowerCase())), [pointsAt]);
  const sheet = useActionSheet();
  const longPress = useLongPress(sheet.show);
  const actions = useMemo(() => messageActions({ onCopy: () => void copyText(message.text, 'Message copied'), onQuote }), [message.text, onQuote]);
  const parts = useMemo(() => (mine ? splitQuote(message.text) : { quote: null, rest: message.text }), [mine, message.text]);
  // A tight stack: the corners between bubbles of one group are small.
  const shape = mine
    ? `rounded-2xl ${first ? '' : 'rounded-tr-md'} ${last ? 'rounded-br-md' : 'rounded-br-md'}`
    : `rounded-2xl ${first ? '' : 'rounded-tl-md'} ${last ? 'rounded-bl-md' : 'rounded-bl-md'}`;
  const tags: AppChatRef[] = message.refs.length ? message.refs : message.context ? [{ ...message.context, agent_can_open: true }] : [];
  return (
    <div className="group/bubble flex min-w-0 max-w-full flex-col gap-1.5" data-message-id={message.id}>
      {tags.length > 0 && first && <RefTags refs={tags} mine={mine} />}
      <MessageFiles messageId={message.delivery ? null : message.id} files={message.attachments} mine={mine} />
      {(message.text || !message.attachments.length) && <TimeBeside at={message.at} mine={mine} actions={message.delivery ? null : <HoverActions actions={actions} mine={mine} />}>
        <div
          tabIndex={0}
          {...longPress}
          className={`min-w-0 max-w-full select-text px-3.5 py-2 text-sm leading-relaxed outline-none focus-visible:ring-2 focus-visible:ring-brand-500 [-webkit-touch-callout:none] ${shape} ${mine ? BUBBLE_MINE : BUBBLE_AGENT} ${message.delivery === 'sending' ? 'opacity-70' : ''} ${message.delivery === 'failed' ? 'ring-red-400/40' : ''} ${flash ? 'chat-flash' : ''}`}
        >
          {parts.quote && (
            <p className="mb-1.5 line-clamp-4 whitespace-pre-wrap rounded-lg bg-white/[0.08] px-2.5 py-1.5 text-xs text-zinc-300">{parts.quote}</p>
          )}
          {mine
            ? <ChatMarkdown plain text={parts.rest} />
            : <ChatMarkdown text={message.text} onNavigate={onNavigate} />}
        </div>
      </TimeBeside>}
      {pointsAt.map((question) => (
        <div key={question.id} className="w-full min-w-[260px] max-w-full">
          <QuestionCard question={question} variant="card" dense />
        </div>
      ))}
      {!mine && <RefCards text={message.text} skip={questionIds} onOpen={onOpenRecord ?? onNavigate} />}
      {sheet.open && <ActionSheet text={message.text} actions={actions} onClose={sheet.close} />}
    </div>
  );
}

/** The exact time beside a bubble, and its actions, shown on hover or focus (never a native title). */
const TimeBeside = forwardRef<HTMLDivElement, { at: string; mine: boolean; actions: ReactNode; children: ReactNode }>(function TimeBeside({ at, mine, actions, children }, ref) {
  return (
    <div ref={ref} className={`flex items-center gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
      <div className="relative min-w-0 max-w-full">
        {children}
        {actions}
      </div>
      <time dateTime={at} className="hidden flex-shrink-0 whitespace-nowrap text-[11px] tabular-nums text-zinc-500 opacity-0 transition-opacity group-hover/bubble:opacity-100 group-focus-within/bubble:opacity-100 sm:block" aria-label={formatFull(at)}>
        {formatTime(at)}
      </time>
    </div>
  );
});

/** What your message was about, above it: one small tag per thing it pointed at. */
function RefTags({ refs, mine }: { refs: AppChatRef[]; mine: boolean }) {
  return (
    <span className={`flex max-w-full flex-wrap gap-1 ${mine ? 'justify-end self-end' : 'self-start'}`}>
      {refs.map((ref) => (
        <span key={`${ref.kind}:${ref.id}`} className="inline-flex max-w-full items-center gap-1.5 rounded-md bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-zinc-400">
          <RefIcon kind={ref.kind} size={11} />
          <span className="max-w-[12rem] truncate">{ref.name}</span>
        </span>
      ))}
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

/** The first look at an agent: who it is and three ways to start (the first about the page's task or project, when one is set). */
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
      <p className="mt-1 max-w-xs text-xs text-zinc-500">Type @ to point at a task, project or person, or / for quick actions.</p>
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
