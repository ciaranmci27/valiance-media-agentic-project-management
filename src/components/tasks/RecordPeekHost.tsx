'use client';

import { Suspense, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { SearchX } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { createClient } from '@/lib/supabase/client';
import { invalidateTables } from '@/lib/query-cache';
import { closeTask, openTask, taskIdFromHref, useOpenRecord } from '@/lib/panels';
import { useTaskUrlSync } from '@/lib/use-task-url';
import type { Task } from '@/lib/types';
import { useDockSlot } from '@/components/ui/panel-stack';
import { EmptyState } from '@/components/ui/EmptyState';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { TaskPanelShell } from './TaskPanelShell';
import { TaskDetailPanel } from './TaskDetailPanel';
import { useTrashTask } from './useTrashTask';

/**
 * The one task peek in the app, mounted once by the shell: whatever page you
 * are on, a task opens over it (or, on AI > Chats from 1280px, docked beside
 * the conversation in `PanelDock`) without leaving the page.
 *
 * - Opened by `openTask(id)` / `openLink(href)` (`src/lib/panels.ts`), by a
 *   plain click on any same-origin task link (`/tasks/<id>`,
 *   `/projects/<pid>/tasks/<id>`, `/projects/<pid>?task=<id>`; Cmd-click and
 *   middle-click still open a new tab), or by `?task=<id>` in the URL.
 * - The URL carries the open task as `?task=<id>` (`useTaskUrlSync`): the
 *   first open pushes a history entry, a task replacing a task replaces it,
 *   closing steps back only off an entry this session pushed.
 * - A task not in the store is checked by id through the signed-in client,
 *   under RLS: readable means the store is behind (it refreshes); trashed or
 *   unreadable shows "not available", the same for both, with no title.
 */
export function RecordPeekHost() {
  // useSearchParams needs a Suspense boundary of its own in the shell.
  return (
    <Suspense fallback={null}>
      <Host />
    </Suspense>
  );
}

function Host() {
  const record = useOpenRecord();
  const searchParams = useSearchParams();
  useTaskUrlSync(record, searchParams.get('task'));
  useTaskLinkClicks();
  const dock = useDockSlot();
  const taskId = record?.kind === 'task' ? record.id : null;
  if (!taskId) return null;
  return <TaskPeek key={dock ? 'docked' : 'overlay'} taskId={taskId} dock={dock} />;
}

/** A plain left click on a same-origin task link opens the peek instead of navigating. */
function useTaskLinkClicks() {
  useEffect(() => {
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!anchor || (anchor.target && anchor.target !== '_self') || anchor.hasAttribute('download')) return;
      const id = taskIdFromHref(anchor.href);
      if (!id) return;
      // Before the link's own handler (capture): Next's Link sees defaultPrevented and stays put.
      event.preventDefault();
      openTask(id);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, []);
}

function TaskPeek({ taskId, dock }: { taskId: string; dock: HTMLElement | null }) {
  const { task, missing } = useTaskById(taskId);
  const trashTask = useTrashTask();
  const mode = dock ? 'docked' : 'overlay';
  const onDelete = (id: string) => { closeTask(); void trashTask(id); };

  const body = task
    ? <TaskDetailPanel task={task} mode={mode} onClose={closeTask} onDelete={onDelete} />
    : (
      <TaskPanelShell
        labelledBy="task-peek-placeholder"
        mode={mode}
        onClose={closeTask}
        header={<PanelHeader id="task-peek-placeholder" title={missing ? 'Task not available' : 'Opening task'} onClose={closeTask} closeLabel="Close task" />}
      >
        <div className="px-5 pb-5">
          {missing ? <TaskUnavailable /> : (
            <Skeleton label="Loading the task" className="space-y-3 pt-1">
              <Bone className="h-5 w-3/4" />
              <Bone className="h-4 w-1/2" />
              <Bone className="h-24 w-full" />
            </Skeleton>
          )}
        </div>
      </TaskPanelShell>
    );
  return dock ? createPortal(body, dock) : body;
}

/** What shows for a task in Trash or one you cannot open: the same words for both, nothing of the task itself. */
export function TaskUnavailable({ action, framed = false }: { action?: React.ReactNode; framed?: boolean }) {
  return (
    <EmptyState
      framed={framed}
      icon={<SearchX />}
      title="This task is not available"
      description="It may have moved to Trash, or you cannot open it."
      action={action}
    />
  );
}

/**
 * A task by id: from the store when it is there; otherwise, once the store
 * has loaded, one check through the signed-in client (RLS decides). Found
 * means the store is behind, so it refreshes and the task appears; not found
 * (Trash, no access, no such task) is `missing`.
 */
export function useTaskById(id: string | null): { task: Task | null; missing: boolean } {
  const { allTasks, loading } = useApp();
  const { isDemoMode } = useDemo();
  const task = id ? allTasks.find((t) => t.id === id) ?? null : null;
  const [checked, setChecked] = useState<{ id: string; found: boolean } | null>(null);

  useEffect(() => {
    if (!id || task || loading || isDemoMode || checked?.id === id) return;
    let live = true;
    void createClient().from('tasks').select('id').eq('id', id).is('deleted_at', null).maybeSingle()
      .then(({ data }) => {
        if (!live) return;
        setChecked({ id, found: !!data });
        if (data) invalidateTables(['tasks']);
      });
    return () => { live = false; };
  }, [id, task, loading, isDemoMode, checked]);

  // The demo has no database: what is not in its store is not there.
  const notFound = isDemoMode || (checked?.id === id && !checked.found);
  return { task, missing: !!id && !task && !loading && notFound };
}
