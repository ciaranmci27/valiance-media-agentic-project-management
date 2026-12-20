import type { InboxThreadList } from '@/lib/communications/inbox-types';

export interface InboxPage {
  key: string;
  data: InboxThreadList;
  seq?: number;
}

export function currentInboxPage(page: InboxPage | null, key: string) {
  return page?.key === key ? page : null;
}

/** Pagination keeps the first page's pinned code and the oldest optimistic snapshot. */
export function appendInboxPage(previous: InboxPage | null, next: InboxPage): InboxPage {
  const current = currentInboxPage(previous, next.key);
  if (!current) return next;
  const ids = new Set(current.data.threads.map((thread) => thread.id));
  return {
    key: next.key,
    seq: current.seq === undefined || next.seq === undefined ? current.seq ?? next.seq : Math.min(current.seq, next.seq),
    data: {
      ...next.data,
      latest_code: current.data.latest_code,
      threads: [...current.data.threads, ...next.data.threads.filter((thread) => !ids.has(thread.id))],
    },
  };
}
