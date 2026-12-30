import { canBeAssignedInProject } from '@/lib/access-control';
import { taskIsOverdue } from '@/lib/project-metrics';
import { taskPlace } from '@/lib/project-sections';
import type { Project, Task, TeamMember } from '@/lib/types';

type Person = Pick<TeamMember, 'id' | 'name' | 'status' | 'project_access'> & Partial<Pick<TeamMember, 'role'>>;

/** Naming a lead or reviewer never expands project membership. */
export function projectPeople<T extends Person>(team: T[], project: Pick<Project, 'member_ids'>) {
  const ids = new Set(project.member_ids);
  return team.filter(m => ids.has(m.id) && m.role !== 'agent' && m.role !== 'guest' && canBeAssignedInProject(m, project))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** One visible row per task, even when it is late, blocked and awaiting review. */
export function deliveryRows(tasks: Task[], projectId: string, member: string | null, today: string) {
  const here = tasks.filter(task => task.project_id === projectId && task.status !== 'done');
  const open = new Set(here.map(task => task.id));
  return here.flatMap(task => {
    const overdue = taskIsOverdue(task, today);
    const blocked = !!task.blocked_by_ids?.some(id => open.has(id));
    const review = task.status === 'in_review';
    const mine = review && !!member && task.reviewer_id === member;
    return overdue || blocked || review ? [{ task, overdue, blocked, review, mine }] : [];
  }).sort((a, b) => Number(b.mine) - Number(a.mine) || Number(b.overdue) - Number(a.overdue)
    || (a.task.due_date ?? '9999').localeCompare(b.task.due_date ?? '9999'));
}

/** Where a task sits inside its project: its section, then the task it is under. Empty for one in neither. */
export function placeInProject(task: Pick<Task, 'initiative_id' | 'parent_task_id'>, sections: ReadonlyMap<string, string>, tasks: Pick<Task, 'id' | 'title'>[]) {
  const parent = task.parent_task_id ? tasks.find(one => one.id === task.parent_task_id)?.title : undefined;
  return taskPlace(task.initiative_id ? sections.get(task.initiative_id) : undefined, parent);
}

type Delivery = Pick<Project, 'lead_id' | 'project_brief' | 'delivery_health' | 'health_note'>;

export function deliveryValues(project: Delivery) {
  return {
    lead_id: project.lead_id ?? null,
    project_brief: project.project_brief?.trim() ?? '',
    delivery_health: project.delivery_health ?? null,
    health_note: project.health_note?.trim() ?? '',
  };
}

export function deliveryChanges(before: Delivery, after: Delivery): Delivery {
  const original = deliveryValues(before);
  const draft = deliveryValues(after);
  return Object.fromEntries(Object.entries(draft).filter(([key, value]) => original[key as keyof Delivery] !== value));
}
