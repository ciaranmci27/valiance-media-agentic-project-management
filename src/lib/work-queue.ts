import { canAccessProject, hasPermission, type AccessContext } from '@/lib/access-control';
import { taskIsOverdue } from '@/lib/project-metrics';
import { addDays } from '@/lib/schedules';
import type { Project, Task } from '@/lib/types';

export const WORK_FILTERS = ['overdue', 'blocked', 'delayed', 'unassigned', 'starting', 'due', 'milestone'] as const;
export type WorkFilter = typeof WORK_FILTERS[number];
export const WORK_LABELS: Record<WorkFilter, string> = {
  overdue: 'Overdue', blocked: 'Blocked', delayed: 'Delayed', unassigned: 'Unassigned',
  starting: 'Starting soon', due: 'Due soon', milestone: 'Milestone',
};

export function canSeeTeamWork(access: AccessContext | null) {
  return !!access && access.status === 'active' && access.role !== 'guest'
    && hasPermission(access, 'tasks.read') && hasPermission(access, 'projects.read');
}

export type WorkTask = Pick<Task, 'id' | 'title' | 'project_id' | 'initiative_id' | 'parent_task_id' | 'due_date' | 'start_date'
  | 'assignee_ids' | 'status' | 'priority' | 'milestone' | 'blocked_by_ids' | 'delayed_since'>;
type WorkProject = Pick<Project, 'id' | 'name' | 'status'>;

interface WorkRow {
  task: WorkTask;
  parent?: string;
  /** The section it is in, by name. */
  section?: string;
  project: WorkProject;
  flags: WorkFilter[];
}

const rank = { urgent: 0, high: 1, medium: 2, low: 3 };

/** Each open task has its own dates. Parent context and blockers must be in reach too. */
export function workRows(access: AccessContext | null, projects: WorkProject[], tasks: WorkTask[], today: string, sections: ReadonlyMap<string, string> = new Map()): WorkRow[] {
  if (!canSeeTeamWork(access)) return [];
  const active = new Map(projects.filter(project => project.status === 'active' && canAccessProject(access, project.id))
    .map(project => [project.id, project]));
  const visible = new Map(tasks.filter(task => active.has(task.project_id)).map(task => [task.id, task]));
  const end = addDays(today, 7);
  const soon = (date?: string | null) => !!date && date >= today && date < end;
  const rows: WorkRow[] = [];
  for (const task of visible.values()) {
    if (task.status === 'done') continue;
    const flags: WorkFilter[] = [];
    if (taskIsOverdue(task, today)) flags.push('overdue');
    if (task.blocked_by_ids.some(id => visible.has(id) && visible.get(id)?.status !== 'done')) flags.push('blocked');
    if (task.delayed_since) flags.push('delayed');
    if (!task.assignee_ids.length) flags.push('unassigned');
    if (soon(task.start_date) && (task.status === 'backlog' || task.status === 'todo')) flags.push('starting');
    if (soon(task.due_date)) flags.push('due');
    if (task.milestone) flags.push('milestone');
    const parent = task.parent_task_id ? visible.get(task.parent_task_id) : undefined;
    rows.push({ task, flags, section: task.initiative_id ? sections.get(task.initiative_id) : undefined, project: active.get(task.project_id)!, parent: parent?.project_id === task.project_id ? parent.title : undefined });
  }
  return rows.sort(({ task: a }, { task: b }) => (a.due_date || a.start_date || 'z').localeCompare(b.due_date || b.start_date || 'z')
    || rank[a.priority] - rank[b.priority] || a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export function matchingWork(rows: WorkRow[], filters: WorkFilter[], projectId: string, search: string, assigneeId = '') {
  const needle = search.trim().toLowerCase();
  return rows.filter(({ task, project, parent, section, flags }) =>
    (!projectId || project.id === projectId)
    && (!assigneeId || task.assignee_ids.includes(assigneeId))
    && (!filters.length || filters.some(filter => flags.includes(filter)))
    && (!needle || [task.title, project.name, parent, section].some(text => text?.toLowerCase().includes(needle))));
}
