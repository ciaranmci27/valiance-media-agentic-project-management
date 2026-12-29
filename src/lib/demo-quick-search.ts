import { canAccessProject, hasPermission, type AccessContext } from '@/lib/access-control';
import { emptyQuickSearchResult, rankQuickSearch } from '@/lib/quick-search';
import { taskPlace } from '@/lib/project-sections';
import type { Project, Task } from '@/lib/types';

/** Demo search stays in memory. Visibility through a child is one hop only. */
export function demoQuickSearch(
  q: string,
  access: AccessContext | null,
  projects: Pick<Project, 'id' | 'name' | 'status'>[],
  tasks: Pick<Task, 'id' | 'title' | 'project_id' | 'initiative_id' | 'parent_task_id' | 'assignee_ids' | 'created_by' | 'updated_at'>[],
  sections: ReadonlyMap<string, string> = new Map(),
) {
  const result = emptyQuickSearchResult();
  if (!q || !access) return result;
  const matches = (value: string) => value.toLowerCase().includes(q.toLowerCase());
  const visible = projects.filter(project => canAccessProject(access, project.id));
  const names = new Map(visible.map(project => [project.id, project.name]));
  if (hasPermission(access, 'projects.read')) {
    result.projects = rankQuickSearch(visible.filter(p => matches(p.name)), q, p => [p.name], () => null)
      .map(p => ({ id: p.id, title: p.name, detail: p.status === 'archived' ? 'Archived' : null, href: `/projects/${p.id}` }));
  }
  const full = hasPermission(access, 'tasks.read');
  if (!full && !hasPermission(access, 'tasks.read_assigned')) return result;
  const candidates = tasks.filter(task => names.has(task.project_id));
  const own = candidates.filter(task => task.created_by === access.member_id || task.assignee_ids.includes(access.member_id));
  const ownIds = new Set(own.map(task => task.id));
  const parents = new Set(own.map(task => task.parent_task_id));
  const found = candidates.filter(task => matches(task.title) && (full || ownIds.has(task.id)
    || parents.has(task.id) || (task.parent_task_id && ownIds.has(task.parent_task_id))));
  result.tasks = rankQuickSearch(found, q, t => [t.title], t => t.updated_at)
    .map(t => ({ id: t.id, title: t.title, detail: taskPlace(t.initiative_id ? sections.get(t.initiative_id) : null, names.get(t.project_id)) || null, href: `/tasks/${t.id}` }));
  return result;
}
