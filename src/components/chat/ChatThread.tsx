'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown } from 'lucide-react';
import { useRead } from '@/lib/query-cache';
import { assistantExamples } from '@/lib/assistant-setup';
import { myAssistantRead, useAssistantAccessRefresh, useOpenQuestions } from '@/lib/reads';
import { useAuth } from '@/lib/auth-context';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useLiveChat } from '@/lib/chat/live-subscribe';
import { firstName } from '@/components/team/profile/format';
import { workspaceApi } from '@/lib/agent-workspace';
import {
  APP_CHAT_SEEN_EVERY_MS, groupChatMessages,
  type AppChatAgent, type AppChatAroundPage, type AppChatContext, type AppChatMessageView, type AppChatQuoteView, type AppChatRef, type AppChatRefItem, type AppChatThread, type AppChatWait,
} from '@/lib/chat/app-chat';
import {
  chatThreadRead, emailOnScreen, emailPath, markAppChatRead, makeChatMessage, postChatMessage, showPlan, takeBackAppChat, undoPlanChanges, useAskAbout, useOutbox,
} from '@/lib/chat/app-chat-client';
import { cutGroups, emailTurns, findQuoteRange, firstUnreadId, joinPages, newestEmail, planLinesOf, refsOfMessage, sortMessages } from '@/lib/chat/chat-ui';
import { quotesAsShown, quoteToResend } from '@/lib/chat/compose';
import { ASK_DOCK_PX, openLink } from '@/lib/panels';
import { composeQuotedText, ownWords } from '@/lib/chat/plain-text';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { CountBadge } from '@/components/ui/CountBadge';
import { EmptyState } from '@/components/ui/EmptyState';
import { IconButton } from '@/components/ui/IconButton';
import { useChatQueue } from './ChatQueue';
import { Composer, type ChatPrefill, type ComposerHandle } from './Composer';
import { copyText } from './ChatMarkdown';
import { AttachInput, AttachTray, ChatDropZone } from './Attachments';
import { addChatFiles, restoreChatFiles, takeChatFiles, trayStatus, useChatTray } from '@/lib/chat/app-files-client';
import { itemKey, MessageGroup, quotable, type BubbleActions, type ThreadItem } from './MessageBubble';
import { beginThreadReveal, ensureHighlightStyles, highlightsSupported, rangesIn, ThreadSearch } from './ThreadSearch';
import { SelectionQuote } from './SelectionQuote';
import { useThreadScroll } from './useThreadScroll';
import { useLiveRefs } from './useLiveRefs';
import { AgentIntro, AppLine, DayLabel, EmailIntro, EmailLine, NewDivider, ThreadSkeleton, UnavailableBar, UnavailableState } from './ThreadPieces';
import { unavailableWords } from './chat-ui';
import { ThreadWait } from './ThreadWait';
import { NewTopicChip, TopicDivider, useNewTopic } from './Topics';
import { LiveReply, type LiveStop } from './LiveReply';
import './chat.css';

/**
 * One conversation with an agent, as an IM thread: grouped bubbles per
 * sender (MessageBubble), day labels, lines the app itself says centred,
 * a working row while the agent holds your message, and the composer (@ to
 * mention, / for actions, quotes above the box). Shared by the Ask panel
 * and AI > Chats.
 *
 * - Opening: with answers unread far up, at the first of them under a New
 *   divider (kept until the conversation is left); else at the bottom.
 * - Refs: records an answer names are links in its words; nothing clicked
 *   here navigates away (a task opens beside the chat).
 * - Quotes: select words in a message to quote them (SelectionQuote), or
 *   Quote a whole message (its hover row, long press, Q on a focused message);
 *   a sent quote jumps to its source and lights up the words.
 * - The email open in the Inbox (useAskAbout): a chip in the message box that
 *   follows it, a line above the first message about another one, and what a
 *   tap could ask. An answer that changed its plan offers Undo and the plan.
 * - Search: Ctrl/Cmd+F while focus is in the conversation (ThreadSearch);
 *   pressing it again in the search field is the browser's own find. With
 *   nothing typed it lists the topics (Jump to topic).
 * - Topics (Topics.tsx): /new or New topic in the / menu starts one; its
 *   divider sits in the thread; after a week of silence a quiet "New topic?"
 *   waits above the message box.
 * - Keyboard: the message list is one tab stop; arrows move by message,
 *   Home and End to the oldest loaded and the newest, C copies, Q quotes,
 *   Enter or M reaches its actions, Escape returns to the message box.
 * - Data: the thread read refreshes with ?since (lib/reads.ts), so an agent
 *   typing never reloads it, and a message whose object did not change is
 *   never drawn again. Older history loads by itself near the top.
 * - Live answers (LiveReply): while the thread is on screen it joins the
 *   person's private progress topic with this agent (lib/chat/live-subscribe.ts);
 *   the answer's steps and words draw in the last row, which alone redraws
 *   as they arrive. A final reads the thread at once and the saved reply
 *   takes the row's place.
 */

const NO_REFS: ReadonlyMap<string, Readonly<Record<string, AppChatRefItem>>> = new Map();
/** A task or a project as the chip that points at it (an email has its own). */
const asRef = (context: AppChatContext | null | undefined): AppChatRef | null => (context && context.kind !== 'inbox' ? { ...context, kind: context.kind, agent_can_open: true } : null);
/** Whether the chat sits beside the page now, rather than over it. */
const besideThePage = () => window.matchMedia(`(min-width: ${ASK_DOCK_PX}px)`).matches;
const isFind = (event: React.KeyboardEvent | KeyboardEvent) => (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f';

export function ChatThread({ agentId, agentHint, target, context, pageContext, onClearContext, prefill = null, onPrefillUsed, autoFocus = false, searchOpen = false, onSearchOpen, onSearchClose, onScreen = true, onStepAside }: {
  agentId: string;
  /** The agent as the list already knows it, to paint the header and empty state before the thread loads. */
  agentHint?: AppChatAgent | null;
  /** Each click has its own identity, even when reopening the same result. */
  target?: { messageId: string } | null;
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
  /** True when the header already restored focus to its menu. */
  onSearchClose?: () => boolean;
  /** False while the Ask panel is put away with its state kept (a task opened from it on a small screen): nothing is marked read or seen then. */
  onScreen?: boolean;
  /** Puts the chat away where it covers the page, so what it points at shows. */
  onStepAside?: () => void;
}) {
  const { teamMemberId } = useAuth();
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const me = team.find((member) => member.id === teamMemberId);
  const person = me ? firstName(me.name) : null;
  // While the agent cannot answer until reconnected, its state changes refresh the thread too (see below).
  const [watchAgent, setWatchAgent] = useState(false);
  const { data: thread, loading, failed, reload, settled } = useRead(chatThreadRead(agentId, watchAgent));
  const outbox = useOutbox(agentId);
  const agent = thread?.agent ?? agentHint ?? null;
  const agentName = agent?.name ?? null;
  const personal = agent?.kind === 'assistant';
  useAssistantAccessRefresh(personal && onScreen && !isDemoMode);
  const view = useRead(personal ? myAssistantRead(isDemoMode) : null).data;
  const capabilities = view?.assistant?.id === agentId && view.assistant.state === 'working' ? view.capabilities : undefined;
  const assistantActions = agent?.kind === 'company' ? undefined : capabilities?.actions ?? [];
  // The demo keeps no files, and its voice typing and search stay away with them.
  const canAttach = !!agent && !isDemoMode && (!assistantActions || assistantActions.includes('chat.attachments.read'));
  const canReference = (kind: string) => !assistantActions
    || (kind === 'task' && assistantActions.includes('tasks.read'))
    || (kind === 'project' && assistantActions.includes('projects.read'))
    || (kind === 'inbox' && assistantActions.includes('inbox.read'));
  const asked = useAskAbout();
  const about = asked && canReference('inbox') ? asked : null;
  const composer = useRef<ComposerHandle>(null);
  const attachInput = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);

  // ── What is loaded: the newest page (the shared read), older pages before it, or a far stretch on its own.
  const [older, setOlder] = useState<AppChatMessageView[]>([]);
  const [olderMore, setOlderMore] = useState<boolean | null>(null);
  const [windowed, setWindowed] = useState<{ messages: AppChatMessageView[]; hasMore: boolean } | null>(null);
  const [extraRefs, setExtraRefs] = useState<Record<string, AppChatRefItem>>({});
  const [loadingOlder, setLoadingOlder] = useState(false);
  // A failed page stays available by button, but never re-arms the observer on the same cursor.
  const [failedBefore, setFailedBefore] = useState<string | null>(null);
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
      if (known.has(item.clientId) || (item.interruptOf && item.state === 'sending')) continue;
      pending.push({
        id: item.clientId, from: 'me', text: item.text, at: item.at, provider: 'app', status: null, hold: null, context: item.context,
        refs: item.refs, quote_of: item.quoteOf, quotes: quotesAsShown(item.quotes ?? []), reply_to: null, client_id: item.clientId, attachments: item.previews ?? [], delivery: item.state, error: item.error, sendStatus: item.status,
      });
    }
    return pending.length ? [...loadedMessages, ...pending] : loadedMessages;
  }, [loadedMessages, outbox, windowed]);
  const itemsRef = useRef(items);
  useLayoutEffect(() => { itemsRef.current = items; }, [items]);

  // ── The New divider: the first message not read when the conversation opened, kept until it is left.
  // Taken from the first current answer, never a cached page shown while a newer one loads (it may predate the unread answers).
  const [unreadMark, setUnreadMark] = useState<{ agentId: string; id: string | null } | null>(null);
  if (thread && settled && unreadMark?.agentId !== agentId) setUnreadMark({ agentId, id: firstUnreadId(thread.messages, thread.read_at) });
  const newId = unreadMark?.agentId === agentId ? unreadMark.id : null;

  const turns = useMemo(() => emailTurns(items), [items]);
  const groups = useMemo(() => cutGroups(groupChatMessages(items), (message) => message.id === newId || turns.has(message.id)), [items, newId, turns]);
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
  const retryOlder = !!failedBefore && failedBefore === items.find((m) => !m.delivery)?.id;
  const scroll = useThreadScroll({
    items, windowed: !!windowed, resetKey: agentId, opening: !!thread && settled, agentName,
    canLoadOlder: hasMore && !loadingOlder && !retryOlder, onLoadOlder: () => loadOlderRef.current(),
  });
  const { scroller, sentinel, content, atBottom, firstPaint, farUp, setFarUp, unseen, away, announce, scrollToBottom, keepAnchor } = scroll;

  const loadingOlderRef = useRef(false);
  const showOlder = useCallback(async () => {
    if (loadingOlderRef.current) return;
    const first = itemsRef.current.find((m) => !m.delivery);
    if (!first) return;
    loadingOlderRef.current = true;
    setLoadingOlder(true);
    try {
      const page = await workspaceApi<AppChatThread>(`/api/workspace/app-chat/conversations/${agentId}?before=${first.id}`);
      if (itemsRef.current.find((m) => !m.delivery)?.id !== first.id) return;
      if (page.has_more && (!page.messages.length || page.messages[0].id === first.id)) {
        setFailedBefore(first.id);
        return;
      }
      setFailedBefore(null);
      if (page.ref_items && Object.keys(page.ref_items).length) setExtraRefs((current) => ({ ...current, ...page.ref_items }));
      // Keeps the first message you can see in place across the change.
      keepAnchor();
      if (windowed) setWindowed((current) => (current ? { messages: joinPages(page.messages, current.messages) ?? [...page.messages, ...current.messages], hasMore: page.has_more } : current));
      else { setOlder((current) => [...page.messages, ...current]); setOlderMore(page.has_more); setOlderAnchor((anchor) => anchor ?? first.id); }
    } catch {
      setFailedBefore(first.id);
    } finally {
      loadingOlderRef.current = false;
      setLoadingOlder(false);
    }
  }, [agentId, keepAnchor, windowed]);
  useLayoutEffect(() => { loadOlderRef.current = () => void showOlder(); }, [showOlder]);

  const activeReveal = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => activeReveal.current?.abort(), [agentId]);
  const jumpToLatest = useCallback(() => {
    activeReveal.current?.abort();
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
  const pendingReveal = useRef<{ id: string; signal: AbortSignal } | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const flashFor = useCallback((id: string, signal: AbortSignal) => {
    if (signal.aborted) return;
    setFlash(id);
    const clear = () => setFlash(null);
    const timer = window.setTimeout(clear, 1700);
    signal.addEventListener('abort', () => { window.clearTimeout(timer); clear(); }, { once: true });
  }, []);
  const showNow = useCallback((id: string, signal: AbortSignal) => {
    const el = scroller.current?.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(id)}"]`);
    if (!el) return false;
    // At once, then again once the groups around it have drawn at their real size (off-screen ones only guess theirs).
    el.scrollIntoView({ block: 'center' });
    requestAnimationFrame(() => requestAnimationFrame(() => !signal.aborted && el.isConnected && el.scrollIntoView({ block: 'center' })));
    atBottom.current = false;
    return true;
  }, [scroller, atBottom]);
  useLayoutEffect(() => {
    const pending = pendingReveal.current;
    if (!pending) return;
    if (pending.signal.aborted) pendingReveal.current = null;
    else if (showNow(pending.id, pending.signal)) { pendingReveal.current = null; setFarUp(true); }
  }, [items, showNow, setFarUp]);

  const reveal = useCallback((id: string) => beginThreadReveal(activeReveal, async signal => {
    pendingReveal.current = null;
    if (showNow(id, signal)) return true;
    let page: AppChatAroundPage;
    try {
      page = await workspaceApi<AppChatAroundPage>(`/api/workspace/app-chat/conversations/${agentId}?around=${id}`, { signal });
    } catch {
      return false;
    }
    if (signal.aborted || !page.messages.some((m) => m.id === id)) return false;
    if (page.ref_items && Object.keys(page.ref_items).length) setExtraRefs((current) => ({ ...current, ...page.ref_items }));
    pendingReveal.current = { id, signal };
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
  }), [agentId, showNow, thread?.messages, windowed, older, olderMore, olderAnchor, firstPaint, atBottom]);

  // ── Search, and what is unfolded for it or for a quote's source.
  const [ownSearch, setOwnSearch] = useState(false);
  const searching = searchOpen || ownSearch;
  const [searchCurrent, setSearchCurrent] = useState<string | null>(null);
  const [quoteSource, setQuoteSource] = useState<string | null>(null);
  const current = searchCurrent ?? quoteSource ?? flash;
  const revealForSearch = useCallback((id: string) => {
    const jump = reveal(id);
    void jump.done.then(ok => {
      if (jump.signal.aborted) return;
      if (!ok) toast('info', 'Could not open that message. Try another match or search again.');
      else if (!highlightsSupported()) flashFor(id, jump.signal);
    });
    return jump.cancel;
  }, [reveal, flashFor]);
  const closeSearch = useCallback(() => {
    setOwnSearch(false);
    if (!onSearchClose?.()) composer.current?.focus();
  }, [onSearchClose]);
  const openSearch = () => {
    const field = root.current?.querySelector<HTMLInputElement>('[data-thread-search] input');
    if (field) { field.focus(); field.select(); return; }
    if (onSearchOpen) onSearchOpen();
    else setOwnSearch(true);
  };

  // ── The actions every bubble gets: one object for the thread's life.
  const reach = useRef({ reveal, flashFor, agentName, agentId, onStepAside });
  useLayoutEffect(() => { reach.current = { reveal, flashFor, agentName, agentId, onStepAside }; }, [reveal, flashFor, agentName, agentId, onStepAside]);
  const actions = useMemo<BubbleActions>(() => ({
    addQuote: (quote) => composer.current?.addQuote(quote),
    quoteWhole: (message) => {
      if (!quotable(message)) return;
      const from = message.from === 'me' ? 'me' : 'agent';
      // A message of quotes only is quoted by its first reply (its own words; the quoted ones are another message's).
      composer.current?.quote({ id: message.id, text: ownWords(message), from, author: from === 'me' ? 'You' : reach.current.agentName ?? 'Agent' });
    },
    jumpToQuote: async (quote: AppChatQuoteView) => {
      const source = quote.message_id;
      if (!source) return false;
      const jump = reach.current.reveal(source);
      const ok = await jump.done;
      // A cancelled jump says nothing about whether the quote still exists.
      if (jump.signal.aborted) return true;
      if (!ok) return false;
      setQuoteSource(source);
      let timer: number | undefined;
      const clearQuote = () => {
        window.clearTimeout(timer);
        if (highlightsSupported()) CSS.highlights.delete('chat-quote');
        setQuoteSource(null);
      };
      jump.signal.addEventListener('abort', clearQuote, { once: true });
      // Once the source is on screen (and unfolded), its words light up for two seconds.
      requestAnimationFrame(() => requestAnimationFrame(() => {
        if (jump.signal.aborted) return;
        const message = root.current?.querySelector(`[data-message-id="${CSS.escape(source)}"]`);
        const ranges = message && highlightsSupported() ? rangesIn(message, '[data-quotable]', (text) => { const at = findQuoteRange(text, quote.excerpt); return at ? [at] : []; }, true) : [];
        if (ranges.length) { ensureHighlightStyles(); CSS.highlights.set('chat-quote', new Highlight(...ranges)); }
        else reach.current.flashFor(source, jump.signal);
        timer = window.setTimeout(clearQuote, 2000);
      }));
      return true;
    },
    editFailed: (message) => {
      if (composer.current?.editingQueue) {
        toast('info', 'Save or cancel your queued edit first.');
        return;
      }
      const back = takeBackAppChat(itemKey(message));
      if (!back) return;
      // Uploads it carried go back in the tray (unclaimed: the server refused before taking them); files stored
      // with an earlier message (a retry) or past the tray's room are named, to attach again.
      const uploads = back.files ?? [];
      const restored = uploads.length ? restoreChatFiles(reach.current.agentId, uploads, back.previews) : 0;
      const lostFiles = [...uploads.slice(restored).map((file) => file.name), ...(back.retryOf ? (back.previews ?? []).map((file) => file.name ?? 'A file') : [])];
      composer.current?.restore({ text: back.text, quotes: back.quotes ?? [], refs: back.refs, lostFiles });
    },
    undoPlan: async (message) => {
      try {
        await undoPlanChanges(reach.current.agentId, message);
      } catch (error) {
        toast('error', error instanceof Error && error.message ? error.message : 'Could not undo it. Try again.');
      }
    },
    seePlan: (message) => {
      const lines = planLinesOf(message);
      if (!lines) return;
      if (!besideThePage()) reach.current.onStepAside?.();
      if (!emailOnScreen(lines.threadId)) { openLink(emailPath(lines.threadId)); return; }
      // Once the chat is off the page, which cannot scroll under it.
      requestAnimationFrame(() => requestAnimationFrame(() => showPlan(lines.threadId, lines.ids, true)));
    },
  }), []);

  // ── An answer that changed the plan beside the chat: its lines light up as it arrives. Narrower, See the plan does it.
  const answeredUntil = useRef<string | null>(null);
  useEffect(() => {
    if (!thread || !settled || windowed) return;
    const answer = items.findLast((message) => message.from === 'agent');
    const before = answeredUntil.current;
    answeredUntil.current = answer?.at ?? '';
    // What was there when the conversation opened is not news.
    if (!answer || before === null || answer.at <= before || !onScreen || !besideThePage()) return;
    const lines = planLinesOf(answer);
    if (lines?.ids.length) showPlan(lines.threadId, lines.ids);
  }, [items, thread, settled, windowed, onScreen]);

  // ── Read and seen: one call on open (read when something is unread, else seen), then a quiet heartbeat.
  const newestUnread = useMemo(() => {
    if (!thread || windowed) return null;
    for (let i = items.length - 1; i >= 0; i--) {
      const message = items[i];
      if (message.from === 'me' || message.delivery || message.provider !== 'app') continue;
      return !thread.read_at || message.at > thread.read_at ? message.id : null;
    }
    return null;
  }, [items, thread, windowed]);
  const loaded = !!thread;
  const unreadRef = useRef(newestUnread);
  useLayoutEffect(() => { unreadRef.current = newestUnread; }, [newestUnread]);
  useEffect(() => {
    if (!loaded || !onScreen) return;
    // Seen only keeps the away timer alive. It must not clear unread answers offscreen.
    const seen = () => { if (document.visibilityState === 'visible') void markAppChatRead(agentId, true); };
    const onVisible = () => { if (!unreadRef.current) seen(); };
    onVisible();
    const timer = window.setInterval(seen, APP_CHAT_SEEN_EVERY_MS);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [agentId, loaded, onScreen]);
  useEffect(() => {
    // Read acknowledges the whole conversation. Wait for the newest answer to enter the viewport.
    if (!newestUnread || !onScreen || !settled) return;
    const log = scroller.current;
    const answer = log?.querySelector(`[data-message-id="${CSS.escape(newestUnread)}"]`);
    if (!log || !answer || typeof IntersectionObserver === 'undefined') return;
    // The bottom of the log fades under the composer. Use the same visible
    // edge as keyboard navigation before acknowledging a new answer.
    const inset = parseFloat(getComputedStyle(log).scrollPaddingBottom) || 0;
    let active = true;
    const observer = new IntersectionObserver(([entry]) => {
      if (!active || !entry.isIntersecting || document.visibilityState !== 'visible') return;
      active = false;
      observer.disconnect();
      void markAppChatRead(agentId);
    }, inset ? { root: log, rootMargin: `0px 0px -${inset}px` } : undefined);
    // A tab returning to the foreground does not necessarily cause a new intersection.
    const observe = () => {
      observer.disconnect();
      if (active && document.visibilityState === 'visible') observer.observe(answer);
    };
    observe();
    document.addEventListener('visibilitychange', observe);
    return () => { active = false; observer.disconnect(); document.removeEventListener('visibilitychange', observe); };
  }, [agentId, newestUnread, onScreen, scroller, settled]);

  // ── Working: the clock lives in ThreadWait; the thread hears only the kind, and whether the agent holds a message (thinking).
  const [waitKind, setWaitKind] = useState<AppChatWait['kind'] | null>(null);
  const [thinking, setThinking] = useState(false);
  const [liveStop, setLiveStop] = useState<LiveStop | null>(null);
  useLayoutEffect(() => { if (waitKind && atBottom.current) scrollToBottom(true); }, [waitKind, scrollToBottom, atBottom]);

  // ── The live answer: the thread hears only whether there is one; its words redraw the live row alone.
  const live = useLiveChat({ memberId: teamMemberId, agentId, enabled: onScreen && !isDemoMode && !!agent && !unavailableWords(agent), onRefresh: reload });
  const hasLive = useSyncExternalStore(live.subscribe, () => Object.keys(live.getSnapshot().entries).length > 0, () => false);
  const workingSince = thread?.working_since ?? null;
  const queue = useChatQueue(teamMemberId, agentId, thread?.messages ?? [], outbox, liveStop, reload, () => composer.current?.holdDraft());
  const retry = useCallback(() => {
    const list = itemsRef.current;
    let mine: ThreadItem | undefined;
    for (let i = list.length - 1; i >= 0; i--) if (list[i].from === 'me') { mine = list[i]; break; }
    if (!mine || !teamMemberId) return;
    // A new try: the greyed words of the one that stopped go.
    for (const id of Object.keys(live.getSnapshot().entries)) live.dispatch({ type: 'clear', messageId: id });
    // The same words, quotes and what they were about, as a new request; with files, the same stored files (the server says when one is gone).
    // The words of a quote that is no message here (made in Telegram or Discord) go in the text: the server takes no other.
    const quotes = (mine.quotes ?? []).map(quoteToResend).filter((quote) => !!quote);
    const text = composeQuotedText({ text: mine.text, quotes: (mine.quotes ?? []).filter((quote) => !quoteToResend(quote)) });
    postChatMessage(teamMemberId, makeChatMessage(agentId, text, mine.context ?? null, {
      refs: mine.refs, quotes: quotes.length ? quotes : undefined, quoteOf: mine.quote_of,
      ...(mine.attachments.length ? { retryOf: mine.id, previews: mine.attachments } : {}),
    }));
    requestAnimationFrame(() => scrollToBottom(true));
  }, [agentId, scrollToBottom, live, teamMemberId]);

  // ── Keyboard: the list is one tab stop.
  const [focusId, setFocusId] = useState<string | null>(null);
  const newestSaved = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].from !== 'app' && !items[i].delivery) return items[i].id;
    return null;
  }, [items]);
  const tabbable = focusId && items.some((m) => m.id === focusId) ? focusId : newestSaved;
  // On a touch screen the newest answer keeps its time and channel visible.
  const newestAnswer = useMemo(() => {
    for (let i = items.length - 1; i >= 0; i--) if (items[i].from === 'agent') return items[i].id;
    return null;
  }, [items]);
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
  const { canStart: canStartTopic, start: startTopic } = useNewTopic(agentId);
  const [composerRefs, setComposerRefs] = useState<AppChatRef[]>([]);
  const draftFiles = useChatTray(agentId);
  const trayFiles = useChatTray(queue.trayKey);
  const trayState = trayStatus(trayFiles);
  const empty = !loading && !failed && items.length === 0;
  const pageRef = useMemo<AppChatRef | null>(() => asRef(pageContext), [pageContext]);
  const initialRef = useMemo<AppChatRef | null>(() => asRef(context), [context]);
  const aboutRecord = composerRefs.find(ref => (ref.kind === 'task' || ref.kind === 'project') && canReference(ref.kind));
  const examples = personal ? assistantExamples(capabilities) : thread?.examples ?? [];
  const blockedFiles = !canAttach && trayFiles.length > 0;

  // ── Can't connect (agent.unavailable): no message box, and the conversation gives way to why and who fixes it.
  // Past messages show on request, or for a search; the agent's state is live, so it switches back on its own.
  const down = agent ? unavailableWords(agent) : null;
  const [pastFor, setPastFor] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<typeof target>(null);
  const showPast = pastFor === agentId || (!!target && target !== dismissed);
  const hideHistory = !!down && !showPast && !searching;
  if (!!down !== watchAgent) setWatchAgent(!!down);
  // Read once more so the cache entry carries the wider tables: from then on live sync brings the change.
  useEffect(() => { if (watchAgent) reload(); }, [watchAgent, reload]);
  // Shown again (Show past messages, or the agent is back): at the newest, as on opening; a search places itself.
  const wasHidden = useRef(hideHistory);
  useLayoutEffect(() => {
    if (wasHidden.current && !hideHistory && !searching) scrollToBottom();
    wasHidden.current = hideHistory;
  }, [hideHistory, searching, scrollToBottom]);

  // Let the opening scroll finish first. Subsequent refreshes must not return to this result.
  const opened = unreadMark?.agentId === agentId;
  useEffect(() => {
    if (!target || !opened || target === dismissed) return;
    const jump = reach.current.reveal(target.messageId);
    void jump.done.then(ok => {
      if (jump.signal.aborted) return;
      if (ok) reach.current.flashFor(target.messageId, jump.signal);
      else toast('info', 'Could not open that message. Choose another search result.');
    });
    return jump.cancel;
  }, [target, opened, dismissed]);

  // One row from the local send through the claim, live steps and first words.
  const liveRow = !windowed && agent && !down && (hasLive || waitKind === 'typing') ? (
    <li key="live" className="chat-group empty:hidden">
      <LiveReply agent={agent} store={live} waiting={waitKind === 'typing'} thinking={thinking} workingSince={workingSince} items={items} onStopChange={setLiveStop} />
    </li>
  ) : null;

  return (
    <ChatDropZone agentId={down || !canAttach ? null : queue.trayKey} agentName={agentName} className="relative flex h-full min-h-0 flex-col">
      <div
        ref={root}
        data-chat-thread=""
        className="relative flex h-full min-h-0 flex-col"
        onKeyDown={(event) => {
          if (isDemoMode || !isFind(event)) return;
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
          // Keep absolute message labels (sr-only) inside the scrolling log.
          className={`relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-2 pt-3 sm:px-5 ${hideHistory ? 'hidden' : ''}`}
        >
          {loading && outbox.length === 0 && <ThreadSkeleton />}
          {failed && !thread && (
            <EmptyState variant="error" compact title="This conversation did not load" description="Check your connection and try again." onRetry={reload} />
          )}
          {empty && agent && !down && (about ? <EmailIntro email={about.email} /> : (
            <AgentIntro
              agent={agent}
              person={person}
              examples={aboutRecord ? [`What's the latest on "${aboutRecord.name}"?`, ...examples] : examples}
              onPick={(text) => composer.current?.sendNow(text)}
            />
          ))}
          {hasMore && (
            <div ref={sentinel} className="mb-3 flex justify-center">
              <Button variant="ghost" size="sm" onClick={() => void showOlder()} disabled={loadingOlder}>{loadingOlder ? 'Loading' : retryOlder ? 'Retry loading earlier messages' : 'Show earlier messages'}</Button>
            </div>
          )}
          <ol
            ref={content}
            className="@container flex flex-col"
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
                {newId && group.messages[0]?.id === newId && <NewDivider />}
                {turns.has(group.messages[0]?.id) && <EmailLine email={turns.get(group.messages[0].id)!} />}
                {group.from === 'app'
                  ? group.messages[0].topic ? <TopicDivider message={group.messages[0]} agentName={agentName} /> : <AppLine message={group.messages[0]} />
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
                      pinned={group.messages.some((m) => m.id === newestAnswer) ? newestAnswer : null}
                    />
                  )}
              </li>
            ))}
            {liveRow}
          </ol>
          {!windowed && agent && !down && (
            <ThreadWait agent={agent} items={items} workingUntil={thread?.working_until ?? null} onKind={setWaitKind} onThinking={setThinking} onRetry={retry} />
          )}
          {windowed && (
            <div className="mt-4 flex justify-center">
              <Button variant="ghost" size="sm" icon={<ArrowDown size={13} aria-hidden="true" />} onClick={jumpToLatest}>Newer messages</Button>
            </div>
          )}
        </div>
        {hideHistory && agent && (
          <div className="min-h-0 flex-1 overflow-y-auto px-4 sm:px-5">
            <UnavailableState agent={agent} hasHistory={items.length > 0 || hasMore} onShowPast={() => setPastFor(agentId)} />
          </div>
        )}
        <p className="sr-only" role="status" aria-live="polite">{announce}</p>
        {!down && <SelectionQuote container={root} scroller={scroller} agentName={agentName ?? 'Agent'} onQuote={actions.addQuote} />}

        {!hideHistory && (farUp || unseen > 0 || (away && (hasLive || thinking))) && (
          <div className="pointer-events-none absolute right-4 sm:right-5" style={{ bottom: 'calc(var(--composer-height, 96px) + 12px)' }}>
            <span className="pointer-events-auto relative inline-flex rounded-full bg-surface-overlay shadow-[var(--shadow-overlay)] ring-1 ring-inset ring-white/[0.08]">
              <IconButton icon={<ArrowDown />} label={unseen > 0 ? `Jump to latest, ${unseen} new` : 'Jump to latest'} tooltipPosition="left" onClick={jumpToLatest} className="rounded-full" />
              <CountBadge count={unseen} label={`${unseen} new ${unseen === 1 ? 'message' : 'messages'}`} placement="icon" />
            </span>
          </div>
        )}

        {down ? (
          // Past messages, read only: the same state, folded to one row where the message box was.
          !hideHistory && agent && (
            <UnavailableBar agent={agent} onHide={() => { setPastFor(null); setDismissed(target); if (searching) closeSearch(); }} />
          )
        ) : (
          <>
            {!windowed && !loading && <NewTopicChip agentId={agentId} items={items} />}
            <Composer
              ref={composer}
              onScreen={onScreen}
              liveStop={queue.stop}
              queue={queue.list}
              edit={queue.edit}
              draftFileCount={draftFiles.length}
              queueing={queue.queueing}
              canInterrupt={queue.canInterrupt}
              onNewTopic={canStartTopic && !queue.edit ? () => { if (windowed) jumpToLatest(); void startTopic(); requestAnimationFrame(() => scrollToBottom(true)); } : undefined}
              agent={agent}
              memberId={teamMemberId}
              assistantActions={assistantActions}
              about={about}
              aboutIsNew={!!about && newestEmail(items) !== about.email.id}
              working={queue.queueing || hasLive || waitKind === 'typing'}
              canDictate={!isDemoMode}
              initialRef={initialRef && canReference(initialRef.kind) ? initialRef : null}
              pageRef={pageRef && canReference(pageRef.kind) ? pageRef : null}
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
              tray={(
                <>
                  {blockedFiles && <p role="status" className="mb-2 text-xs text-zinc-400">Attachments are unavailable. Remove the files to send your message.</p>}
                  <AttachTray agentId={agent ? queue.trayKey : null} canRetry={canAttach} />
                </>
              )}
              attach={canAttach && <AttachInput ref={attachInput} agentId={queue.trayKey} />}
              onAttach={canAttach ? () => attachInput.current?.click() : undefined}
              files={{ count: trayFiles.length, ready: trayState.ready, blocked: blockedFiles || trayState.uploading || trayState.failed }}
              onFiles={canAttach ? (files) => addChatFiles(queue.trayKey, files, { pasted: true }) : undefined}
              onSend={({ text, refs, quotes, context: email }, interrupt) => {
                if (blockedFiles) return false;
                // Every file is uploaded (Send waits otherwise): they go with this message and leave the tray.
                const accepted = queue.submit(() => {
                  const attached = takeChatFiles(queue.trayKey);
                  return attached && makeChatMessage(agentId, text, email, { refs, quotes, ...attached });
                }, interrupt);
                if (!accepted) return false;
                if (queue.edit) return true;
                if (windowed) jumpToLatest();
                requestAnimationFrame(() => scrollToBottom(true));
                return true;
              }}
            />
          </>
        )}
      </div>
    </ChatDropZone>
  );
}
