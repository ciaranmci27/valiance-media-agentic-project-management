'use client';

import { Suspense, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'next/navigation';
import { SearchX } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useDemo } from '@/lib/demo-context';
import { createClient } from '@/lib/supabase/client';
import { checkTaskLink } from './task-link';
import { closeTask, openTask, taskIdFromHref, useOpenRecord } from '@/lib/panels';
import { useTaskUrlSync } from '@/lib/use-task-url';
import { useDockSlot } from '@/components/ui/panel-stack';
import { EmptyState } from '@/components/ui/EmptyState';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { TaskPanelShell } from './TaskPanelShell';
import { TaskDetailContent } from './TaskDetailPanel';
import { useTaskDrafts } from './useCommentDraft';
import { useAuth } from '@/lib/auth-context';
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
  const { user, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  // useSearchParams needs a Suspense boundary of its own in the shell.
  return (
    <Suspense fallback={null}>
      <Host key={JSON.stringify([user?.id, teamMemberId, isDemoMode])} memberId={teamMemberId} />
    </Suspense>
  );
}

function Host({ memberId }: { memberId: string | null }) {
  const record = useOpenRecord();
  const searchParams = useSearchParams();
  useTaskUrlSync(record, searchParams.get('task'));
  useTaskLinkClicks();
  const dock = useDockSlot();
  const taskId = record?.kind === 'task' ? record.id : null;
  const drafts = useTaskDrafts(taskId ?? undefined, memberId);
  if (!taskId) return null;
  return <TaskPeek key={dock ? 'docked' : 'overlay'} taskId={taskId} dock={dock} drafts={drafts} />;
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

function TaskPeek({ taskId, dock, drafts }: {
  taskId: string;
  dock: HTMLElement | null;
  drafts: ReturnType<typeof useTaskDrafts>;
}) {
  const { task, missing, failed, retry } = useTaskById(taskId);
  const trashTask = useTrashTask();
  const mode = dock ? 'docked' : 'overlay';
  const onDelete = (id: string) => { closeTask(); void trashTask(id); };

  const body = task
    ? <TaskDetailContent drafts={drafts} task={task} mode={mode} onClose={closeTask} onDelete={onDelete} />
    : (
      <TaskPanelShell
        labelledBy="task-peek-placeholder"
        mode={mode}
        onClose={closeTask}
        header={<PanelHeader id="task-peek-placeholder" title={missing ? 'Task not available' : failed ? 'Task' : 'Opening task'} onClose={closeTask} closeLabel="Close task" />}
      >
        <div className="px-5 pb-5">
          {failed ? <EmptyState compact variant="error" title="Could not load the task" onRetry={retry} /> : missing ? <TaskUnavailable /> : (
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
export function useTaskById(id: string | null) {
  const { allTasks, loading, refreshData } = useApp();
  const { isDemoMode } = useDemo();
  const task = id ? allTasks.find((t) => t.id === id) ?? null : null;
  const [checked, setChecked] = useState<{ id: string; missing: boolean } | null>(null);
  if (checked && (id !== checked.id || task || loading || isDemoMode)) setChecked(null);
  const refresh = useRef(refreshData);
  useEffect(() => { refresh.current = refreshData; }, [refreshData]);

  useEffect(() => {
    if (!id || task || loading || isDemoMode || checked) return;
    let live = true;
    void checkTaskLink(
      () => createClient().from('tasks').select('id').eq('id', id).is('deleted_at', null).maybeSingle(),
      async () => { if (live) await refresh.current(['tasks']); },
    ).then((result) => {
      if (live) setChecked({ id, missing: result === 'missing' });
    });
    return () => { live = false; };
  }, [id, task, loading, isDemoMode, checked]);

  // refreshData resolves even if its underlying read failed. A readable
  // task still absent after that refresh gets a retry, never an access hint.
  const absent = !!id && !task && !loading;
  const missing = absent && (isDemoMode || (checked?.id === id && checked.missing));
  const failed = absent && !missing && checked?.id === id;
  return { task, missing, failed, retry: () => setChecked(null) };
}
