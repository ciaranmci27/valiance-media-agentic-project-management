/**
 * Quick search (Ctrl K / Cmd K): the shapes and pure rules shared by the
 * server (lib/api/workspace-search.ts), the dialog and the tests. No
 * database and no React here.
 */

export const QUICK_SEARCH_GROUPS = ['tasks', 'projects', 'people', 'contacts', 'emails'] as const;
export type QuickSearchGroup = (typeof QUICK_SEARCH_GROUPS)[number];

/** The group headings, in the order the dialog shows them. */
export const QUICK_SEARCH_LABELS: Record<QuickSearchGroup, string> = {
  tasks: 'Tasks',
  projects: 'Projects',
  people: 'People',
  contacts: 'Contacts',
  emails: 'Emails',
};

/** At most this many hits per group. */
export const QUICK_SEARCH_LIMIT = 5;
/** The longest query read; the rest is ignored. */
export const QUICK_SEARCH_MAX_LENGTH = 100;

export interface QuickSearchHit {
  id: string;
  title: string;
  /** One quiet line under the title (a task's project, a contact's company), or null. */
  detail: string | null;
  /** The page that opens it. */
  href: string;
}

export type QuickSearchResult = Record<QuickSearchGroup, QuickSearchHit[]>;

export function emptyQuickSearchResult(): QuickSearchResult {
  return { tasks: [], projects: [], people: [], contacts: [], emails: [] };
}

/** The query as searched: trimmed, single spaces, capped. */
export function normalizeQuickSearch(value: string | null | undefined): string {
  return (value ?? '').replace(/\s+/g, ' ').trim().slice(0, QUICK_SEARCH_MAX_LENGTH);
}

/**
 * The query as matched: normalized, without the characters a PostgREST
 * filter cannot carry or reads as a wildcard (* is % there; , ( ) and "
 * break an or=(...) list). Empty when nothing is left: then nothing is searched.
 */
export function quickSearchTerm(value: string | null | undefined): string {
  return normalizeQuickSearch((value ?? '').replace(/[*,()"]/g, ' '));
}

/** A LIKE pattern that matches the term anywhere, with its own % _ and backslash taken literally. */
export function quickSearchPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** 0 exact, 1 starts with the query, 2 a word starts with it, 3 anywhere else. */
export function matchRank(text: string | null | undefined, query: string): number {
  const value = (text ?? '').toLowerCase();
  const q = query.toLowerCase();
  if (!q) return 3;
  if (value === q) return 0;
  if (value.startsWith(q)) return 1;
  if (value.split(/[\s\-_/.@]+/).some((word) => word.startsWith(q))) return 2;
  return 3;
}

/**
 * Best match first: exact, then prefix, then a word's prefix, then the rest;
 * within each, the most recent first (`at`, an ISO time). Keeps `limit`.
 * The best rank among a row's texts counts (a contact's name or email).
 */
export function rankQuickSearch<T>(
  rows: readonly T[],
  query: string,
  texts: (row: T) => (string | null | undefined)[],
  at: (row: T) => string | null | undefined,
  limit = QUICK_SEARCH_LIMIT,
): T[] {
  return rows
    .map((row, index) => ({ row, index, rank: Math.min(...texts(row).map((text) => matchRank(text, query)), 3), time: Date.parse(at(row) ?? '') || 0 }))
    .sort((a, b) => a.rank - b.rank || b.time - a.time || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.row);
}

/** The flat list the arrow keys move through, in the order the groups show. */
export function flattenQuickSearch(result: QuickSearchResult): { group: QuickSearchGroup; hit: QuickSearchHit }[] {
  return QUICK_SEARCH_GROUPS.flatMap((group) => result[group].map((hit) => ({ group, hit })));
}

/** The next highlighted row for an arrow key, wrapping at either end; -1 with nothing to pick. */
export function stepQuickSearch(current: number, count: number, direction: 1 | -1): number {
  if (count <= 0) return -1;
  if (current < 0) return direction === 1 ? 0 : count - 1;
  return (current + direction + count) % count;
}

/**
 * Ctrl K, or Cmd K on a Mac: the one shortcut that opens search, even from a
 * text box. By the key's place too (code KeyK), so it works on any layout.
 */
export function isQuickSearchShortcut(event: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'> & { code?: string }): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  return (event.key ?? '').toLowerCase() === 'k' || event.code === 'KeyK';
}

/** The shortcut as the sidebar and the shortcuts list show it. */
export function quickSearchShortcutLabel(mac: boolean): string {
  return mac ? '⌘K' : 'Ctrl K';
}
