import type { SupabaseClient } from '@supabase/supabase-js';
import { projectDays } from '@/lib/working-days';
import { readWorkspaceDays } from './working-days';
import { templateFromSection, type SectionTask, type SectionTemplate } from '@/lib/template-from-section';
import { callerHolds, type AgentCaller } from './agent-owners';
import { forbidden } from './errors';
import { idsIn, loadProjectSectionRow } from './project-sections';
import { activeMembers, canManageTemplates } from './task-templates';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;
/** More top-level tasks than a template holds; the rest are only counted. */
const READ_MAX = 1000;
const COLUMNS = 'id, title, description, priority, tags, start_date, due_date, milestone, buffer_days, sort_order, parent_task_id';

/**
 * A section as the template it would make, saving nothing: its tasks, done
 * ones included, with who did them, what waited on what and how far apart
 * they were. For whoever writes templates and reads every task in the project.
 */
export async function sectionTemplate(service: SupabaseClient, caller: AgentCaller, projectId: string, sectionId: string): Promise<SectionTemplate> {
  if (!canManageTemplates(caller) && !callerHolds(caller, 'projects.manage')) {
    throw forbidden('Making a template needs templates.manage, or projects.manage for a project\'s own', {
      reason: 'missing_permission', needs: 'templates.manage', hint: 'Ask an Owner or Admin to make it, or to grant you Manage templates.',
    });
  }
  if (!callerHolds(caller, 'tasks.read')) {
    throw forbidden('A template of a section holds all its tasks, which needs tasks.read', { reason: 'missing_permission', needs: 'tasks.read', hint: 'Ask an Owner to grant you View all tasks.' });
  }
  const section = await loadProjectSectionRow(service, caller, projectId, sectionId);
  const [{ data: project, error: projectError }, { data: tops, error }, workspaceDays] = await Promise.all([
    service.from('projects').select('schedule_calendar').eq('id', projectId).maybeSingle(),
    service.from('tasks').select(COLUMNS).eq('project_id', projectId).eq('initiative_id', sectionId).is('parent_task_id', null).is('deleted_at', null)
      .order('sort_order').order('id').limit(READ_MAX),
    readWorkspaceDays(service),
  ]);
  if (projectError) throw projectError;
  if (error) throw error;
  const topIds = ((tops ?? []) as Row[]).map((task) => task.id as string);
  const kids = await idsIn<Row>(topIds, (chunk) => service.from('tasks').select(COLUMNS).in('parent_task_id', chunk).is('deleted_at', null).order('sort_order').order('id'));
  const rows = [...(tops ?? []) as Row[], ...kids];
  const ids = rows.map((task) => task.id as string);
  const [assigned, waits] = await Promise.all([
    idsIn<Row>(ids, (chunk) => service.from('task_assignees').select('task_id, member_id').in('task_id', chunk)),
    idsIn<Row>(ids, (chunk) => service.from('task_dependencies').select('task_id, blocked_by_task_id').in('task_id', chunk)),
  ]);
  const by = (list: Row[], field: string) => {
    const out = new Map<string, string[]>();
    for (const row of list) out.set(row.task_id, [...(out.get(row.task_id) ?? []), row[field] as string]);
    return out;
  };
  const people = by(assigned, 'member_id');
  const blockers = by(waits, 'blocked_by_task_id');
  const active = await activeMembers(service, assigned.map((row) => row.member_id as string));
  return templateFromSection({
    section: { name: section.name, description: section.description, project_id: projectId, start_date: section.start_date },
    tasks: rows.map((task) => ({ ...task, assignee_ids: people.get(task.id) ?? [], blocked_by_ids: blockers.get(task.id) ?? [] }) as SectionTask),
    calendar: projectDays((project as Row | null)?.schedule_calendar, workspaceDays.calendar),
    active: new Set(active.keys()),
  });
}
