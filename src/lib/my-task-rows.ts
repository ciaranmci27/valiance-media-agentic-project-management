import { canEditTask, canManageAllTasks, type AccessContext } from '@/lib/access-control';
import type { Task } from '@/lib/types';

/** Keep each match in the first band where it belongs, in the band's order.
 * A parent is context only and cannot take a child's place or claim its ID. */
export function myTaskRows<T extends { task: { id: string } }>(
  hub: Iterable<string | null | undefined>, needs: T[], inProgress: T[], assigned: T[],
) {
  const visibleIds = new Set<string>();
  for (const id of hub) if (id) visibleIds.add(id);
  const first = ({ task }: T) => {
    if (visibleIds.has(task.id)) return false;
    visibleIds.add(task.id);
    return true;
  };
  return {
    needs: needs.filter(first),
    inProgress: inProgress.filter(first),
    assigned: assigned.filter(first),
    visibleIds,
  };
}

type Assignments = Pick<Task, 'assignee_ids'>;

export function subtaskRights(
  access: AccessContext | null | undefined, memberId: string | null | undefined,
  child: Assignments, parent: Assignments,
) {
  return {
    edit: canEditTask(access, child, memberId, parent),
    assign: canManageAllTasks(access),
    trash: canEditTask(access, parent, memberId),
  };
}
