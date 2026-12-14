import type { Task } from '@/lib/types';

/**
 * Subtasks are tasks with parent_task_id set, one level deep. Every screen
 * that lists tasks decides here which ones it shows, so they cannot drift:
 * project lists, the board and progress show top-level tasks. Calendar uses each actual deadline, including subtasks.
 * needs-you and workload counts include subtasks (they are someone's work),
 * except a subtask in review, which you only wait on. My Tasks shows each
 * parent once, with its subtasks grouped inside it.
 *
 * A project's Board and List never show a subtask as its own card, filtered
 * or not: filters find a subtask through its parent (parentsMatching), and
 * the parent's card says which of its subtasks matched.
 */

export function isSubtask(task: Pick<Task, 'parent_task_id'>): boolean {
  return !!task.parent_task_id;
}

export function topLevelTasks<T extends Pick<Task, 'parent_task_id'>>(tasks: T[]): T[] {
  return tasks.filter((task) => !task.parent_task_id);
}

/** Siblings in their order: sort_order, then the oldest first. */
export function bySubtaskOrder(a: Pick<Task, 'sort_order' | 'created_at'>, b: Pick<Task, 'sort_order' | 'created_at'>): number {
  return (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.created_at.localeCompare(b.created_at);
}

/** Each parent's subtasks, in order. */
export function subtasksByParent(tasks: Task[]): Map<string, Task[]> {
  const byParent = new Map<string, Task[]>();
  for (const task of tasks) {
    if (!task.parent_task_id) continue;
    const list = byParent.get(task.parent_task_id) ?? [];
    list.push(task);
    byParent.set(task.parent_task_id, list);
  }
  for (const list of byParent.values()) list.sort(bySubtaskOrder);
  return byParent;
}

export interface SubtaskProgress {
  done: number;
  total: number;
}

export function subtaskProgress(subtasks: Task[]): SubtaskProgress {
  return { done: subtasks.filter((task) => task.status === 'done').length, total: subtasks.length };
}

export interface ParentMatches<T> {
  /** The top-level tasks to show, in the order given. */
  parents: T[];
  /**
   * Parents that show only because some of their subtasks pass, each with
   * those subtasks' ids in list order. A parent that passes on its own is
   * not in here.
   */
  throughSubtasks: Map<string, string[]>;
}

/**
 * Which top-level tasks a filtered Board or List shows: a parent shows when
 * it, or any one of its subtasks, passes `passes`, which holds every active
 * filter at once (so one task must pass them all, never one filter on the
 * parent and another on a subtask). `passes` gets the task and its parent
 * (the task itself for a parent), so a filter a subtask follows its parent
 * on, like the section, tests the parent. A subtask whose parent is not
 * in `tasks` never shows. No filter (null) shows every top-level task.
 */
export function parentsMatching<T extends Pick<Task, 'id' | 'parent_task_id'>>(
  tasks: T[],
  passes: ((task: T, parent: T) => boolean) | null,
): ParentMatches<T> {
  const parents = tasks.filter((task) => !task.parent_task_id);
  const throughSubtasks = new Map<string, string[]>();
  if (!passes) return { parents, throughSubtasks };

  const byId = new Map(parents.map((parent) => [parent.id, parent]));
  const matched = new Map<string, string[]>();
  for (const task of tasks) {
    const parent = task.parent_task_id ? byId.get(task.parent_task_id) : undefined;
    if (!parent || !passes(task, parent)) continue;
    const list = matched.get(parent.id) ?? [];
    list.push(task.id);
    matched.set(parent.id, list);
  }

  const shown = parents.filter((parent) => {
    if (passes(parent, parent)) return true;
    const subtaskIds = matched.get(parent.id);
    if (!subtaskIds) return false;
    throughSubtasks.set(parent.id, subtaskIds);
    return true;
  });
  return { parents: shown, throughSubtasks };
}

/**
 * Why a parent shows when only its subtasks matched, on its card: "2 yours"
 * while the board shows just the viewer's work, else "2 subtasks match".
 */
export function subtaskMatchLabel(count: number, mine: boolean): string {
  if (mine) return `${count} yours`;
  return count === 1 ? '1 subtask matches' : `${count} subtasks match`;
}
