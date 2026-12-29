import { accessAllows, accessAllowsProject } from '@/lib/api/access';
import { getServiceClient } from '@/lib/api/supabase-service';
import type { SupabaseClient } from '@supabase/supabase-js';
import { deliverTeamNotice, type CanSee, type TeamNotice } from '@/lib/api/team-notice';
import { taskPath } from '@/lib/task-path';
import { projectSectionNames } from '@/lib/api/project-sections';

const shorten = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text);

/**
 * A comment posted with notify: true (POST /api/v1/tasks/:id/comments, MCP
 * add_task_comment) tells the task's people: its assignees and its creator,
 * never the author, only active members who can open the task, as their
 * preferences allow. Every word comes from the comment and the task, as the
 * app's own comment notice does (/api/workspace/announce). Answers how many
 * were told in the bell.
 */
export async function announceTaskComment(comment: { id: string; task_id?: string; user_id: string; text: string }): Promise<number> {
  const service = getServiceClient();
  const [{ data: task, error: taskError }, { data: author }] = await Promise.all([
    service.from('tasks')
      .select('id, title, project_id, initiative_id, created_by, task_assignees(member_id), project:projects(name)')
      .eq('id', comment.task_id ?? '').is('deleted_at', null).maybeSingle(),
    service.from('team_members').select('name').eq('id', comment.user_id).maybeSingle(),
  ]);
  if (taskError) throw taskError;
  const t = task as { id: string; title: string; project_id: string; initiative_id?: string | null; created_by: string | null; task_assignees: { member_id: string }[] | null; project: { name: string } | null } | null;
  if (!t) return 0;
  const actor = (author as { name?: string } | null)?.name || 'Someone';
  const assignees = (t.task_assignees ?? []).map((row) => row.member_id);
  const people = [...new Set([...assignees, ...(t.created_by ? [t.created_by] : [])])];
  if (people.length === 0) return 0;
  const section = (await projectSectionNames(service, [t])).get(t.initiative_id ?? '');
  const delivered = await deliverTeamNotice(service, {
    recipientIds: people,
    callerId: comment.user_id,
    // Who reads the task: tasks.read in its project, or tasks.read_assigned on their own (can_read_task_row).
    canSee: (access, memberId) => accessAllowsProject(access, t.project_id) && (
      accessAllows(access, 'tasks.read')
      || (accessAllows(access, 'tasks.read_assigned') && (t.created_by === memberId || assignees.includes(memberId)))),
    notice: {
      title: `New comment on "${t.title}"`,
      message: `${actor}${section ? ` in ${section}` : ''}: "${shorten(comment.text, 60)}"`,
      link: taskPath(t.id),
      entity_type: 'task',
      entity_id: t.id,
      category: 'task_comments',
      email: {
        subject: `${actor} commented on "${shorten(t.title, 40)}"`,
        details: [
          ...(t.project?.name ? [{ label: 'Project', value: t.project.name }] : []),
          ...(section ? [{ label: 'Section', value: section }] : []),
          { label: 'Task', value: t.title },
          { label: 'Comment by', value: actor },
        ],
      },
    },
  });
  if (delivered.error) throw new Error(delivered.error);
  return delivered.notified;
}

/**
 * The team's notice of a comment a person added in the app: who may hear it
 * (whoever reads the task: tasks.read in its project, or tasks.read_assigned
 * on their own) and what it says, every word from the comment and the task.
 * Null when the task is gone. Shared by /api/workspace/announce and the
 * app's own comment route, which sends it after answering.
 */
export async function teamCommentNotice(
  service: SupabaseClient,
  comment: { task_id: string; text: string },
  actor: string,
): Promise<{ notice: TeamNotice; canSee: CanSee } | null> {
  const { data: task } = await service.from('tasks')
    .select('id, title, project_id, initiative_id, created_by, task_assignees(member_id), project:projects(name)')
    .eq('id', comment.task_id).is('deleted_at', null).maybeSingle();
  const t = task as { id: string; title: string; project_id: string; initiative_id?: string | null; created_by: string | null; task_assignees: { member_id: string }[] | null; project: { name: string } | null } | null;
  if (!t) return null;
  const section = (await projectSectionNames(service, [t])).get(t.initiative_id ?? '');
  const assignees = (t.task_assignees ?? []).map((a) => a.member_id);
  return {
    canSee: (access, memberId) => accessAllowsProject(access, t.project_id) && (
      accessAllows(access, 'tasks.read')
      || (accessAllows(access, 'tasks.read_assigned') && (t.created_by === memberId || assignees.includes(memberId)))),
    notice: {
      title: `New comment on "${t.title}"`,
      message: `${actor}${section ? ` in ${section}` : ''}: "${shorten(comment.text, 60)}"`,
      link: `/projects/${t.project_id}`,
      entity_type: 'task',
      entity_id: t.id,
      category: 'task_comments',
      email: {
        subject: `${actor} commented on "${shorten(t.title, 40)}"`,
        details: [
          ...(t.project?.name ? [{ label: 'Project', value: t.project.name }] : []),
          ...(section ? [{ label: 'Section', value: section }] : []),
          { label: 'Task', value: t.title },
          { label: 'Comment by', value: actor },
        ],
      },
    },
  };
}

/** Tells the team about a comment a person added in the app (as /api/workspace/announce does). */
export async function announceTeamComment(service: SupabaseClient, comment: { task_id: string; user_id: string; text: string }): Promise<void> {
  const { data: author } = await service.from('team_members').select('name').eq('id', comment.user_id).maybeSingle();
  const composed = await teamCommentNotice(service, comment, (author as { name?: string } | null)?.name || 'Someone');
  if (!composed) return;
  const { data: team } = await service.from('team_members').select('id').eq('status', 'active');
  const delivered = await deliverTeamNotice(service, {
    recipientIds: ((team ?? []) as { id: string }[]).map((member) => member.id),
    callerId: comment.user_id,
    ...composed,
  });
  if (delivered.error) throw new Error(delivered.error);
}
