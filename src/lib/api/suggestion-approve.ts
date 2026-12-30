import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { AccessChannel, AccessContext } from '@/lib/access-control';
import { accessAllows, accessAllowsProject } from './access';
import { gateSuggestionApproval, loadAgentAccess, mayGiveAgentWork, workGiverOf } from './agent-access';
import { applyClosePolicy, commentSentToReview, loadMemberRules } from './agent-rules';
import { ApiError, forbidden, notFound } from './errors';
import { linkApprovedSuggestionEmail } from './suggestion-email';
import { assertAssigneesCanOpenProject } from './task-guards';
import { approveSuggestionSchema } from '@/lib/schemas';
import { composeApprovedTask, declineTaskSuggestion, insertComment } from '@/lib/supabase/queries';
import type { AcceptanceCriterion, Task, TaskSuggestion } from '@/lib/types';
import { taskPath } from '@/lib/task-path';

/**
 * Approving a suggestion on the server, all or nothing. What the browser did
 * in four calls (claim, save the task, copy the criteria, link it back) is
 * one transaction here (pm.approve_task_suggestion): closing the tab, a
 * dropped connection or a failure halfway leaves the suggestion as it was,
 * never approved with no task. The reads that decide what to make (the
 * suggestion, its project, the agent it goes to, blockers still live, a
 * parent that still fits) come first and write nothing.
 *
 * The app (POST /api/workspace/task-suggestions/{id}/approve and /bulk) and
 * the API (POST /api/v1/task-suggestions/{id}/approve, /bulk-approve) share it.
 */

/** What a reviewer may set as they approve (the API's fields, and the project the app's dialog offers). */
export const appApproveSuggestionSchema = approveSuggestionSchema.extend({
  project_id: z.string().uuid().optional(),
});
export type ApproveOverrides = z.infer<typeof appApproveSuggestionSchema>;

export interface Approver {
  service: SupabaseClient;
  access: AccessContext;
  memberId: string;
  channel: AccessChannel;
}

/** An approved suggestion and its task, as the store keeps tasks, with where the task opens. */
export interface ApprovedSuggestion {
  suggestion: TaskSuggestion;
  task: Task & { url: string };
  /** People and agents the request also named who could not be put on the task. Left out when there are none. */
  assignees_left_off?: string[];
}

/** Waiting on the agent's managers: nothing was made, the suggestion stays pending. */
export interface ApprovalWaiting {
  status: 'awaiting_approval';
  approval_id: string;
  agent_id: string;
  agent_name: string | null;
  message: string;
}

type Row = Record<string, unknown>;

/** The suggestion as the approver may act on it: found, in a live project they reach, still waiting on a review. */
async function reviewable(approver: Approver, id: string, verb: 'approve' | 'decline'): Promise<Row> {
  const { data: suggestion, error } = await approver.service.from('task_suggestions').select('*').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!suggestion || !accessAllowsProject(approver.access, (suggestion as Row).project_id as string, approver.channel)) throw notFound('Suggestion');
  // A suggestion in a project in Trash is out of reach with it.
  const { data: live } = await approver.service.from('projects').select('id').eq('id', (suggestion as Row).project_id as string).is('deleted_at', null).maybeSingle();
  if (!live) throw notFound('Suggestion');
  const status = (suggestion as Row).status;
  if (status !== 'pending' && status !== 'needs_info') {
    throw new ApiError(409, 'CONFLICT', `This suggestion was already reviewed (${status}).`, { reason: 'already_reviewed', status, verb });
  }
  return suggestion as Row;
}

/**
 * Approves one suggestion as the approver. The agent it would go to is
 * checked first (403 when they may not give it work; when it asks its
 * managers first, one approval is asked of them and this answers
 * awaiting_approval with nothing made). Someone who may not assign others
 * gets the task unassigned, as the browser always made it.
 */
export async function approveSuggestion(approver: Approver, id: string, overrides: ApproveOverrides = {}): Promise<ApprovedSuggestion | ApprovalWaiting> {
  const { service, access, memberId, channel } = approver;
  const suggestion = await reviewable(approver, id, 'approve');
  if (overrides.project_id && overrides.project_id !== suggestion.project_id) {
    if (!accessAllowsProject(access, overrides.project_id, channel)) throw forbidden('You cannot add tasks to that project', { reason: 'project_scope' });
    const { data: live } = await service.from('projects').select('id').eq('id', overrides.project_id).is('deleted_at', null).maybeSingle();
    if (!live) throw notFound('Project');
  }
  const assignee = overrides.assigned_to || (suggestion.assigned_to as string | null) || null;
  const assignsOthers = accessAllows(access, 'tasks.manage_all', channel);
  const unassigned = !!assignee && assignee !== memberId && !assignsOthers;
  if (assignee && !unassigned) {
    const pending = await gateSuggestionApproval(service, access, memberId, suggestion as never, overrides.assigned_to);
    if (pending) {
      const agent = (await loadAgentAccess(service, [pending.agent_id])).get(pending.agent_id);
      return { ...pending, status: 'awaiting_approval', agent_name: agent?.name ?? null } as ApprovalWaiting;
    }
  }

  const others = await otherAssignees(service, access, memberId, suggestion, overrides, assignsOthers);
  const approved = await approveSuggestionAtomically(service, id, overrides, memberId, { unassigned, suggestion, others });
  // Made from an email: the email is linked to the new task, when the approver reads its inbox.
  // Only for those (no read otherwise); a refusal never undoes the approval.
  if ((approved.suggestion.metadata as Row | null)?.message_id) {
    await linkApprovedSuggestionEmail(service, { suggestionId: id, memberId, access, channel })
      .catch((linkError) => console.error('[suggestions] approve: linking the email failed:', linkError));
  }
  return approved;
}

/** Who else goes on the task, and who the request named that may not. */
export interface OtherAssignees { add: string[]; leftOff: string[] }

/**
 * The assignees an agent's request named after the first (the suggestion
 * holds one). Each joins only when the approver may assign them, they can
 * open the task's project, and an agent among them may be given work with no
 * approval asked. A reviewer who picks who does it replaces them all.
 */
export async function otherAssignees(service: SupabaseClient, access: AccessContext, memberId: string, suggestion: Row, overrides: ApproveOverrides, assignsOthers: boolean): Promise<OtherAssignees> {
  const asked = ((suggestion.metadata as Row | null)?.requested as Row | undefined)?.assignee_ids;
  const result: OtherAssignees = { add: [], leftOff: [] };
  if (overrides.assigned_to || !Array.isArray(asked)) return result;
  const projectId = overrides.project_id || (suggestion.project_id as string);
  for (const id of new Set(asked.filter((value): value is string => typeof value === 'string' && value !== suggestion.assigned_to))) {
    let fits = id === memberId || assignsOthers;
    if (fits) {
      fits = await assertAssigneesCanOpenProject(service, [id], projectId).then(() => true, (error) => {
        if (error instanceof ApiError) return false;
        throw error;
      });
    }
    if (fits && id !== memberId) fits = await mayGiveAgentWork(service, id, workGiverOf(access, memberId));
    (fits ? result.add : result.leftOff).push(id);
  }
  return result;
}

/**
 * The write half: composes the task from the suggestion and makes it in one
 * transaction with the approval (pm.approve_task_suggestion). The caller has
 * checked who may approve it and gated its agent. 409 already_reviewed when
 * someone else got there first; an agent refusal is 403 agent_not_available.
 * Answers as approveTaskSuggestion always did, with the task's url.
 */
export async function approveSuggestionAtomically(
  service: SupabaseClient,
  id: string,
  overrides: ApproveOverrides,
  reviewedBy: string,
  options: { unassigned?: boolean; suggestion?: Row; others?: OtherAssignees } = {},
): Promise<ApprovedSuggestion> {
  let suggestion = options.suggestion;
  if (!suggestion) {
    const { data, error } = await service.from('task_suggestions').select('*').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!data) throw notFound('Suggestion');
    suggestion = data as Row;
  }
  const { taskData, specCriteria, requested } = await composeApprovedTask(service, id, suggestion, overrides, reviewedBy);
  // Approving new work is not checking finished work: an agent whose rules send done to review still starts there.
  const proposer = taskData.status === 'done' && suggestion.proposed_by ? await loadMemberRules(service, suggestion.proposed_by as string) : null;
  const sentToReview = !!proposer && applyClosePolicy(proposer, 'done').sentToReview;
  if (sentToReview) taskData.status = 'in_review';
  const projectId = taskData.project_id as string;
  // The blockers the agent named: those still live in the task's project.
  const named = Array.isArray(requested.blocked_by_ids) ? requested.blocked_by_ids.filter((b): b is string => typeof b === 'string') : [];
  let blockers: string[] = [];
  if (named.length) {
    const { data, error } = await service.from('tasks').select('id').in('id', named).eq('project_id', projectId).is('deleted_at', null);
    if (error) throw error;
    blockers = ((data ?? []) as { id: string }[]).map((row) => row.id);
  }
  // The parent the agent named, through the subtask rules: gone, elsewhere or itself a subtask leaves the task top-level.
  let parentId: string | null = null;
  if (typeof requested.parent_task_id === 'string') {
    const { data: parent } = await service.from('tasks').select('id, project_id, parent_task_id').eq('id', requested.parent_task_id).is('deleted_at', null).maybeSingle();
    const row = parent as { id: string; project_id: string; parent_task_id: string | null } | null;
    if (row && row.project_id === projectId && !row.parent_task_id) parentId = row.id;
  }
  const assignee = options.unassigned ? null : overrides.assigned_to || (suggestion.assigned_to as string | null) || null;

  const { data, error } = await service.rpc('approve_task_suggestion', {
    p_suggestion_id: id,
    p_reviewed_by: reviewedBy,
    p_task: taskData,
    p_assignee_id: assignee,
    p_criteria: specCriteria.length ? specCriteria : null,
    p_blocked_by: blockers.length ? blockers : null,
    p_parent_id: parentId,
  });
  if (error) {
    if (/suggestion_already_reviewed/.test(error.message ?? '')) {
      throw new ApiError(409, 'CONFLICT', 'This suggestion was already reviewed.', { reason: 'already_reviewed' });
    }
    if (/agent_(?:not_available|ask_first):/.test(error.message ?? '')) {
      throw forbidden(error.message.replace(/^.*?agent_(?:not_available|ask_first):\s*/, ''), {
        reason: 'agent_not_available', ...(/agent_ask_first:/.test(error.message) ? { why: 'ask_first' } : {}),
      });
    }
    throw error;
  }
  const saved = data as { suggestion: TaskSuggestion; task: Row; criteria: AcceptanceCriterion[]; assigned_to: string | null; parent_task_id: string | null; blocked_by_ids: string[] };
  const taskId = saved.task.id as string;
  if (sentToReview && proposer) {
    await commentSentToReview(service, taskId, proposer).catch((commentError) => console.error('[suggestions] approve: the review note failed:', commentError));
  }
  // What the agent said happened each time (occurrence_note) becomes its comments, as on a task made at once.
  const notes = (suggestion.metadata as Row | null)?.occurrence_notes;
  for (const note of Array.isArray(notes) ? notes : []) {
    if (typeof note !== 'string' || !suggestion.proposed_by) continue;
    await insertComment(service, taskId, suggestion.proposed_by as string, note).catch((commentError) => console.error('[suggestions] approve: an occurrence note failed:', commentError));
  }
  // The task stands with its first assignee: another who cannot join is named in the answer.
  const assigneeIds = saved.assigned_to ? [saved.assigned_to] : [];
  const leftOff = [...(options.others?.leftOff ?? [])];
  for (const memberId of options.others?.add ?? []) {
    const { error: assignError } = await service.from('task_assignees').insert({ task_id: taskId, member_id: memberId });
    if (assignError) {
      console.error('[suggestions] approve: another assignee could not join:', assignError);
      leftOff.push(memberId);
    } else assigneeIds.push(memberId);
  }
  const task = {
    ...saved.task,
    assignee_ids: assigneeIds,
    comments: [],
    acceptance_criteria: saved.criteria ?? [],
    blocked_by_ids: saved.blocked_by_ids ?? [],
    url: taskPath(taskId),
  } as unknown as Task & { url: string };
  return { suggestion: saved.suggestion, task, ...(leftOff.length ? { assignees_left_off: leftOff } : {}) };
}

/** Declines one suggestion ("not this one", no reason, no lesson), as the approver. */
export async function declineSuggestion(approver: Approver, id: string): Promise<{ suggestion: TaskSuggestion }> {
  await reviewable(approver, id, 'decline');
  const updated = await declineTaskSuggestion(approver.service, id, approver.memberId);
  if (!updated) throw new ApiError(409, 'CONFLICT', 'This suggestion was already reviewed.', { reason: 'already_reviewed' });
  return { suggestion: updated as TaskSuggestion };
}

export const BULK_SUGGESTIONS_MAX = 100;

export const bulkSuggestionsSchema = z.object({
  action: z.enum(['approve', 'dismiss']),
  ids: z.array(z.string().uuid()).min(1).max(BULK_SUGGESTIONS_MAX),
}).strict();

export type BulkSuggestionResult =
  | { id: string; ok: true; suggestion: TaskSuggestion; task?: ApprovedSuggestion['task'] }
  | { id: string; ok: false; status: number; error: string; reason?: string; approval_id?: string };

/**
 * Approves or declines many suggestions, one by one, each with its own
 * checks and its own transaction: one that fails is reported, the rest still
 * go. One that waits on its agent's managers is reported (status 202,
 * reason ask_first) with nothing made.
 */
export async function bulkSuggestions(approver: Approver, body: z.infer<typeof bulkSuggestionsSchema>): Promise<{ results: BulkSuggestionResult[] }> {
  const results: BulkSuggestionResult[] = [];
  for (const id of [...new Set(body.ids.map((value) => value.toLowerCase()))]) {
    try {
      if (body.action === 'dismiss') {
        results.push({ id, ok: true, ...(await declineSuggestion(approver, id)) });
        continue;
      }
      const outcome = await approveSuggestion(approver, id);
      if ('status' in outcome && outcome.status === 'awaiting_approval') {
        results.push({ id, ok: false, status: 202, error: outcome.message, reason: 'ask_first', approval_id: outcome.approval_id });
        continue;
      }
      const approved = outcome as ApprovedSuggestion;
      results.push({ id, ok: true, suggestion: approved.suggestion, task: approved.task });
    } catch (error) {
      if (error instanceof ApiError) {
        const reason = (error.details as { reason?: string } | undefined)?.reason;
        results.push({ id, ok: false, status: error.statusCode, error: error.message, ...(reason ? { reason } : {}) });
        continue;
      }
      console.error('[suggestions] bulk: a suggestion failed:', error);
      results.push({ id, ok: false, status: 500, error: 'It did not go through. Try again.' });
    }
  }
  return { results };
}

/** For a route: may this member review suggestions at all (suggestions.manage on the channel). */
export function assertCanReviewSuggestions(access: AccessContext, channel: AccessChannel): void {
  if (!accessAllows(access, 'suggestions.manage', channel)) throw forbidden('Reviewing suggestions needs suggestions.manage', { reason: 'missing_permission' });
}

