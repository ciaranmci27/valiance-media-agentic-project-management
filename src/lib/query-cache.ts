'use client';

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';

/**
 * The app's one read cache, for everything a screen fetches outside the
 * store's boot load: a project's activity, its emails waiting on you, a
 * task's files, a report range. One system, so every screen opens the same
 * way:
 *
 *  - A cached answer is readable DURING render, so a repeat visit paints the
 *    real content on the first frame with no loading state.
 *  - An aged or changed answer stays on screen while the fresh one loads
 *    behind it: a screen never goes back to a skeleton once it has data.
 *  - Anyone can warm a read ahead of the click (`warmRead`): pointing at a
 *    project or a task fetches what its screen will ask for, so it is ready
 *    when it opens.
 *  - A read names the tables it comes from. Live sync calls
 *    `invalidateTables` as rows change, so a cached answer is refreshed by the
 *    same realtime events that refresh the store, never by polling.
 *
 * Reads are described once, in `src/lib/reads.ts`, so a screen and whatever
 * warms it always share one key.
 */

/** One read: its identity, how to load it, and what makes it stale. */
export interface Read<T> {
  /** Unique across the app: "project-activity:<id>". */
  key: string;
  load: () => Promise<T>;
  /** Tables whose changes make this answer stale (see invalidateTables). */
  tables?: readonly string[];
  /** Access changes that must withdraw an answer before rechecking it. */
  discardOn?: readonly string[];
  /** How long an answer counts as fresh before a mount refreshes it. */
  ttlMs?: number;
  /** Withdraw an answer the server refused, or retry an error only this read knows is passing. A dropped connection or busy server is retried for every read. */
  onFailure?: (error: unknown) => 'retry' | 'discard' | undefined;
}

/** Waits before each new try, for a read someone is looking at. */
const RETRY_DELAYS_MS = [300, 1200];

/** Worth asking again: the request never arrived, or the server could not answer just then. A refusal is an answer. */
export function passingFailure(error: unknown): boolean {
  const { code, status, message = '' } = (error ?? {}) as { code?: string; status?: number; message?: string };
  if (status !== undefined && status > 0) return status === 408 || status >= 500;
  if (/^PGRST00[0-3]$/.test(code ?? '')) return true;
  return !code && /failed to fetch|fetch failed|networkerror|load failed|network connection was lost/i.test(message);
}

interface Dependencies {
  tables: readonly string[];
  discardOn?: readonly string[];
  stale: boolean;
}

interface Entry extends Dependencies {
  /** What the server answered (or a local write put in place). */
  base: unknown;
  /** base with every optimistic change still in force on top: what screens show. */
  data: unknown;
  /** The request (or write) that produced base, in the order they started: tells an answer from before a change from one after it. */
  seq: number;
  at: number;
}

const DEFAULT_TTL_MS = 30_000;

function freshEntry(entry: Entry, ttlMs = DEFAULT_TTL_MS): boolean {
  return !entry.stale && Date.now() - entry.at < ttlMs;
}
/** Keep at most this many answers, unless more are in use at once. */
const MAX_ENTRIES = 150;

const entries = new Map<string, Entry>();
const inflight = new Map<string, Dependencies & { request: Promise<unknown> }>();
/**
 * Keys whose latest load failed, after its retries. With nothing cached the
 * screen shows the failure; with an answer cached it stays shown. It is read
 * again on the next change to its tables, warm or reload, and when the
 * connection or the person comes back (retryFailedReads), so a failing read
 * recovers without ever looping.
 */
const failures = new Map<string, readonly string[]>();
type Listener = (recheck?: boolean) => void;
const listeners = new Map<string, Set<Listener>>();
const versions = new Map<string, number>();
/** Bumped by clearReads, so a load started before a sign-out never lands after it. */
let generation = 0;

/** A delayed completion may only update the session that started it. */
export function readSession(): number {
  return generation;
}
/** Each key's newest request: an older one that answers later never overwrites it. */
const newestRequest = new Map<string, number>();
let requestCount = 0;

function notify(key: string, recheck = false) {
  versions.set(key, (versions.get(key) ?? 0) + 1);
  for (const listener of listeners.get(key) ?? []) listener(recheck);
}

/** Which request produced each answer object, for screens that keep their own copy (answerSeq). */
const answerSeqs = new WeakMap<object, number>();
function tagAnswer(data: unknown, seq: number) {
  if (data && typeof data === 'object' && !answerSeqs.has(data)) answerSeqs.set(data, seq);
}

/**
 * Where in time an answer a load resolved to was read: pass it to
 * withOptimistic with the screen's own copy, so changes whose write was in
 * before it are not laid over it again. Undefined for an object no load made.
 */
export function answerSeq(data: unknown): number | undefined {
  return data && typeof data === 'object' ? answerSeqs.get(data) : undefined;
}

/** A screen reading outside the cache (a later page) notes this before its request starts, and passes it to withOptimistic. */
export function beginSeq(): number {
  return ++requestCount;
}

// A mounted read loads on subscription. Evicting it would leave the screen
// waiting for a load that never starts. Drop the oldest unused answers first.
function trimEntries() {
  if (entries.size <= MAX_ENTRIES) return;
  for (const key of entries.keys()) {
    if (listeners.has(key)) continue;
    entries.delete(key);
    if (entries.size <= MAX_ENTRIES) break;
  }
}

function store({ key, tables = [], discardOn }: Read<unknown>, base: unknown, seq: number, stale = false) {
  tagAnswer(base, seq);
  entries.delete(key);
  entries.set(key, { base, data: withChanges(key, base, seq), seq, at: Date.now(), stale, tables, discardOn });
  trimEntries();
  if (changes.size) pruneChanges();
  failures.delete(key);
  notify(key);
}

/** The cached answer, or undefined. Safe to call during render. */
export function peekRead<T>(read: Read<T>): T | undefined {
  return entries.get(read.key)?.data as T | undefined;
}

/**
 * Load a read unless a fresh answer is cached. Concurrent callers share one
 * request, so a warm, a mount and a refresh never fetch twice. `force` reads
 * again, never joining a request already running: that one may have started
 * before the write the caller just made. Only the newest request's answer is
 * kept. Rejects with the load's error, for a screen that must report it;
 * warmRead is the fire-and-forget form.
 */
export function loadRead<T>(read: Read<T>, options: { force?: boolean } = {}): Promise<T> {
  const entry = entries.get(read.key);
  const fresh = entry && freshEntry(entry, read.ttlMs);
  // The server's answer, as a load resolves to: a screen that keeps its own copy lays changes over it (withOptimistic).
  if (fresh && !options.force) return Promise.resolve(entry.base as T);
  const running = inflight.get(read.key)?.request as Promise<T> | undefined;
  if (running && !options.force) return running;

  const started = generation;
  const id = ++requestCount;
  newestRequest.set(read.key, id);
  const current = () => started === generation && newestRequest.get(read.key) === id;
  const onFailure = read.onFailure;
  // Retry within the shared promise. A tab change, forced load or access
  // change during the delay must not start a second, obsolete request.
  const wanted = () => current() && listeners.has(read.key) && !inflight.get(read.key)?.stale;
  const attempt = async (tried = 0): Promise<T> => {
    try {
      return await read.load();
    } catch (error) {
      const verdict = onFailure?.(error);
      // What a read asks for itself, like a slow query that timed out, gets one more go: repeating it further only adds load.
      const tries = verdict === 'retry' ? 1 : RETRY_DELAYS_MS.length;
      if (!wanted() || tried >= tries || verdict === 'discard' || (verdict !== 'retry' && !passingFailure(error))) throw error;
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAYS_MS[tried] + Math.random() * 200));
      if (!wanted()) throw error;
      return attempt(tried + 1);
    }
  };
  const request: Promise<T> = attempt()
    .then((data) => {
      tagAnswer(data, id);
      // Keep a first answer usable, but never mark it fresh across a change.
      // The subscriber refreshes once when this request leaves inflight.
      if (current()) store(read, data, id, inflight.get(read.key)?.stale);
      return data;
    }, (error: unknown) => {
      if (current()) {
        if (onFailure?.(error) === 'discard') entries.delete(read.key);
        failures.set(read.key, read.tables ?? []);
      }
      throw error;
    })
    .finally(() => {
      if (inflight.get(read.key)?.request === request) inflight.delete(read.key);
      if (newestRequest.get(read.key) === id) newestRequest.delete(read.key);
      if (started === generation) notify(read.key);
    });
  inflight.set(read.key, { request, tables: read.tables ?? [], discardOn: read.discardOn, stale: false });
  notify(read.key);
  return request;
}

/**
 * Load a read unless a fresh answer is cached, never rejecting: resolves to
 * the answer, or undefined when the load failed (the failure is the hook's
 * to show). For warming ahead of a click.
 */
export function warmRead<T>(read: Read<T>, options: { force?: boolean } = {}): Promise<T | undefined> {
  return loadRead(read, options).catch((error: unknown) => {
    console.warn(`[reads] ${read.key} failed`, error);
    return undefined;
  });
}

/**
 * Put an answer in place after a local write (an upload, a removal), so
 * every screen showing it updates at once without a round trip.
 */
export function setReadData<T>(read: Read<T>, update: (current: T | undefined) => T) {
  const entry = entries.get(read.key);
  // A local edit of the answer it was loaded as: it keeps that answer's place in time.
  const updated = update(entry?.base as T | undefined);
  newestRequest.delete(read.key);
  store(read, updated, entry?.seq ?? ++requestCount, inflight.has(read.key) || entry?.stale);
}

/** The server's answer without the optimistic changes on top: for a screen that keeps its own copy and lays them over it. */
export function peekReadBase<T>(read: Read<T>): T | undefined {
  return entries.get(read.key)?.base as T | undefined;
}

/** Warm many reads at once (a project's whole Overview, a task's panel). */
export function warmReads(reads: readonly Read<unknown>[]) {
  for (const read of reads) void warmRead(read);
}

/**
 * Rows changed in these tables (live sync, or a local write that has no
 * realtime echo): every answer read from them is marked stale, and screens
 * showing one refresh it while keeping it on screen.
 */
export function invalidateTables(tables: readonly string[]) {
  invalidate(tables);
}

/** A sleeping tab or disconnected live sync could have missed access changes. */
export function invalidateAllReads() {
  invalidate(null);
}

/* A new workspace access snapshot can arrive without a table event. */
export function invalidateAccessReads(tables?: readonly string[]) {
  invalidate(tables ?? [], !tables);
}

function invalidate(tables: readonly string[] | null, accessChanged = false) {
  const changed = (dependencies: readonly string[]) => !tables || dependencies.some(table => tables.includes(table));
  const restricted = (read: Dependencies) => !!read.discardOn?.length && (accessChanged || changed(read.discardOn));
  // An access change also cancels the cache write of a request begun with
  // the old permissions. Notify after iteration so the replacement is safe.
  const discard = new Set<string>();
  for (const [key, pending] of inflight) {
    if (restricted(pending)) discard.add(key);
    if (changed(pending.tables)) pending.stale = true;
  }
  for (const [key, entry] of entries) {
    if (discard.has(key) || restricted(entry)) {
      discard.add(key);
    } else if (changed(entry.tables)) {
      entries.set(key, { ...entry, stale: true });
      failures.delete(key);
      notify(key);
    }
  }
  // A section that never loaded has no entry above, and is the one that needs it most.
  for (const [key, dependencies] of failures) {
    if (discard.has(key) || !changed(dependencies)) continue;
    failures.delete(key);
    notify(key, true);
  }
  for (const key of discard) {
    newestRequest.delete(key);
    inflight.delete(key);
    entries.delete(key);
    failures.delete(key);
    notify(key, true);
  }
}

/** Reads again what failed and is still on screen: back online, or back to the tab. */
export function retryFailedReads() {
  for (const key of [...failures.keys()]) {
    if (!listeners.has(key)) continue;
    failures.delete(key);
    notify(key, true);
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', retryFailedReads);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') retryFailedReads(); });
}

/** Forget everything: sign-out, or a switch of person. */
export function clearReads() {
  generation++;
  for (const change of changes.values()) if (change.expiry) clearTimeout(change.expiry);
  changes.clear();
  changeVersion++;
  for (const listener of changeListeners) listener();
  const keys = [...entries.keys(), ...failures.keys()];
  entries.clear();
  failures.clear();
  inflight.clear();
  newestRequest.clear();
  keys.forEach(key => notify(key));
}

/**
 * The cached answer is current: loaded within its TTL, not marked stale and
 * not being refreshed (or its refresh failed, so nothing newer is coming).
 * A screen that decides something once per open (where to scroll, what was
 * unread) waits for this instead of deciding from a cached page.
 */
export function readSettled(read: Read<unknown>): boolean {
  const entry = entries.get(read.key);
  if (!entry || inflight.has(read.key)) return false;
  return freshEntry(entry, read.ttlMs) || failures.has(read.key);
}

export interface ReadState<T> {
  data: T | undefined;
  /** Nothing to show yet: paint a skeleton, never a guess. */
  loading: boolean;
  /** An answer is on screen while a newer one loads behind it. */
  revalidating: boolean;
  /** Includes the render before an expired answer starts refreshing on mount. */
  refreshPending: boolean;
  /** The load failed and there is nothing cached to show. */
  failed: boolean;
  /** The last refresh failed. A stale value is available for display only. */
  refreshFailed: boolean;
  /** The answer shown is current: within its TTL and not marked stale (or its refresh failed, so nothing newer is coming). */
  settled: boolean;
  /** Read again now, keeping what is shown. */
  reload: () => void;
}

const noop = () => {};

/**
 * A cached read for a screen. Pass null to read nothing (no access, demo
 * mode). A cached answer paints on the first render; an aged or stale one is
 * refreshed behind itself.
 */
export function useRead<T>(read: Read<T> | null): ReadState<T> {
  const key = read?.key ?? null;
  // The key is the identity: callers rebuild the read object every render.
  const latest = useRef(read);
  // A parent can withdraw access before paint. Only recheck reads that
  // survived that commit, even if their old subscriptions are still active.
  useLayoutEffect(() => {
    latest.current = read;
    return () => { latest.current = null; };
  });

  const subscribe = useCallback((listener: Listener) => {
    if (!key) return noop;
    const set = listeners.get(key) ?? new Set<Listener>();
    set.add(listener);
    listeners.set(key, set);
    return () => {
      set.delete(listener);
      if (set.size === 0 && listeners.get(key) === set) {
        listeners.delete(key);
        trimEntries();
      }
    };
  }, [key]);
  useSyncExternalStore(subscribe, () => (key ? versions.get(key) ?? 0 : 0), () => 0);

  // Load on mount and whenever the answer goes stale while shown.
  useEffect(() => {
    if (!key || !latest.current) return;
    // Only a stale answer refreshes itself, and not straight after a failed
    // try: every notice (a load starting or settling) would otherwise retry.
    const refresh = (recheck = false) => {
      const current = latest.current;
      if (current?.key === key && (recheck || entries.get(key)?.stale) && !failures.has(key) && !inflight.has(key)) void warmRead(current);
    };
    void warmRead(latest.current);
    return subscribe(refresh);
  }, [key, subscribe]);

  const reload = useCallback(() => {
    if (latest.current) void warmRead(latest.current, { force: true });
  }, []);

  const entry = key ? entries.get(key) : undefined;
  const failed = !!key && !entry && failures.has(key) && !inflight.has(key);
  const settled = !!read && readSettled(read);
  // Expiry triggers a refresh on open, not when an unrelated render happens
  // a minute later. Check each newly selected answer before the load effect.
  const ttlMs = read?.ttlMs;
  const agedOnOpen = useMemo(() => !!entry && !freshEntry(entry, ttlMs), [entry, ttlMs]);
  const revalidating = !!entry && inflight.has(key!);
  return {
    data: entry?.data as T | undefined,
    settled,
    loading: !!key && !entry && !failed,
    revalidating,
    refreshPending: revalidating || (agedOnOpen && !failures.has(key!)),
    refreshFailed: !!entry && failures.has(key!) && !inflight.has(key!),
    failed,
    reload,
  };
}

// ── Optimistic changes ──────────────────────────────────────────────────

/**
 * One change a person just made, shown everywhere before the server answers:
 * the app's one way to make an action instant. It is laid over the cached
 * answers it touches (never written into them), so:
 *
 *  - every read it changes updates in the same frame: the list, its counts,
 *    the sidebar badge, the open item;
 *  - an answer that lands while the write is on its way (a realtime echo, a
 *    refresh) gets the change laid over it too, so nothing flickers back;
 *  - a failed write takes it off, and every read shows the server's answer
 *    again, with nothing else rewound;
 *  - once the write is in, it lies only over answers loaded before then:
 *    the next answer already holds it, so it is never applied twice.
 *
 * `apply` must be idempotent: laid over an answer that already shows the
 * change, it changes nothing (compare against the state it changes from).
 * `loadedBefore` says the answer was loaded before the change was made, so
 * it certainly lacks it: a bare count (a badge) can only be adjusted then.
 */
export interface OptimisticChange {
  /** Whether a cached read (by key) shows this change. */
  applies: (key: string) => boolean;
  apply: (data: unknown, key: string, loadedBefore: boolean) => unknown;
}

interface LiveChange extends OptimisticChange {
  /** Answers loaded from this request on may already hold the change. */
  startSeq: number;
  /** Set once the write is in: answers loaded from then on hold it. */
  doneSeq?: number;
  expiry?: ReturnType<typeof setTimeout>;
  /** Kept long enough for screens' own copies: forgotten once no cached answer from before its write needs it. */
  expired?: boolean;
}

/** How long a finished change is kept at least, for screens' own copies loaded before its write that have not refreshed yet. */
const SETTLED_CHANGE_MS = 60_000;
const changes = new Map<number, LiveChange>();
let changeCount = 0;
let changeVersion = 0;
const changeListeners = new Set<() => void>();

/** Forgets finished changes no cached answer from before their write still needs. */
function pruneChanges() {
  for (const [id, change] of changes) {
    if (!change.expired || change.doneSeq === undefined) continue;
    let needed = false;
    for (const [key, entry] of entries) {
      if (entry.seq < change.doneSeq && change.applies(key)) { needed = true; break; }
    }
    if (!needed) changes.delete(id);
  }
}

function withChanges(key: string, base: unknown, seq: number): unknown {
  let data = base;
  for (const change of changes.values()) {
    if (change.doneSeq !== undefined && seq >= change.doneSeq) continue;
    if (change.applies(key)) data = change.apply(data, key, seq < change.startSeq);
  }
  return data;
}

/** Shows every cached answer the change touches again, and tells screens. */
function relayer(change: OptimisticChange) {
  for (const [key, entry] of entries) {
    if (!change.applies(key)) continue;
    const data = withChanges(key, entry.base, entry.seq);
    if (data === entry.data) continue;
    entries.set(key, { ...entry, data });
    notify(key);
  }
  changeVersion++;
  for (const listener of changeListeners) listener();
}

export interface OptimisticHandle {
  /** The write is in: the change stays over older answers until fresh ones replace them. */
  commit: () => void;
  /** The write failed: the change comes off everywhere. */
  rollback: () => void;
}

/** Lays a change over every read it touches, now. Prefer `optimistic`, which also runs the write. */
export function addOptimistic(change: OptimisticChange): OptimisticHandle {
  const id = ++changeCount;
  const live: LiveChange = { ...change, startSeq: ++requestCount };
  changes.set(id, live);
  relayer(live);
  let settled = false;
  return {
    commit: () => {
      if (settled || changes.get(id) !== live) return;
      settled = true;
      live.doneSeq = ++requestCount;
      live.expiry = setTimeout(() => {
        if (changes.get(id) !== live) return;
        live.expired = true;
        pruneChanges();
        changeVersion++;
        for (const listener of changeListeners) listener();
      }, SETTLED_CHANGE_MS);
    },
    rollback: () => {
      if (settled || changes.get(id) !== live) return;
      settled = true;
      changes.delete(id);
      relayer(live);
    },
  };
}

/**
 * Shows a change everywhere at once, then runs the write. Resolves to the
 * write's answer, after marking the tables changed so every read fetches
 * the truth behind the change; rejects with the write's error after taking
 * the change off (the caller says what failed).
 */
export async function optimistic<T>(change: OptimisticChange | readonly OptimisticChange[], write: () => Promise<T>, options: { tables?: readonly string[] } = {}): Promise<T> {
  const handles = (Array.isArray(change) ? change : [change] as readonly OptimisticChange[]).map(addOptimistic);
  try {
    const result = await write();
    handles.forEach((handle) => handle.commit());
    if (options.tables?.length) invalidateTables(options.tables);
    return result;
  } catch (error) {
    handles.forEach((handle) => handle.rollback());
    throw error;
  }
}

/**
 * A screen's own copy of a read (an inbox list with its later pages, an open
 * thread) with the changes in force laid over it, the same way the cache
 * shows them. Re-render on useOptimisticVersion.
 */
export function withOptimistic<T>(key: string, data: T, seq: number | undefined = answerSeq(data)): T {
  // A copy of unknown age is treated as older than every change.
  const at = seq ?? 0;
  let shown: unknown = data;
  for (const change of changes.values()) {
    // Read after the write was in: it already holds the change, and anything newer than it.
    if (change.doneSeq !== undefined && at >= change.doneSeq) continue;
    if (change.applies(key)) shown = change.apply(shown, key, at < change.startSeq);
  }
  return shown as T;
}

function subscribeChanges(listener: () => void) {
  changeListeners.add(listener);
  return () => { changeListeners.delete(listener); };
}

/** Bumps whenever a change is laid on or taken off: for screens that keep their own copy (withOptimistic). */
export function useOptimisticVersion(): number {
  return useSyncExternalStore(subscribeChanges, () => changeVersion, () => 0);
}
