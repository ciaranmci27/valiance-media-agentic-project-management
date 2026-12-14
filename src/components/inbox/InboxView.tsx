'use client';

import { ShowMore } from '@/components/ui/ShowMore';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { AlertTriangle, Check, Filter, Inbox as InboxIcon, KeyRound, Mail, MessageSquare, RefreshCw, Search, SearchX, SquareCheck, Video, X } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useAuth } from '@/lib/auth-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { SubNav } from '@/components/ui/Tabs';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { RowActionsMenu, type RowAction } from '@/components/ui/RowActionsMenu';
import { SelectCheckbox, SelectionBar, useSelectMode } from '@/components/ui/SelectionBar';
import { EmptyState } from '@/components/ui/EmptyState';
import { GroupLabel } from '@/components/ui/GroupLabel';
import { Avatar } from '@/components/ui/Avatar';
import { Tooltip } from '@/components/ui/Tooltip';
import { toast } from '@/components/ui/Toast';
import { inboxClient } from '@/lib/communications/inbox-client';
import { INBOX_TAB_LABELS, inboxDisplayName, OWNERS_READ_PERSONAL_LINE, type InboxFilter, type InboxSummary, type InboxTab, type InboxTabCounts, type InboxThreadSummary, type ThreadHandledUndo } from '@/lib/communications/inbox-types';
import { CODE_PIN_MINUTES, isInboxFilter, isInboxTab, waitsOnYou } from '@/lib/communications/inbox-view';
import { rowWaiting } from '@/lib/communications/inbox-optimistic';
import { changeRows, changeThread, undoRows } from '@/lib/communications/inbox-actions';
import { CopyValueButton } from '@/components/settings/EmailConnectChecklist';
import { sortIssue } from '@/lib/communications/inbox-waiting';
import { RowStatusPill, formatMeetingTime, rowStatus } from './inbox-badges';
import { ThreadView } from './ThreadView';
import type { InboxLatestCode, InboxThreadList } from '@/lib/communications/inbox-types';
import { INBOX_PAGE_SIZE, inboxThreadRead, inboxThreadsRead, useIntent } from '@/lib/reads';
import { answerSeq, beginSeq, loadRead, peekReadBase, setReadData, useOptimisticVersion, warmRead, warmReads, withOptimistic } from '@/lib/query-cache';
import { SenderRulesManager } from './SenderRulesManager';
import { InboxEmptyState } from './InboxEmptyState';
import { useInboxUpdates } from './use-inbox-updates';
import { formatAgo, formatFull } from '@/lib/time-format';

const PAGE_SIZE = INBOX_PAGE_SIZE;
/** The most a quiet refresh re-reads at once (the route's cap). */
const MAX_REFRESH = 1000;
/** Where the Owners-read line was dismissed, in this browser. */
const OWNERS_READ_SEEN = 'pm:inbox:owners-read-seen';

type LoadOptions =
  /** First page for the current filters, with the skeleton on first load. */
  | { mode: 'reset' }
  /** The next page, from `offset`. */
  | { mode: 'append'; offset: number }
  /** Every page already on screen, in place, without a spinner. */
  | { mode: 'refresh' };

interface InboxViewProps {
  /** Lock the list to one project (the project page's Emails panel). */
  projectId?: string;
  /** Inside another page: fills the host card's remaining height, no URL syncing. */
  embedded?: boolean;
  /** Embedded only: a thread to open or a task to filter by, from a link into the project. */
  link?: InboxLink;
  /** Embedded only: shown in place of both panes while nothing has arrived. */
  emptyState?: ReactNode;
  /** Embedded only: the host's toolbar search; the list then drops its own box. */
  searchQuery?: string;
}

/** Where a link into an embedded inbox lands: a thread (and email) to open, or a task to filter by. */
export interface InboxLink {
  thread?: string | null;
  message?: string | null;
  task?: string | null;
}

/** The views a person switches between (SubNav); FYI, Codes and every email are places in the filter. */
const NAV_VIEWS = ['all', 'updates', 'ignored'] as const satisfies readonly InboxTab[];
const MORE_PLACES = ['fyi', 'codes', 'everything'] as const satisfies readonly InboxTab[];
const PLACE_WORDS: Record<(typeof MORE_PLACES)[number], string> = { fyi: 'FYI', codes: 'Codes', everything: 'All email' };
/** States to narrow a view to; what waits on you is already the first group. */
const STATE_FILTERS: { key: InboxFilter; label: string }[] = [
  { key: 'needs_reply', label: 'Needs reply' },
  { key: 'new', label: 'New' },
  { key: 'handled', label: 'Handled' },
  { key: 'unassigned', label: 'No project' },
];
/** What an empty view holds, said in its empty state. */
const VIEW_EMPTY: Partial<Record<InboxTab, { title: string; description: string }>> = {
  all: { title: 'Nothing in your Inbox', description: 'New mail from your connected inboxes appears here.' },
  fyi: { title: 'Nothing in FYI', description: 'Conversations that need nothing from you land here.' },
  updates: { title: 'No updates', description: 'Automatic mail nobody needs to act on lands here.' },
  codes: { title: 'No codes', description: 'One-time sign-in and verification codes land here. No agent reads them.' },
  ignored: { title: 'Nothing filtered', description: 'Pitches, bulk mail and mail your rules filter land here.' },
  everything: { title: 'No email yet', description: 'Every email, wherever it was sorted.' },
};
/** A search result's place, when it is not the Inbox. */
const PLACE_LABEL: Record<NonNullable<InboxThreadSummary['place']>, string | null> = {
  all: null, fyi: 'In FYI', updates: 'In Updates', codes: 'In Codes', ignored: 'In Filtered',
};

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || !!el.isContentEditable;
};

/**
 * The Inbox: threads on the left, the selected thread on the right (one pane
 * at a time on phones). What waits on you comes first ("Needs you"), by the
 * same rule as the sidebar badge (waitsOnYou), then everything else by date.
 * There is no compose, reply, forward or New Email here, by rule.
 */
export function InboxView({ projectId, embedded = false, emptyState, searchQuery, link }: InboxViewProps) {
  const { isDemoMode } = useDemo();
  const { projects, visibleProjects, tasks } = useApp();
  const { access } = useAuth();
  // Rules for one inbox: managing inboxes. Rules for every inbox: receiving setup. The list shows each person their own kind.
  const canManageRules = hasPermission(access, 'inbound_email.manage') || hasPermission(access, 'inbound_email.setup');
  const canRuleEveryInbox = hasPermission(access, 'inbound_email.setup');
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const [rulesOpen, setRulesOpen] = useState(false);
  // Pointing at a thread warms it, so it opens with its messages.
  const intent = useIntent();

  const [inboxId, setInboxId] = useState('');
  const [projectFilter, setProjectFilter] = useState(projectId ?? '');
  // The inbox for one task (/inbox?for_task=<id>, from the task's Communication; not ?task=, which opens the task itself).
  const [taskFilter, setTaskFilter] = useState('');
  const [tab, setTab] = useState<InboxTab>('all');
  const [stateFilter, setStateFilter] = useState<InboxFilter | null>(null);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [urlReady, setUrlReady] = useState(embedded);

  const [inboxes, setInboxes] = useState<InboxSummary[]>([]);
  // What the server answered, page by page; what shows is it with the person's own changes on their way laid over it (below).
  const [loadedThreads, setThreads] = useState<InboxThreadSummary[]>([]);
  const [loadedCounts, setCounts] = useState<InboxTabCounts | null>(null);
  const [loadedWaiting, setWaiting] = useState<number | undefined>(undefined);
  const [latestCode, setLatestCode] = useState<InboxLatestCode | null>(null);
  /** A personal inbox is listed and Owners may read personal inboxes: one quiet line says so, until dismissed. */
  const [ownersReadPersonal, setOwnersReadPersonal] = useState(false);
  const [ownersReadSeen, setOwnersReadSeen] = useState(true);
  const [loadedTotal, setTotal] = useState(0);
  // When the list was read (its oldest page): changes whose write was in before then are already in it.
  const [listSeq, setListSeq] = useState<number | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [hasLoaded, setHasLoaded] = useState(false);
  const requestRef = useRef(0);
  /** What failed last, so Try again repeats it. */
  const failedRef = useRef<LoadOptions>({ mode: 'reset' });
  /** How many threads are on screen, for a refresh that keeps every loaded page. */
  const shownRef = useRef(0);
  /** A page asked for but not yet shown: a refresh that overtakes it fetches it too. */
  const pendingPageRef = useRef(0);
  /** The list's scroll area: its place is kept while a thread is open on a phone. */
  const scrollRef = useRef<HTMLDivElement>(null);
  const savedScroll = useRef(0);
  const restoreScroll = useRef(false);
  const listRef = useRef<HTMLUListElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  /** The next URL write adds a history entry (a thread opened from the list), so Back closes it. */
  const pushNext = useRef(false);
  useEffect(() => {
    shownRef.current = loadedThreads.length;
  }, [loadedThreads.length]);

  useEffect(() => {
    try { setOwnersReadSeen(window.localStorage.getItem(OWNERS_READ_SEEN) === '1'); } catch { setOwnersReadSeen(false); }
  }, []);
  const dismissOwnersRead = () => {
    setOwnersReadSeen(true);
    try { window.localStorage.setItem(OWNERS_READ_SEEN, '1'); } catch { /* this browser keeps nothing: it shows again next time */ }
  };

  const lockedProject = projectId ?? null;
  const activeProject = lockedProject ?? (projectFilter || null);
  const searching = !!search.trim();
  // A search looks in every view; the rows say where each lives.
  const queryTab: InboxTab = searching ? 'everything' : tab;

  // Deep links: /inbox?thread=<id>&message=<id>&inbox=<id>&status=<view>&state=<filter>&project=<id>&q=<text>
  const readUrl = useCallback(() => {
    const params = new URLSearchParams(window.location.search);
    const status = params.get('status');
    const state = params.get('state');
    // Older links named a state as the status: it opens the Inbox narrowed to it.
    if (isInboxFilter(status) && status !== 'needs_you') { setTab('all'); setStateFilter(status); } else {
      setTab(isInboxTab(status) ? status : 'all');
      setStateFilter(isInboxFilter(state) ? state : null);
    }
    setInboxId(params.get('inbox') ?? '');
    if (!lockedProject) setProjectFilter(params.get('project') ?? '');
    setTaskFilter(params.get('for_task') ?? '');
    const q = params.get('q') ?? '';
    setSearchInput(q);
    setSearch(q);
    if (q) setSearchOpen(true);
    setSelectedId(params.get('thread'));
    setFocusMessageId(params.get('message'));
  }, [lockedProject]);
  useEffect(() => {
    if (embedded) return;
    readUrl();
    setUrlReady(true);
    // Back and Forward: a thread opened from the list closes (or opens again) with the list as it was.
    const onPop = () => {
      const params = new URLSearchParams(window.location.search);
      setSelectedId(params.get('thread'));
      setFocusMessageId(params.get('message'));
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [embedded, readUrl]);

  // An embedded inbox (a project's Communication tab) opens what a link names, each time it names something new.
  const linkThread = embedded ? link?.thread ?? null : null;
  const linkMessage = embedded ? link?.message ?? null : null;
  const linkTask = embedded ? link?.task ?? null : null;
  useEffect(() => {
    if (linkTask) setTaskFilter(linkTask);
    if (linkThread) {
      setSelectedId(linkThread);
      setFocusMessageId(linkMessage);
    }
  }, [linkThread, linkMessage, linkTask]);

  useEffect(() => {
    if (embedded || !urlReady) return;
    const url = new URL(window.location.href);
    const set = (key: string, value: string | null | undefined) => {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    };
    set('thread', selectedId);
    set('message', selectedId ? focusMessageId : null);
    set('inbox', inboxId);
    set('status', tab === 'all' ? null : tab);
    set('state', stateFilter);
    set('project', lockedProject ? null : projectFilter);
    set('for_task', taskFilter);
    set('q', search.trim());
    if (url.toString() === window.location.href) return;
    if (pushNext.current && selectedId) {
      pushNext.current = false;
      window.history.pushState({ pmInboxThread: selectedId }, '', url.toString());
    } else {
      // A thread opened from the list and then switched (Mark handled opens the next): Back still closes it.
      const current = window.history.state as { pmInboxThread?: string } | null;
      window.history.replaceState(current?.pmInboxThread && selectedId ? { ...current, pmInboxThread: selectedId } : current, '', url.toString());
    }
  }, [embedded, urlReady, selectedId, focusMessageId, inboxId, tab, stateFilter, projectFilter, taskFilter, lockedProject, search]);

  // Search waits for a pause in typing, whichever box it is typed in.
  const typedSearch = searchQuery ?? searchInput;
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typedSearch), 300);
    return () => window.clearTimeout(timer);
  }, [typedSearch]);

  const listQuery = useMemo(() => ({
    inboxId: inboxId || null, projectId: activeProject, taskId: taskFilter || null, tab: queryTab, state: stateFilter, search,
  }), [inboxId, activeProject, taskFilter, queryTab, stateFilter, search]);

  // A new filter (a new `load`) starts over from the first page; a newer
  // request always wins, so a slow page never lands on the wrong filter.
  const load = useCallback(async (requested: LoadOptions) => {
    if (!urlReady) return;
    let options = requested;
    // Only a real change (an inbox update) forces a read; a list painted from
    // a fresh cached answer is left as it is.
    const force = requested.mode === 'refresh';
    const requestId = ++requestRef.current;
    // The first page of every filter is a cached read (reads.ts): a filter
    // seen before, or warmed from the sidebar or the project's tab, paints
    // at once and refreshes behind itself instead of showing the skeleton.
    const firstPage = inboxThreadsRead(listQuery, isDemoMode);
    const show = (data: InboxThreadList, append: boolean, seq: number | undefined) => {
      setListSeq((current) => (append && current !== undefined && seq !== undefined ? Math.min(current, seq) : append ? current ?? seq : seq));
      setInboxes(data.inboxes);
      setThreads((current) => (append ? [...current, ...data.threads.filter((t) => !current.some((c) => c.id === t.id))] : data.threads));
      setCounts(data.counts);
      setWaiting(data.waiting);
      if (!append) setLatestCode(data.latest_code ?? null);
      setOwnersReadPersonal(!!data.owners_read_personal);
      setTotal(data.total);
      setHasLoaded(true);
      setError('');
    };
    if (options.mode === 'reset') {
      const cached = peekReadBase(firstPage);
      if (cached) {
        show(cached, false, answerSeq(cached));
        setLoading(false);
        options = { mode: 'refresh' };
      }
    }
    if (options.mode === 'append') {
      pendingPageRef.current = PAGE_SIZE;
      setLoadingMore(true);
    } else if (options.mode === 'reset') {
      pendingPageRef.current = 0;
      setLoading(true);
    }
    try {
      const limit = options.mode === 'refresh' ? Math.min(Math.max(PAGE_SIZE, shownRef.current + pendingPageRef.current), MAX_REFRESH) : PAGE_SIZE;
      // The first page goes through the cache, so a warm in flight (or a
      // second mount in dev) shares one request; longer lists read directly.
      const direct = !(options.mode !== 'append' && limit === PAGE_SIZE);
      // A page read outside the cache notes when its request started.
      const startedAt = direct ? beginSeq() : undefined;
      const data = !direct
        ? await loadRead(firstPage, { force })
        : await client.listThreads({ ...listQuery, limit, offset: options.mode === 'append' ? options.offset : 0 });
      if (requestRef.current !== requestId) return;
      show(data, options.mode === 'append', startedAt ?? answerSeq(data));
      if (options.mode !== 'append') setReadData(firstPage, () => data);
    } catch (err) {
      if (requestRef.current !== requestId) return;
      failedRef.current = options;
      setError(err instanceof Error ? err.message : 'Could not load the inbox');
    } finally {
      if (requestRef.current === requestId) {
        pendingPageRef.current = 0;
        setLoading(false);
        setLoadingMore(false);
      }
    }
  }, [client, urlReady, listQuery, isDemoMode]);

  useEffect(() => { void load({ mode: 'reset' }); }, [load]);

  // The other views, loaded ahead of a pick: each then paints at once and refreshes behind itself.
  const warmTabs = useCallback((keys: readonly InboxTab[]) => {
    if (!urlReady) return;
    warmReads(keys.filter((key) => key !== tab).map((key) => inboxThreadsRead({ ...listQuery, tab: key }, isDemoMode)));
  }, [urlReady, tab, listQuery, isDemoMode]);
  // Once the list is up, the other views load in idle time; the filter's places wait for its panel.
  useEffect(() => {
    if (!hasLoaded || searching) return;
    const run = () => warmTabs(NAV_VIEWS);
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(run, 1500);
    return () => window.clearTimeout(timer);
  }, [hasLoaded, searching, warmTabs]);

  // Live updates, one source: realtime and actions both fire the inbox event.
  useInboxUpdates(() => { void load({ mode: 'refresh' }); });

  // A thread acted on (Mark handled, Send back, an answer) moves here in the
  // same frame, on this list's own copy and every page of it, as on every
  // cached read (query-cache.ts optimistic changes).
  const optimisticVersion = useOptimisticVersion();
  const listKey = inboxThreadsRead(listQuery, isDemoMode).key;
  const shownList = useMemo(() => withOptimistic<InboxThreadList>(listKey, {
    inboxes: [], threads: loadedThreads, counts: loadedCounts ?? ({} as InboxTabCounts), total: loadedTotal, latest_code: null,
    ...(loadedWaiting === undefined ? {} : { waiting: loadedWaiting }),
  }, listSeq), [listKey, loadedThreads, loadedCounts, loadedTotal, loadedWaiting, listSeq, optimisticVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- optimisticVersion: a change laid on or taken off
  // One rule decides what waits on you: the sidebar badge, this group and bold rows (inbox-view.ts).
  const waits = useCallback((row: InboxThreadSummary) => waitsOnYou(rowWaiting(row)), []);
  // What waits on you first, each part in the server's order: a row handled a moment ago (not yet re-read) joins the rest at once.
  const threads = useMemo(() => {
    const rows = shownList.threads;
    const waiting = rows.filter(waits);
    return waiting.length === 0 || waiting.length === rows.length ? rows : [...waiting, ...rows.filter((row) => !waits(row))];
  }, [shownList.threads, waits]);
  const counts = loadedCounts ? shownList.counts : null;
  const total = shownList.total;
  const retry = () => void load(failedRef.current);

  const waitingCount = shownList.waiting ?? threads.filter(waits).length;
  const ids = useMemo(() => threads.map((t) => t.id), [threads]);
  const select = useSelectMode(ids);

  const projectColor = useCallback((id: string) => projects.find((p) => p.id === id)?.color, [projects]);
  const projectOptions = useMemo(() => visibleProjects
    .filter((p) => p.status !== 'archived')
    .sort((a, b) => a.name.localeCompare(b.name)), [visibleProjects]);
  // One inbox needs no inbox filter; keep it while one is picked so it can be cleared.
  const showInboxFilter = inboxes.length > 1 || !!inboxId;
  const morePlace = (MORE_PLACES as readonly InboxTab[]).includes(tab) ? tab : null;
  const activeFilters = Number(!!stateFilter) + Number(!!morePlace) + Number(!lockedProject && !!projectFilter) + Number(!!inboxId);
  const filtersActive = activeFilters > 0 || searching || !!taskFilter;
  const clearFilters = () => {
    setStateFilter(null);
    if (morePlace) setTab('all');
    if (!lockedProject) setProjectFilter('');
    setInboxId('');
    setTaskFilter('');
    setSearchInput('');
    setSearch('');
    setSearchOpen(false);
  };
  const filteredTask = taskFilter ? tasks.find((task) => task.id === taskFilter) : null;
  // FYI, Updates, Codes and Filtered mail stay out of the Inbox; one quiet line at its end says how much and opens each.
  const hidden = tab === 'all' && !searching && !stateFilter
    ? ([
        ['fyi', counts?.fyi ?? 0, 'FYI'],
        ['updates', counts?.updates ?? 0, (n: number) => (n === 1 ? 'update' : 'updates')],
        ['codes', counts?.codes ?? 0, (n: number) => (n === 1 ? 'code' : 'codes')],
        ['ignored', counts?.ignored ?? 0, 'filtered'],
      ] as const).filter(([, count]) => count > 0)
    : [];
  const hiddenCount = hidden.reduce((sum, [, count]) => sum + count, 0);
  const hiddenLink = 'rounded font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
  const filteredNote = hidden.length > 0 && (
    <p className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 px-4 py-3 text-xs text-zinc-400">
      <span>Not in your inbox:</span>
      {hidden.map(([key, count, word]) => (
        <button key={key} type="button" onClick={() => setTab(key)} className={hiddenLink}>
          {count} {typeof word === 'function' ? word(count) : word}
        </button>
      ))}
    </p>
  );
  // The whole Inbox with nothing in it yet: one setup guide instead of two empty panes.
  const neverHadEmail = hasLoaded && threads.length === 0 && hiddenCount === 0 && !filtersActive && tab === 'all' && (counts?.everything ?? 0) === 0 && !error && (!embedded || !!emptyState);

  // Opening a thread from the list adds a history entry (Back closes it); the list keeps its place.
  const selectThread = useCallback((id: string | null, messageId: string | null = null) => {
    if (id && !selectedId) {
      // Below lg the thread replaces the list: its place is put back when the thread closes.
      restoreScroll.current = !window.matchMedia('(min-width: 1024px)').matches;
      savedScroll.current = scrollRef.current?.scrollTop ?? 0;
      pushNext.current = !embedded;
    }
    setSelectedId(id);
    setFocusMessageId(messageId);
  }, [selectedId, embedded]);
  const clearSelection = useCallback(() => setSelectedId(null), []);
  /** Back from a thread: the history entry its opening added, else closing it in place. */
  const closeThread = useCallback(() => {
    const state = window.history.state as { pmInboxThread?: string } | null;
    if (!embedded && state?.pmInboxThread && state.pmInboxThread === selectedId) window.history.back();
    else setSelectedId(null);
  }, [embedded, selectedId]);
  // Back on a phone: the list shows again where it was.
  useLayoutEffect(() => {
    if (selectedId || !restoreScroll.current || !scrollRef.current) return;
    restoreScroll.current = false;
    scrollRef.current.scrollTop = savedScroll.current;
  }, [selectedId]);

  const issueFor = useCallback((row: InboxThreadSummary) => isModuleEnabled(access, 'agents') ? sortIssue(inboxes.find(inbox => inbox.id === row.inbox_id)?.sorting_state) : null, [access, inboxes]);
  const agentOf = useCallback((row: InboxThreadSummary) => inboxes.find((inbox) => inbox.id === row.inbox_id)?.handler?.name ?? 'the agent', [inboxes]);

  /** The thread to open after one is handled: the next that waits on you after it, else the next row, else none. */
  const nextAfter = useCallback((id: string): string | null => {
    const index = ids.indexOf(id);
    if (index < 0) return null;
    const rest = [...threads.slice(index + 1), ...threads.slice(0, index)];
    return (rest.find((row) => waits(row)) ?? threads[index + 1] ?? threads[index - 1])?.id ?? null;
  }, [ids, threads, waits]);
  const advanceFrom = useCallback((id: string) => {
    if (selectedId !== id) return;
    const next = nextAfter(id);
    setFocusMessageId(null);
    setSelectedId(next);
  }, [selectedId, nextAfter]);

  // ── Acting on rows: at once on every read, the write behind, Undo on the toast ──

  const markHandled = useCallback(async (rows: InboxThreadSummary[]) => {
    const acting = rows.filter((row) => row.can_triage !== false);
    if (acting.length === 0) return;
    const advance = acting.some((row) => row.id === selectedId) ? selectedId : null;
    if (advance) advanceFrom(advance);
    let receipts: { id: string; undo: ThreadHandledUndo | undefined }[] = [];
    try {
      const { result, moves } = await changeRows(isDemoMode, acting, { kind: 'handled', at: new Date().toISOString(), by: null }, async () => {
        const settled = await Promise.allSettled(acting.map((row) => client.markHandled(row.id)));
        const failed = settled.filter((outcome) => outcome.status === 'rejected');
        if (failed.length === acting.length) throw (failed[0] as PromiseRejectedResult).reason;
        return settled.map((outcome, i) => ({ id: acting[i].id, ok: outcome.status === 'fulfilled', undo: outcome.status === 'fulfilled' ? outcome.value.undo : undefined }));
      });
      receipts = result.filter((r) => r.ok);
      const failed = result.length - receipts.length;
      const word = receipts.length === 1 ? 'Marked handled' : `Marked ${receipts.length} handled`;
      toast(failed ? 'info' : 'success', failed ? `${word}. ${failed} could not be marked; try again.` : word, {
        action: {
          label: 'Undo',
          onClick: () => {
            const done = new Set(receipts.map((r) => r.id));
            void undoRows(isDemoMode, moves.filter((move) => done.has(move.threadId)), () => Promise.all(receipts
              .filter((r) => r.undo)
              .map((r) => client.undoHandled(r.id, r.undo!))))
              .catch((err) => toast('error', err instanceof Error ? err.message : 'Could not undo it'));
          },
        },
      });
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : 'Could not mark it handled');
    }
  }, [client, isDemoMode, selectedId, advanceFrom]);

  const sendBack = useCallback(async (rows: InboxThreadSummary[]) => {
    const acting = rows.filter((row) => row.can_triage !== false && !row.has_new);
    if (acting.length === 0) return;
    if (acting.some(issueFor)) {
      toast('info', 'Nothing sent back. Open the affected thread to check its sorting settings first.');
      return;
    }
    const agents = [...new Set(acting.map(agentOf))];
    const to = agents.length === 1 ? agents[0] : 'their agents';
    try {
      const { result } = await changeRows(isDemoMode, acting, { kind: 'send_back', messageId: null }, async () => {
        const settled = await Promise.allSettled(acting.map((row) => client.sendBack(row.id, null)));
        const failed = settled.filter((outcome) => outcome.status === 'rejected');
        if (failed.length === acting.length) throw (failed[0] as PromiseRejectedResult).reason;
        return failed.length;
      });
      const sent = acting.length - result;
      toast(result ? 'info' : 'success', `${sent === 1 ? 'Sent back' : `Sent ${sent} back`} to ${to}. Waiting for a new plan.${result ? ` ${result} could not be sent.` : ''}`);
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : 'Could not send it back');
    }
  }, [client, isDemoMode, agentOf, issueFor]);

  /** A filtered thread back to the Inbox: the agent reads its newest filtered email in full, and its sender always from now on. */
  const moveToInbox = useCallback(async (row: InboxThreadSummary) => {
    try {
      const detail = await loadRead(inboxThreadRead(row.id, isDemoMode));
      const filtered = [...detail.messages].reverse().find((message) => message.status === 'ignored');
      if (!filtered) return;
      await changeThread(isDemoMode, detail, { kind: 'send_back', messageId: filtered.id }, () => client.moveToInbox(row.id, filtered.id));
      toast('success', 'Moved to the Inbox.');
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : 'Could not move it to the Inbox');
    }
  }, [client, isDemoMode]);

  /** Mail from this sender goes straight to Filtered from now on; Undo switches the rule off. */
  const alwaysFilter = useCallback(async (row: InboxThreadSummary) => {
    const address = row.sender?.address;
    if (!address) return;
    try {
      const { rule } = await client.createSenderRule({
        match_kind: 'address', match_value: address, topic: null, action: 'ignore', reason: 'Filtered from the Inbox list.',
        ...(canRuleEveryInbox ? {} : { scope: 'inbox' as const, inbox_id: row.inbox_id }),
      });
      toast('success', `Mail from ${address} goes to Filtered from now on.`, {
        action: {
          label: 'Undo',
          onClick: () => void client.updateSenderRule(rule.id, { enabled: false })
            .then(() => toast('success', `Mail from ${address} reaches the Inbox again`))
            .catch((err) => toast('error', err instanceof Error ? err.message : 'Could not undo it')),
        },
      });
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : 'Could not make the rule');
    }
  }, [client, canRuleEveryInbox]);

  const rowActions = useCallback((row: InboxThreadSummary): RowAction[] => {
    if (row.can_triage === false) return [];
    const agent = agentOf(row);
    return [
      ...(row.state !== 'handled' || waits(row) ? [{ label: 'Mark handled', icon: <Check size={14} aria-hidden="true" />, onClick: () => void markHandled([row]) }] : []),
      ...(row.place === 'ignored' && !row.meeting
        ? [{ label: 'Move to Inbox', icon: <InboxIcon size={14} aria-hidden="true" />, onClick: () => void moveToInbox(row) }]
        : !row.has_new && !issueFor(row) ? [{ label: `Send back to ${agent}`, icon: <ICONS.sendBack size={14} aria-hidden="true" />, onClick: () => void sendBack([row]) }] : []),
      ...(canManageRules && !isDemoMode && !row.meeting && row.sender?.address && row.place !== 'ignored'
        ? [{ label: 'Always filter this sender', icon: <Filter size={14} aria-hidden="true" />, onClick: () => void alwaysFilter(row), divider: true }]
        : []),
    ];
  }, [agentOf, issueFor, waits, markHandled, moveToInbox, sendBack, canManageRules, isDemoMode, alwaysFilter]);

  // ── Keyboard: J/K or the arrows move, Enter opens, E marks handled, X selects, Escape clears ──

  const focusRow = useCallback((index: number) => {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-row-open]');
    if (!buttons?.length) return;
    const clamped = Math.max(0, Math.min(buttons.length - 1, index));
    buttons[clamped].focus();
  }, []);
  const focusedIndex = () => {
    const active = document.activeElement as HTMLElement | null;
    const id = active?.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId;
    return id ? ids.indexOf(id) : -1;
  };
  useEffect(() => {
    if (embedded) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTyping(event.target)) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"], [role="menu"]')) return;
      const key = event.key.toLowerCase();
      const inList = !!listRef.current?.contains(document.activeElement);
      const at = focusedIndex();
      const current = at >= 0 ? at : selectedId ? ids.indexOf(selectedId) : -1;
      if (key === 'j' || (inList && key === 'arrowdown')) {
        event.preventDefault();
        focusRow(current + 1);
      } else if (key === 'k' || (inList && key === 'arrowup')) {
        event.preventDefault();
        focusRow(current < 0 ? 0 : current - 1);
      } else if (key === 'e') {
        // The row with focus, else the open thread.
        const row = threads[at] ?? threads.find((t) => t.id === selectedId);
        if (!row) return;
        event.preventDefault();
        void markHandled(select.active && select.chosen.length ? threads.filter((t) => select.isSelected(t.id)) : [row]);
      } else if (key === 'x') {
        const row = threads[current];
        if (!row) return;
        event.preventDefault();
        if (!select.active) select.start();
        select.toggle(row.id);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const rowKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    // Arrow keys stay in the list; the window handler moves focus.
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') event.preventDefault();
  };

  // ── The list ──

  const subNavActive = (NAV_VIEWS as readonly InboxTab[]).includes(tab) ? tab : ('' as InboxTab);
  const showSearchBox = searchQuery === undefined && (searchOpen || !!searchInput);
  const toolbarMenu: RowAction[] = [
    ...(canManageRules && !isDemoMode ? [{ label: 'Mail rules', icon: <Filter size={14} aria-hidden="true" />, onClick: () => setRulesOpen(true), description: 'Who goes straight to Filtered, FYI or always to the agent' }] : []),
    ...(threads.length ? [{ label: select.active ? 'Done selecting' : 'Select threads', icon: <SquareCheck size={14} aria-hidden="true" />, onClick: () => (select.active ? select.exit() : select.start()), divider: canManageRules && !isDemoMode }] : []),
  ];

  const toolbar = (
    <div className="flex items-center gap-1 border-b border-white/[0.06] p-2 sm:gap-2 sm:p-3">
      {showSearchBox ? (
        <div className="min-w-0 flex-1">
          <TextInput
            ref={searchRef}
            type="text"
            inputMode="search"
            value={searchInput}
            onChange={setSearchInput}
            placeholder="Search all email"
            leftIcon={Search}
            size="sm"
            autoFocus={searchOpen && !searchInput}
            aria-label="Search subject, sender, project, summary and text, in every view"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                setSearchInput('');
                setSearch('');
                setSearchOpen(false);
              }
            }}
          />
        </div>
      ) : (
        <div className="min-w-0 flex-1 overflow-x-auto" {...intent(() => warmTabs(NAV_VIEWS))}>
          <SubNav
            label="Views"
            active={subNavActive}
            onChange={(key) => { setTab(key); setStateFilter((current) => (key === 'all' ? current : null)); }}
            items={NAV_VIEWS.map((key) => ({ key, label: INBOX_TAB_LABELS[key], warm: () => warmTabs([key]) }))}
          />
        </div>
      )}
      {searchQuery === undefined && (showSearchBox ? (
        <IconButton label="Close search" icon={<X />} onClick={() => { setSearchInput(''); setSearch(''); setSearchOpen(false); }} />
      ) : (
        <IconButton label="Search all email" icon={<Search />} onClick={() => setSearchOpen(true)} />
      ))}
      <FilterButton activeCount={activeFilters} onClear={() => { setStateFilter(null); if (morePlace) setTab('all'); if (!lockedProject) setProjectFilter(''); setInboxId(''); }} iconOnly label="Filter email" title="Filter email">
        <FilterSection label="Show only">
          {STATE_FILTERS.filter((f) => !(lockedProject && f.key === 'unassigned')).map((f) => (
            <FilterOption key={f.key} selected={stateFilter === f.key} onToggle={() => setStateFilter(stateFilter === f.key ? null : f.key)}>
              {f.label}
              {!!counts?.[f.key] && <span className="tabular-nums text-zinc-500">{counts[f.key]}</span>}
            </FilterOption>
          ))}
        </FilterSection>
        <FilterSection label="Also in">
          {MORE_PLACES.map((key) => (
            <FilterOption key={key} selected={tab === key} onToggle={() => setTab(tab === key ? 'all' : key)}>
              {PLACE_WORDS[key]}
              {!!counts?.[key] && <span className="tabular-nums text-zinc-500">{counts[key]}</span>}
            </FilterOption>
          ))}
        </FilterSection>
        {!lockedProject && projectOptions.length > 0 && (
          <FilterSection label="Project">
            <div className="flex max-h-40 w-full flex-wrap gap-1.5 overflow-y-auto">
              {projectOptions.map((p) => (
                <FilterOption key={p.id} selected={projectFilter === p.id} onToggle={() => setProjectFilter(projectFilter === p.id ? '' : p.id)} className="truncate">
                  {p.name}
                </FilterOption>
              ))}
            </div>
          </FilterSection>
        )}
        {showInboxFilter && (
          <FilterSection label="Inbox">
            {inboxes.map((inbox) => {
              const name = inboxDisplayName(inbox, access?.member_id);
              return (
                <FilterOption key={inbox.id} selected={inboxId === inbox.id} onToggle={() => setInboxId(inboxId === inbox.id ? '' : inbox.id)} className="truncate">
                  {inbox.enabled ? name : `${name} (off)`}
                </FilterOption>
              );
            })}
          </FilterSection>
        )}
      </FilterButton>
      {toolbarMenu.length > 0 && (
        <Tooltip content="More. Keys: J and K move, Enter opens, E marks handled, X selects, ? lists them all">
          <RowActionsMenu actions={toolbarMenu} label="More inbox actions" icon={<ICONS.more size={16} aria-hidden="true" />} />
        </Tooltip>
      )}
    </div>
  );

  const showGroups = waitingCount > 0 && !stateFilter;
  const firstOther = showGroups ? threads.findIndex((row) => !waits(row)) : -1;

  const list = (
    <div className="flex h-full min-h-0 flex-col">
      {toolbar}

      {/* The one task this list is narrowed to, shaped like a field: cleared with its X. */}
      {taskFilter && (
        <div className="flex items-center gap-2 border-b border-white/[0.06] px-3 py-2 text-xs text-zinc-300">
          <SquareCheck size={13} className="flex-shrink-0 text-emerald-300" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">Email for <span className="font-medium">{filteredTask?.title ?? 'one task'}</span></span>
          <IconButton size="sm" label="Show every email" icon={<X />} onClick={() => setTaskFilter('')} />
        </div>
      )}

      {/* A later load failed: the list stays, with the problem and a retry above it. */}
      {error && hasLoaded && (
        <div role="alert" className="flex flex-wrap items-center gap-2 border-b border-red-400/20 bg-red-500/[0.06] px-4 py-2.5">
          <AlertTriangle size={14} className="flex-shrink-0 text-red-300" aria-hidden="true" />
          <p className="min-w-0 flex-1 text-xs text-zinc-200">{error}</p>
          <Button variant="secondary" size="sm" icon={<RefreshCw size={13} aria-hidden="true" />} onClick={retry} disabled={loading || loadingMore}>
            Try again
          </Button>
        </div>
      )}

      {ownersReadPersonal && !ownersReadSeen && (
        <div className="flex items-center gap-2 border-b border-white/[0.06] py-1 pl-4 pr-2">
          <p className="min-w-0 flex-1 text-[11px] text-zinc-400">{OWNERS_READ_PERSONAL_LINE}</p>
          <IconButton size="sm" label="Got it" icon={<X />} onClick={dismissOwnersRead} />
        </div>
      )}

      {tab === 'all' && !searching && latestCode && <PinnedCode code={latestCode} onOpen={() => selectThread(latestCode.thread_id)} />}

      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto" aria-busy={loading}>
        {loading && !hasLoaded ? (
          <ul className="space-y-1 p-2" aria-label="Loading email">
            {Array.from({ length: 7 }).map((_, i) => (
              <li key={i} className="flex gap-3 rounded-lg px-3 py-3">
                <div className="h-7 w-7 flex-shrink-0 animate-pulse rounded-full bg-white/[0.06] motion-reduce:animate-none" />
                <div className="min-w-0 flex-1 space-y-2">
                  <div className="flex justify-between gap-3">
                    <div className="h-3.5 w-32 animate-pulse rounded bg-white/[0.08] motion-reduce:animate-none" />
                    <div className="h-3 w-10 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
                  </div>
                  <div className="h-3 w-48 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
                  <div className="h-3 w-full animate-pulse rounded bg-white/[0.04] motion-reduce:animate-none" />
                </div>
              </li>
            ))}
          </ul>
        ) : error && !hasLoaded ? (
          <EmptyState variant="error" title="Couldn't load your email" description={error} onRetry={retry} retrying={loading} />
        ) : threads.length === 0 ? (
          <>
            {filtersActive ? (
              <EmptyState variant="filtered" icon={<SearchX />} title={searching ? 'No email matches your search' : 'No email matches these filters'}
                description={searching ? 'Search looks in every view: subject, sender, project, summary and text.' : 'Try another state, project or inbox.'}
                onClearFilters={clearFilters} />
            ) : (
              <EmptyState
                icon={<Mail />}
                title={tab === 'all' && hiddenCount ? 'Nothing that needs reading' : VIEW_EMPTY[tab]?.title ?? 'No email here'}
                description={lockedProject && tab === 'all' ? 'Email about this project will appear here.' : VIEW_EMPTY[tab]?.description}
                action={tab === 'ignored' && canManageRules && !isDemoMode
                  ? <Button size="sm" variant="secondary" icon={<Filter size={13} aria-hidden="true" />} onClick={() => setRulesOpen(true)}>Mail rules</Button>
                  : undefined}
              />
            )}
            {filteredNote}
          </>
        ) : (
          <div data-select-list="">
            <ul ref={listRef} className="p-1.5" aria-label="Email threads">
              {threads.map((thread, index) => {
                const active = thread.id === selectedId;
                const waiting = waits(thread);
                const agent = agentOf(thread);
                const status = rowStatus(thread, waiting, agent, issueFor(thread));
                const checked = select.isSelected(thread.id);
                const actions = rowActions(thread);
                const place = searching && thread.place ? PLACE_LABEL[thread.place] : null;
                const sender = thread.meeting ? thread.meeting.title : thread.sender?.name || thread.sender?.address || 'Unknown sender';
                const projectsLine = !lockedProject && thread.projects.length > 0
                  ? `${thread.projects[0].name}${thread.projects.length > 1 ? ` +${thread.projects.length - 1}` : ''}`
                  : null;
                const inboxLine = !inboxId && inboxes.length > 1 ? thread.inbox_name : null;
                return (
                  <li key={thread.id} data-thread-id={thread.id}>
                    {showGroups && index === 0 && firstOther !== 0 && (
                      <GroupLabel as="h3" className="px-3 pb-1 pt-2">Needs you ({waitingCount})</GroupLabel>
                    )}
                    {showGroups && index === firstOther && firstOther > 0 && (
                      <GroupLabel as="h3" className="mt-2 px-3 pb-1 pt-2">Everything else</GroupLabel>
                    )}
                    <div className={`group relative flex items-start gap-1 rounded-xl transition-colors ${
                      active
                        ? 'bg-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-inset ring-white/[0.08]'
                        : checked ? 'bg-brand-500/[0.08]' : 'hover:bg-white/[0.035]'
                    }`}>
                      {/* The face, or the checkbox while selecting (hover or focus shows it too). */}
                      <span className="relative flex h-11 w-10 flex-shrink-0 items-center justify-center pl-2 pt-1">
                        {select.active || checked ? (
                          <SelectCheckbox checked={checked} label={thread.subject || sender} onToggle={(range) => select.toggle(thread.id, range)} />
                        ) : (
                          <>
                            <span className="group-hover:invisible group-focus-within:invisible">
                              {thread.meeting
                                ? <span className="flex h-7 w-7 items-center justify-center rounded-full bg-white/[0.06]"><Video size={14} className="text-zinc-400" aria-hidden="true" /></span>
                                : <Avatar name={sender} size="sm" />}
                            </span>
                            <span className="invisible absolute inset-0 flex items-center justify-center pl-2 pt-1 group-hover:visible group-focus-within:visible">
                              <SelectCheckbox checked={false} label={thread.subject || sender} onToggle={() => { select.start(); select.toggle(thread.id); }} />
                            </span>
                          </>
                        )}
                      </span>
                      <button
                        type="button"
                        data-row-open=""
                        onClick={() => (select.active ? select.toggle(thread.id) : selectThread(thread.id))}
                        onKeyDown={rowKeyDown}
                        {...intent(() => void warmRead(inboxThreadRead(thread.id, isDemoMode)))}
                        aria-current={active ? 'true' : undefined}
                        className="min-w-0 flex-1 rounded-xl py-2.5 pl-1 pr-3 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500"
                      >
                        <span className="flex items-baseline justify-between gap-2">
                          <span className={`flex min-w-0 items-center gap-1.5 text-sm ${waiting ? 'font-semibold text-white' : 'font-medium text-zinc-300'}`}>
                            <span className="truncate">{sender}</span>
                            {thread.message_count > 1 && (
                              <span className="inline-flex flex-shrink-0 items-center gap-1 text-[11px] font-normal text-zinc-400">
                                {thread.meeting ? <MessageSquare size={11} aria-hidden="true" /> : <Mail size={11} aria-hidden="true" />}
                                <span className="sr-only">{thread.message_count} {thread.meeting ? 'messages' : 'emails'}</span>
                                <span aria-hidden="true">{thread.message_count}</span>
                              </span>
                            )}
                            {waiting && <span className="sr-only">, waits on you</span>}
                          </span>
                          <time dateTime={thread.last_message_at} className="flex-shrink-0 text-xs tabular-nums text-zinc-400">
                            {formatAgo(thread.last_message_at)}
                            <span className="sr-only">, {formatFull(thread.last_message_at)}</span>
                          </time>
                        </span>
                        {/* A meeting's title leads its row; this line says when it ran. */}
                        <span className={`mt-0.5 block truncate text-sm ${waiting ? 'text-zinc-100' : 'text-zinc-400'}`}>
                          {thread.meeting
                            ? formatMeetingTime(thread.meeting.starts_at, thread.meeting.ends_at) ?? 'Meeting'
                            : thread.subject || '(no subject)'}
                        </span>
                        {/* Where it stands, when the agent has said; else the newest email's opening. */}
                        {(thread.summary || thread.snippet) && (
                          <span className="mt-0.5 line-clamp-1 text-xs text-zinc-400">
                            {thread.summary && <span className="sr-only">Where it stands: </span>}
                            {thread.summary || thread.snippet}
                          </span>
                        )}
                        {(status || projectsLine || inboxLine || place) && (
                          <span className="mt-1.5 flex min-w-0 items-center gap-2 pr-7">
                            {status && <RowStatusPill status={status} />}
                            <span className="flex min-w-0 items-center gap-1.5 truncate text-[11px] text-zinc-400">
                              {projectsLine && (
                                <>
                                  <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full" style={{ backgroundColor: projectColor(thread.projects[0].id) ?? 'currentColor' }} aria-hidden="true" />
                                  <span className="truncate">{projectsLine}</span>
                                </>
                              )}
                              {[inboxLine, place].filter(Boolean).map((text) => (
                                <span key={text} className="truncate before:mr-1.5 before:content-['·'] first:before:hidden">{text}</span>
                              ))}
                            </span>
                          </span>
                        )}
                      </button>
                      {actions.length > 0 && !select.active && (
                        <span className="absolute bottom-2 right-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100">
                          <RowActionsMenu actions={actions} label={`Actions for ${thread.subject || sender}`} icon={<ICONS.more size={16} aria-hidden="true" />} triggerClassName="!p-1" />
                        </span>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
            <ShowMore
              shown={threads.length}
              total={total}
              step={PAGE_SIZE}
              noun="threads"
              busy={loadingMore}
              className="border-t border-white/[0.06]"
              onMore={() => { if (!loadingMore) void load({ mode: 'append', offset: loadedThreads.length }); }}
            />
            {threads.length >= total && filteredNote}
            {/* Pinned to the bottom of the scroll area while selecting (its wrapper spans the list, so it can stick). */}
            {select.active && (
              <div className="sticky bottom-0 z-(--z-sticky) px-2 pb-1">
                <SelectionBar count={select.chosen.length} total={threads.length} onSelectAll={select.toggleAll} onExit={select.exit} label="Selected threads">
                  {select.chosen.length > 0 && (
                    <>
                      <Button size="sm" variant="ghost" icon={<ICONS.sendBack size={13} aria-hidden="true" />}
                        onClick={() => { void sendBack(threads.filter((t) => select.isSelected(t.id))); select.exit(); }}>
                        Send back
                      </Button>
                      <Button size="sm" icon={<Check size={13} aria-hidden="true" />}
                        onClick={() => { void markHandled(threads.filter((t) => select.isSelected(t.id))); select.exit(); }}>
                        Mark {select.chosen.length} handled
                      </Button>
                    </>
                  )}
                </SelectionBar>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <div
      // On the Inbox page it fills the space under the header (the page is a full-height column).
      className={embedded ? 'min-h-0 flex-1 overflow-hidden' : 'glass-card min-h-[520px] flex-1 overflow-hidden rounded-xl'}
    >
      <SenderRulesManager isOpen={rulesOpen} onClose={() => setRulesOpen(false)} onChanged={() => void load({ mode: 'refresh' })} />
      {neverHadEmail ? (embedded ? emptyState : <InboxEmptyState />) : (
      <div className="grid h-full grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
        <div className={`h-full min-h-0 lg:border-r lg:border-white/[0.06] ${selectedId ? 'hidden lg:block' : 'block'}`}>{list}</div>
        <div className={`h-full min-h-0 flex-col ${selectedId ? 'flex' : 'hidden lg:flex'}`}>
          {selectedId ? (
            <div className="min-h-0 flex-1">
              <ThreadView
                key={selectedId}
                threadId={selectedId}
                focusMessageId={focusMessageId}
                onMissing={clearSelection}
                onBack={closeThread}
                onHandled={() => advanceFrom(selectedId)}
              />
            </div>
          ) : (
            <EmptyState className="h-full" icon={<InboxIcon />} title="Pick a thread" description="Read the email and what the agent did with it." />
          )}
        </div>
      </div>
      )}
    </div>
  );
}

/**
 * The newest one-time code, pinned above the Inbox while it is fresh, so
 * signing in never means opening Codes. It hides itself when it expires.
 */
function PinnedCode({ code, onOpen }: { code: InboxLatestCode; onOpen: () => void }) {
  const expiresAt = new Date(code.received_at).getTime() + CODE_PIN_MINUTES * 60_000;
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    // Ticks each minute for the age, and once more when it expires.
    const tick = setInterval(() => setNow(new Date()), 60_000);
    const expire = setTimeout(() => setNow(new Date()), Math.max(0, expiresAt - Date.now()));
    return () => { clearInterval(tick); clearTimeout(expire); };
  }, [expiresAt]);
  if (now.getTime() >= expiresAt) return null;
  const from = code.sender?.name || code.sender?.address || 'A sender';
  return (
    <div className="flex items-center gap-2 border-b border-white/[0.06] bg-brand-500/10 px-3 py-2">
      <KeyRound size={14} className="flex-shrink-0 text-brand-300" aria-hidden="true" />
      <button
        type="button"
        onClick={onOpen}
        className="min-w-0 flex-1 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <span className="block truncate text-[11px] text-zinc-300">{from} code, {formatAgo(code.received_at, { now, midSentence: true })}</span>
        <span className="block font-mono text-sm tracking-wider text-white">{code.code ?? 'Open to see the code'}</span>
      </button>
      {code.code && <CopyValueButton value={code.code} label={`Copy the code from ${from}`} />}
    </div>
  );
}
