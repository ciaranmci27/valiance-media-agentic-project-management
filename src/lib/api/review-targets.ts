import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllows } from './access';
import { forbidden } from './errors';
import { liveTaskIds } from './task-guards';

/**
 * A pull request link in a task comment. The builder posts it when it opens
 * the PR; the review surface (lib/autonomy.ts) and the fleet's reviewer read
 * it with this same expression, so they never disagree about which PR a task
 * means.
 */
export const PR_URL_PATTERN = /https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/;

/** The PR a task means: the first link in its newest comment that has one, or null. */
export function latestPrUrl(comments: readonly { text?: string | null }[]): string | null {
  for (let i = comments.length - 1; i >= 0; i--) {
    const match = PR_URL_PATTERN.exec(comments[i].text ?? '');
    if (match) return match[0];
  }
  return null;
}

export interface ReviewTarget {
  task_id: string;
  title: string;
  project_id: string;
  pr_url: string | null;
  acceptance_criteria: { id: string; criterion: string; satisfied: boolean; sort_order: number }[];
  latest_review: Record<string, unknown> | null;
}

type Row = {
  id: string;
  title: string;
  project_id: string;
  parent_task_id: string | null;
  task_assignees: { member_id: string }[] | null;
  comments: { text: string | null; created_at: string }[] | null;
  criteria: ReviewTarget['acceptance_criteria'] | null;
  reviews: (Record<string, unknown> & { created_at: string; round: number | null; verdict: string })[] | null;
};

/**
 * Work waiting for a reviewer like the caller: in_review and ai_ready (only
 * agent-built work; a person's task in review waits on that person's own
 * process), whose latest review is not approved (an approved commit stays in
 * review until it is merged, and reviewing it again only re-derives a known
 * answer), and that the caller is not assigned to (an assignee never reviews
 * its own work; the reviews route refuses it too). Oldest first, so nothing
 * waits forever. One read of the tasks with their comments, criteria and
 * reviews; `total` is how many wait, `targets` the first `limit` of them.
 */
export async function reviewTargets(
  supabase: SupabaseClient,
  caller: { memberId: string; access: AccessContext },
  options: { projectId: string | null; limit: number },
): Promise<{ targets: ReviewTarget[]; total: number }> {
  const readAll = accessAllows(caller.access, 'projects.read_all', 'api');
  const projectIds = readAll ? null : caller.access.project_ids;
  if (options.projectId && projectIds && !projectIds.includes(options.projectId)) {
    throw forbidden('Project scope denied', {
      reason: 'project_scope',
      grant_on: 'project_membership',
      project_id: options.projectId,
      hint: 'Assign the linked member to this project, or grant projects.read_all.',
    });
  }
  if (projectIds && projectIds.length === 0) return { targets: [], total: 0 };

  let query = supabase
    .from('tasks')
    .select(`
      id, title, project_id, parent_task_id, created_at,
      task_assignees(member_id),
      comments:task_comments(text, created_at),
      criteria:task_acceptance_criteria(id, criterion, satisfied, sort_order),
      reviews:task_reviews(id, round, verdict, summary, pr_url, head_sha, reviewer_member_id, created_at),
      project:projects!inner(id)
    `)
    .eq('status', 'in_review')
    .eq('ai_readiness', 'ai_ready')
    .is('deleted_at', null)
    .is('project.deleted_at', null)
    .is('comments.deleted_at', null);
  if (options.projectId) query = query.eq('project_id', options.projectId);
  else if (projectIds) query = query.in('project_id', projectIds);
  const { data, error } = await query.order('created_at', { ascending: true }).order('id');
  if (error) throw error;

  const rows = ((data || []) as unknown as Row[]).filter((row) => {
    if ((row.task_assignees || []).some((a) => a.member_id === caller.memberId)) return false;
    return latestReview(row)?.verdict !== 'approved';
  });
  // A subtask whose parent is in Trash went with it.
  const subtaskIds = rows.filter((row) => row.parent_task_id).map((row) => row.id);
  const live = subtaskIds.length ? await liveTaskIds(supabase, subtaskIds) : new Set<string>();
  const waiting = rows.filter((row) => !row.parent_task_id || live.has(row.id));

  const targets = waiting.slice(0, options.limit).map((row): ReviewTarget => ({
    task_id: row.id,
    title: row.title,
    project_id: row.project_id,
    pr_url: latestPrUrl((row.comments || []).slice().sort((a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime())),
    acceptance_criteria: (row.criteria || []).slice().sort((a, b) => a.sort_order - b.sort_order),
    latest_review: latestReview(row),
  }));
  return { targets, total: waiting.length };
}

/** The newest review is the task's current verdict; round breaks a created_at tie (as lib/api/task-read.ts). */
function latestReview(row: Row) {
  return (row.reviews || []).slice().sort((a, b) =>
    (new Date(b.created_at).getTime() - new Date(a.created_at).getTime()) || ((b.round ?? 0) - (a.round ?? 0)),
  )[0] ?? null;
}
