'use client';

import { Pill } from '@/components/ui/Pill';
import { ShowMore } from '@/components/ui/ShowMore';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, Bell, CircleSlash, Flame, Inbox as InboxIcon, KeyRound, ListChecks, Mail, MessageSquare, Paperclip, PenLine, RefreshCw, Search, SquareCheck, Video, X } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/inputs/Select';
import { TextInput } from '@/components/ui/inputs/TextInput';
import { inboxClient } from '@/lib/communications/inbox-client';
import { INBOX_FILTERS, INBOX_TAB_LABELS, INBOX_TABS, INBOX_VIEWS, inboxDisplayName, isAgentChoice, OWNERS_READ_PERSONAL_LINE, type InboxSummary, type InboxTab, type InboxTabCounts, type InboxThreadSummary } from '@/lib/communications/inbox-types';
import { CODE_PIN_MINUTES, isInboxTab } from '@/lib/communications/inbox-view';
import { CopyValueButton } from '@/components/settings/EmailConnectChecklist';
import { ThreadStateBadge, SenderWarningPill, formatDay, formatListTime, formatMeetingTime, projectSourceHint } from './inbox-badges';
import { Tooltip } from '@/components/ui/Tooltip';
import { ThreadView } from './ThreadView';
import type { InboxLatestCode, InboxThreadList } from '@/lib/communications/inbox-types';
import { INBOX_PAGE_SIZE, inboxThreadRead, inboxThreadsRead, useIntent } from '@/lib/reads';
import { answerSeq, beginSeq, loadRead, peekReadBase, setReadData, useOptimisticVersion, warmRead, warmReads, withOptimistic } from '@/lib/query-cache';
import { SenderRulesManager } from './SenderRulesManager';
import { InboxEmptyState } from './InboxEmptyState';
import { useInboxUpdates } from './use-inbox-updates';
import { formatAgo } from '@/lib/time-format';

const PAGE_SIZE = INBOX_PAGE_SIZE;
/** The most a quiet refresh re-reads at once (the route's cap). */
const MAX_REFRESH = 1000;
/** Projects a row names before counting the rest. */
const ROW_PROJECTS = 2;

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

/**
 * The Inbox: threads on the left, the selected thread on the right (one pane
 * at a time on mobile). Modelled on the client app's conversations screen,
 * minus everything that writes email: there is no compose, reply, forward or
 * New Email here, by rule.
 */
/** Where a link into an embedded inbox lands: a thread (and email) to open, or a task to filter by. */

/** One line under a view that is not the Inbox, saying what lives there. */
const VIEW_NOTES: Partial<Record<InboxTab, string>> = {
  fyi: 'Conversations that need nothing from you.',
  updates: 'Automatic mail nobody needs to act on.',
  codes: 'One-time sign-in and verification codes. No agent reads them.',
  ignored: 'Mail nobody needs to read: pitches, bulk mail and your rules.',
  everything: 'Every email, wherever it was sorted.',
};
export interface InboxLink {
  thread?: string | null;
  message?: string | null;
  task?: string | null;
}

export function InboxView({ projectId, embedded = false, emptyState, searchQuery, link }: InboxViewProps) {
  const { isDemoMode } = useDemo();
  const { projects, visibleProjects, tasks } = useApp();
  const { access } = useAuth();
  // Sender rules apply to every inbox: only inbox managers see and change them.
  // Rules for one inbox: managing inboxes. Rules for every inbox: receiving setup. The list shows each person their own kind.
  const canManageRules = hasPermission(access, 'inbound_email.manage') || hasPermission(access, 'inbound_email.setup');
  const client = useMemo(() => inboxClient(isDemoMode), [isDemoMode]);
  const [rulesOpen, setRulesOpen] = useState(false);
  // Pointing at a thread warms it, so it opens with its messages.
  const intent = useIntent();

  const [inboxId, setInboxId] = useState('');
  const [projectFilter, setProjectFilter] = useState(projectId ?? '');
  // The inbox for one task (/inbox?for_task=<id>, from the task's Communication; not ?task=, which opens the task itself).
  const [taskFilter, setTaskFilter] = useState('');
  const [tab, setTab] = useState<InboxTab>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focusMessageId, setFocusMessageId] = useState<string | null>(null);
  const [urlReady, setUrlReady] = useState(embedded);

  const [inboxes, setInboxes] = useState<InboxSummary[]>([]);
  // What the server answered, page by page; what shows is it with the person's own changes on their way laid over it (below).
  const [loadedThreads, setThreads] = useState<InboxThreadSummary[]>([]);
  const [loadedCounts, setCounts] = useState<InboxTabCounts | null>(null);
  const [latestCode, setLatestCode] = useState<InboxLatestCode | null>(null);
  /** A personal inbox is listed and Owners may read personal inboxes: one quiet line says so. */
  const [ownersReadPersonal, setOwnersReadPersonal] = useState(false);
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
  useEffect(() => {
    shownRef.current = loadedThreads.length;
  }, [loadedThreads.length]);

  const lockedProject = projectId ?? null;
  const activeProject = lockedProject ?? (projectFilter || null);

  // Deep links: /inbox?thread=<id>&message=<id>&inbox=<id>&status=<tab>&project=<id>&q=<text>
  useEffect(() => {
    if (embedded) return;
    const params = new URLSearchParams(window.location.search);
    const status = params.get('status');
    if (isInboxTab(status)) setTab(status);
    setInboxId(params.get('inbox') ?? '');
    if (!lockedProject) setProjectFilter(params.get('project') ?? '');
    setTaskFilter(params.get('for_task') ?? '');
    const q = params.get('q') ?? '';
    setSearchInput(q);
    setSearch(q);
    setSelectedId(params.get('thread'));
    setFocusMessageId(params.get('message'));
    setUrlReady(true);
  }, [embedded, lockedProject]);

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
    set('project', lockedProject ? null : projectFilter);
    set('for_task', taskFilter);
    set('q', search.trim());
    window.history.replaceState(null, '', url.toString());
  }, [embedded, urlReady, selectedId, focusMessageId, inboxId, tab, projectFilter, taskFilter, lockedProject, search]);

  // Search waits for a pause in typing, whichever box it is typed in.
  const typedSearch = searchQuery ?? searchInput;
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typedSearch), 300);
    return () => window.clearTimeout(timer);
  }, [typedSearch]);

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
    const firstPage = inboxThreadsRead(
      { inboxId: inboxId || null, projectId: activeProject, taskId: taskFilter || null, tab, search }, isDemoMode);
    const show = (data: InboxThreadList, append: boolean, seq: number | undefined) => {
      setListSeq((current) => (append && current !== undefined && seq !== undefined ? Math.min(current, seq) : append ? current ?? seq : seq));
      setInboxes(data.inboxes);
      setThreads((current) => (append ? [...current, ...data.threads.filter((t) => !current.some((c) => c.id === t.id))] : data.threads));
      setCounts(data.counts);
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
        : await client.listThreads({
          inboxId: inboxId || null,
          projectId: activeProject,
          taskId: taskFilter || null,
          tab,
          search,
          limit,
          offset: options.mode === 'append' ? options.offset : 0,
        });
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
  }, [client, urlReady, inboxId, activeProject, taskFilter, tab, search, isDemoMode]);

  useEffect(() => { void load({ mode: 'reset' }); }, [load]);

  // The list's other views and filters, loaded ahead of a pick: each then paints
  // at once and refreshes behind itself, like a view seen before.
  const warmTabs = useCallback((keys: readonly InboxTab[]) => {
    if (!urlReady) return;
    warmReads(keys.filter((key) => key !== tab).map((key) => inboxThreadsRead(
      { inboxId: inboxId || null, projectId: activeProject, taskId: taskFilter || null, tab: key, search }, isDemoMode)));
  }, [urlReady, inboxId, activeProject, taskFilter, tab, search, isDemoMode]);
  // Once the list is up, the other views load in idle time; the filters wait for the menu.
  useEffect(() => {
    if (!hasLoaded || search) return;
    const run = () => warmTabs(INBOX_VIEWS);
    if (typeof window.requestIdleCallback === 'function') {
      const handle = window.requestIdleCallback(run, { timeout: 3000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(run, 1500);
    return () => window.clearTimeout(timer);
  }, [hasLoaded, search, warmTabs]);

  // Live updates, one source: realtime and actions both fire the inbox event.
  useInboxUpdates(() => { void load({ mode: 'refresh' }); });

  // A thread acted on (Mark handled, Send back, an answer) moves here in the
  // same frame, on this list's own copy and every page of it, as on every
  // cached read (query-cache.ts optimistic changes).
  const optimisticVersion = useOptimisticVersion();
  const listKey = inboxThreadsRead({ inboxId: inboxId || null, projectId: activeProject, taskId: taskFilter || null, tab, search }, isDemoMode).key;
  const shownList = useMemo(() => withOptimistic<InboxThreadList>(listKey, {
    inboxes: [], threads: loadedThreads, counts: loadedCounts ?? ({} as InboxTabCounts), total: loadedTotal, latest_code: null,
  }, listSeq), [listKey, loadedThreads, loadedCounts, loadedTotal, listSeq, optimisticVersion]); // eslint-disable-line react-hooks/exhaustive-deps -- optimisticVersion: a change laid on or taken off
  const threads = shownList.threads;
  const counts = loadedCounts ? shownList.counts : null;
  const total = shownList.total;
  const retry = () => void load(failedRef.current);

  const projectColor = useCallback((id: string) => projects.find((p) => p.id === id)?.color, [projects]);
  const inboxOptions = [{ value: '', label: 'All inboxes' }, ...inboxes.map((inbox) => {
    const name = inboxDisplayName(inbox, access?.member_id);
    return { value: inbox.id, label: inbox.enabled ? name : `${name} (disabled)` };
  })];
  const projectOptions = [
    { value: '', label: 'All projects' },
    ...visibleProjects
      .filter((p) => p.status !== 'archived')
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((p) => ({ value: p.id, label: p.name })),
  ];
  // One inbox needs no inbox filter; keep it while one is picked so it can be cleared.
  const showInboxFilter = inboxes.length > 1 || !!inboxId;
  // Plain rows: the view or filter, then its count as quiet text on the right. Filters sit under their own heading.
  const statusOptions = INBOX_TABS.map((key) => {
    const count = counts?.[key] ?? 0;
    const label = INBOX_TAB_LABELS[key];
    return {
      value: key,
      label,
      group: (INBOX_FILTERS as readonly string[]).includes(key) ? 'Filters' : undefined,
      render: (
        <span className="flex w-full items-center justify-between gap-3">
          <span>{label}</span>
          {key !== 'all' && count > 0 && <span className="text-xs tabular-nums text-input-text-subtle">{count}</span>}
        </span>
      ),
    };
  });
  const filtersActive = tab !== 'all' || !!search.trim() || !!inboxId || !!taskFilter || (!lockedProject && !!projectFilter);
  const filteredTask = taskFilter ? tasks.find((task) => task.id === taskFilter) : null;
  // The full Inbox with nothing in it yet: one setup guide instead of two empty panes.
  // FYI, Updates, Codes and Filtered mail stay out of the Inbox; one quiet line says how much and opens each.
  const hidden = tab === 'all'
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
  const neverHadEmail = hasLoaded && threads.length === 0 && hiddenCount === 0 && !filtersActive && !error && (!embedded || !!emptyState);
  const selectThread = useCallback((id: string | null, messageId: string | null = null) => {
    setSelectedId(id);
    setFocusMessageId(messageId);
  }, []);
  const clearSelection = useCallback(() => selectThread(null), [selectThread]);

  const list = (
    <div className="flex h-full min-h-0 flex-col">
      <div className="space-y-2 border-b border-white/[0.06] p-3">
        {searchQuery === undefined && (
          <TextInput
            type="search"
            value={searchInput}
            onChange={setSearchInput}
            placeholder="Search email"
            leftIcon={Search}
            size="sm"
            aria-label="Search subject, sender or project"
          />
        )}
        {/* Status first, then project, sharing the row; an inbox filter (several inboxes) takes the next row. */}
        <div className={`grid gap-2 ${lockedProject && !showInboxFilter ? 'grid-cols-1' : 'grid-cols-2'}`}>
          <div {...intent(() => warmTabs(INBOX_TABS))}>
            <Select ariaLabel="Status" value={tab} onChange={(value) => isInboxTab(value) && setTab(value)} options={statusOptions} size="sm" />
          </div>
          {!lockedProject && (
            <Select ariaLabel="Project" value={projectFilter} onChange={setProjectFilter} options={projectOptions} searchable size="sm" />
          )}
          {showInboxFilter && (
            <div className={lockedProject ? '' : 'col-span-2'}>
              <Select ariaLabel="Inbox" value={inboxId} onChange={setInboxId} options={inboxOptions} size="sm" />
            </div>
          )}
        </div>
        {/* Last row: the one task this list is narrowed to, shaped like the fields above it. */}
        {taskFilter && (
          <div className="flex items-center gap-2 rounded-input border border-input-border bg-input-bg px-2.5 py-[5px] text-xs text-input-text">
            <SquareCheck size={13} className="flex-shrink-0 text-emerald-300" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">Email for <span className="font-medium">{filteredTask?.title ?? 'one task'}</span></span>
            <button
              type="button"
              onClick={() => setTaskFilter('')}
              aria-label="Show every email"
              className="rounded p-0.5 text-input-text-placeholder hover:bg-white/[0.08] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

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

      {VIEW_NOTES[tab] && (
        <p className="flex flex-wrap items-center gap-x-1.5 border-b border-white/[0.06] px-4 py-2 text-xs text-zinc-400">
          {VIEW_NOTES[tab]}
          {canManageRules && !isDemoMode ? (
            <button
              type="button"
              onClick={() => setRulesOpen(true)}
              className="rounded font-medium text-brand-300 hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              Mail rules
            </button>
          ) : null}
        </p>
      )}

      {ownersReadPersonal && (
        <p className="border-b border-white/[0.06] px-4 py-2 text-[11px] text-zinc-500">{OWNERS_READ_PERSONAL_LINE}</p>
      )}

      {tab === 'all' && latestCode && <PinnedCode code={latestCode} onOpen={() => selectThread(latestCode.thread_id)} />}

      <div className="min-h-0 flex-1 overflow-y-auto" aria-busy={loading}>
        {loading && !hasLoaded ? (
          <ul className="space-y-1 p-2" aria-label="Loading email">
            {Array.from({ length: 7 }).map((_, i) => (
              <li key={i} className="space-y-2 rounded-lg px-3 py-3">
                <div className="flex justify-between gap-3">
                  <div className="h-3.5 w-32 animate-pulse rounded bg-white/[0.08] motion-reduce:animate-none" />
                  <div className="h-3 w-10 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
                </div>
                <div className="h-3 w-48 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
                <div className="h-3 w-full animate-pulse rounded bg-white/[0.04] motion-reduce:animate-none" />
              </li>
            ))}
          </ul>
        ) : error && !hasLoaded ? (
          <div role="alert" className="flex flex-col items-center gap-3 px-6 py-14 text-center">
            <AlertTriangle size={28} className="text-red-400" aria-hidden="true" />
            <p className="text-sm text-zinc-300">{error}</p>
            <Button variant="secondary" size="sm" icon={<RefreshCw size={13} aria-hidden="true" />} onClick={retry}>
              Try again
            </Button>
          </div>
        ) : threads.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-6 py-14 text-center">
            <div className="mb-1 flex h-10 w-10 items-center justify-center rounded-full bg-white/[0.06]">
              <Mail size={18} className="text-zinc-400" aria-hidden="true" />
            </div>
            <p className="text-sm font-medium text-zinc-300">{filtersActive ? 'No email matches' : hiddenCount ? 'Nothing that needs reading' : 'No email yet'}</p>
            {!hiddenCount && (
              <p className="text-xs text-zinc-400">
                {filtersActive
                  ? 'Try another status, inbox or search.'
                  : lockedProject
                    ? 'Email about this project will appear here.'
                    : 'Email forwarded to an inbox will appear here.'}
              </p>
            )}
            {filteredNote}
          </div>
        ) : (
          <>
            <ul className="space-y-0.5 p-1.5">
              {threads.map((thread) => {
                const active = thread.id === selectedId;
                // A draft waiting to be copied is the person's next step too.
                const attention = thread.needs_you || thread.needs_reply || thread.draft_ready;
                return (
                  <li key={thread.id}>
                    <button
                      type="button"
                      onClick={() => selectThread(thread.id)}
                      {...intent(() => void warmRead(inboxThreadRead(thread.id, isDemoMode)))}
                      aria-current={active ? 'true' : undefined}
                      className={`relative w-full rounded-xl px-3 py-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${
                        active
                          ? 'bg-white/[0.07] shadow-[inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-inset ring-white/[0.08]'
                          : 'hover:bg-white/[0.035]'
                      }`}
                    >
                      <span className="flex items-baseline justify-between gap-2">
                        <SenderLine thread={thread} strong={attention || thread.has_new} />
                        <span className="flex-shrink-0 text-xs tabular-nums text-zinc-400">{formatListTime(thread.last_message_at)}</span>
                      </span>
                      {/* A meeting's title leads its row; this line says when it ran. */}
                      <span className={`mt-0.5 block truncate text-sm ${attention ? 'text-zinc-100' : 'text-zinc-300'}`}>
                        {thread.meeting
                          ? formatMeetingTime(thread.meeting.starts_at, thread.meeting.ends_at) ?? 'Meeting'
                          : thread.subject || '(no subject)'}
                      </span>
                      {/* Where the thread stands, when the agent has said; else the newest email's opening. */}
                      {thread.summary ? (
                        <span className="mt-0.5 line-clamp-1 text-xs text-zinc-300"><span className="sr-only">Where it stands: </span>{thread.summary}</span>
                      ) : thread.snippet && <span className="mt-0.5 line-clamp-1 text-xs text-zinc-400">{thread.snippet}</span>}
                      {/* The project leads the details: which client, then what the thread led to. */}
                      {(!lockedProject || thread.state === 'needs_you' || thread.state === 'needs_reply' || thread.draft_ready || thread.urgent || !!thread.sender_warning || thread.task_count > 0 || thread.reminder_count > 0 || thread.attachment_count > 0 || thread.suggestion_count > 0) && (
                        <span className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
                          {/* Up to two projects, strongest first; the rest are counted. */}
                          {!lockedProject && (thread.projects.length > 0 ? (
                            <>
                              {thread.projects.slice(0, ROW_PROJECTS).map((project) => (
                                <Tooltip key={project.id} content={`${project.name}: ${projectSourceHint(project, 'The agent')}`}>
                                  <span className="inline-flex max-w-[170px] items-center gap-1.5 rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] text-zinc-300">
                                    <span className="h-1.5 w-1.5 flex-shrink-0 rounded-full" style={{ backgroundColor: projectColor(project.id) ?? 'currentColor' }} aria-hidden="true" />
                                    <span className="truncate">{project.name}</span>
                                    {isAgentChoice(project.source) && (
                                      <>
                                        <ICONS.ai size={10} className="flex-shrink-0 text-amber-300" aria-hidden="true" />
                                        <span className="sr-only">({project.source}, needs confirming)</span>
                                      </>
                                    )}
                                  </span>
                                </Tooltip>
                              ))}
                              {thread.projects.length > ROW_PROJECTS && (
                                <Tooltip content={thread.projects.slice(ROW_PROJECTS).map((project) => project.name).join(', ')}>
                                  <span className="rounded-full bg-white/[0.05] px-2 py-0.5 text-[11px] tabular-nums text-zinc-300">
                                    +{thread.projects.length - ROW_PROJECTS}
                                    <span className="sr-only"> more projects: {thread.projects.slice(ROW_PROJECTS).map((project) => project.name).join(', ')}</span>
                                  </span>
                                </Tooltip>
                              )}
                            </>
                          ) : thread.state !== 'ignored' && (
                            <Tooltip content="No project yet. Open the thread to set one.">
                              <span className="rounded-full border border-dashed border-white/[0.16] px-2 py-0.5 text-[11px] text-zinc-400">No project</span>
                            </Tooltip>
                          ))}
                          {/* Suggestions waiting say what needs you, so they replace the Needs you badge. */}
                          {(thread.state === 'needs_reply' || (thread.state === 'needs_you' && thread.suggestion_count === 0)) && <ThreadStateBadge state={thread.state} />}
                          {thread.suggestion_count > 0 && (
                            <Tooltip content={`${thread.suggestion_count} ${thread.suggestion_count === 1 ? 'suggestion' : 'suggestions'} from the agent waiting for you to add or skip`}>
                              <Pill tone="waiting">
                                <ListChecks size={11} aria-hidden="true" />
                                {thread.suggestion_count} to review
                              </Pill>
                            </Tooltip>
                          )}
                          {thread.draft_ready && (
                            <Tooltip content="The agent wrote the reply you asked for. Open the thread to copy it into your own mail.">
                              <Pill tone="info">
                                <PenLine size={11} aria-hidden="true" />
                                Draft ready
                              </Pill>
                            </Tooltip>
                          )}
                          {thread.urgent && (
                            <Tooltip content="The agent marked this urgent">
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-red-300">
                                <Flame size={11} aria-hidden="true" />
                                Urgent
                              </span>
                            </Tooltip>
                          )}
                          {thread.sender_warning && <SenderWarningPill warning={thread.sender_warning} />}
                          <ThreadCount icon={SquareCheck} count={thread.task_count} one="task" many="tasks" hint="this thread created, changed or is about" />
                          <ThreadCount icon={Bell} count={thread.reminder_count} one="open reminder" many="open reminders" hint="set from this thread" />
                          <ThreadCount icon={Paperclip} count={thread.attachment_count} one="attachment" many="attachments" hint="in this thread" />
                          {thread.meeting?.dismissed && (
                            <Tooltip content={`Marked nothing to do by ${thread.meeting.dismissed.by?.name ?? 'someone'} on ${formatDay(thread.meeting.dismissed.at)}`}>
                              <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
                                <CircleSlash size={11} aria-hidden="true" />
                                Nothing to do
                              </span>
                            </Tooltip>
                          )}
                          {!inboxId && inboxes.length > 1 && <span className="ml-auto text-[11px] text-zinc-400">{thread.inbox_name}</span>}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
            <ShowMore
              shown={threads.length}
              total={total}
              step={PAGE_SIZE}
              noun="threads"
              className="border-t border-white/[0.06]"
              onMore={() => { if (!loadingMore) void load({ mode: 'append', offset: loadedThreads.length }); }}
            />
            {threads.length >= total && filteredNote}
          </>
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
            <>
              <div className="min-h-0 flex-1">
                <ThreadView
                  key={selectedId}
                  threadId={selectedId}
                  focusMessageId={focusMessageId}
                  onMissing={clearSelection}
                  onBack={() => selectThread(null)}
                />
              </div>
            </>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
              <div className="mb-1 flex h-12 w-12 items-center justify-center rounded-full bg-white/[0.06]">
                <InboxIcon size={22} className="text-zinc-400" aria-hidden="true" />
              </div>
              <h2 className="text-sm font-semibold text-white">Pick a thread</h2>
              <p className="max-w-xs text-xs text-zinc-400">
                Read the email and what the agent did with it.
              </p>
            </div>
          )}
        </div>
      </div>
      )}
    </div>
  );
}

/** Who the thread is with (or, for a meeting, which meeting), and how many messages it holds. */
function SenderLine({ thread, strong }: { thread: InboxThreadSummary; strong: boolean }) {
  const meeting = thread.meeting;
  const Count = meeting ? MessageSquare : Mail;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 text-sm ${strong ? 'font-semibold text-white' : 'font-medium text-zinc-200'}`}>
      {meeting && (
        <>
          <Video size={14} className="flex-shrink-0 text-zinc-400" aria-hidden="true" />
          <span className="sr-only">Meeting: </span>
        </>
      )}
      <span className="truncate">{meeting ? meeting.title : thread.sender?.name || thread.sender?.address || 'Unknown sender'}</span>
      {thread.message_count > 1 && (
        <span className="inline-flex flex-shrink-0 items-center gap-1 text-[11px] font-normal text-zinc-400">
          <Count size={11} aria-hidden="true" />
          <span className="sr-only">{thread.message_count} {meeting ? 'messages' : 'emails'}</span>
          <span aria-hidden="true">{thread.message_count}</span>
        </span>
      )}
    </span>
  );
}

/** One thing a thread led to (tasks, reminders, files), shown only when there is any. */
function ThreadCount({ icon: Icon, count, one, many, hint }: { icon: typeof Paperclip; count: number; one: string; many: string; hint: string }) {
  if (count <= 0) return null;
  const label = `${count} ${count === 1 ? one : many}`;
  return (
    <Tooltip content={`${label} ${hint}`}>
      <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
        <Icon size={11} aria-hidden="true" />
        <span className="sr-only">{label}</span>
        <span aria-hidden="true">{count}</span>
      </span>
    </Tooltip>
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
