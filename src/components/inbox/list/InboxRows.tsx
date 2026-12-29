'use client';

import { memo, type RefObject } from 'react';
import { GroupLabel } from '@/components/ui/GroupLabel';
import type { InboxThreadSummary } from '@/lib/communications/inbox-types';
import { InboxRow, type RowHandlers } from './InboxRow';
import type { SortIssue } from './row-words';

/** The rows, in the order placement.ts gives them. Memoised with its rows: typing in search never walks the list. */
export const InboxRows = memo(function InboxRows({ listRef, rows, needs, grouped, activeId, picked, selecting, searching, issueOf, colorOf, isDemo, on }: {
  listRef: RefObject<HTMLUListElement | null>;
  rows: readonly InboxThreadSummary[];
  /** The ids in the first group. */
  needs: ReadonlySet<string>;
  /** Names the two groups ("Needs you", "Everything else"): the Inbox tab only. */
  grouped: boolean;
  activeId: string | null;
  picked: ReadonlySet<string>;
  selecting: boolean;
  searching: boolean;
  issueOf: (row: InboxThreadSummary) => SortIssue;
  /** Null inside a project: its rows do not name it. */
  colorOf: ((projectId: string) => string | undefined) | null;
  isDemo: boolean;
  on: RowHandlers;
}) {
  const row = (thread: InboxThreadSummary) => {
    const project = colorOf ? thread.projects[0] : undefined;
    return (
      <InboxRow
        key={thread.id}
        thread={thread}
        active={thread.id === activeId}
        checked={picked.has(thread.id)}
        selecting={selecting}
        searching={searching}
        issue={issueOf(thread)}
        projectName={project ? `${project.name}${thread.projects.length > 1 ? ` +${thread.projects.length - 1}` : ''}` : null}
        projectColor={project && colorOf?.(project.id)}
        isDemo={isDemo}
        on={on}
      />
    );
  };
  const first = rows.filter((thread) => needs.has(thread.id));
  const labelled = grouped && first.length > 0;
  return (
    <ul ref={listRef} className="p-1.5" aria-label="Email threads">
      {labelled && <li><GroupLabel as="h3" className="px-3 pb-1 pt-2">Needs you</GroupLabel></li>}
      {labelled ? first.map(row) : rows.map(row)}
      {labelled && first.length < rows.length && <li><GroupLabel as="h3" className="mt-2 px-3 pb-1 pt-2">Everything else</GroupLabel></li>}
      {labelled && rows.filter((thread) => !needs.has(thread.id)).map(row)}
    </ul>
  );
});

/** The list's shape while its first rows load. */
export function InboxRowsLoading() {
  return (
    <ul className="p-1.5" aria-label="Loading email">
      {Array.from({ length: 7 }).map((_, i) => (
        <li key={i} className="flex gap-1 rounded-xl">
          <div className="flex h-11 w-10 flex-shrink-0 items-center justify-center pl-2 pt-1">
            <div className="h-6 w-6 animate-pulse rounded-full bg-white/[0.06] motion-reduce:animate-none" />
          </div>
          <div className="min-w-0 flex-1 space-y-2 py-3 pl-1 pr-3">
            <div className="flex justify-between gap-3">
              <div className="h-3.5 w-32 animate-pulse rounded bg-white/[0.08] motion-reduce:animate-none" />
              <div className="h-3 w-10 animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
            </div>
            <div className="h-3 w-48 max-w-full animate-pulse rounded bg-white/[0.06] motion-reduce:animate-none" />
            <div className="h-3 w-24 animate-pulse rounded-full bg-white/[0.04] motion-reduce:animate-none" />
          </div>
        </li>
      ))}
    </ul>
  );
}
