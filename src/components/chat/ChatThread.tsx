'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, RefreshCw } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { appChatThreadRead, useOpenQuestions } from '@/lib/reads';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import { workspaceApi } from '@/lib/agent-workspace';
import { formatDay } from '@/lib/time-format';
import {
  APP_CHAT_SEEN_EVERY_MS, APP_CHAT_UNCLAIMED_TYPING_MS, chatWait, noticeParts, groupChatMessages,
  type AppChatAgent, type AppChatAroundPage, type AppChatContext, type AppChatMessageView, type AppChatQuoteView, type AppChatRef, type AppChatRefItem, type AppChatThread, type AppChatWait,
} from '@/lib/chat/app-chat';
import { markAppChatRead, sendAppChat, takeBackAppChat, useOutbox } from '@/lib/chat/app-chat-client';
import { findQuoteRange, joinPages, refsOfMessage, sortMessages } from '@/lib/chat/chat-ui';
import { openLink } from '@/lib/panels';
import { AgentAvatar } from '@/components/agent/AgentAvatar';
import { Button } from '@/components/ui/Button';
import { CountBadge } from '@/components/ui/CountBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { IconButton } from '@/components/ui/IconButton';
import { chatPresence } from './chat-ui';
import { Composer, type ChatPrefill, type ComposerHandle } from './Composer';
import { copyText } from './ChatMarkdown';
import { AttachButton, AttachTray, ChatDropZone } from './Attachments';
import { addChatFiles, restoreChatFiles, takeChatFiles, trayStatus, useChatTray } from '@/lib/chat/app-files-client';
import { BUBBLE_AGENT, itemKey, MessageGroup, quotable, type BubbleActions, type ThreadItem } from './MessageBubble';
import { ensureHighlightStyles, highlightsSupported, rangesIn, ThreadSearch } from './ThreadSearch';
import { SelectionQuote } from './SelectionQuote';
import { useThreadScroll } from './useThreadScroll';
import './chat.css';

/**
 * One conversation with an agent, as an IM thread: grouped bubbles per
 * sender (MessageBubble), day labels, lines the app itself says centred,
 * a working row while the agent holds your message, and the composer (@ to
 * mention, / for actions, quotes above the box). Shared by the Ask panel
 * and AI > Chats.
 *
 * - Refs: records an answer names are pills in its words; nothing clicked
 *   here navigates away (a task opens beside the chat).
 * - Quotes: select words in a message to quote them (SelectionQuote), or
 *   Quote a whole message (hover bar, long press, Q on a focused message);
 *   a sent quote jumps to its source and lights up the words.
 * - Search: Ctrl/Cmd+F while focus is in the conversation (ThreadSearch);
 *   pressing it again in the search field is the browser's own find.
 * - Keyboard: the message list is one tab stop; arrows move by message,
 *   Home and End to the oldest loaded and the newest, C copies, Q quotes,
 *   Enter or M reaches its actions, Escape returns to the message box.
 * - Data: the thread read refreshes with ?since (lib/reads.ts), so an agent
 *   typing never reloads it, and a message whose object did not change is
 *   never drawn again. Older history loads by itself near the top.
 */

const NO_REFS: ReadonlyMap<string, Readonly<Record<string, AppChatRefItem>>> = new Map();
const isFind = (event: React.KeyboardEvent | KeyboardEvent) => (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f';

export function ChatThread({ agentId, agentHint, context, pageContext, onClearContext, prefill = null, onPrefillUsed, autoFocus = false, searchOpen = false, onSearchOpen, onSearchClose }: {
  agentId: string;
  /** The agent as the list already knows it, to paint the header and empty state before the thread loads. */
  agentHint?: AppChatAgent | null;
  /** What the next message is about from the start (opened from it with Ask AI): a chip already added. */
  context?: AppChatContext | null;
  /** The task or project on screen: offered as a dashed chip. */
  pageContext?: AppChatContext | null;
  onClearContext?: () => void;
  /** Words to put in the message box once (openAsk's text). */
  prefill?: ChatPrefill | null;
  onPrefillUsed?: () => void;
  autoFocus?: boolean;
  /** The header's search is open. */
  searchOpen?: boolean;
  /** Ctrl/Cmd+F asked for search; without it the thread opens its own. */
  onSearchOpen?: () => void;
  onSearchClose?: () => void;
}) {
  const { teamMemberId } = useAuth();
  const { data: thread, loading, failed, reload } = useRead(appChatThreadRead(agentId));
  const outbox = useOutbox(agentId);
  const agent = thread?.agent ?? agentHint ?? null;
  const agentName = agent?.name ?? null;
  const composer = useRef<ComposerHandle>(null);
  const root = useRef<HTMLDivElement>(null);

  // ── What is loaded: the newest page (the shared read), older pages before it, or a far stretch on its own.
  const [older, setOlder] = useState<AppChatMessageView[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [windowed, setWindowed] = useState<{ messages: AppChatMessageView[]; hasMore: boolean } | null>(null);
  const [extraRefs, setExtraRefs] = useState<Record<string, AppChatRefItem>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  /** The older pages while a far stretch shows, so Jump to latest returns to them at once. */
  const saved = useRef<{ older: AppChatMessageView[]; olderMore: boolean | null; olderAnchor: string | null } | null>(null);
  /** The newest page's first message when the older pages were loaded before it: they continue the page only while it is still there. */
  const [olderAnchor, setOlderAnchor] = useState<string | null>(null);
  useEffect(() => { setOlder([]); setOlderMore(null); setOlderAnchor(null); setWindowed(null); setExtraRefs({}); saved.current = null; }, [agentId]);
  // A whole read far from the cached page (many answers since) starts the page later: the older pages no longer join it,
  // so they go rather than leave a silent hole, and Show earlier fills in from the new page.
  if (older.length && olderAnchor && thread && !windowed && !thread.messages.some((m) => m.id === olderAnchor)) {
    setOlder([]);
    setOlderMore(null);
    setOlderAnchor(null);
  }

  const loadedMessages = useMemo(() => {
    if (windowed) return windowed.messages;
    const newest = thread?.messages ?? [];
    if (!older.length) return newest;
    return joinPages(older, newest) ?? sortMessages([...new Map([...older, ...newest].map((m) => [m.id, m])).values()]);
  }, [windowed, older, thread?.messages]);

  const items: ThreadItem[] = useMemo(() => {
    if (windowed) return loadedMessages;
    const known = new Set<string>();
    for (const m of loadedMessages) { known.add(m.id); if (m.client_id) known.add(m.client_id); }
    const pending: ThreadItem[] = [];
    for (const item of outbox) {
      if (known.has(item.clientId)) continue;
      pending.push({
        id: item.clientId, from: 'me', text: item.text, at: item.at, provider: 'app', status: null, hold: null, context: item.context,
        refs: item.refs, quote_of: item.quoteOf, quotes: item.quotes ?? [], reply_to: null, client_id: item.clientId, attachments: item.previews ?? [], delivery: item.state, error: item.error, sendStatus: item.status,
      });
    }
    return pending.length ? [...loadedMessages, ...pending] : loadedMessages;
  }, [loadedMessages, outbox, windowed]);
  const itemsRef = useRef(items);
  useLayoutEffect(() => { itemsRef.current = items; }, [items]);

  const groups = useMemo(() => groupChatMessages(items), [items]);
  const hasMore = windowed ? windowed.hasMore : olderMore ?? thread?.has_more ?? false;

  // ── Records named in answers: the page's, with a task's status live from the app.
  const refItems = useMemo(() => ({ ...extraRefs, ...(thread?.ref_items ?? {}) }), [extraRefs, thread?.ref_items]);
  const liveRefs = useLiveRefs(refItems);
  const refsCache = useRef(new Map<string, Readonly<Record<string, AppChatRefItem>>>());
  const messageRefs = useMemo(() => {
    if (!Object.keys(liveRefs).length) return NO_REFS;
    const out = new Map<string, Readonly<Record<string, AppChatRefItem>>>();
    for (const message of items) {
      if (message.from !== 'agent') continue;
      const found = refsOfMessage(message.text, liveRefs);
      if (!found) continue;
      const before = refsCache.current.get(message.id);
      const same = before && Object.keys(before).length === Object.keys(found).length && Object.keys(found).every((id) => before[id] === found[id]);
      out.set(message.id, same ? before : found);
      if (!same) refsCache.current.set(message.id, found);
    }
    return out;
  }, [items, liveRefs]);
  const questions = useOpenQuestions();

  // ── Scrolling.
  const loadOlderRef = useRef<() => void>(() => {});
  const scroll = useThreadScroll({
    items, windowed: !!windowed, resetKey: agentId, agentName,
    canLoadOlder: hasMore && !loadingOlder, onLoadOlder: () => loadOlderRef.current(),
  });
  const { scroller, sentinel, content, atBottom, firstPaint, farUp, setFarUp, unseen, announce, scrollToBottom, keepAnchor } = scroll;

  const loadingOlderRef = useRef(false);
  const showOlder = useCallback(async () => {
    if (loadingOlderRef.current) return;
    const first = itemsRef.current.find((m) => !m.delivery);
    if (!first) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = await workspaceApi<AppChatThread>(`/api/workspace/app-chat/conversations/${agentId}?before=${first.id}`);
      if (page.ref_items && Object.keys(page.ref_items).length) setExtraRefs((current) => ({ ...current, ...page.ref_items }));
      // Keeps the first message you can see in place across the change.
      keepAnchor();
      if (windowed) setWindowed((current) => (current ? { messages: joinPages(page.messages, current.messages) ?? [...page.messages, ...current.messages], hasMore: page.has_more } : current));
      else { setOlder((current) => [...page.messages, ...current]); setOlderMore(page.has_more); setOlderAnchor((anchor) => anchor ?? first.id); }
    } catch {
      // Show earlier messages stays for another try.
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [agentId, keepAnchor, windowed]);
  useLayoutEffect(() => { loadOlderRef.current = () => void showOlder(); }, [showOlder]);

  const jumpToLatest = useCallback(() => {
    if (windowed) {
      setOlder(saved.current?.older ?? []);
      setOlderMore(saved.current?.olderMore ?? null);
      setOlderAnchor(saved.current?.olderAnchor ?? null);
      saved.current = null;
      setWindowed(null);
      firstPaint.current = true;
      return;
    }
    scrollToBottom(true);
  }, [windowed, scrollToBottom, firstPaint]);

  // ── Bringing a message into view (a search match, a quote's source), loading the history around it when needed.
  const pendingReveal = useRef<string | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const flashFor = useCallback((id: string) => {
    setFlash(id);
    window.setTimeout(() => setFlash((current) => (current === id ? null : current)), 1700);
  }, []);
  const showNow = useCallback((id: string) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!el) return false;
    // At once, then again once the groups around it have drawn at their real size (off-screen ones only guess theirs).
    el.scrollIntoView({ block: 'center' });
    requestAnimationFrame(() => requestAnimationFrame(() => el.isConnected && el.scrollIntoView({ block: 'center' })));
    atBottom.current = false;
    return true;
  }, [scroller, atBottom]);
  useLayoutEffect(() => {
    const id = pendingReveal.current;
    if (id && showNow(id)) { pendingReveal.current = null; setFarUp(true); }
  }, [items, showNow, setFarUp]);

  const reveal = useCallback(async (id: string): Promise<boolean> => {
    if (showNow(id)) return true;
    let page: AppChatAroundPage;
    try {
      page = await workspaceApi<AppChatAroundPage>(`/api/workspace/app-chat/conversations/${agentId}?around=${id}`);
    } catch {
      return false;
    }
    if (!page.messages.some((m) => m.id === id)) return false;
    if (page.ref_items && Object.keys(page.ref_items).length) setExtraRefs((current) => ({ ...current, ...page.ref_items }));
    pendingReveal.current = id;
    firstPaint.current = false;
    atBottom.current = false;
    const newest = thread?.messages ?? [];
    if (windowed) {
      const joined = joinPages(windowed.messages, page.messages);
      if (!page.has_newer) {
        // It reaches the newest: back to one continuous history.
        const back = saved.current?.older ?? [];
        saved.current = null;
        setOlder(joinPages(joined ?? page.messages, back) ?? joined ?? page.messages);
        setOlderMore(page.has_more);
        setOlderAnchor(newest[0]?.id ?? null);
        setWindowed(null);
      } else {
        setWindowed({ messages: joined ?? page.messages, hasMore: joined ? windowed.hasMore && page.has_more : page.has_more });
      }
    } else {
      const loaded = joinPages(older, newest) ?? [...older, ...newest];
      const joined = joinPages(loaded, page.messages);
      if (joined) {
        // Touches what is loaded: merged, nothing thrown away.
        const newestIds = new Set(newest.map((m) => m.id));
        const earlier = joined[0]?.id === page.messages[0]?.id;
        setOlder(joined.filter((m) => !newestIds.has(m.id)));
        setOlderAnchor(newest[0]?.id ?? null);
        if (earlier) setOlderMore(page.has_more);
      } else {
        saved.current = { older, olderMore, olderAnchor };
        setWindowed({ messages: page.messages, hasMore: page.has_more });
      }
    }
    return true;
  }, [agentId, showNow, thread?.messages, windowed, older, olderMore, olderAnchor, firstPaint, atBottom]);

  // ── Search, and what is unfolded for it or for a quote's source.
  const [ownSearch, setOwnSearch] = useState(false);
  const searching = searchOpen || ownSearch;
  const [searchCurrent, setSearchCurrent] = useState<string | null>(null);
  const [quoteSource, setQuoteSource] = useState<string | null>(null);
  const current = searchCurrent ?? quoteSource;
  const revealForSearch = useCallback((id: string) => {
    void reveal(id).then((ok) => { if (ok && !highlightsSupported()) flashFor(id); });
  }, [reveal, flashFor]);
  const closeSearch = useCallback(() => {
    setOwnSearch(false);
    onSearchClose?.();
    composer.current?.focus();
  }, [onSearchClose]);
  const openSearch = () => {
    const field = root.current?.querySelector<HTMLInputElement>('[data-thread-search] input');
    if (field) { field.focus(); field.select(); return; }
    if (onSearchOpen) onSearchOpen();
    else setOwnSearch(true);
  };

  // ── The actions every bubble gets: one object for the thread's life.
  const reach = useRef({ reveal, flashFor, agentName, agentId });
  useLayoutEffect(() => { reach.current = { reveal, flashFor, agentName, agentId }; }, [reveal, flashFor, agentName, agentId]);
  const quoteTimer = useRef<number | null>(null);
  const actions = useMemo<BubbleActions>(() => ({
    addQuote: (quote) => composer.current?.addQuote(quote),
    quoteWhole: (message) => {
      if (!quotable(message)) return;
      const from = message.from === 'me' ? 'me' : 'agent';
      composer.current?.quote({ id: message.id, text: message.text, from, author: from === 'me' ? 'You' : reach.current.agentName ?? 'Agent' });
    },
    jumpToQuote: async (quote: AppChatQuoteView) => {
      const ok = await reach.current.reveal(quote.message_id);
      if (!ok) return false;
      setQuoteSource(quote.message_id);
      if (quoteTimer.current) window.clearTimeout(quoteTimer.current);
      // Once the source is on screen (and unfolded), its words light up for two seconds.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const message = root.current?.querySelector(`[data-message-id="${CSS.escape(quote.message_id)}"]`);
        const ranges = message && highlightsSupported() ? rangesIn(message, '[data-quotable]', (text) => { const at = findQuoteRange(text, quote.excerpt); return at ? [at] : []; }, true) : [];
        if (ranges.length) { ensureHighlightStyles(); CSS.highlights.set('chat-quote', new Highlight(...ranges)); }
        else reach.current.flashFor(quote.message_id);
        quoteTimer.current = window.setTimeout(() => {
          if (highlightsSupported()) CSS.highlights.delete('chat-quote');
          setQuoteSource((id) => (id === quote.message_id ? null : id));
        }, 2000);
      }));
      return true;
    },
    editFailed: (message) => {
      const back = takeBackAppChat(itemKey(message));
      if (!back) return;
      // Uploads it carried go back in the tray (unclaimed: the server refused before taking them); files stored
      // with an earlier message (a retry) or past the tray's room are named, to attach again.
      const uploads = back.files ?? [];
      const restored = uploads.length ? restoreChatFiles(reach.current.agentId, uploads, back.previews) : 0;
      const lostFiles = [...uploads.slice(restored).map((file) => file.name), ...(back.retryOf ? (back.previews ?? []).map((file) => file.name ?? 'A file') : [])];
      composer.current?.restore({ text: back.text, quotes: back.quotes ?? [], refs: back.refs, lostFiles });
    },
  }), []);
  useEffect(() => () => {
    if (quoteTimer.current) window.clearTimeout(quoteTimer.current);
    if (highlightsSupported()) CSS.highlights.delete('chat-quote');
  }, []);

  // ── Read and seen: one call on open (read when something is unread, else seen), then a quiet heartbeat.
  const newestAnswerAt = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].from !== 'me' && !items[i].delivery) return items[i].at;
    return null;
  }, [items]);
  const readAt = thread?.read_at ?? null;
  const loaded = !!thread;
  const unread = !!newestAnswerAt && (!readAt || newestAnswerAt > readAt);
  useEffect(() => {
    // Only when something new is unread: marking read is itself a change live sync hears.
    if (!loaded || windowed || document.visibilityState !== 'visible') return;
    if (unread) void markAppChatRead(agentId);
  }, [agentId, loaded, unread, windowed]);
  const unreadRef = useRef(unread);
  useLayoutEffect(() => { unreadRef.current = unread; }, [unread]);
  useEffect(() => {
    if (!loaded) return;
    // On screen: a heartbeat kept out of live sync, so answers stay here instead of also going to the person's chat app.
    const visible = () => document.visibilityState === 'visible';
    if (visible() && !unreadRef.current) void markAppChatRead(agentId, true);
    const timer = window.setInterval(() => { if (visible()) void markAppChatRead(agentId, true); }, APP_CHAT_SEEN_EVERY_MS);
    const onVisible = () => { if (visible()) void markAppChatRead(agentId, true); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [agentId, loaded]);

  // ── Working: the clock lives in ThreadWait; the thread hears only the kind.
  const [waitKind, setWaitKind] = useState<AppChatWait['kind'] | null>(null);
  useLayoutEffect(() => { if (waitKind && atBottom.current) scrollToBottom(true); }, [waitKind, scrollToBottom, atBottom]);
  const retry = useCallback(() => {
    const list = itemsRef.current;
    let mine: ThreadItem | undefined;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].from === 'me') { mine = list[i]; break; }
    if (!mine) return;
    // The same words, quotes and what they were about, as a new request; with files, the same stored files (the server says when one is gone).
    sendAppChat(agentId, mine.text, mine.context ?? null, {
      refs: mine.refs, quotes: mine.quotes?.length ? mine.quotes : undefined, quoteOf: mine.quote_of,
      ...(mine.attachments.length ? { retryOf: mine.id, previews: mine.attachments } : {}),
    });
    requestAnimationFrame(() => scrollToBottom(true));
  }, [agentId, scrollToBottom]);

  // ── Keyboard: the list is one tab stop.
  const [focusId, setFocusId] = useState<string | null>(null);
  const newestSaved = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].from !== 'app' && !items[i].delivery) return items[i].id;
    return null;
  }, [items]);
  const tabbable = focusId && items.some((m) => m.id === focusId) ? focusId : newestSaved;
  const onListKey = (event: React.KeyboardEvent<HTMLOListElement>) => {
    const target = event.target as HTMLElement;
    if (!target.matches('[data-bubble]')) return;
    const id = target.closest<HTMLElement>('[data-message-id]')?.dataset.messageId;
    const bubbles = [...(scroller.current?.querySelectorAll<HTMLElement>('[data-bubble]') ?? [])];
    const at = bubbles.indexOf(target);
    const move = (to: number) => {
      const next = bubbles[Math.max(0, Math.min(bubbles.length - 1, to))];
      if (!next) return;
      event.preventDefault();
      next.focus();
      next.scrollIntoView({ block: 'nearest' });
    };
    const message = items.find((m) => m.id === id);
    const plainKey = !event.metaKey && !event.ctrlKey && !event.altKey;
    switch (event.key) {
      case 'ArrowUp': move(at - 1); return;
      case 'ArrowDown': move(at + 1); return;
      case 'Home': move(0); return;
      case 'End': move(bubbles.length - 1); return;
      case 'Escape': event.preventDefault(); composer.current?.focus(); return;
      case 'Enter':
        event.preventDefault();
        target.closest('[data-message-id]')?.querySelector<HTMLElement>('[data-message-actions] button')?.focus();
        return;
    }
    if (!plainKey || !message) return;
    const key = event.key.toLowerCase();
    if (key === 'c' && !document.getSelection()?.toString()) { event.preventDefault(); void copyText(message.text, 'Message copied'); }
    if (key === 'q' && document.getSelection()?.isCollapsed !== false) { event.preventDefault(); actions.quoteWhole(message); }
    if (key === 'm') { event.preventDefault(); target.closest('[data-message-id]')?.querySelector<HTMLElement>('[data-message-actions] button')?.focus(); }
  };

  // ── The composer.
  const [composerRefs, setComposerRefs] = useState<AppChatRef[]>([]);
  const trayFiles = useChatTray(agentId);
  const trayState = trayStatus(trayFiles);
  const empty = !loading && !failed && items.length === 0;
  const pageRef = useMemo<AppChatRef | null>(() => (pageContext ? { ...pageContext, agent_can_open: true } : null), [pageContext]);
  const initialRef = useMemo<AppChatRef | null>(() => (context ? { ...context, agent_can_open: true } : null), [context]);
  const about = composerRefs.find((ref) => ref.kind === 'task' || ref.kind === 'project') ?? null;

  return (
    <ChatDropZone agentId={agent?.id ?? null} agentName={agentName} className="relative flex h-full min-h-0 flex-col">
      <div
        ref={root}
        className="relative flex h-full min-h-0 flex-col"
        onKeyDown={(event) => {
          if (!isFind(event)) return;
          // Again in the search field: the browser's own find.
          if ((event.target as HTMLElement).closest('[data-thread-search] input')) return;
          event.preventDefault();
          openSearch();
        }}
      >
        {searching && (
          <ThreadSearch agentId={agentId} items={items} scroller={scroller} onReveal={revealForSearch} onCurrent={setSearchCurrent} onClose={closeSearch} />
        )}
        <div
          ref={scroller}
          onScroll={scroll.onScroll}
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
            <div ref={sentinel} className="mb-3 flex justify-center">
              <Button variant="ghost" size="sm" onClick={() => void showOlder()} disabled={loadingOlder}>{loadingOlder ? 'Loading' : 'Show earlier messages'}</Button>
            </div>
          )}
          <ol
            ref={content}
            className="space-y-3"
            aria-label="Messages"
            onKeyDown={onListKey}
            onFocus={(event) => {
              const id = (event.target as HTMLElement).matches('[data-bubble]') ? (event.target as HTMLElement).closest<HTMLElement>('[data-message-id]')?.dataset.messageId : null;
              if (id) setFocusId(id);
            }}
          >
            {groups.map((group) => (
              <li key={group.key} className="chat-group">
                {group.day && <DayLabel day={group.day} />}
                {group.from === 'app'
                  ? <AppLine message={group.messages[0]} />
                  : (
                    <MessageGroup
                      from={group.from}
                      messages={group.messages}
                      agent={agent}
                      refs={messageRefs}
                      questions={questions}
                      actions={actions}
                      tabbable={group.messages.some((m) => m.id === tabbable) ? tabbable : null}
                      current={group.messages.some((m) => m.id === current) ? current : null}
                      flash={group.messages.some((m) => m.id === flash) ? flash : null}
                    />
                  )}
              </li>
            ))}
          </ol>
          {!windowed && agent && (
            <ThreadWait agent={agent} items={items} workingUntil={thread?.working_until ?? null} onKind={setWaitKind} onRetry={retry} />
          )}
          {windowed && (
            <div className="mt-4 flex justify-center">
              <Button variant="ghost" size="sm" icon={<ArrowDown size={13} aria-hidden="true" />} onClick={jumpToLatest}>Newer messages</Button>
            </div>
          )}
        </div>
        <p className="sr-only" role="status" aria-live="polite">{announce}</p>
        <SelectionQuote container={root} scroller={scroller} agentName={agentName ?? 'Agent'} onQuote={actions.addQuote} />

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
          away={waitKind === 'away' || items[items.length - 1]?.from === 'app'}
          initialRef={initialRef}
          pageRef={pageRef}
          onClearContext={onClearContext}
          prefill={prefill}
          onPrefillUsed={onPrefillUsed}
          onRefsChange={setComposerRefs}
          onArrowUpEmpty={() => {
            const bubbles = scroller.current?.querySelectorAll<HTMLElement>('[data-message-id]:not([data-pending]) [data-bubble]');
            const last = bubbles?.[bubbles.length - 1];
            if (!last) return;
            last.focus();
            last.scrollIntoView({ block: 'nearest' });
          }}
          autoFocus={autoFocus}
          tray={<AttachTray agentId={agent?.id ?? null} />}
          attach={<AttachButton agentId={agent?.id ?? null} />}
          files={{ count: trayFiles.length, ready: trayState.ready, blocked: trayState.uploading || trayState.failed }}
          onFiles={(files) => { if (agent) addChatFiles(agent.id, files, { pasted: true }); }}
          onSend={({ text, refs, quotes }) => {
            // Every file is uploaded (Send waits otherwise): they go with this message and leave the tray.
            const attached = takeChatFiles(agentId);
            if (!attached) return;
            if (windowed) jumpToLatest();
            sendAppChat(agentId, text, null, { refs, quotes, ...attached });
            requestAnimationFrame(() => scrollToBottom(true));
          }}
        />
      </div>
    </ChatDropZone>
  );
}

/** The records with a task's status as the app has it now (a task marked done reads done here at once). */
function useLiveRefs(items: Record<string, AppChatRefItem>): Record<string, AppChatRefItem> {
  const { allTasks } = useApp();
  const statusKey = useMemo(() => {
    const ids = new Set(Object.values(items).filter((item) => item.kind === 'task').map((item) => item.id));
    if (!ids.size) return '';
    return allTasks.filter((task) => ids.has(task.id.toLowerCase())).map((task) => `${task.id.toLowerCase()}=${task.status}`).sort().join('|');
  }, [items, allTasks]);
  return useMemo(() => {
    if (!statusKey) return items;
    const live = new Map(statusKey.split('|').map((pair) => pair.split('=') as [string, string]));
    let out: Record<string, AppChatRefItem> | null = null;
    for (const [id, status] of live) {
      const item = items[id];
      if (item && item.status !== status) (out ??= { ...items })[id] = { ...item, status };
    }
    return out ?? items;
  }, [items, statusKey]);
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

/** A line the app itself said (held, not available, asks its managers first); its link opens in place (a task beside the chat). */
function AppLine({ message }: { message: AppChatMessageView }) {
  // With a link, the path on its last line is the link: the words alone are shown.
  const words = message.link ? noticeParts(message.text).text : message.text;
  return (
    <p className="mx-auto max-w-[85%] text-center text-xs leading-relaxed text-zinc-400" data-message-id={message.id} data-from="app">
      {words}
      {message.link && (
        <>
          {' '}
          <a
            href={message.link.path}
            onClick={(event) => {
              if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
              event.preventDefault();
              openLink(message.link!.path);
            }}
            className="whitespace-nowrap font-medium text-brand-300 underline-offset-2 hover:underline focus:outline-none focus-visible:rounded focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {message.link.label}
          </a>
        </>
      )}
    </p>
  );
}

/**
 * Under your newest message, how it stands: the agent's typing bubble from
 * Send until the answer lands, or one plain line when it cannot answer now.
 * Owns the clock, so its ticks never redraw the thread; tells the thread
 * the kind (the composer's away hint, keeping the bottom in view).
 */
function ThreadWait({ agent, items, workingUntil: until, onKind, onRetry }: {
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

const AWAY_WORDS: Record<Extract<AppChatWait, { kind: 'away' }>['why'], string> = {
  paused: 'is paused right now',
  on_hold: 'is on hold right now',
  getting_ready: 'is getting ready',
  offline: 'is offline right now',
};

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
