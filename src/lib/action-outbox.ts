'use client';

import { useSyncExternalStore } from 'react';
import { toast } from '@/components/ui/Toast';
import { invalidateTables } from '@/lib/query-cache';

/**
 * The one outbox for a person's actions on what an agent suggested or asked
 * (adding or skipping an inbox suggestion, approving a task suggestion,
 * answering a question). Every surface acts through it, so every button
 * feels instant and nothing is lost when the person leaves the screen:
 *
 *  - An action shows at once. Screens draw the server's data with the
 *    entries still waiting laid over it (`overlayPatches`), so a refetch that
 *    lands before the write never brings an added suggestion back.
 *  - It is written to this browser (localStorage, per member) before it is
 *    sent, and sent with `keepalive`, so closing the tab mid-request still
 *    delivers it. What is still waiting when the app next loads, or when the
 *    connection comes back, is sent again.
 *  - Each entry has one Idempotency-Key for its whole life: sent twice (a
 *    replay after a reload, a retry after a dropped connection), the server
 *    answers the first result and does the work once.
 *  - Entries on the same item go in order (an Add, then its Undo); others go
 *    side by side.
 *  - A refusal (4xx) takes the change back on screen and says so in the
 *    app's toast with Retry; the item also shows it inline (`usePending`).
 *    409 means someone got there first: the item is taken as done and read
 *    again. A server error or a dropped connection tries again by itself.
 *  - A bulk entry (`bulk: true`) sends many ids in one request and reads the
 *    answer's `results` id by id: what went through is done, what did not
 *    fails inline on its own item.
 */

export type OutboxMethod = 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/** queued: waiting to be sent (or for the connection); sending: on the wire; failed: refused, shown with Retry. */
export type OutboxState = 'queued' | 'sending' | 'failed';

export interface OutboxEntry {
  /** The Idempotency-Key, and the entry's id. */
  key: string;
  /** Which family it is ("inbox-plan", "suggestion", "question"): screens pick their own, handlers are found by it. */
  kind: string;
  /** What it does ("accept", "dismiss", "approve"). */
  action: string;
  /** The ids of what it changes: an item shows Saving while an entry names it. */
  targets: string[];
  /** Where it belongs (a thread id), for screens that show one place at a time. */
  scope?: string;
  url: string;
  method: OutboxMethod;
  body?: unknown;
  /** Reads to refresh once it is done (and when someone got there first). */
  tables?: string[];
  /** What the change looks like until the server answers: fields per target id. */
  patch?: Record<string, Record<string, unknown>>;
  /** Sends `{ action, ids, edits? }` and answers `{ results: [{ id, ok, ... }] }`. */
  bulk?: boolean;
  /** Short words for messages: "Add", "Skip". */
  label: string;
  /**
   * The caller shows a refusal itself (inline, or its own toast): no toast while it still waits on the result,
   * a bulk entry's refused ids included. A replay after a reload toasts, and so does a retry of one refused id.
   */
  silent?: boolean;
  /** What the screen needs to draw it while it waits (a chat message's text and chips). JSON only. */
  meta?: Record<string, unknown>;
  /**
   * It makes something the person must not lose (time they worked): refused, it stays, reloads included, until
   * Retry saves it or they let it go. A server error is tried again when the app next loads.
   */
  keep?: boolean;
  /** When it was made (ms). */
  at: number;
  attempts: number;
  state: OutboxState;
  error?: string;
  /** For a failed entry: the HTTP status (0 when it never reached the server). */
  status?: number;
}

/** One id's answer in a bulk response. */
export type BulkResult =
  | { id: string; ok: true; [field: string]: unknown }
  | { id: string; ok: false; status?: number; error?: string };

export interface OutboxKind {
  /** The server answered: patch caches with what it says. `data` is the route's data. */
  done?: (entry: OutboxEntry, data: unknown) => void;
  /** One id of a bulk entry went through. */
  itemDone?: (entry: OutboxEntry, result: BulkResult & { ok: true }) => void;
  /** One id of a bulk entry was accepted but held (a status under 400 with ok false: waiting on someone's approval). */
  itemHeld?: (entry: OutboxEntry, result: BulkResult & { ok: false }) => void;
  /** Someone else got there first (409): read the item again. */
  handled?: (entry: OutboxEntry, message: string) => void;
  /** It was refused: anything beyond the overlay to put back. True when it told the person itself (no toast then). */
  failed?: (entry: OutboxEntry, message: string) => void | boolean;
}

export interface EnqueueInput {
  kind: string;
  action: string;
  targets: string[];
  scope?: string;
  url: string;
  method?: OutboxMethod;
  body?: unknown;
  tables?: string[];
  patch?: Record<string, Record<string, unknown>>;
  bulk?: boolean;
  label: string;
  silent?: boolean;
  meta?: Record<string, unknown>;
  keep?: boolean;
}

const STORAGE_PREFIX = 'pm:outbox:';
const KEEPALIVE_LIMIT = 60_000;
/** Server errors and timeouts are tried this many times before they show as failed. */
const MAX_SERVER_ATTEMPTS = 4;
const MAX_RETRY_WAIT_MS = 30_000;
/** A still-running first request is asked about again within a few seconds. */
const MAX_IN_FLIGHT_STEP = 3;
/** Entries older than this are not replayed: a week-old click is not what the person wants now. */
const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;

let entries: OutboxEntry[] = [];
let member: string | null = null;
/** Bumped when the member changes: an answer to a request sent for the last one is dropped. */
let generation = 0;
let online = true;
let retryTimer: unknown = null;
/** Swapped in tests: when a retry runs. */
let later: (run: () => void, ms: number) => unknown = (run, ms) => setTimeout(run, ms);
let clearLater: (timer: unknown) => void = (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>);
const kinds = new Map<string, OutboxKind>();
const listeners = new Set<() => void>();
/** Settles each entry's promise for callers that wait on the result. */
const waiters = new Map<string, Array<(outcome: OutboxOutcome) => void>>();

export type OutboxOutcome =
  | { status: 'done'; data: unknown }
  | { status: 'handled'; message: string }
  | { status: 'failed'; message: string; httpStatus: number }
  | { status: 'cancelled' };

/** Swapped in tests; the browser's fetch otherwise. */
let send: typeof fetch = (...args) => fetch(...args);
let storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null = null;

function storageArea() {
  if (storage) return storage;
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

const emit = () => {
  entries = [...entries];
  listeners.forEach((listener) => listener());
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

function persist() {
  const area = storageArea();
  if (!area || !member) return;
  // Failed entries are shown in this session only, unless they hold something to keep: a refusal is never sent again by itself.
  const keep = entries.filter((entry) => entry.state !== 'failed' || entry.keep).map((entry) => (entry.state === 'failed' ? entry : { ...entry, state: 'queued' as const }));
  try {
    if (keep.length) area.setItem(STORAGE_PREFIX + member, JSON.stringify(keep));
    else area.removeItem(STORAGE_PREFIX + member);
  } catch {
    // Storage full or blocked: the action still goes, it just would not survive a reload.
  }
}

export const newIdempotencyKey = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`);

/** How each family patches caches once done. Registering twice replaces. */
export function registerOutboxKind(kind: string, handler: OutboxKind) {
  kinds.set(kind, handler);
}

/**
 * Starts the outbox for the signed-in member: reads what this browser still
 * holds for them and sends it. Called once the member is known (the store
 * does it); safe to call again.
 */
export function startOutbox(memberId: string | null) {
  if (memberId === member) return;
  const previous = member;
  member = memberId;
  // Another person (or nobody) now: what the last one did leaves memory, its
  // failures and Retry with it. Their own storage keeps what they still owe,
  // sent when they sign in here again. Anyone waiting on a result is told.
  if (previous !== null) {
    const dropped = entries;
    entries = [];
    generation++;
    for (const entry of dropped) settle(entry.key, { status: 'cancelled' });
  }
  if (!memberId) {
    emit();
    return;
  }
  const area = storageArea();
  let saved: OutboxEntry[] = [];
  try {
    const raw = area?.getItem(STORAGE_PREFIX + memberId);
    saved = raw ? (JSON.parse(raw) as OutboxEntry[]) : [];
  } catch {
    saved = [];
  }
  const now = Date.now();
  const known = new Set(entries.map((entry) => entry.key));
  const replay = saved
    .filter((entry) => entry && typeof entry.key === 'string' && typeof entry.url === 'string' && (entry.keep || now - entry.at < MAX_AGE_MS) && !known.has(entry.key))
    .map((entry) => (entry.state === 'failed' && entry.keep && !serverTrouble(entry.status ?? 0)
      ? entry : { ...entry, state: 'queued' as const, attempts: entry.state === 'failed' ? 0 : entry.attempts }));
  entries = [...replay, ...entries];
  if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') online = navigator.onLine;
  persist();
  emit();
  pump();
}

/** The server could not answer (nothing was refused). */
const serverTrouble = (status: number) => status >= 500 || status === 408 || status === 429;

let listening = false;
function listen() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  window.addEventListener('online', () => { online = true; emit(); pump(); });
  window.addEventListener('offline', () => { online = false; emit(); });
  // Back on the tab: anything a sleeping laptop left waiting goes now.
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') pump(); });
}

/**
 * Adds an action: it shows at once (through the overlay) and is saved, then
 * sent. Answers its key (for Undo while it waits) and a promise of how it
 * ended, for callers that say something about the result.
 */
export function enqueue(input: EnqueueInput): { key: string; result: Promise<OutboxOutcome> } {
  listen();
  const entry: OutboxEntry = {
    key: newIdempotencyKey(),
    kind: input.kind,
    action: input.action,
    targets: [...new Set(input.targets)],
    scope: input.scope,
    url: input.url,
    method: input.method ?? 'POST',
    body: input.body,
    tables: input.tables,
    patch: input.patch,
    bulk: input.bulk,
    label: input.label,
    silent: input.silent,
    meta: input.meta,
    keep: input.keep,
    at: Date.now(),
    attempts: 0,
    state: 'queued',
  };
  // A new action on an item clears what last failed there: this is the next try.
  entries = entries.filter((other) => !(other.state === 'failed' && !other.keep && other.targets.some((t) => entry.targets.includes(t))));
  entries = [...entries, entry];
  const result = new Promise<OutboxOutcome>((resolve) => {
    waiters.set(entry.key, [...(waiters.get(entry.key) ?? []), resolve]);
  });
  persist();
  emit();
  pump();
  return { key: entry.key, result };
}

/** Takes back an action that has not left yet. Answers false once it is on the wire (Undo it with the opposite action then). */
export function cancel(key: string): boolean {
  const entry = entries.find((e) => e.key === key);
  // Only what never left: once sent (even if it then waits to go again) the
  // server may have done it, so the opposite action goes behind it instead.
  if (!entry || entry.state !== 'queued' || entry.attempts > 0) return false;
  entries = entries.filter((e) => e.key !== key);
  settle(key, { status: 'cancelled' });
  persist();
  emit();
  return true;
}

/**
 * Whether one id of an entry went through: the entry answered done and, for a
 * bulk one, the server said ok for that id. An Undo waits on this before it
 * writes the opposite.
 */
export function itemLanded(outcome: OutboxOutcome, id: string): boolean {
  if (outcome.status !== 'done') return false;
  const results = (outcome.data as { results?: BulkResult[] } | null)?.results;
  if (!Array.isArray(results)) return true;
  return results.some((r) => r.id.toLowerCase() === id.toLowerCase() && r.ok);
}

/** The entry still waiting to change this item with this action, if any. */
export function findWaiting(target: string, action?: string): OutboxEntry | undefined {
  return [...entries].reverse().find((e) => e.state !== 'failed' && e.targets.includes(target) && (!action || e.action === action));
}

/** Sends a failed entry again, as a new attempt (a new key: the server refused the old one). */
export function retry(key: string): Promise<OutboxOutcome> | null {
  const entry = entries.find((e) => e.key === key);
  if (!entry || entry.state !== 'failed') return null;
  entries = entries.filter((e) => e.key !== key);
  return enqueue({
    kind: entry.kind, action: entry.action, targets: entry.targets, scope: entry.scope, url: entry.url, method: entry.method,
    body: entry.body, tables: entry.tables, patch: entry.patch, bulk: entry.bulk, label: entry.label, silent: entry.silent, meta: entry.meta, keep: entry.keep,
  }).result;
}

/** Changes what a refused entry will send when it is tried again (a kept one takes what the person did since). */
export function amend(key: string, change: Pick<Partial<OutboxEntry>, 'body' | 'meta'>) {
  if (!entries.some((e) => e.key === key && e.state === 'failed')) return;
  update(key, change);
  persist();
  emit();
}

/** Lets a failure go: the item shows as the server has it. */
export function dismissFailure(key: string) {
  const before = entries.length;
  entries = entries.filter((e) => !(e.key === key && e.state === 'failed'));
  if (entries.length === before) return;
  persist();
  emit();
}

function settle(key: string, outcome: OutboxOutcome) {
  const resolvers = waiters.get(key);
  if (!resolvers) return;
  waiters.delete(key);
  resolvers.forEach((resolve) => resolve(outcome));
}

/** Whether an earlier entry on the same item must go first. */
function blocked(entry: OutboxEntry, index: number) {
  for (let i = 0; i < index; i++) {
    const before = entries[i];
    if (before.state === 'failed') continue;
    if (before.targets.some((t) => entry.targets.includes(t))) return true;
  }
  return false;
}

function pump() {
  if (!online) return;
  entries.forEach((entry, index) => {
    if (entry.state !== 'queued' || blocked(entry, index)) return;
    void deliver(entry);
  });
}

/** How long a retry waits: 1 s, 2 s, 4 s and so on, never more than 30 s. */
export function retryDelay(attempts: number): number {
  return Math.min(MAX_RETRY_WAIT_MS, 1000 * 2 ** Math.max(0, attempts - 1));
}

function scheduleRetry(attempts: number) {
  if (retryTimer) return;
  retryTimer = later(() => { retryTimer = null; pump(); }, retryDelay(attempts));
}

function update(key: string, change: Partial<OutboxEntry>) {
  entries = entries.map((e) => (e.key === key ? { ...e, ...change } : e));
}

/** 409 IDEMPOTENCY_IN_FLIGHT: the same key is still being worked on. */
function inFlight(payload: unknown): boolean {
  const error = (payload as { error?: unknown } | null)?.error;
  if (!error || typeof error !== 'object') return false;
  const { code, details } = error as { code?: unknown; details?: { reason?: unknown } };
  return code === 'IDEMPOTENCY_IN_FLIGHT' || details?.reason === 'idempotency_in_flight';
}

function messageOf(payload: unknown, status: number): string {
  const error = (payload as { error?: unknown } | null)?.error;
  if (typeof error === 'string' && error) return error;
  if (error && typeof error === 'object' && typeof (error as { message?: unknown }).message === 'string') return (error as { message: string }).message;
  return status === 403 ? 'You cannot do that here' : status === 404 ? 'It is no longer there' : 'That did not go through';
}

async function deliver(entry: OutboxEntry) {
  const sentIn = generation;
  update(entry.key, { state: 'sending', attempts: entry.attempts + 1 });
  emit();
  let response: Response;
  const body = entry.method === 'DELETE' && entry.body === undefined ? undefined : JSON.stringify(entry.body ?? {});
  try {
    response = await send(entry.url, {
      method: entry.method,
      cache: 'no-store',
      credentials: 'same-origin',
      // Outlives the page (the browser caps such bodies at 64 KB; a bigger one goes as an ordinary request).
      keepalive: (body?.length ?? 0) < KEEPALIVE_LIMIT,
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': entry.key },
      body,
    });
  } catch {
    // Never reached the server (offline, a dropped connection): it waits and goes again.
    if (sentIn !== generation || !entries.some((e) => e.key === entry.key)) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) online = false;
    update(entry.key, { state: 'queued' });
    persist();
    emit();
    scheduleRetry(entry.attempts + 1);
    return;
  }
  const payload: unknown = await response.json().catch(() => null);
  // The member changed meanwhile: this answer is the last person's, not this screen's.
  if (sentIn !== generation) return;
  const current = entries.find((e) => e.key === entry.key) ?? entry;
  const handler = kinds.get(entry.kind);
  const ok = response.ok && (payload as { success?: boolean } | null)?.success !== false;
  if (ok) {
    const data = payload && typeof payload === 'object' && 'data' in payload ? (payload as { data: unknown }).data : payload;
    finish(current, data, handler);
    return;
  }
  const message = messageOf(payload, response.status);
  if (response.status === 409 && inFlight(payload)) {
    // The first request with this key is still running (a reload, another
    // tab, a dropped connection): ask again with the same key until its
    // stored answer replays. Never counts as handled or failed.
    update(entry.key, { state: 'queued' });
    persist();
    emit();
    scheduleRetry(Math.min(current.attempts, MAX_IN_FLIGHT_STEP));
    return;
  }
  // A kept entry holds the person's own work: a conflict is a refusal they hear about, never "done".
  if (response.status === 409 && !current.keep) {
    // Someone (or this same action, sent before) got there first: done, and read again.
    entries = entries.filter((e) => e.key !== entry.key);
    persist();
    if (current.tables?.length) invalidateTables(current.tables);
    handler?.handled?.(current, message);
    emit();
    settle(entry.key, { status: 'handled', message });
    pump();
    return;
  }
  if (serverTrouble(response.status)) {
    if (current.attempts < MAX_SERVER_ATTEMPTS) {
      update(entry.key, { state: 'queued' });
      persist();
      emit();
      scheduleRetry(current.attempts);
      return;
    }
  }
  fail(current, message, response.status, handler);
}

function finish(entry: OutboxEntry, data: unknown, handler: OutboxKind | undefined) {
  entries = entries.filter((e) => e.key !== entry.key);
  const failures: OutboxEntry[] = [];
  if (entry.bulk) {
    const results = ((data as { results?: BulkResult[] } | null)?.results ?? []);
    const answered = new Set(results.map((r) => r.id.toLowerCase()));
    for (const result of results) {
      if (result.ok) handler?.itemDone?.(entry, result);
      else if ((result.status ?? 400) < 400) handler?.itemHeld?.(entry, result);
      else failures.push(subsetEntry(entry, [result.id], result.error || 'That did not go through', result.status ?? 400));
    }
    // An id the server did not answer for is not known to be done: it fails inline, with Retry.
    for (const id of entry.targets) {
      if (!answered.has(id.toLowerCase())) failures.push(subsetEntry(entry, [id], 'No answer for this one', 0));
    }
  }
  // The caches are patched before the overlay goes, so the item never flickers back.
  handler?.done?.(entry, data);
  entries = [...entries, ...failures];
  persist();
  if (entry.tables?.length) invalidateTables(entry.tables);
  emit();
  if (failures.length && (!entry.silent || !waiters.has(entry.key))) {
    const first = failures[0];
    toast('error', failures.length === 1
      ? `${entry.label} did not go through: ${first.error}`
      : `${failures.length} of ${entry.targets.length} did not go through. ${first.error}`, {
      action: { label: 'Retry', onClick: () => { for (const failure of failures) void retry(failure.key); } },
    });
  }
  settle(entry.key, { status: 'done', data });
  pump();
}

/** The part of a bulk entry for these ids, as its own failed entry (Retry sends just them). */
function subsetEntry(entry: OutboxEntry, ids: string[], error: string, status: number): OutboxEntry {
  const body = (entry.body ?? {}) as { ids?: string[]; edits?: Record<string, unknown> };
  const wanted = new Set(ids.map((id) => id.toLowerCase()));
  const edits = body.edits ? Object.fromEntries(Object.entries(body.edits).filter(([id]) => wanted.has(id.toLowerCase()))) : undefined;
  return {
    ...entry,
    key: newIdempotencyKey(),
    targets: ids,
    body: { ...body, ids, ...(edits ? { edits } : {}) },
    patch: entry.patch ? Object.fromEntries(Object.entries(entry.patch).filter(([id]) => ids.includes(id))) : undefined,
    // Its own entry now: the caller that waited on the bulk one is not waiting on its retry.
    silent: undefined,
    state: 'failed',
    error,
    status,
  };
}

function fail(entry: OutboxEntry, message: string, status: number, handler: OutboxKind | undefined) {
  update(entry.key, { state: 'failed', error: message, status });
  persist();
  const told = handler?.failed?.(entry, message) === true;
  emit();
  if (!told && (!entry.silent || !waiters.has(entry.key))) toast('error', `${entry.label} did not go through: ${message}`, {
    action: { label: 'Retry', onClick: () => { void retry(entry.key); } },
  });
  settle(entry.key, { status: 'failed', message, httpStatus: status });
  pump();
}

// ── Reading it ───────────────────────────────────────────────────────────

const getEntries = () => entries;

/** Every entry now, outside React. */
export function outboxEntries(): readonly OutboxEntry[] {
  return entries;
}

/** Every entry, newest last. */
export function useOutboxEntries(): OutboxEntry[] {
  return useSyncExternalStore(subscribe, getEntries, getEntries);
}

const kindCache = new Map<string, { source: OutboxEntry[]; result: OutboxEntry[] }>();
/** One family's entries; the same array until one of them changes, so a big provider re-renders only for its own. */
function entriesOfKind(kind: string): OutboxEntry[] {
  const cached = kindCache.get(kind);
  if (cached && cached.source === entries) return cached.result;
  const next = entries.filter((entry) => entry.kind === kind);
  const same = cached && cached.result.length === next.length && cached.result.every((entry, i) => entry === next[i]);
  const result = same ? cached!.result : next;
  kindCache.set(kind, { source: entries, result });
  return result;
}

/** One family's entries (the store's suggestions, say). */
export function useOutboxKind(kind: string): OutboxEntry[] {
  return useSyncExternalStore(subscribe, () => entriesOfKind(kind), () => entriesOfKind(kind));
}

/** Whether the browser is online, as the outbox sees it (actions made offline wait). */
export function useOutboxOnline(): boolean {
  return useSyncExternalStore(subscribe, () => online, () => true);
}

export interface PendingState {
  /** saving: waiting or on the wire; offline: waiting for the connection; failed: refused, with Retry. */
  state: 'saving' | 'offline' | 'failed';
  entry: OutboxEntry;
}

/** What is happening to one item: null when nothing waits on it. */
export function pendingFor(list: readonly OutboxEntry[], target: string, isOnline = online): PendingState | null {
  let found: OutboxEntry | undefined;
  for (const entry of list) if (entry.targets.includes(target)) found = entry;
  if (!found) return null;
  if (found.state === 'failed') return { state: 'failed', entry: found };
  return { state: !isOnline && found.state === 'queued' ? 'offline' : 'saving', entry: found };
}

/** The pending state of one item, for its Saving dot or inline failure. */
export function usePending(target: string | null): PendingState | null {
  const list = useOutboxEntries();
  const isOnline = useOutboxOnline();
  return target ? pendingFor(list, target, isOnline) : null;
}

/**
 * Lays the waiting entries of a kind over rows from the server: each row an
 * entry names takes the entry's patch. Failed entries lay nothing (the
 * change was taken back). Rows are kept by reference when nothing applies.
 */
export function overlayPatches<T extends { id: string }>(rows: readonly T[], list: readonly OutboxEntry[], kind: string, scope?: string): T[] {
  const patches = new Map<string, Record<string, unknown>>();
  for (const entry of list) {
    if (entry.kind !== kind || entry.state === 'failed' || !entry.patch) continue;
    if (scope !== undefined && entry.scope !== undefined && entry.scope !== scope) continue;
    for (const [id, fields] of Object.entries(entry.patch)) patches.set(id, { ...(patches.get(id) ?? {}), ...fields });
  }
  if (!patches.size) return rows as T[];
  let changed = false;
  const out = rows.map((row) => {
    const fields = patches.get(row.id);
    if (!fields) return row;
    changed = true;
    return { ...row, ...fields };
  });
  return changed ? out : (rows as T[]);
}

// ── Tests ────────────────────────────────────────────────────────────────

/** For tests only: a fake fetch and storage, and a clean slate. */
export function __resetOutboxForTests(options: {
  fetch?: typeof fetch;
  storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  online?: boolean;
  /** Holds retries instead of timing them: the test runs them. */
  timer?: (run: () => void, ms: number) => unknown;
} = {}) {
  entries = [];
  member = null;
  generation++;
  online = options.online ?? true;
  if (retryTimer) clearLater(retryTimer);
  retryTimer = null;
  later = options.timer ?? ((run, ms) => setTimeout(run, ms));
  clearLater = options.timer ? () => {} : (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>);
  waiters.clear();
  kinds.clear();
  kindCache.clear();
  if (options.fetch) send = options.fetch;
  storage = options.storage ?? null;
}

/** For tests only: flips the connection as the browser's online and offline events do. */
export function __setOnlineForTests(value: boolean) {
  online = value;
  emit();
  if (value) pump();
}

/** For tests only: the entries as they stand. */
export function __outboxEntriesForTests(): readonly OutboxEntry[] {
  return entries;
}
