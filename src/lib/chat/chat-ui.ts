import type { PlanChangeReceipt } from '@/lib/communications/inbox-types';
import type { AppChatContext, AppChatMessageView, AppChatRefItem, AppChatRefKind, AppChatThread, AppChatThreadSince, ChatGroup } from './app-chat';
import { chatPlainText, refIdsIn } from './plain-text';

/**
 * The conversation screen's plain logic, shared by the thread, its search
 * and the shared read layer: merging a ?since refresh into a cached page,
 * search matching (case and accent insensitive) with a map back to the
 * original text for highlights, joining a far page to what is loaded, the
 * record an app link points at, and the one record an answer names.
 * Client-safe and pure (no DOM), so scripts/verify-chat-thread.ts tests it.
 */

const byTime = (a: Pick<AppChatMessageView, 'at' | 'id'>, b: Pick<AppChatMessageView, 'at' | 'id'>) =>
  (a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export const sortMessages = <M extends Pick<AppChatMessageView, 'at' | 'id'>>(list: M[]): M[] => list.sort(byTime);

// ── The ?since refresh ───────────────────────────────────────────────────

/** Where a ?since refresh starts: the newest message the page has, or null (load the page whole). */
export function sinceCursor(thread: Pick<AppChatThread, 'messages'> | undefined): string | null {
  const messages = thread?.messages ?? [];
  return messages.length ? messages[messages.length - 1].at : null;
}

/** The same message as far as the screen is concerned (a file's signed link changes on every read: never a reason to draw it again). */
function sameMessage(a: AppChatMessageView, b: AppChatMessageView): boolean {
  if (a === b) return true;
  if (a.id !== b.id || a.text !== b.text || a.status !== b.status || a.hold !== b.hold || a.at !== b.at || a.reply_to !== b.reply_to) return false;
  if ((a.quotes?.length ?? 0) !== (b.quotes?.length ?? 0) || (a.refs?.length ?? 0) !== (b.refs?.length ?? 0)) return false;
  if ((a.link?.path ?? null) !== (b.link?.path ?? null)) return false;
  // A voice note's transcript arrives after the note itself.
  if ((a.transcript ?? null) !== (b.transcript ?? null)) return false;
  // What it changed on a plan can be undone from the plan as well.
  if (!sameJson(a.plan_changes ?? [], b.plan_changes ?? [])) return false;
  const files = (m: AppChatMessageView) => (m.attachments ?? []).map((f) => `${f.name}:${f.size}`).join('|');
  return files(a) === files(b);
}

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * A ?since answer merged into the cached page: new messages added in order,
 * your messages' status and hold brought up to date, everything unchanged
 * kept as the same object (so a memoized bubble never draws again), and the
 * page itself returned as is when nothing on it changed. A typing-only
 * refresh changes only working_until (and working_since).
 */
export function mergeSince(cached: AppChatThread, since: AppChatThreadSince): AppChatThread {
  const statuses = new Map(since.statuses.map((s) => [s.id, s]));
  let changed = false;
  let added = false;
  const index = new Map<string, number>();
  const messages = cached.messages.map((message, i) => {
    index.set(message.id, i);
    const now = statuses.get(message.id);
    if (now && (now.status !== message.status || now.hold !== message.hold)) {
      changed = true;
      return { ...message, status: now.status, hold: now.hold };
    }
    return message;
  });
  for (const fresh of since.messages) {
    const at = index.get(fresh.id);
    if (at === undefined) {
      index.set(fresh.id, messages.length);
      messages.push(fresh);
      changed = true;
      added = true;
    } else if (!sameMessage(messages[at], fresh)) {
      messages[at] = fresh;
      changed = true;
    }
  }
  if (added) sortMessages(messages);
  const newRefs = Object.keys(since.ref_items).filter((id) => !sameJson(cached.ref_items?.[id], since.ref_items[id]));
  const agent = sameJson(cached.agent, since.agent) ? cached.agent : since.agent;
  const next: AppChatThread = {
    ...cached,
    agent,
    messages: changed ? messages : cached.messages,
    read_at: since.read_at,
    working_until: since.working_until,
    working_since: since.working_since ?? null,
    ref_items: newRefs.length ? { ...cached.ref_items, ...since.ref_items } : cached.ref_items,
  };
  const same = next.agent === cached.agent && next.messages === cached.messages && next.read_at === cached.read_at
    && next.working_until === cached.working_until && next.working_since === cached.working_since && next.ref_items === cached.ref_items;
  return same ? cached : next;
}

// ── Runs of messages ─────────────────────────────────────────────────────

/** Runs of messages, cut in two wherever something is drawn between two bubbles of one run (the New divider, the email a message is about). */
export function cutGroups<M extends Pick<AppChatMessageView, 'id' | 'from' | 'at'>>(groups: readonly ChatGroup<M>[], startsAt: (message: M) => boolean): ChatGroup<M>[] {
  return groups.flatMap((group) => {
    const parts: ChatGroup<M>[] = [];
    for (const message of group.messages) {
      if (!parts.length) parts.push({ ...group, messages: [message] });
      else if (startsAt(message)) parts.push({ key: message.id, from: group.from, day: null, messages: [message] });
      else parts[parts.length - 1].messages.push(message);
    }
    return parts.length > 1 ? parts : [group];
  });
}

// ── The email a conversation is about ────────────────────────────────────

type About = Pick<AppChatMessageView, 'id' | 'from' | 'context'>;
const emailOf = (message: Pick<AppChatMessageView, 'context'>) => (message.context?.kind === 'inbox' ? message.context : null);

/** Your messages that turn to an email the one before was not about, by id: a small line above each names it. */
export function emailTurns(messages: readonly About[]): ReadonlyMap<string, AppChatContext> {
  const turns = new Map<string, AppChatContext>();
  let before: string | null = null;
  for (const message of messages) {
    if (message.from !== 'me') continue;
    const email = emailOf(message);
    if (email && email.id !== before) turns.set(message.id, email);
    before = email?.id ?? null;
  }
  return turns;
}

/** The email your newest message was about, or null. An answer is about what it answers. */
export function newestEmail(messages: readonly About[]): string | null {
  const mine = messages.findLast((message) => message.from === 'me');
  return (mine && emailOf(mine)?.id) ?? null;
}

// ── What an answer changed on a plan ─────────────────────────────────────

/** The changes Undo still has something to take back in; one that found everything already there changed nothing. */
export const undoablePlanChanges = (message: Pick<AppChatMessageView, 'plan_changes'>): PlanChangeReceipt[] =>
  (message.plan_changes ?? []).filter((change) => !change.undone && change.added.length + change.changed.length + change.removed.length > 0);

/** The lines an answer is about, new, changed or already there, on the plan it touched last; null when it touched none. */
export function planLinesOf(message: Pick<AppChatMessageView, 'plan_changes'>): { threadId: string; ids: string[] } | null {
  const changes = message.plan_changes ?? [];
  const last = changes[changes.length - 1];
  if (!last) return null;
  const ids = changes.filter((change) => change.thread_id === last.thread_id && !change.undone).flatMap((change) => [...change.added, ...change.changed, ...change.already]);
  return { threadId: last.thread_id, ids: [...new Set(ids)] };
}

// ── Opening at the first unread ──────────────────────────────────────────

/** How far below the top the New divider sits when a conversation opens at it. */
export const UNREAD_OPEN_GAP = 64;

/**
 * The first message you have not read when the conversation opens: an
 * answer or a line the app said, in the app (what the unread count counts),
 * after read_at (never read: every one is). Null when nothing is unread.
 * Taken once on open and kept until the conversation is left, so marking it
 * read does not move the New divider.
 */
export function firstUnreadId(messages: readonly (Pick<AppChatMessageView, 'id' | 'from' | 'at' | 'provider'> & { delivery?: string })[], readAt: string | null): string | null {
  const read = readAt ? Date.parse(readAt) : Number.NEGATIVE_INFINITY;
  for (const message of messages) {
    if (message.from === 'me' || message.delivery || message.provider !== 'app') continue;
    if (Date.parse(message.at) > read) return message.id;
  }
  return null;
}

/**
 * Where a conversation opens, in scroll pixels: at the New divider, UNREAD_OPEN_GAP
 * below the top, when it starts more than one screen above the bottom;
 * else null (open at the bottom, the first unread is already in view there).
 * dividerTop is the divider's offset from the top of the scrolled content.
 */
export function unreadOpenTop(input: { dividerTop: number | null; scrollHeight: number; clientHeight: number }): number | null {
  const { dividerTop, scrollHeight, clientHeight } = input;
  if (dividerTop === null || !(clientHeight > 0)) return null;
  if (scrollHeight - dividerTop <= clientHeight) return null;
  return Math.max(0, dividerTop - UNREAD_OPEN_GAP);
}

// ── Search ───────────────────────────────────────────────────────────────

/** One character as search compares it: accents off, lower case (may be more than one character, or none for a lone mark). */
const foldChar = (c: string) => c.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** Text as search compares it: case and accents off, whitespace runs as one space, trimmed. */
export function foldForSearch(text: string): string {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Text folded for search, with where each folded character came from in the
 * original (map[i] is the index in text of folded character i; map has one
 * extra entry, the end). Whitespace runs fold to one space.
 */
export function foldMap(text: string): { folded: string; map: number[] } {
  let folded = '';
  const map: number[] = [];
  let space = false;
  let i = 0;
  for (const c of text) {
    if (/\s/.test(c)) {
      if (!space) { folded += ' '; map.push(i); space = true; }
    } else {
      space = false;
      for (const f of foldChar(c)) { folded += f; map.push(i); }
    }
    i += c.length;
  }
  map.push(text.length);
  return { folded, map };
}

/** Every match of query in text, as [start, end) in the original text (case and accent insensitive, whitespace loose). */
export function findMatches(text: string, query: string): [number, number][] {
  const q = foldForSearch(query);
  if (!q) return [];
  const { folded, map } = foldMap(text);
  const out: [number, number][] = [];
  let from = 0;
  for (;;) {
    const at = folded.indexOf(q, from);
    if (at < 0) break;
    const end = at + q.length;
    out.push([map[at], end < map.length - 1 ? map[end] : text.length]);
    from = end;
  }
  return out;
}

/** What search reads in a message: its words (no Markdown, no URLs) and the replies under its quotes; never the quoted words themselves. */
export function messageSearchText(message: Pick<AppChatMessageView, 'text' | 'quotes'>): string {
  const notes = (message.quotes ?? []).map((quote) => quote.note).filter(Boolean);
  return [chatPlainText(message.text), ...notes].join(' ');
}

const folds = new WeakMap<object, string>();
/** A message's folded search text, worked out once per message object. */
function foldedOf(message: Pick<AppChatMessageView, 'text' | 'quotes'>): string {
  let folded = folds.get(message);
  if (folded === undefined) {
    folded = foldForSearch(messageSearchText(message));
    folds.set(message, folded);
  }
  return folded;
}

export interface SearchHit { id: string; at: string }

/** The loaded messages that match, newest first. */
export function searchLoaded(messages: readonly Pick<AppChatMessageView, 'id' | 'at' | 'from' | 'text' | 'quotes'>[], query: string): SearchHit[] {
  const q = foldForSearch(query);
  if (!q) return [];
  const out: SearchHit[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message.from === 'app') continue;
    if (foldedOf(message).includes(q)) out.push({ id: message.id, at: message.at });
  }
  return out;
}

/** Loaded and server matches as one list, newest first, each message once. */
export function mergeHits(local: readonly SearchHit[], server: readonly SearchHit[] | null): SearchHit[] {
  const seen = new Map<string, SearchHit>();
  for (const hit of [...local, ...(server ?? [])]) if (!seen.has(hit.id)) seen.set(hit.id, hit);
  return [...seen.values()].sort((a, b) => -byTime(a, b));
}

/** "3 of 12": the count shown, with "+" while the server has not answered. */
export function searchStatus(input: { query: string; index: number; hits: number; total: number | null; pending: boolean }): string {
  if (foldForSearch(input.query).length < 2) return '';
  if (!input.hits) return input.pending ? 'Searching' : 'No matches';
  const total = Math.max(input.total ?? 0, input.hits);
  return `${input.index + 1} of ${total}${input.pending ? '+' : ''}`;
}

// ── Far pages ────────────────────────────────────────────────────────────

/**
 * A page loaded around a far message joined to what is loaded, when they
 * touch (share a message): one list in order. Null when there is a gap
 * between them (show the page on its own, keep the rest for the way back).
 */
export function joinPages<M extends Pick<AppChatMessageView, 'id' | 'at'>>(loaded: readonly M[], page: readonly M[]): M[] | null {
  if (!loaded.length) return [...page];
  if (!page.length) return [...loaded];
  const ids = new Set(loaded.map((m) => m.id));
  if (!page.some((m) => ids.has(m.id))) return null;
  const all = new Map<string, M>();
  for (const m of loaded) all.set(m.id, m);
  for (const m of page) if (!all.has(m.id)) all.set(m.id, m);
  return sortMessages([...all.values()]);
}

// ── Records in messages ──────────────────────────────────────────────────

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const RECORD_PATHS: [RegExp, AppChatRefKind][] = [
  [new RegExp(`^/(?:projects/${UUID}/)?tasks/(${UUID})/?$`, 'i'), 'task'],
  [new RegExp(`^/projects/${UUID}/initiatives/(${UUID})/?$`, 'i'), 'initiative'],
  [new RegExp(`^/team/(${UUID})/?$`, 'i'), 'person'],
  [new RegExp(`^/projects/(${UUID})/?$`, 'i'), 'project'],
];

export interface RecordTarget { kind: AppChatRefKind; id: string; path: string }

/**
 * The record an app link points at (a task, a section, a project or a
 * person), with the in-app path; null for anything else. Links to this
 * window's origin and to the install's configured address (origins) both
 * count; a bare path is the app's own.
 */
export function recordOfHref(href: string, origins: readonly string[]): RecordTarget | null {
  const path = appPathOf(href, origins);
  if (!path) return null;
  const [pathname, rest = ''] = path.split(/(?=[?#])/);
  const params = new URLSearchParams(rest.startsWith('?') ? rest.slice(1).split('#')[0] : '');
  const task = params.get('task');
  if (task && new RegExp(`^${UUID}$`, 'i').test(task) && /^\/projects\/[^/]+\/?$/i.test(pathname)) return { kind: 'task', id: task.toLowerCase(), path };
  const initiative = params.get('initiative');
  if (initiative && new RegExp(`^${UUID}$`, 'i').test(initiative)) return { kind: 'initiative', id: initiative.toLowerCase(), path };
  for (const [re, kind] of RECORD_PATHS) {
    const match = re.exec(pathname);
    if (match) return { kind, id: match[1].toLowerCase(), path };
  }
  return null;
}

/** The in-app path of a link to this app (bare path, or an absolute link to one of origins), else null. */
export function appPathOf(href: string, origins: readonly string[]): string | null {
  if (href.startsWith('/') && !href.startsWith('//')) return href;
  const match = /^(https?:\/\/[^/?#]+)(\/[^\s]*)?$/i.exec(href);
  if (!match) return null;
  const origin = match[1].toLowerCase();
  if (!origins.some((o) => o.replace(/\/+$/, '').toLowerCase() === origin)) return null;
  return match[2] || '/';
}

/**
 * The one record an answer names, for the compact row under it: exactly
 * one distinct task, project or section (that the person can open, and
 * not one already shown another way, such as an open question). Two or more,
 * or none: null (the pills in the text are enough).
 */
export function singleRecord(text: string, items: Readonly<Record<string, AppChatRefItem>>, skip?: ReadonlySet<string>): AppChatRefItem | null {
  const found = refIdsIn(text).filter((id) => !skip?.has(id)).map((id) => items[id]).filter((item): item is AppChatRefItem => !!item);
  const distinct = [...new Map(found.map((item) => [`${item.kind}:${item.id}`, item])).values()];
  if (distinct.length !== 1 || distinct[0].kind === 'person') return null;
  return distinct[0];
}

/** The records a message names that the page knows, by id (a subset of the thread's ref_items), or null when none. */
export function refsOfMessage(text: string, items: Readonly<Record<string, AppChatRefItem>>): Record<string, AppChatRefItem> | null {
  let out: Record<string, AppChatRefItem> | null = null;
  for (const id of refIdsIn(text)) {
    const item = items[id];
    if (item) (out ??= {})[id] = item;
  }
  return out;
}

// ── Quote sources ────────────────────────────────────────────────────────

/**
 * Where a quote's words sit in a message's shown text: the first place its
 * match key (letters and digits only, lower case, as the server checks a
 * quote) occurs, as [start, end) in the text; null when they are not there.
 */
export function findQuoteRange(text: string, excerpt: string): [number, number] | null {
  const want = excerpt.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (!want) return null;
  let key = '';
  const map: number[] = [];
  let i = 0;
  for (const c of text) {
    if (/[\p{L}\p{N}]/u.test(c)) for (const k of c.normalize('NFC').toLowerCase()) { key += k; map.push(i); }
    i += c.length;
  }
  const at = key.indexOf(want);
  if (at < 0) return null;
  const last = map[at + want.length - 1];
  return [map[at], last + (text.codePointAt(last)! > 0xffff ? 2 : 1)];
}

/** Your older messages that start with a pasted quote (before quotes were their own): the quoted lines, without their markers at any depth, and the rest. */
export function splitQuote(text: string): { quote: string | null; rest: string } {
  const match = /^((?:>.*(?:\n|$))+)\n?/.exec(text);
  if (!match) return { quote: null, rest: text };
  return { quote: match[1].split('\n').map((line) => line.replace(/^(?:>\s?)+/, '')).join('\n').trim(), rest: text.slice(match[0].length) };
}

/**
 * What a message the server did not take offers: Retry when it may go
 * through as is (no connection, a server error, a timeout, too many at
 * once), else the person edits or removes it (the server refused what it
 * says: a quote no longer there, too long, not allowed).
 */
export function sendFailure(status: number | undefined): 'retry' | 'edit' {
  if (!status || status >= 500 || status === 408 || status === 429) return 'retry';
  return status >= 400 ? 'edit' : 'retry';
}

/**
 * A whole read of the newest page put onto the cached one: joined when they
 * share a message (the cache may have grown past one page; the fresh copy
 * wins for every message both have, and the page still starts where the
 * cached one did), else the fresh page on its own.
 */
export function joinWhole<T extends AppChatThread>(cached: T | null | undefined, fresh: T): T {
  if (!cached?.messages.length || !fresh.messages.length) return fresh;
  const freshIds = new Set(fresh.messages.map((m) => m.id));
  if (!cached.messages.some((m) => freshIds.has(m.id))) return fresh;
  const before = cached.messages.filter((m) => !freshIds.has(m.id) && m.at <= fresh.messages[0].at);
  if (!before.length) return fresh;
  return { ...fresh, messages: sortMessages([...before, ...fresh.messages]), has_more: cached.has_more, ref_items: { ...cached.ref_items, ...fresh.ref_items } };
}
