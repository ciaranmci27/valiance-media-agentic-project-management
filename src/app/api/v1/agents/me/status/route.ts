import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assistantMcpSupport } from '@/lib/mcp/assistant-support';
import { readRoutines } from '@/lib/assistant-routines';
import { actionHelp } from '@/lib/api/assistant-management';
import { missingAssistantColumns } from '@/lib/api/assistant-schema';
import { keyAssistantPolicy } from '@/lib/api/assistant-access';
import { loadAgentStatus } from '@/lib/api/agent-status';
import { autonomyStatus } from '@/lib/api/autonomy';
import { openWorkProjects, projectBlockers, workNeedsTimer } from '@/lib/api/readiness';
import { badRequest } from '@/lib/api/errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const dynamic = 'force-dynamic';

/**
 * May the calling agent start work now? Check it before each turn: paused
 * (the workspace pause, or the agent's own), the budget this period (spend
 * by the shared rule, the caps, exceeded) and its limits. Skip the turn when
 * can_start_work is false; personal assistants require a fresh decision for each action. Pause
 * and budget only refuse calls into this app, so an agent that works in
 * another system needs this to stop there too. Never cached.
 *
 * blockers lists what in the app would stop its work before it starts
 * (time_tracking_off: a project that tracks no time while its work needs a
 * timer), on the projects of its open work; with project_id or task_id, on
 * that project alone, and can_start_work is false (skip_reason
 * time_tracking_off) while one stands.
 *
 * autonomy (agents): its level, the classes it asks for (asks_for) and
 * outside_content_until; a write in one of those classes answers 202
 * awaiting_approval and waits on a person.
 *
 * Permission: any API scope the key carries and its member holds, so a key
 * with only agent_activity.write reads it. A paused agent reads it too.
 */
export const GET = withApi(async ({ supabase, teamMemberId, access, scopes, searchParams, principalPersonal, apiKeyId, permissions }) => {
  const status = await loadAgentStatus(supabase, teamMemberId);
  const projectParam = searchParams.get('project_id');
  const taskParam = searchParams.get('task_id');
  if ((projectParam && !UUID.test(projectParam)) || (taskParam && !UUID.test(taskParam))) throw badRequest('project_id and task_id are uuids');
  let projectId = projectParam;
  if (taskParam) {
    const { data } = await supabase.from('tasks').select('project_id').eq('id', taskParam).is('deleted_at', null).maybeSingle();
    projectId = (data as { project_id?: string } | null)?.project_id ?? projectId;
  }
  const needsTimer = workNeedsTimer(access, scopes);
  const asked = projectId ? [projectId].filter((id) => access.api_permissions.includes('*') || access.api_permissions.includes('projects.read_all') || access.project_ids.includes(id)) : null;
  status.blockers = status.agent && needsTimer
    ? await projectBlockers(supabase, asked ?? await openWorkProjects(supabase, teamMemberId), needsTimer)
    : [];
  if (asked && status.blockers.length && status.can_start_work) {
    status.can_start_work = false;
    status.skip_reason = status.blockers[0].reason;
  }
  if (status.agent) status.autonomy = await autonomyStatus(supabase, teamMemberId);
  const personal = async () => {
    const [policy, tools, choices] = await Promise.all([
      keyAssistantPolicy(supabase, access, { id: apiKeyId, scopes, readOnly: permissions === 'read_only' }, { running: status.can_start_work }),
      assistantMcpSupport(supabase, teamMemberId),
      supabase.from('assistant_preferences').select('routines').eq('agent_id', teamMemberId)
        .eq('routine_person_id', access.principal_id).maybeSingle(),
    ]);
    // Do not advertise stock registration or settings links before this
    // installation can store them. Existing calls retain their own actions.
    if (missingAssistantColumns(choices.error)) return { ...policy.access, routines: [], help: [] };
    if (choices.error) throw choices.error;
    const help = status.can_start_work
      ? await actionHelp(supabase, access, { id: apiKeyId, scopes, readOnly: permissions === 'read_only' }, policy)
      : [];
    return { ...policy.access, ...tools, help, routines: readRoutines(choices.data?.routines) };
  };
  const response = success(principalPersonal ? { ...status, assistant_access: await personal() } : status);
  response.headers.set('Cache-Control', 'no-store');
  return response;
}, { permission: [...API_ENDPOINT_PERMISSIONS] });
