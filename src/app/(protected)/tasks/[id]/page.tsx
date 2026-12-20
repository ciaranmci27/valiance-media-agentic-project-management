'use client';

import { useRef } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { canEditTask } from '@/lib/access-control';
import { Header } from '@/components/layout/Header';
import { EmptyState } from '@/components/ui/EmptyState';
import { Button } from '@/components/ui/Button';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { useTrashTask } from '@/components/tasks/useTrashTask';
import { TaskActionsMenu, TaskDetailPanel } from '@/components/tasks/TaskDetailPanel';
import { TitleField } from '@/components/tasks/TaskFields';
import { TaskUnavailable, useTaskById } from '@/components/tasks/RecordPeekHost';
import { canGoBackInApp } from '@/lib/tab-history';

/**
 * A task on its own page, at its canonical address /tasks/<id> (emails,
 * chat apps, API and MCP links, copied links): everything the side panel
 * shows, with room for it. The title is the page heading (click it to
 * rename), with "Back to <project>" and the menu beside it; the work
 * (description, reminders, criteria, subtasks, comments) runs down the main
 * column and the details sit beside it. Inside the app a task link opens the
 * task over the page instead (RecordPeekHost); this page is where a link
 * opened cold lands, and "Open as a page" from the panel's menu.
 * Back returns to wherever the task was opened from; opened straight from a
 * link, it goes to the task's project.
 */
export default function TaskPage() {
  const subtitle = 'Review the task details, subtasks and latest comments.';
  const closeRef = useRef<((action?: () => void) => void) | null>(null);
  const params = useParams();
  const router = useRouter();
  const taskId = params.id as string;
  const { getProject, updateTask } = useApp();
  const { teamMemberId, access } = useAuth();
  const trashTask = useTrashTask();
  const { task, missing, failed, retry } = useTaskById(taskId);

  const project = task ? getProject(task.project_id) : undefined;
  const boardHref = task ? `/projects/${task.project_id}` : '/my-tasks';
  // To Trash at once, back on the board, with Undo (Rule 6).
  const trash = () => {
    router.replace(boardHref);
    void trashTask(taskId);
  };
  const goBack = () => {
    if (canGoBackInApp()) router.back();
    else router.push(boardHref);
  };

  if (!task) {
    return (
      <div className="animate-fadeIn min-h-screen">
        <Header title={missing ? 'Task not available' : 'Task'}
          subtitle={missing ? 'Check the task link or ask a teammate for access.' : subtitle} />
        <div className="p-4 lg:p-6">
          {failed ? <EmptyState framed variant="error" title="Could not load the task" onRetry={retry} /> : missing ? (
            <TaskUnavailable framed action={<Button variant="secondary" href="/my-tasks">Go to My Tasks</Button>} />
          ) : (
            <Skeleton label="Loading the task" className="space-y-3">
              <Bone className="h-6 w-1/2" />
              <Bone className="h-4 w-1/3" />
              <Bone className="h-40 w-full" />
            </Skeleton>
          )}
        </div>
      </div>
    );
  }

  const backLabel = project ? `Back to ${project.name}` : 'Back';
  return (
    <div className="animate-fadeIn min-h-screen">
      {/* Full width like every app page (DESIGN.md Rule 9): the header and the task share one width. */}
      <div>
        <Header
          wrapTitle
          subtitle={subtitle}
          title={
            <TitleField
              key={task.id}
              as="span"
              value={task.title}
              onChange={(title) => updateTask(task.id, { title })}
              canEdit={canEditTask(access, task, teamMemberId)}
              className="block text-2xl lg:text-title font-bold text-white tracking-tight leading-tight"
            />
          }
          back={(
            <Button variant="ghost" size="sm" onClick={() => (closeRef.current ?? goBack)()} icon={<ArrowLeft size={14} aria-hidden="true" />}
              className="max-w-full">
              <span className="truncate">{backLabel}</span>
            </Button>
          )}
          titleAction={<TaskActionsMenu task={task} onDelete={() => closeRef.current ? closeRef.current(trash) : trash()} />}
        />
      </div>

      <div className="p-4 lg:p-6">
        <TaskDetailPanel
          variant="page"
          task={task}
          closeRef={closeRef}
          onClose={goBack}
          onDelete={trash}
        />
      </div>
    </div>
  );
}
