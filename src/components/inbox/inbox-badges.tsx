import { appLocale } from '@/lib/region';
import type { InboxMessage, SenderStanding } from '@/lib/communications/inbox-types';

/** A project the member cannot open: the server sends no name for it. */
export const OTHER_PROJECT = 'Another project';

/** An email's standing, or for one from an older server or the demo, its check read as one. */
export function messageStanding(trust: InboxMessage['trust']): SenderStanding {
  return trust.standing ?? (trust.level === 'trusted' ? 'verified' : 'unverified');
}

export function formatListTime(value: string): string {
  const date = new Date(value);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return new Intl.DateTimeFormat(appLocale(), { hour: 'numeric', minute: '2-digit' }).format(date);
  }
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) }).format(date);
}

export function formatFullTime(value: string): string {
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(value));
}

/** A day in a sentence: "Nov 17", with the year when it is not this one. */
export function formatDay(value: string): string {
  const date = new Date(value);
  return new Intl.DateTimeFormat(appLocale(), { month: 'short', day: 'numeric', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) }).format(date);
}

export function formatBytes(bytes: number | null): string {
  if (bytes == null) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
