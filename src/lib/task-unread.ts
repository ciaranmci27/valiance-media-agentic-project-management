import type { Task, TaskUpdate, TeamMember } from '@/lib/types';

/**
 * Who unread is for. A task reads as new or changed only to the people it is
 * about: those it is assigned to, the one who made it, and anyone who
 * commented on it. Everyone else sees it on the board without a dot, so the
 * count means "news about my work", never "tasks I have not opened".
 *
 * `joinedAt` is when the person joined: what happened before they were here
 * is history, not news. The workspace join date stands in for a project's,
 * which is not recorded.
 */
export interface UnreadViewer {
  memberId: string | null;
  joinedAt: string | null;
}

/** Assigned to me, made by me, or I commented on it. */
export function isMyTask(task: Pick<Task, 'assignee_ids' | 'created_by' | 'comments'>, memberId: string | null): boolean {
  if (!memberId) return false;
  return task.assignee_ids.includes(memberId)
    || task.created_by === memberId
    || (task.comments ?? []).some((comment) => comment.user_id === memberId);
}

function afterJoining(at: string | null | undefined, joinedAt: string | null): boolean {
  if (!joinedAt) return true;
  if (!at) return false;
  return Date.parse(at) > Date.parse(joinedAt);
}

/**
 * New (never opened, made by someone else since I joined), updated (changed
 * by someone else since I looked, after I joined), or nothing. A subtask
 * counts when it or its parent is mine. `seen` is whether I ever opened it.
 */
export function taskUnreadFor(
  task: Task,
  viewer: UnreadViewer,
  info: { seen: boolean; update?: Pick<TaskUpdate, 'last_at'>; parent?: Task },
): 'new' | 'updated' | null {
  const mine = isMyTask(task, viewer.memberId) || (!!info.parent && isMyTask(info.parent, viewer.memberId));
  if (!mine) return null;
  const madeHereByMe = task.created_via === 'app' && task.created_by === viewer.memberId;
  if (!info.seen && task.created_via && task.created_via !== 'unknown' && !madeHereByMe
    && afterJoining(task.created_at, viewer.joinedAt)) return 'new';
  return info.update && afterJoining(info.update.last_at, viewer.joinedAt) ? 'updated' : null;
}

/**
 * Who a new task is from, as its card says it: the person or agent who made
 * it, or "Imported" when no one else is behind it (the server, an import, or
 * my own key). Never a key or the system by name.
 */
export function newTaskSender(task: Pick<Task, 'created_by'>, team: Pick<TeamMember, 'id' | 'name'>[], memberId: string | null): string {
  const maker = task.created_by && task.created_by !== memberId ? team.find((m) => m.id === task.created_by) : undefined;
  return maker?.name ?? 'Imported';
}

/**
 * Who made the latest change, by name: "You" when it was one of my own keys,
 * null when no person or agent is known (the line then names only what
 * happened).
 */
export function updateSender(update: Pick<TaskUpdate, 'last_member_id'>, team: Pick<TeamMember, 'id' | 'name'>[], memberId: string | null): string | null {
  if (!update.last_member_id) return null;
  if (update.last_member_id === memberId) return 'You';
  return team.find((m) => m.id === update.last_member_id)?.name ?? null;
}
