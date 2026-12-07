'use client';

import { addOptimistic, optimistic, withOptimistic, type OptimisticChange, type OptimisticHandle } from '@/lib/query-cache';
import { inboxAttentionRead, inboxThreadRead, inboxThreadsKeyPrefix, inboxThreadsTabOf } from '@/lib/reads';
import { announceInboxChange } from './inbox-client';
import { changeThreadDetail, moveThreadInAttention, moveThreadInList, patchThreadRow, threadMove, type ThreadChange, type ThreadMove } from './inbox-optimistic';
import { type InboxThreadDetail, type InboxThreadList } from './inbox-types';
import type { InboxAttention } from './inbox-view';

/**
 * Acting on a thread, instantly: the change shows on every read it touches
 * in the same frame (the open thread, each inbox list and its view counts,
 * the sidebar badge), the write runs behind it, and a failure takes it off
 * again everywhere (the caller's toast says what failed). Built on the read
 * cache's optimistic changes (query-cache.ts), so a realtime refresh that
 * lands meanwhile never brings the old state back, and the server's answer
 * is never counted twice.
 */
export function threadChanges(isDemo: boolean, detail: InboxThreadDetail, change: ThreadChange): OptimisticChange[] {
  const threadKey = inboxThreadRead(detail.id, isDemo).key;
  // From the thread as it shows, with changes still on their way: a second action before the first returns
  // starts where the first left it, so nothing moves (or counts) twice.
  const move: ThreadMove = threadMove(withOptimistic(threadKey, detail), change);
  const attentionKey = inboxAttentionRead(isDemo).key;
  const listPrefix = inboxThreadsKeyPrefix(isDemo);
  return [
    {
      applies: (key) => key === threadKey,
      apply: (data) => changeThreadDetail(data as InboxThreadDetail, change),
    },
    {
      applies: (key) => key.startsWith(listPrefix),
      apply: (data, key) => patchThreadRow(moveThreadInList(data as InboxThreadList, move, inboxThreadsTabOf(key, isDemo)), move),
    },
    {
      applies: (key) => key === attentionKey,
      // A bare count holds no rows to check: only one loaded before the change is moved.
      apply: (data, _key, loadedBefore) => (loadedBefore ? moveThreadInAttention(data as InboxAttention, move) : data),
    },
  ];
}

/**
 * Shows the change, runs the write, and once it is in tells every inbox
 * screen to read the truth behind it. Rejects with the write's error after
 * the change is taken off.
 */
export async function changeThread<T>(isDemo: boolean, detail: InboxThreadDetail, change: ThreadChange, write: () => Promise<T>): Promise<T> {
  const result = await optimistic(threadChanges(isDemo, detail, change), write);
  announceInboxChange();
  return result;
}

/**
 * Shows the change now and answers how to end it, for a write that runs
 * elsewhere (the action outbox): commit once it is sent, roll back if it is
 * refused or taken back.
 */
export function startThreadChange(isDemo: boolean, detail: InboxThreadDetail, change: ThreadChange): OptimisticHandle {
  const handles = threadChanges(isDemo, detail, change).map(addOptimistic);
  return {
    commit: () => handles.forEach((handle) => handle.commit()),
    rollback: () => handles.forEach((handle) => handle.rollback()),
  };
}
