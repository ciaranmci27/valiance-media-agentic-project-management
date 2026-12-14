'use client';

import { demoNotifications } from '@/lib/demo-data';
import { demoTeam } from '@/lib/demo-data';
import { CHAT_ON_BY_DEFAULT, DELIVERY_KEYS, EMAIL_ON_BY_DEFAULT, NOTIFICATION_CATEGORY_KEYS } from '@/lib/notification-defaults';
import type { NotificationPreferencesPatch, NotificationPreferencesView } from '@/lib/api/notification-preferences';
import {
  activeSnoozes, groupKeyOf, inNotificationScope, isReceiptCategory, noticeHubKey, withCategory,
  type NotificationFeedView, type NotificationGroup, type NotificationScope, type NotificationGroupPage, type NotificationPage, type NotificationView, type Snooze, type UpdateFilters,
} from '@/lib/notifications';

/**
 * The demo's notifications and snoozes, kept in the browser for the visit:
 * reads answer from here and writes change it, so marking read, done or
 * snoozing behaves as it would against a database. Nothing is sent.
 */

let rows: NotificationView[] | null = null;
let snoozes: Snooze[] = [];

function all(): NotificationView[] {
  rows ??= demoNotifications.map(withCategory);
  return rows;
}

function visible(row: NotificationView, hidden: Set<string>, scope: NotificationScope = 'all'): boolean {
  return !isReceiptCategory(row.category) && !hidden.has(`notification:${row.id}`) && inNotificationScope(row.category, scope);
}

/** A page of the demo's Updates, as GET /api/workspace/notifications answers. */
export function demoNotificationPage(view: NotificationFeedView, scope: NotificationScope = 'all'): NotificationPage {
  const hidden = activeSnoozes(snoozes, Date.now());
  const items = all().filter((row) => visible(row, hidden, scope) && (view === 'done'
    ? !!row.done_at
    : !row.done_at && (view === 'updates' || !row.is_read)));
  return { items: items.map((row) => ({ ...row })), unread: demoUnreadCount(scope), total: items.length, next_cursor: null };
}

export function demoUnreadCount(scope: NotificationScope = 'all'): number {
  const hidden = activeSnoozes(snoozes, Date.now());
  return all().filter((row) => visible(row, hidden, scope) && !row.done_at && !row.is_read).length;
}

/** The Needs you keys of the demo's unread agent notices, as GET /api/workspace/notifications?subjects=1 answers. */
export function demoUnreadAgentSubjects(): string[] {
  return demoNotificationPage('unread', 'agents').items.map(noticeHubKey).filter((key): key is string => key !== null);
}

/** Marks the demo's notifications read (every one in the scope when ids is 'all'). */
export function demoMarkRead(ids: readonly string[] | 'all', scope: NotificationScope = 'all') {
  rows = all().map((row) => ((ids === 'all' ? inNotificationScope(row.category, scope) : ids.includes(row.id)) ? { ...row, is_read: true } : row));
}

/** Marks the demo's notifications done (read too), or not done again. */
export function demoMarkDone(ids: readonly string[] | 'all', done: boolean, scope: NotificationScope = 'all') {
  const now = new Date().toISOString();
  rows = all().map((row) => {
    if (ids !== 'all' && !ids.includes(row.id)) return row;
    if (ids === 'all' && (row.done_at || isReceiptCategory(row.category) || !inNotificationScope(row.category, scope))) return row;
    return done ? { ...row, done_at: now, is_read: true } : { ...row, done_at: null };
  });
}

export function demoSnoozes(): Snooze[] {
  return snoozes.filter((s) => Date.parse(s.until) > Date.now());
}

export function demoSnooze(snooze: Snooze) {
  snoozes = [...snoozes.filter((s) => !(s.item_kind === snooze.item_kind && s.item_id === snooze.item_id)), snooze];
}

export function demoUnsnooze(kind: Snooze['item_kind'], id: string) {
  snoozes = snoozes.filter((s) => !(s.item_kind === kind && s.item_id === id));
}

/** The demo's open Updates, filtered as the page asks: the same rows pm.notification_open_updates keeps. */
function openUpdates(filters: UpdateFilters, scope: NotificationScope = 'all'): NotificationView[] {
  const hidden = activeSnoozes(snoozes, Date.now());
  const agents = new Set(demoTeam.filter((m) => m.role === 'agent').map((m) => m.id));
  return all()
    .filter((row) => visible(row, hidden, scope) && !row.done_at)
    .filter((row) => !filters.fromAgents || (!!row.actor_id && agents.has(row.actor_id)))
    .filter((row) => filters.projectIds.length === 0 || (!!row.project_id && filters.projectIds.includes(row.project_id)))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0));
}

/** The demo's Updates grouped by what they are about, as GET /api/workspace/notifications/groups answers. */
export function demoNotificationGroups(filters: UpdateFilters, scope: NotificationScope = 'all'): NotificationGroupPage {
  const groups = new Map<string, NotificationGroup>();
  for (const row of openUpdates(filters, scope)) {
    const key = groupKeyOf(row);
    const group = groups.get(key);
    if (group) {
      group.group_count += 1;
      if (!row.is_read) group.unread_count += 1;
    } else {
      groups.set(key, { latest: { ...row }, group_key: key, group_count: 1, unread_count: row.is_read ? 0 : 1 });
    }
  }
  return { groups: [...groups.values()], total: groups.size, next_cursor: null };
}

/** One demo group's open Updates, newest first. */
export function demoGroupRows(groupKey: string, scope: NotificationScope = 'all'): NotificationView[] {
  return openUpdates({ fromAgents: false, projectIds: [] }, scope).filter((row) => groupKeyOf(row) === groupKey).map((row) => ({ ...row }));
}

/** Marks one demo group's notifications read. */
export function demoMarkGroupRead(groupKey: string, scope: NotificationScope = 'all') {
  rows = all().map((row) => (groupKeyOf(row) === groupKey && inNotificationScope(row.category, scope) ? { ...row, is_read: true } : row));
}

/** Marks one demo group's open notifications done. */
export function demoMarkGroupDone(groupKey: string, scope: NotificationScope = 'all') {
  const now = new Date().toISOString();
  rows = all().map((row) => (groupKeyOf(row) === groupKey && !row.done_at && !isReceiptCategory(row.category) && inNotificationScope(row.category, scope) ? { ...row, done_at: now, is_read: true } : row));
}

// ── Settings > Notifications in the demo ───────────────────────────────

let demoPrefs: NotificationPreferencesView | null = null;

/** The demo person's choices: email set up, a linked Telegram account, chat on for what needs them. */
export function demoNotificationPreferences(): NotificationPreferencesView {
  demoPrefs ??= {
    in_app: Object.fromEntries(NOTIFICATION_CATEGORY_KEYS.map((key) => [key, key !== 'time_entries'])) as NotificationPreferencesView['in_app'],
    email_enabled: true,
    email: Object.fromEntries(DELIVERY_KEYS.map((key) => [key, EMAIL_ON_BY_DEFAULT.has(key) || key === 'task_assignments'])) as NotificationPreferencesView['email'],
    email_available: true,
    chat_enabled: true,
    chat: Object.fromEntries(DELIVERY_KEYS.map((key) => [key, CHAT_ON_BY_DEFAULT.has(key)])) as NotificationPreferencesView['chat'],
    chat_available: true,
  };
  return { ...demoPrefs, in_app: { ...demoPrefs.in_app }, email: { ...demoPrefs.email }, chat: { ...demoPrefs.chat } };
}

/** Changes the demo's choices for the visit; nothing is saved. */
export function demoUpdateNotificationPreferences(patch: NotificationPreferencesPatch): NotificationPreferencesView {
  const now = demoNotificationPreferences();
  demoPrefs = {
    ...now,
    work_queue: patch.work_queue ?? now.work_queue,
    in_app: { ...now.in_app, ...(patch.in_app ?? {}) },
    email: { ...now.email, ...(patch.email ?? {}) },
    chat: { ...now.chat, ...(patch.chat ?? {}) },
    email_enabled: patch.email_enabled ?? now.email_enabled,
    chat_enabled: patch.chat_enabled ?? now.chat_enabled,
  };
  return demoNotificationPreferences();
}
