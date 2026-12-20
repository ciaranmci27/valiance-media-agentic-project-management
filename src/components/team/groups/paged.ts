'use client';

import { useCallback, useEffect, useState } from 'react';
import { loadRead, useRead, type Read } from '@/lib/query-cache';
import type { GroupPage } from '@/lib/reads';

/**
 * A server-paged list shown as one growing window: the first page paints
 * from the read cache, and "Show more" loads the next page and adds it. A
 * new query (search) starts over at page one. Built for groups and their
 * members, which can run to hundreds.
 */
export function usePagedRead<T>(readFor: (page: number) => Read<GroupPage<T>> | null, query: string) {
  const firstRead = readFor(1);
  const first = useRead(firstRead);
  const scope = firstRead?.key ?? query;
  const empty = { scope, first: first.data, rows: [] as T[], page: 1, loading: false, failed: false };
  const [more, setMore] = useState(empty);
  // A new group, query or refreshed first page invalidates the rest of that window.
  // Compare the request object too, so an old A response cannot replace a newer A after A → B → A.
  if (more.scope !== scope || more.first !== first.data) setMore(empty);
  const rows = [...(first.data?.rows ?? []), ...more.rows];
  const total = first.data?.total ?? 0;

  const loadMore = useCallback(async () => {
    const next = readFor(more.page + 1);
    if (!next || more.loading) return;
    const request = { ...more, loading: true, failed: false };
    setMore(request);
    try {
      const page = await loadRead(next);
      setMore(current => current === request
        ? { ...more, rows: [...more.rows, ...page.rows], page: more.page + 1, failed: false }
        : current);
    } catch {
      setMore(current => current === request ? { ...more, failed: true } : current);
    }
  }, [readFor, more]);

  return {
    rows,
    total,
    hidden: Math.max(0, total - rows.length),
    loading: first.loading,
    failed: first.failed,
    reload: () => { setMore(empty); first.reload(); },
    loadMore,
    loadingMore: more.loading,
    moreFailed: more.failed,
  };
}

/** A value that follows another after it has stopped changing for `ms`: a search box's query. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
