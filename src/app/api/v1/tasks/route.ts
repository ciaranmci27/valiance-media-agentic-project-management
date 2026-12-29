import { withDelayNotes } from '@/lib/api/task-delays';
import { withApi } from '@/lib/api/middleware';
import { paginated, success } from '@/lib/api/response';
import { createApiTaskSchema, TEXT_MAX } from '@/lib/schemas';
import { parsePagination, sanitizeSearch, validateSort, readPage } from '@/lib/api/pagination';
import { accessAllows } from '@/lib/api/access';
import { createTaskWithRules } from '@/lib/api/create-task';
import { liveTaskIds } from '@/lib/api/task-guards';
import { subtaskSummaries } from '@/lib/api/subtasks';
import { projectSectionNames } from '@/lib/api/project-sections';
import { hiddenSubtaskIds, postgrestList, trashedProjectIds } from '@/lib/supabase/trash';
import { badRequest } from '@/lib/api/errors';
import { projectSectionsMigrationPending, missingProjectSectionsSchema } from '@/lib/api/project-sections';
import { hiddenHomeProjectId } from '@/lib/api/home-project';
import { recordPilotLookup } from '@/lib/api/assistant-pilot';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const GET = withApi(async ({ supabase, searchParams, access, scopes, teamMemberId, principalPersonal, assistantActions, headers, apiKeyId, principalId }) => {
  const { page, limit, offset } = parsePagination(searchParams);
  const sort = validateSort('tasks', searchParams.get('sort'));
  const order = searchParams.get('order') === 'asc';
  const search = searchParams.get('search');
  const tag = searchParams.get('tag')?.trim();
  if (tag !== undefined && (!tag || tag.length > TEXT_MAX.tag || tag.includes('\0') || searchParams.getAll('tag').length !== 1)) {
    throw badRequest(`tag must be a single label of 1 to ${TEXT_MAX.tag} characters`);
  }
  const status = searchParams.get('status');
  const priority = searchParams.get('priority');
  const projectId = searchParams.get('project_id');
  const assigneeId = searchParams.get('assignee_id');
  const list = async (rows: unknown[], total: number) => {
    const response = paginated(rows, { page, limit, total });
    const message = principalPersonal && headers.get('X-PM-Chat-Message-Id');
    if (message && assistantActions?.includes('tasks.read')) {
      // A failed setup receipt must never turn a successful task read into an error.
      await recordPilotLookup(supabase, access.member_id, principalId, apiKeyId, message)
        .catch(() => console.error('[assistant] Could not confirm the setup task lookup.'));
    }
    return response;
  };

  const dispatch = searchParams.get('dispatch_for');
  if (dispatch !== null && (!UUID.test(dispatch) || searchParams.size !== 1)) {
    throw badRequest('dispatch_for must be a single member uuid, without other filters');
  }
  const allProjects = accessAllows(access, 'projects.read_all', 'api');
  if (!allProjects && access.project_ids.length === 0) {
    return dispatch ? success({ in_review: [], in_progress: [], todo: [] }) : list([], 0);
  }
  // Both list forms exclude trashed projects and children of trashed parents.
  // The home project stays hidden in projects-only mode unless explicitly requested.
  const [trashed, hiddenSubtasks, hiddenHome] = await Promise.all([
    trashedProjectIds(supabase), hiddenSubtaskIds(supabase), projectId ? null : hiddenHomeProjectId(supabase),
  ]);
  const visible = <T extends string>(fields: T) => {
    let query = supabase.from('tasks').select(fields, dispatch ? {} : { count: 'exact' }).is('deleted_at', null);
    if (!allProjects) query = query.in('project_id', access.project_ids);
    if (trashed.length) query = query.not('project_id', 'in', postgrestList(trashed));
    if (hiddenSubtasks.length) query = query.not('id', 'in', postgrestList(hiddenSubtasks));
    if (hiddenHome) query = query.neq('project_id', hiddenHome);
    return query;
  };

  if (dispatch) {
    // Preserve each queue's own first page even if another queue fills up.
    const queue = async (state: 'in_review' | 'in_progress' | 'todo') => {
      const fields = 'id,updated_at,status,title,ai_readiness';
      const tasks = state === 'in_review' ? visible(fields)
        : visible(`${fields},task_assignees!inner(member_id)`).eq('task_assignees.member_id', dispatch);
      const { data, error } = await tasks.eq('status', state)
        .order('created_at', { ascending: false }).order('id').limit(100);
      if (error) throw error;
      return (data || []).map(({ id, updated_at, status, title, ai_readiness }) => ({ id, updated_at, status, title, ai_readiness }));
    };
    const [in_review, in_progress, todo] = await Promise.all([queue('in_review'), queue('in_progress'), queue('todo')]);
    return success({ in_review, in_progress, todo });
  }

  // Use !inner join when filtering by assignee so count is accurate
  const assigneeJoin = assigneeId ? 'task_assignees!inner(member_id)' : 'task_assignees(member_id)';
  const includeComments = !principalPersonal || assistantActions?.includes('comments.read');
  const fields = `*,${assigneeJoin},
    criteria:task_acceptance_criteria(id, task_id, criterion, satisfied, sort_order),
    task_dependencies!task_dependencies_task_id_fkey(blocked_by_task_id)` as const;
  let query = includeComments
    ? visible(`${fields},comments:task_comments(id, task_id, user_id, text, created_at)`).is('comments.deleted_at', null)
    : visible(fields);

  // Supabase joins array items with commas. Quote this single Postgres
  // element explicitly so commas, braces, quotes and backslashes stay text.
  if (tag) query = query.contains('tags', `{"${tag.replace(/["\\]/g, '\\$&')}"}`);
  if (status) query = query.eq('status', status);
  if (priority) query = query.eq('priority', priority);
  if (projectId) query = query.eq('project_id', projectId);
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
  // A section's tasks (subtasks included: they share it). "none": tasks in no section.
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
    if (initiativeId && missingProjectSectionsSchema(error)) throw projectSectionsMigrationPending();
    throw error;
  }

  // A blocker in Trash blocks nothing (its dependency row waits for a restore).
  const liveBlockers = await liveTaskIds(supabase, (data || []).flatMap((t: { task_dependencies?: { blocked_by_task_id: string }[] | null }) =>
    (t.task_dependencies || []).map((d) => d.blocked_by_task_id)));
  const subtasks = await subtaskSummaries(supabase, (data || []).map((t: { id: string }) => t.id));
  const sections = await projectSectionNames(supabase, data || []);
  type TaskRow = {
    id: string;
    initiative_id?: string | null;
    task_assignees?: { member_id: string }[];
    comments?: { created_at: string }[];
    criteria?: { sort_order: number }[];
    task_dependencies?: { blocked_by_task_id: string }[];
  };
  const tasks = (data || []).map((t: TaskRow) => ({
    ...t,
    initiative_name: t.initiative_id ? sections.get(t.initiative_id) ?? null : null,
    assignee_ids: (t.task_assignees || []).map((ta) => ta.member_id),
    subtasks: subtasks.get(t.id) ?? [],
    comments: includeComments ? (t.comments || []).sort((a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    ) : undefined,
    acceptance_criteria: (t.criteria || []).sort((a, b) => a.sort_order - b.sort_order),
    blocked_by_ids: (t.task_dependencies || []).map((d) => d.blocked_by_task_id).filter((id: string) => liveBlockers.has(id)),
    criteria: undefined,
    task_dependencies: undefined,
    task_assignees: undefined,
  }));

  return list(await withDelayNotes(supabase, { memberId: teamMemberId, access, scopes }, tasks), count || 0);
}, { permission: 'tasks.read' });

// 201 with the new task; 200 with an open task that already held the
// dedupe_key (deduplicated: true); 202 with a task suggestion for an agent
// whose new tasks need approval (needs_approval: true).
export const POST = withApi(async (ctx) => {
  const { status, data } = await createTaskWithRules(ctx, '/api/v1/tasks');
  return success(data, status);
}, { schema: createApiTaskSchema, permission: 'tasks.create' });
