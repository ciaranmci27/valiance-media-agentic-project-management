'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useDemo } from '@/lib/demo-context';
import { useAuth } from '@/lib/auth-context';
import { isModuleEnabled } from '@/lib/access-control';
import { aiHomeAccess } from '@/lib/ai-home';
import { peekRead, setReadData, useRead } from '@/lib/query-cache';
import { fetchNotificationGroups, fetchNotificationPage, notificationGroupsRead, notificationsRead, unreadNotificationsRead } from '@/lib/reads';
import { useNeedsYouActions } from '@/lib/needs-you-actions';
import { NOTIFICATION_FEED_VIEWS, notificationsScopeFor, type NotificationFeedView, type NotificationScope, type NotificationGroup, type NotificationGroupPage, type NotificationPage, type NotificationView, type UpdateFilters } from '@/lib/notifications';

/** Later pages, kept under the first page they follow; a fresh first page drops them. */
interface MorePages {
  base: NotificationPage | undefined;
  items: NotificationView[];
  cursor: string | null;
}

/** A late page cannot advance a different filter, tab or refreshed first page. */
function useNextPage<T extends NotificationPage | NotificationGroupPage, P>(
  base: T | undefined,
  cursor: string | null,
  fetchPage: (cursor: string) => Promise<P>,
  append: (page: P) => boolean,
) {
  const [loading, setLoading] = useState<T>();
  const [failed, setFailed] = useState<T>();
  const active = useRef<T | undefined>(base);
  useLayoutEffect(() => {
    active.current = base;
    return () => { active.current = undefined; };
  }, [base]);

  const loadMore = async () => {
    if (!base || loading === base || !cursor) return false;
    setLoading(base);
    try {
      const page = await fetchPage(cursor);
      if (active.current !== base || !append(page)) return false;
      setFailed(undefined);
      return true;
    } catch {
      if (active.current === base) setFailed(base);
      return false;
    } finally {
      setLoading(current => current === base ? undefined : current);
    }
  };
  return { loadMore, loadingMore: !!base && loading === base, moreFailed: !!base && failed === base };
}

export interface Updates {
  items: NotificationView[];
  /** Unread Updates: the one count beside Updates. */
  unread: number;
  /** How many the view holds in all, when known. */
  total: number | null;
  loading: boolean;
  failed: boolean;
  reload: () => void;
  /** More to read after the ones shown. */
  hasMore: boolean;
  loadingMore: boolean;
  moreFailed: boolean;
  loadMore: () => Promise<boolean>;
  markRead: (id: string) => Promise<void>;
  markAllRead: () => Promise<boolean>;
  /** Done (read too) or not done again; answers whether the server kept it. */
  setDone: (id: string, done: boolean) => Promise<boolean>;
}

/**
 * Notifications' scope for the signed-in person: team while they have the AI
 * Agents home (agent notices live there), all otherwise, so nothing gets
 * lost. The sidebar and the page read it, so they agree.
 */
export function useNotificationsScope(): NotificationScope {
  const { access } = useAuth();
  const entry = aiHomeAccess({ role: access?.role, agentsOn: isModuleEnabled(access, 'agents'), assistantsOn: false, manageAgents: false }).entry;
  return notificationsScopeFor(entry);
}

/**
 * A member's Updates (updates or done) in a scope, as the Notifications page
 * lists them (team or all) and the AI home lists agents' (agents):
 * the first page is a cached read that live sync refreshes, later pages are
 * read on demand, and every write (read, done) shows at once on each cached
 * list and the count, then goes through the one action layer.
 */
export function useUpdates(view: Exclude<NotificationFeedView, 'unread'>, scope: NotificationScope = 'all', enabled = true): Updates {
  const { isDemoMode } = useDemo();
  const actions = useNeedsYouActions();
  const first = useRead(enabled ? notificationsRead(view, isDemoMode, scope) : null);
  const unread = useRead(unreadNotificationsRead(isDemoMode, scope)).data ?? first.data?.unread ?? 0;
  const [more, setMore] = useState<MorePages>({ base: undefined, items: [], cursor: null });

  const current = more.base === first.data ? more : { base: first.data, items: [], cursor: first.data?.next_cursor ?? null };
  const items = [...(first.data?.items ?? []), ...current.items];

  /** Changes rows on every cached list, and the pages loaded after the first. */
  const patchLocally = (change: (n: NotificationView) => NotificationView | null) => {
    const apply = (list: NotificationView[]) => list.flatMap((n) => {
      const next = change(n);
      return next ? [next] : [];
    });
    for (const v of NOTIFICATION_FEED_VIEWS) {
      const cached = notificationsRead(v, isDemoMode, scope);
      const page = peekRead(cached);
      if (!page) continue;
      const keep = apply(page.items).filter((n) => (v === 'done' ? !!n.done_at : !n.done_at && (v === 'updates' || !n.is_read)));
      const dropped = page.items.length - keep.length;
      setReadData(cached, () => ({ ...page, items: keep, total: page.total == null ? page.total : Math.max(0, page.total - dropped) }));
    }
    const base = first.data;
    const nextBase = peekRead(notificationsRead(view, isDemoMode, scope));
    setMore((m) => (m.base && m.base === base ? { base: nextBase, items: apply(m.items), cursor: m.cursor } : m));
  };

  const markRead = async (id: string) => {
    const row = items.find((n) => n.id === id);
    if (!row || row.is_read) return;
    patchLocally((n) => (n.id === id ? { ...n, is_read: true } : n));
    setReadData(unreadNotificationsRead(isDemoMode, scope), (n) => Math.max(0, (n ?? 0) - 1));
    await actions.markRead([id]);
  };

  const markAllRead = async () => {
    if (unread === 0) return true;
    patchLocally((n) => ({ ...n, is_read: true }));
    setReadData(unreadNotificationsRead(isDemoMode, scope), () => 0);
    return (await actions.markRead('all', scope)).status === 'done';
  };

  const setDone = async (id: string, done: boolean) => {
    const row = items.find((n) => n.id === id);
    const wasUnread = !!row && !row.is_read && !row.done_at;
    patchLocally((n) => (n.id === id ? (done ? { ...n, done_at: new Date().toISOString(), is_read: true } : { ...n, done_at: null }) : n));
    if (done && wasUnread) setReadData(unreadNotificationsRead(isDemoMode, scope), (n) => Math.max(0, (n ?? 0) - 1));
    const outcome = await actions.markDone([id], done);
    return outcome.status === 'done';
  };

  const morePages = useNextPage(first.data, current.cursor, cursor => fetchNotificationPage(view, cursor, scope), page => {
    if (peekRead(notificationsRead(view, isDemoMode, scope)) !== first.data) return false;
    setMore({ base: first.data, items: [...current.items, ...page.items], cursor: page.next_cursor });
    return true;
  });

  return {
    items,
    unread,
    total: first.data?.total ?? null,
    loading: first.loading,
    failed: first.failed || first.refreshFailed,
    reload: first.reload,
    hasMore: !!current.cursor && !isDemoMode,
    ...morePages,
    markRead,
    markAllRead,
    setDone,
  };
}

export interface GroupedUpdates extends Pick<Updates, 'loadingMore' | 'moreFailed' | 'loadMore'> {
  groups: NotificationGroup[];
  /** How many groups match in all, when known. */
  total: number | null;
  loading: boolean;
  failed: boolean;
  reload: () => void;
  hasMore: boolean;
}

/**
 * A member's Updates grouped by what they are about (pm.notification_update_groups):
 * "Website wireframes: 3 updates", filtered to agents or projects. The first
 * page is a cached read refreshed by live sync, Done and Undo.
 */
export function useGroupedUpdates(filters: UpdateFilters, scope: NotificationScope = 'all', enabled = true): GroupedUpdates {
  const { isDemoMode } = useDemo();
  const read = notificationGroupsRead(filters, isDemoMode, scope);
  const first = useRead(enabled ? read : null);
  const [more, setMore] = useState<{ base: NotificationGroupPage | undefined; groups: NotificationGroup[]; cursor: string | null }>({ base: undefined, groups: [], cursor: null });
  const current = more.base === first.data ? more : { base: first.data, groups: [], cursor: first.data?.next_cursor ?? null };
  const groups = [...(first.data?.groups ?? []), ...current.groups];

  const morePages = useNextPage(first.data, current.cursor, cursor => fetchNotificationGroups(filters, cursor, scope), page => {
    if (peekRead(read) !== first.data) return false;
    setMore({ base: first.data, groups: [...current.groups, ...page.groups], cursor: page.next_cursor });
    return true;
  });

  return {
    groups,
    total: first.data?.total ?? null,
    loading: first.loading,
    failed: first.failed || first.refreshFailed,
    reload: first.reload,
    hasMore: !!current.cursor && !isDemoMode,
    ...morePages,
  };
}
