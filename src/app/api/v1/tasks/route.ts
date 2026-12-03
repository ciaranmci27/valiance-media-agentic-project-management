import { withApi } from '@/lib/api/middleware';
import { paginated, success } from '@/lib/api/response';
import { createApiTaskSchema } from '@/lib/schemas';
import { parsePagination, sanitizeSearch, validateSort, readPage } from '@/lib/api/pagination';
import { accessAllows } from '@/lib/api/access';
import { createTaskWithRules } from '@/lib/api/create-task';
import { liveTaskIds } from '@/lib/api/task-guards';
import { subtaskSummaries } from '@/lib/api/subtasks';
import { hiddenSubtaskIds, postgrestList, trashedProjectIds } from '@/lib/supabase/trash';
import { badRequest } from '@/lib/api/errors';
import { initiativesMigrationPending, missingInitiativesSchema } from '@/lib/api/initiatives';
import { hiddenHomeProjectId } from '@/lib/api/home-project';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withApi(async ({ supabase, searchParams, access }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const sort = validateSort('tasks', searchParams.get('sort'));
  const order = searchParams.get('order') === 'asc';
  const search = searchParams.get('search');
  const status = searchParams.get('status');
  const priority = searchParams.get('priority');
  const projectId = searchParams.get('project_id');
  const assigneeId = searchParams.get('assignee_id');

  // Use !inner join when filtering by assignee so count is accurate
  const assigneeJoin = assigneeId ? 'task_assignees!inner(member_id)' : 'task_assignees(member_id)';
  let query = supabase.from('tasks').select(`
    *,
    ${assigneeJoin},
    comments:task_comments(id, task_id, user_id, text, created_at),
    criteria:task_acceptance_criteria(id, task_id, criterion, satisfied, sort_order),
    task_dependencies!task_dependencies_task_id_fkey(blocked_by_task_id)
  `, { count: 'exact' })
    .is('deleted_at', null)
    .is('comments.deleted_at', null);
  if (!accessAllows(access, 'projects.read_all', 'api')) {
    if (access.project_ids.length === 0) return paginated([], { page, limit, total: 0 });
    query = query.in('project_id', access.project_ids);
  }
  // Tasks of a project in Trash went to Trash with it.
  const trashed = await trashedProjectIds(supabase);
  if (trashed.length) query = query.not('project_id', 'in', postgrestList(trashed));
  // And a parent's subtasks went with it.
  const hiddenSubtasks = await hiddenSubtaskIds(supabase);
  if (hiddenSubtasks.length) query = query.not('id', 'in', postgrestList(hiddenSubtasks));

  if (status) query = query.eq('status', status);
  if (priority) query = query.eq('priority', priority);
  if (projectId) query = query.eq('project_id', projectId);
  // Projects only hides the home project's tasks too (kept, back when it shows), unless that project is asked for.
  if (!projectId) {
    const hiddenHome = await hiddenHomeProjectId(supabase);
    if (hiddenHome) query = query.neq('project_id', hiddenHome);
  }
  if (assigneeId) query = query.eq('task_assignees.member_id', assigneeId);
  const taskType = searchParams.get('task_type');
  if (taskType) query = query.eq('task_type', taskType);
  const aiReadiness = searchParams.get('ai_readiness');
  if (aiReadiness === 'ai_ready' || aiReadiness === 'needs_spec' || aiReadiness === 'human_only') {
    query = query.eq('ai_readiness', aiReadiness);
  }
  // A parent's subtasks, or only top-level tasks.
  const parentTaskId = searchParams.get('parent_task_id');
  if (parentTaskId) query = query.eq('parent_task_id', parentTaskId);
  if (searchParams.get('top_level') === 'true') query = query.is('parent_task_id', null);
  const goalId = searchParams.get('project_goal_id');
  if (goalId) query = query.eq('project_goal_id', goalId);
  // An initiative's tasks (subtasks included: they share it). "none": tasks in no initiative.
  const initiativeId = searchParams.get('initiative_id');
  if (initiativeId === 'none') query = query.is('initiative_id', null);
  else if (initiativeId) {
    if (!UUID.test(initiativeId)) throw badRequest('initiative_id must be a uuid, or none');
    query = query.eq('initiative_id', initiativeId);
  }
  if (search) {
    const s = sanitizeSearch(search);
    query = query.or(`title.ilike.%${s}%,description.ilike.%${s}%`);
  }

  const { data, count, error } = await readPage(query
    .order(sort, { ascending: order })
    .order('id'), { offset, limit });

  if (error) {
    if (initiativeId && missingInitiativesSchema(error)) throw initiativesMigrationPending();
    throw error;
  }

  // A blocker in Trash blocks nothing (its dependency row waits for a restore).
  const liveBlockers = await liveTaskIds(supabase, (data || []).flatMap((t: { task_dependencies?: { blocked_by_task_id: string }[] | null }) =>
    (t.task_dependencies || []).map((d) => d.blocked_by_task_id)));
  const subtasks = await subtaskSummaries(supabase, (data || []).map((t: { id: string }) => t.id));
  const tasks = (data || []).map((t: any) => ({
    ...t,
    assignee_ids: (t.task_assignees || []).map((ta: any) => ta.member_id),
    subtasks: subtasks.get(t.id) ?? [],
    comments: (t.comments || []).sort((a: any, b: any) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    ),
    acceptance_criteria: (t.criteria || []).sort((a: any, b: any) => a.sort_order - b.sort_order),
    blocked_by_ids: (t.task_dependencies || []).map((d: any) => d.blocked_by_task_id).filter((id: string) => liveBlockers.has(id)),
    criteria: undefined,
    task_dependencies: undefined,
    task_assignees: undefined,
  }));

  return paginated(tasks, { page, limit, total: count || 0 });
}, { permission: 'tasks.read' });

// 201 with the new task; 200 with an open task that already held the
// dedupe_key (deduplicated: true); 202 with a task suggestion for an agent
// whose new tasks need approval (needs_approval: true).
export const POST = withApi(async (ctx) => {
  const { status, data } = await createTaskWithRules(ctx, '/api/v1/tasks');
  return success(data, status);
}, { schema: createApiTaskSchema, permission: 'tasks.create' });
