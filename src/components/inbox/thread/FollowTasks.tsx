'use client';

import { MoveTaskDialog, type LostAccessChoice, type MovableTask, type MovePlan, type MoveRunner } from '@/components/tasks/MoveTaskDialog';

/** The conversation's tasks follow it to a project: a dry run lists them, then they move. */
async function postThreadMove<T>(threadId: string, body: { project_id: string; dry_run?: boolean; lost_access?: LostAccessChoice; task_ids?: string[] }): Promise<T> {
  const response = await fetch(`/api/workspace/inbox/threads/${encodeURIComponent(threadId)}/move-tasks`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || 'That did not work');
  return payload.data as T;
}

/** The tasks the agent made from it that are on another project. */
export async function tasksToFollow(threadId: string, projectId: string): Promise<MovableTask[]> {
  const plan = await postThreadMove<{ tasks: { task_id: string; title: string; project_id: string }[] }>(threadId, { project_id: projectId, dry_run: true });
  return plan.tasks.map((task) => ({ id: task.task_id, title: task.title, project_id: task.project_id }));
}

function threadMoveRunner(threadId: string, taskIds: string[], onMoved: () => void): MoveRunner {
  return {
    async plan(projectId) {
      const plan = await postThreadMove<Omit<MovePlan, 'refused'> & { tasks: { title: string; refused: string | null }[] }>(threadId, { project_id: projectId, task_ids: taskIds, dry_run: true });
      return {
        losing: plan.losing,
        can_unassign: plan.can_unassign,
        can_add_members: plan.can_add_members,
        refused: plan.tasks.filter((task) => task.refused).map((task) => ({ title: task.title, reason: task.refused! })),
      };
    },
    async move(projectId, lostAccess) {
      const result = await postThreadMove<{ moved: { task_id: string }[]; failed: { title: string; reason: string }[] }>(threadId, { project_id: projectId, task_ids: taskIds, lost_access: lostAccess });
      onMoved();
      return { moved: result.moved.length, failed: result.failed };
    },
  };
}

/** Moves the tasks the agent already made from a conversation to the project it is on now. */
export function FollowTasksDialog({ threadId, project, tasks, agentName, onMoved, onClose }: {
  threadId: string;
  project: { id: string; name: string };
  tasks: MovableTask[];
  agentName: string;
  onMoved: () => void;
  onClose: () => void;
}) {
  const one = tasks.length === 1;
  return (
    <MoveTaskDialog
      isOpen
      tasks={tasks}
      targetProjectId={project.id}
      title={one ? 'Move the task' : `Move ${tasks.length} tasks`}
      intro={(
        <p className="text-sm text-zinc-300">
          {agentName} made {one ? 'this task' : 'these tasks'} from this email. {one ? 'It moves' : 'They move'} to {project.name} with subtasks, comments, files and reminders.
        </p>
      )}
      runner={threadMoveRunner(threadId, tasks.map((task) => task.id), onMoved)}
      onClose={onClose}
    />
  );
}
