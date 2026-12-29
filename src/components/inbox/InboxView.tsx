'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Check, Filter, Inbox as InboxIcon, Mail, RefreshCw, SearchX, SquareCheck, X } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useAuth } from '@/lib/auth-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { SelectionBar, useSelectMode } from '@/components/ui/SelectionBar';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore } from '@/components/ui/ShowMore';
import { toast } from '@/components/ui/Toast';
import { inboxClient } from '@/lib/communications/inbox-client';
import { inboxDisplayName, OWNERS_READ_PERSONAL_LINE, type InboxFilter, type InboxTab, type InboxThreadList, type InboxThreadSummary, type ThreadHandledResult } from '@/lib/communications/inbox-types';
import { isInboxFilter, isInboxTab, waitsOnYou } from '@/lib/communications/inbox-view';
import { rowWaiting } from '@/lib/communications/inbox-optimistic';
import { changeRows, undoRows } from '@/lib/communications/inbox-actions';
import { sortIssue } from '@/lib/communications/inbox-waiting';
import { ThreadView } from './ThreadView';
import { doneToast } from './thread-parts';
import { appendInboxPage, currentInboxPage, type InboxPage } from './inbox-page';
import { InboxRows, InboxRowsLoading } from './list/InboxRows';
import type { RowHandlers } from './list/InboxRow';
import { InboxToolbar, type PickOne } from './list/InboxToolbar';
import { PinnedCode } from './list/PinnedCode';
import { placeRows, type Placement } from './list/placement';
import { MORE_PLACES, VIEW_EMPTY, doneWords } from './list/row-words';
import { INBOX_PAGE_SIZE, inboxThreadsRead } from '@/lib/reads';
import { answerSeq, beginSeq, loadRead, peekReadBase, readSession, useOptimisticVersion, warmRead, withOptimistic } from '@/lib/query-cache';
import { SenderRulesManager } from './SenderRulesManager';
import { InboxEmptyState } from './InboxEmptyState';
import { useInboxUpdates } from './use-inbox-updates';

const PAGE_SIZE = INBOX_PAGE_SIZE;
/** The most a quiet refresh re-reads at once (the route's cap). */
const MAX_REFRESH = 1000;
const NO_ROWS: InboxThreadSummary[] = [];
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
  onClearSearch?: () => void;
}

/** Where a link into an embedded inbox lands: a thread (and email) to open, or a task to filter by. */
export interface InboxLink {
  thread?: string | null;
  message?: string | null;
  task?: string | null;
}

/** The one waiting rule (inbox-view.ts): the sidebar badge, the first group and the bold rows all follow it. */
const waits = (row: InboxThreadSummary) => waitsOnYou(rowWaiting(row));

const isTyping = (target: EventTarget | null) => {
  const el = target as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || !!el.isContentEditable;
};

/**
 * The Inbox: conversations on the left, the open one on the right (one pane
 * at a time on phones). What waits on you comes first ("Needs you"), by the
 * same rule as the sidebar badge (waitsOnYou), then everything else by date;
 * one you just finished keeps its place (list/placement.ts).
 * There is no compose, reply, forward or New Email here, by rule.
 */
export function InboxView({ projectId, embedded = false, emptyState, searchQuery, onClearSearch, link }: InboxViewProps) {
  const { isDemoMode } = useDemo();
  const { projects, visibleProjects, tasks } = useApp();
  const { access } = useAuth();
  // Rules for one inbox: managing inboxes. Rules for every inbox: receiving setup.
  const canManageRules = hasPermission(access, 'inbound_email.manage') || hasPermission(access, 'inbound_email.setup');
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const [rulesOpen, setRulesOpen] = useState(false);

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

  const [page, setPage] = useState<InboxPage | null>(null);
  const ownersReadKey = access?.member_id ? `${OWNERS_READ_SEEN}:${isDemoMode ? 'demo' : 'live'}:${access.member_id}` : null;
  const [ownersReadSeen, setOwnersReadSeen] = useState(true);
  const [pending, setPending] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [failure, setFailure] = useState<{ key: string; message: string } | null>(null);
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
  /** The next URL write adds a history entry (a thread opened from the list), so Back closes it. */
  const pushNext = useRef(false);

  useEffect(() => {
    if (!ownersReadKey) return;
    try { setOwnersReadSeen(window.localStorage.getItem(ownersReadKey) === '1'); } catch { setOwnersReadSeen(false); }
  }, [ownersReadKey]);
  const dismissOwnersRead = () => {
    setOwnersReadSeen(true);
    if (!ownersReadKey) return;
    try { window.localStorage.setItem(ownersReadKey, '1'); } catch { /* this browser keeps nothing: it shows again next time */ }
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
    setSearchOpen(!!q);
    setSelectedId(params.get('thread'));
    setFocusMessageId(params.get('message'));
  }, [lockedProject]);
  useEffect(() => {
    if (embedded) return;
    readUrl();
    setUrlReady(true);
    // Back and Forward: a thread opened from the list closes (or opens again) with the list as it was.
    const onPop = readUrl;
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [embedded, readUrl]);

  // An embedded inbox (a project's Inbox tab) opens what a link names, each time it names something new.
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
      // A thread opened from the list and then switched (a link to another one): Back still closes it.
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

  const listKey = inboxThreadsRead(listQuery, isDemoMode).key;
  const currentPage = currentInboxPage(page, listKey);
  const hasLoaded = !!currentPage;
  const error = failure?.key === listKey ? failure.message : '';
  const loading = pending || (!hasLoaded && !error);
  const loadedCount = currentPage?.data.threads.length ?? 0;
  const latestCode = currentPage?.data.latest_code;
  // Mailbox choices apply across filters, even while a new query loads or fails.
  const inboxes = useMemo(() => page?.data.inboxes ?? [], [page]);
  const ownersReadPersonal = currentPage?.data.owners_read_personal;

  useLayoutEffect(() => {
    shownRef.current = loadedCount;
  }, [loadedCount]);

  // A new filter (a new `load`) starts over from the first page; a newer
  // request always wins, so a slow page never lands on the wrong filter.
  const load = useCallback(async (requested: LoadOptions) => {
    if (!urlReady) return;
    let options = requested;
    // Only a real change (an inbox update) forces a read; a list painted from
    // a fresh cached answer is left as it is.
    const force = requested.mode === 'refresh';
    const requestId = ++requestRef.current;
    const session = readSession();
    const current = () => requestRef.current === requestId && session === readSession();
    // The first page of every filter is a cached read (reads.ts): a filter
    // seen before, or warmed from the sidebar or the project's tab, paints
    // at once and refreshes behind itself instead of showing the skeleton.
    const firstPage = inboxThreadsRead(listQuery, isDemoMode);
    const show = (data: InboxThreadList, append: boolean, seq: number | undefined) => {
      const next = { key: firstPage.key, data, seq };
      setPage((previous) => append ? appendInboxPage(previous, next) : next);
      setFailure(null);
    };
    if (options.mode === 'reset') {
      pendingPageRef.current = 0;
      setLoadingMore(false);
      setFailure(null);
      const cached = peekReadBase(firstPage);
      if (cached) {
        show(cached, false, answerSeq(cached));
        setPending(false);
        options = { mode: 'refresh' };
      }
    }
    if (options.mode === 'append') {
      pendingPageRef.current = PAGE_SIZE;
      setLoadingMore(true);
    } else if (options.mode === 'reset') {
      setPending(true);
    }
    try {
      const limit = options.mode === 'refresh' ? Math.min(Math.max(PAGE_SIZE, shownRef.current + pendingPageRef.current), MAX_REFRESH) : PAGE_SIZE;
      // Let the cache own every replacement, including a long refresh.
      // A late response after sign-out must never repopulate a cleared key.
      const startedAt = options.mode === 'append' ? beginSeq() : undefined;
      const data = options.mode === 'append'
        ? await client.listThreads({ ...listQuery, limit, offset: options.offset })
        : await loadRead(limit === PAGE_SIZE ? firstPage : {
            ...firstPage, load: () => client.listThreads({ ...listQuery, limit, offset: 0 }),
          }, { force });
      if (!current()) return;
      show(data, options.mode === 'append', startedAt ?? answerSeq(data));
    } catch (err) {
      if (!current()) return;
      failedRef.current = options;
      setFailure({ key: firstPage.key, message: err instanceof Error && err.message ? err.message : 'Could not load the inbox' });
    } finally {
      if (current()) {
        pendingPageRef.current = 0;
        setPending(false);
        setLoadingMore(false);
      }
    }
  }, [client, urlReady, listQuery, isDemoMode]);

  useLayoutEffect(() => {
    // Start the new request before paint so cached tabs stay instant.
    void load({ mode: 'reset' });
    return () => { requestRef.current++; };
  }, [load]);

  // Match the state that switching tabs will actually keep. Reading another
  // mailbox or typing in search must not start requests for unseen lists.
  const warmTab = (key: InboxTab) => {
    if (!urlReady || searching || key === tab) return;
    void warmRead(inboxThreadsRead({ ...listQuery, tab: key, state: null }, isDemoMode));
  };

  // Live updates, one source: realtime and actions both fire the inbox event.
  useInboxUpdates(() => { void load({ mode: 'refresh' }); });

  // A thread acted on (Done, Approve, an answer) changes here in the
  // same frame, on this list's own copy and every page of it, as on every
  // cached read (query-cache.ts optimistic changes).
  const optimisticVersion = useOptimisticVersion();
  const shownList = useMemo(() => currentPage
    ? withOptimistic<InboxThreadList>(listKey, currentPage.data, currentPage.seq)
    : null, [listKey, currentPage, optimisticVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- an optimistic change was added or removed
  // Where each row sits, worked out while rendering from what it was: a finished row keeps its place.
  const [placed, setPlaced] = useState<Placement | null>(null);
  const placement = placeRows(placed, { key: listKey, server: currentPage?.data.threads ?? NO_ROWS, shown: shownList?.threads ?? NO_ROWS, waits });
  if (placement !== placed) setPlaced(placement);
  const threads = placement.rows;
  const counts = shownList?.counts;
  const total = shownList?.total ?? 0;
  const retry = () => void load(failedRef.current);

  const ids = useMemo(() => threads.map((t) => t.id), [threads]);
  const select = useSelectMode(ids);
  const exitSelection = select.exit;
  useLayoutEffect(() => {
    exitSelection();
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [listKey, exitSelection]);

  const chooseInbox = (id: string) => {
    if (inboxId === id) return;
    restoreScroll.current = false;
    pushNext.current = false;
    setSelectedId(null);
    setFocusMessageId(null);
    setInboxId(id);
  };

  const projectColor = useMemo(() => {
    const colors = new Map(projects.map((p) => [p.id, p.color]));
    return lockedProject ? null : (id: string) => colors.get(id);
  }, [projects, lockedProject]);
  const projectOptions = useMemo(() => visibleProjects
    .filter((p) => p.status !== 'archived')
    .sort((a, b) => a.name.localeCompare(b.name)), [visibleProjects]);
  // One inbox needs no inbox filter; keep it while one is picked so it can be cleared.
  const showInboxFilter = inboxes.length > 1 || !!inboxId;
  const morePlace = (MORE_PLACES as readonly InboxTab[]).includes(tab);
  const filtersActive = !!stateFilter || (!lockedProject && !!projectFilter) || !!inboxId || searching || !!taskFilter;
  const clearPicks = () => {
    setStateFilter(null);
    if (morePlace) setTab('all');
    if (!lockedProject) setProjectFilter('');
    chooseInbox('');
  };
  const clearFilters = () => {
    onClearSearch?.();
    setStateFilter(null);
    if (!lockedProject) setProjectFilter('');
    chooseInbox('');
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
  const neverHadEmail = hasLoaded && threads.length === 0 && hiddenCount === 0 && !filtersActive && !selectedId && !searchOpen && !typedSearch && tab === 'all' && (counts?.everything ?? 0) === 0 && !error && (!embedded || !!emptyState);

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

  // Why nobody sorts a row's inbox, by inbox: one answer per inbox, so a row renders only when its own changes.
  const issueOf = useMemo(() => {
    const issues = new Map(isModuleEnabled(access, 'agents') ? inboxes.map((inbox) => [inbox.id, sortIssue(inbox.sorting_state)]) : []);
    return (row: InboxThreadSummary) => issues.get(row.inbox_id) ?? null;
  }, [access, inboxes]);

  /** Done, on one row or every ticked one: at once on every read, the write behind, one Undo for all of it. */
  const finish = useCallback(async (rows: InboxThreadSummary[]) => {
    // One that is done already has nothing to finish; a draft or a question can still wait on it.
    const acting = rows.filter((row) => row.can_triage !== false && (!row.reviewed || waits(row)));
    if (acting.length === 0) return;
    try {
      const { result, moves } = await changeRows(isDemoMode, acting, { kind: 'handled', at: new Date().toISOString(), by: null }, async () => {
        const settled = await Promise.allSettled(acting.map((row) => client.markHandled(row.id)));
        const done = settled.flatMap((outcome, i): { id: string; answer: ThreadHandledResult }[] => (outcome.status === 'fulfilled' ? [{ id: acting[i].id, answer: outcome.value }] : []));
        if (done.length === 0) throw (settled[0] as PromiseRejectedResult).reason;
        return done;
      });
      const failed = acting.length - result.length;
      const words = result.length === 1 ? doneToast(result[0].answer) : doneWords(result.length, result.reduce((sum, { answer }) => sum + (answer.suggestions_left ?? 0), 0));
      toast(failed ? 'info' : 'success', failed ? `${words}. ${failed} didn’t go through. Try again.` : words, {
        action: {
          label: 'Undo',
          onClick: () => {
            const ids = new Set(result.map(({ id }) => id));
            void undoRows(isDemoMode, moves.filter((move) => ids.has(move.threadId)), () => Promise.all(result
              .flatMap(({ id, answer }) => (answer.undo ? [client.undoHandled(id, answer.undo)] : []))))
              .catch((err) => toast('error', err instanceof Error && err.message ? err.message : 'Could not undo it'));
          },
        },
      });
    } catch (err) {
      toast('error', err instanceof Error && err.message ? err.message : 'Could not mark it done');
    }
  }, [client, isDemoMode]);
  const finishChosen = () => {
    void finish(threads.filter((row) => select.isSelected(row.id)));
    select.exit();
  };

  // What the rows call: the same functions for the list's whole life, always reading what is on screen now.
  const now = useRef({ threads, select, selectThread, finish });
  useLayoutEffect(() => { now.current = { threads, select, selectThread, finish }; });
  const [on] = useState<RowHandlers>(() => ({
    open: (id) => now.current.selectThread(id),
    done: (id) => void now.current.finish(now.current.threads.filter((row) => row.id === id)),
    toggle: (id, range) => now.current.select.toggle(id, range),
    startWith: (id) => { now.current.select.start(); now.current.select.toggle(id); },
  }));

  // ── Keyboard: J/K or the arrows move, Enter opens, E is Done, X selects, Escape clears ──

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
      if (isTyping(event.target) || (event.target instanceof Element && event.target.closest('[role="dialog"]'))) return;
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
        if (select.active && select.chosen.length) finishChosen();
        else void finish([row]);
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

  // ── The list ──

  const picks: PickOne[] = [
    ...(lockedProject ? [] : [{ label: 'Project', value: projectFilter, options: projectOptions, onChange: setProjectFilter }]),
    ...(showInboxFilter ? [{
      label: 'Inbox', value: inboxId, onChange: chooseInbox,
      options: inboxes.map((inbox) => {
        const name = inboxDisplayName(inbox, access?.member_id);
        return { id: inbox.id, name: inbox.enabled ? name : `${name} (off)` };
      }),
    }] : []),
  ];
  const setsRules = canManageRules && !isDemoMode;

  const list = (
    <div className="flex h-full min-h-0 flex-col">
      <InboxToolbar
        tab={tab}
        onTab={(key) => { setTab(key); setStateFilter(null); }}
        onWarmTab={warmTab}
        filter={stateFilter}
        onFilter={setStateFilter}
        onClearFilters={clearPicks}
        counts={counts}
        inProject={!!lockedProject}
        picks={picks}
        search={searchQuery === undefined ? { text: searchInput, onChange: setSearchInput, open: searchOpen, onOpen: setSearchOpen } : null}
        selecting={threads.length ? select.active : null}
        onSelect={() => (select.active ? select.exit() : select.start())}
        onRules={setsRules ? () => setRulesOpen(true) : null}
      />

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
          <InboxRowsLoading />
        ) : error && !hasLoaded ? (
          <EmptyState variant="error" title="Couldn't load your email" description={error} onRetry={retry} retrying={loading} />
        ) : threads.length === 0 ? (
          <>
            {filtersActive ? (
              <EmptyState variant="filtered" icon={<SearchX />} title={searching ? 'Nothing found' : 'Nothing here'}
                description={searching ? 'Try a name, a subject or a word someone said.' : 'Turn the filter off to see everything.'}
                onClearFilters={clearFilters} />
            ) : (
              <EmptyState
                icon={tab === 'all' ? <Check /> : <Mail />}
                title={VIEW_EMPTY[tab]?.title ?? 'Nothing here'}
                description={lockedProject && tab === 'all' ? 'Email about this project will appear here.' : VIEW_EMPTY[tab]?.description}
                action={tab === 'ignored' && setsRules
                  ? <Button size="sm" variant="secondary" icon={<Filter size={13} aria-hidden="true" />} onClick={() => setRulesOpen(true)}>Mail rules</Button>
                  : undefined}
              />
            )}
            {filteredNote}
          </>
        ) : (
          <div data-select-list="">
            <InboxRows
              listRef={listRef}
              rows={threads}
              needs={placement.needs}
              grouped={tab === 'all' && !searching}
              activeId={selectedId}
              picked={select.selected}
              selecting={select.active}
              searching={searching}
              issueOf={issueOf}
              colorOf={projectColor}
              isDemo={isDemoMode}
              on={on}
            />
            <ShowMore
              shown={loadedCount}
              total={total}
              step={PAGE_SIZE}
              noun="emails"
              busy={loadingMore}
              className="border-t border-white/[0.06]"
              onMore={() => { if (!loadingMore) void load({ mode: 'append', offset: loadedCount }); }}
            />
            {loadedCount >= total && filteredNote}
            {/* Pinned to the bottom of the scroll area while selecting (its wrapper spans the list, so it can stick). */}
            {select.active && (
              <div className="sticky bottom-0 z-(--z-sticky) px-2 pb-1">
                <SelectionBar count={select.chosen.length} total={threads.length} onSelectAll={select.toggleAll} onExit={select.exit} label="Selected emails">
                  {select.chosen.length > 0 && (
                    <Button size="sm" icon={<Check size={13} aria-hidden="true" />} onClick={finishChosen}>Done</Button>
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
      // On the Inbox page it fills the space under the header (the page is a full-height column);
      // below lg an open email drops the card and the header (page.tsx) and has the screen to itself.
      data-email-open={!embedded && selectedId ? '' : undefined}
      className={embedded ? 'min-h-0 flex-1 overflow-hidden' : `glass-card min-h-0 flex-1 overflow-hidden rounded-xl ${selectedId ? 'max-lg:rounded-none! max-lg:border-0! max-lg:shadow-none!' : ''}`}
    >
      <SenderRulesManager isOpen={rulesOpen} onClose={() => setRulesOpen(false)} onChanged={() => void load({ mode: 'refresh' })} />
      {neverHadEmail ? (embedded ? emptyState : <InboxEmptyState />) : (
      <div className="grid h-full grid-cols-[minmax(0,1fr)] lg:grid-cols-[minmax(300px,350px)_minmax(0,1fr)] lg:in-data-ask-docked:grid-cols-[312px_minmax(0,1fr)]">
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
              />
            </div>
          ) : (
            <EmptyState className="h-full" icon={<InboxIcon />} title="Pick an email" description="It opens here, with what the agent suggests." />
          )}
        </div>
      </div>
      )}
    </div>
  );
}
