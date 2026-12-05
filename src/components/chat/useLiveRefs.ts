'use client';

import { useMemo } from 'react';
import { useApp } from '@/lib/store';
import type { AppChatRefItem } from '@/lib/chat/app-chat';

/** The records with a task's status as the app has it now (a task marked done reads done here at once). */
export function useLiveRefs(items: Record<string, AppChatRefItem>): Record<string, AppChatRefItem> {
  const { allTasks } = useApp();
  const statusKey = useMemo(() => {
    const ids = new Set(Object.values(items).filter((item) => item.kind === 'task').map((item) => item.id));
    if (!ids.size) return '';
    return allTasks.filter((task) => ids.has(task.id.toLowerCase())).map((task) => `${task.id.toLowerCase()}=${task.status}`).sort().join('|');
  }, [items, allTasks]);
  return useMemo(() => {
    if (!statusKey) return items;
    const live = new Map(statusKey.split('|').map((pair) => pair.split('=') as [string, string]));
    let out: Record<string, AppChatRefItem> | null = null;
    for (const [id, status] of live) {
      const item = items[id];
      if (item && item.status !== status) (out ??= { ...items })[id] = { ...item, status };
    }
    return out ?? items;
  }, [items, statusKey]);
}
