import type { SupabaseClient } from '@supabase/supabase-js';
import { withApi } from '@/lib/api/middleware';
import { currentActorVia } from '@/lib/api/request-context';
import { success } from '@/lib/api/response';
import { updateSubtaskSchema } from '@/lib/schemas';
import { notFound } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { trashForApi } from '@/lib/api/trash';
import { patchTask } from '@/lib/supabase/queries';
import { settleTemplateStep } from '@/lib/api/template-runs';
import { applyClosePolicy, commentSentToReview, loadMemberRules, sentToReviewNote } from '@/lib/api/agent-rules';

// Kept for callers of the old text subtasks (see ../route.ts): title and
// completed map onto the subtask task's title and status.

async function subtaskOf(supabase: SupabaseClient, parentId: string, subtaskId: string) {
  const { data } = await supabase
    .from('tasks')
    .select('*')
    .eq('id', subtaskId)
    .eq('parent_task_id', parentId)
    .is('deleted_at', null)
    .maybeSingle();
  if (!data) throw notFound('Subtask');
  return data as { id: string; title: string; status: string; sort_order: number; template_run_id?: string | null };
}

export const PATCH = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId, access, scopes }) => {
  const { id, subtaskId } = params as { id: string; subtaskId: string };
  const before = await subtaskOf(supabase, id, subtaskId);
  const { title, completed } = body as { title?: string; completed?: boolean };
  const updates: Record<string, unknown> = {};
  if (title !== undefined) updates.title = title;
  // Reopening puts it back in To Do; checking it off is done.
  if (completed === true && before.status !== 'done') updates.status = 'done';
  if (completed === false && before.status === 'done') updates.status = 'todo';
  // An agent whose rules send finished work to review: done goes to In Review.
  const member = updates.status === 'done' && access.role === 'agent' ? await loadMemberRules(supabase, teamMemberId) : null;
  const close = member ? applyClosePolicy(member, 'done', before.status) : null;
  if (close?.sentToReview) updates.status = close.status;
  const row = Object.keys(updates).length > 0 ? await patchTask(supabase, subtaskId, updates) : before;
  if (close?.sentToReview && member) await commentSentToReview(supabase, subtaskId, member);
  // A step of work started from a template: what follows it moves with it.
  const settled = updates.status !== undefined
    ? await settleTemplateStep(supabase, { memberId: teamMemberId, access, scopes }, { id: subtaskId, template_run_id: before.template_run_id }, currentActorVia() === 'mcp' ? 'mcp' : 'api', { tell: true }) : null;
  const data = {
    id: row.id, task_id: id, title: row.title, status: row.status, completed: row.status === 'done', sort_order: row.sort_order,
    ...(close?.sentToReview && member ? { sent_to_review: true, note: sentToReviewNote(member) } : {}),
    ...(settled ? { template_change: settled } : {}),
  };
  logAudit(supabase, { method: 'PATCH', endpoint: `/api/v1/tasks/${id}/subtasks/${subtaskId}`, entityType: 'task', entityId: subtaskId, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: data, statusCode: 200 });
  return success(data);
}, { schema: updateSubtaskSchema, permission: 'tasks.manage_assigned' });

export const DELETE = withApi(async ({ supabase, params, apiKeyId, teamMemberId }) => {
  const { id, subtaskId } = params as { id: string; subtaskId: string };
  const before = await subtaskOf(supabase, id, subtaskId);
  await trashForApi(supabase, 'tasks', subtaskId, teamMemberId, 'Subtask');
  logAudit(supabase, { method: 'DELETE', endpoint: `/api/v1/tasks/${id}/subtasks/${subtaskId}`, entityType: 'task', entityId: subtaskId, apiKeyId, teamMemberId, beforeSnapshot: before, statusCode: 200 });
  return success({ deleted: true });
}, { permission: 'tasks.manage_assigned' });
