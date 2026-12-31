import { agentLimitsRow, applyNewAgentLimits, loadLimitState, setAgentLimits } from './agent-limits';
import { insertAuditRows } from './audit';
import { endedCompanyMoveIssue, fitAiServerKeysTo, planAiServerMove } from './ai-server';
import { currentAiSetup, currentAuditVia } from './request-context';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomBytes } from 'node:crypto';
import { API_ENDPOINT_PERMISSION_SET, apiScopesFor, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { CHAT_POWERS, withChatPowers, type AgentChatState } from '@/lib/agent-chat';
import { agentRulesOf, type AgentRules } from '@/lib/agent-rules';
import { buildConnectInfo, type ConnectInfo } from '@/lib/agent-connect';
import type { AgentOwner, ProjectAgentAssignment } from '@/lib/project-agents';
import { rulesColumnsFrom, type AgentKeyInput, type HireAgent, type PatchAgent } from '@/lib/schemas/agent-workspaces';
import type { AgentRunSummary } from '@/lib/agent-runs';
import { accessAllows, accessAllowsProject, resolveMemberAccess } from './access';
import {
  addOwners,
  agentsOwnedBy,
  callerChannel,
  callerHolds,
  checkOwnerIds,
  profileOwnership,
  ownersOf,
  ownerGroupsOf,
  addOwnerGroups,
  checkOwnerGroupIds,
  setOwnerGroups,
  requireManageAgent,
  setOwners,
  type AgentCaller,
} from './agent-owners';
import { agentRulesColumns } from './agent-rules';
import { agentChatState, assertChatCanOpen, assertMaySetChat, setAgentChat } from './agent-chat';
import { presentStoredRuns } from './agent-runs';
import { checkKeyGrant, createAgentMember, grantableScopes, insertApiKey, memberApiKeys, type Granter } from './agent-setup';
import { AGENT_HIRE_ENDPOINT, appliedTemplateKey, appliedTemplateKeys, recordTemplateKey } from './agent-context';
import { agentTemplateRegistry, assertKnownAgentProfile } from './agent-registries';
import { addAgentScopeGrants, agentScopesBeyondRole, assertMayGiveAgentScopes, mayGiveAgentScopes, removeAgentScopeGrants } from './agent-scope-grants';
import { liveInstances } from './agent-instances';
import { keyReplacements } from './key-replace';
import { revokeKeyTree } from './key-revoke';
import { listWebhookEndpoints, type PublicWebhookEndpoint } from './webhook-endpoints';
import {
  canGrantProjectAccess,
  ensureProjectAccess,
  projectAccessNeeded,
  listAgentAssignments,
  migrationPending,
  newAssignmentRow,
  presentAssignments,
  PROJECT_AGENT_COLUMNS,
  requireTemplate,
} from './project-agents';
import { agentColors } from './agent-colors';
import { requireAgentsEnabled } from './agents';
import { agentHistory } from './agent-retire';
import { loadAgentAccess } from './agent-access';
import { audienceSummaries, audienceWords, writeManagersOnlyAudience, type AudienceSummary } from './agent-hierarchy';
import { readAll } from './read-all';
import { ApiError, forbidden, notFound } from './errors';
import { isGuestReader } from '@/lib/team/guest-reach';
import { capSetupScopes, recordSetupConfirm, unrecordedConfirm, type NeedsOwnerConfirm } from './ai-setup-guard';
import { readPage } from './pagination';
import { assertPersonCaller } from './people-only';
import { loadCopiesState } from './agent-copies';

/**
 * The agents as people manage them: the list, one agent's profile, edits,
 * keys, and hiring an agent in one call. The session routes
 * (/api/workspace/agents) and the v1 API share these, so both apply the same
 * rules: the setup API's (agent-setup.ts) for anything that grants, and
 * canManageAgent (agent-owners.ts) for edits.
 *
 * Hiring (Owner only) makes the agent with no sign-in, applies its
 * template's role, profile and rules, makes the hirer (and anyone named) its
 * owners, gives it access to its projects and assigns it there with settings
 * checked against the template, can make a key (its secret in that answer
 * only), and answers how its host connects. Everything is checked before the
 * first write; a failure after one undoes what the call made (the key
 * revoked, assignments, owners and project access it added removed, the
 * agent suspended) and answers what stays, as an agent import does.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

/** A signed-in member as a caller of these functions, and as the setup API's granter. */
export function sessionCaller(memberId: string, access: AccessContext): { caller: AgentCaller; granter: Granter } {
  return {
    caller: { memberId, access, scopes: null },
    // From the screens, a key may carry what the signed-in member holds on the api channel, as in Settings.
    granter: { memberId, access, scopes: apiScopesFor(access) },
  };
}

const MEMBER_LIST_COLUMNS = 'id, name, avatar, title, description, agent_role, agent_profile, status, created_at';

const missingSchema = (error: { code?: string; message?: string } | null) =>
  !!error && (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(error.code ?? '') || /agent_role|description|project_agent_counts|schema cache/.test(error.message ?? ''));

// ── The list ────────────────────────────────────────────────────────────

export interface AgentFilters {
  role?: string | null;
  /** 'me' or a member id: agents that member owns. */
  owner?: string | null;
  template?: string | null;
  project?: string | null;
  status?: string | null;
  search?: string | null;
  /**
   * People's personal agents: left out by default (they have their own list,
   * /assistants), included, or only them.
   */
  personal?: 'exclude' | 'include' | 'only' | null;
  offset: number;
  limit: number;
}

export function agentFiltersFrom(searchParams: URLSearchParams): Omit<AgentFilters, 'offset' | 'limit'> {
  const status = searchParams.get('status');
  if (status && !['active', 'suspended'].includes(status)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'status is active or suspended', { reason: 'invalid_filter' });
  }
  const personal = searchParams.get('personal');
  if (personal && !['exclude', 'include', 'only'].includes(personal)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'personal is exclude, include or only', { reason: 'invalid_filter' });
  }
  return {
    personal: personal as AgentFilters['personal'],
    role: searchParams.get('role'),
    owner: searchParams.get('owner'),
    template: searchParams.get('template'),
    project: searchParams.get('project') ?? searchParams.get('project_id'),
    status,
    search: searchParams.get('search'),
  };
}

export interface AgentListItem {
  id: string;
  name: string;
  title: string | null;
  description: string | null;
  avatar_url: string | null;
  status: 'active' | 'suspended';
  agent_role: string | null;
  agent_profile: string;
  template_key: string | null;
  owners: AgentOwner[];
  /** Groups that own it beside its people (any member manages it). */
  owner_groups: { id: string; name: string }[];
  /** Up to 50 of the projects it is assigned to (pm.project_agents), that the viewer reaches. */
  project_ids: string[];
  /** Up to 50 of the live projects it is a member of (pm.project_members, its project access), that the viewer reaches. */
  access_project_ids: string[];
  /** Every live project it is a member of, those the viewer cannot reach counted too. */
  access_total: number;
  assignments: { active: number; total: number };
  health: Row | null;
  current_run: AgentRunSummary | null;
  created_at: string;
  /** The company agent it works under (its orchestrator); null at the top or outside the chart. */
  orchestrator_id: string | null;
  /** People may use it directly; false: only through its orchestrator. */
  reachable_directly: boolean;
  /** Work given to it waits for one of its managers to approve. */
  ask_first: boolean;
  /** Who can use it, in words (its own audience; get_agent_access adds what its orchestrators limit). */
  audience_summary: AudienceSummary;
}

/** Ids listed per agent in a list read; the rest are counted. */
export const AGENT_LIST_PROJECT_IDS = 50;

interface MemberProject { id: string; name: string; status: string }

/**
 * The live projects each agent is a member of (its project access), in one
 * read for many agents: the ones the viewer reaches, and the total with the
 * rest counted, never named. The list and an agent's profile both read it.
 */
export async function memberProjectAccess(service: SupabaseClient, viewer: AgentCaller, agentIds: string[]): Promise<Map<string, { visible: MemberProject[]; total: number }>> {
  const out = new Map<string, { visible: MemberProject[]; total: number }>();
  for (const id of agentIds) out.set(id, { visible: [], total: 0 });
  if (agentIds.length === 0) return out;
  // Paged: 200 agents on a few projects each pass the 1000 rows one response holds.
  const rows = await readAll<unknown>((from, to) => service
    .from('project_members')
    .select('member_id, project_id, project:projects!inner(id, name, status)')
    .in('member_id', agentIds)
    .is('project.deleted_at', null)
    .order('member_id')
    .order('project_id')
    .range(from, to));
  const channel = callerChannel(viewer);
  for (const row of rows as { member_id: string; project: MemberProject | MemberProject[] }[]) {
    const project = Array.isArray(row.project) ? row.project[0] : row.project;
    const entry = out.get(row.member_id);
    if (!project || !entry) continue;
    entry.total += 1;
    if (accessAllowsProject(viewer.access, project.id, channel)) entry.visible.push({ id: project.id, name: project.name, status: project.status });
  }
  for (const entry of out.values()) entry.visible.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_MATCH = ['00000000-0000-0000-0000-000000000000'];

/**
 * Agents by name, paged, each with its owners, template, live health,
 * current run and assignment counts. A fixed number of reads per page,
 * however many agents: the filters narrow by id first, then one read each
 * for health, running runs, owners, counts and templates.
 */
export async function listAgents(service: SupabaseClient, viewer: AgentCaller, filters: AgentFilters): Promise<{ rows: AgentListItem[]; total: number }> {
  requireAgentsEnabled(viewer.access);
  // A guest (a client), or an agent acting for one, never sees the company's agents, on any channel.
  if (isGuestReader(viewer.access)) throw forbidden('Guests do not see the agents');
  const scope: { ids: string[] | null } = { ids: null };
  const narrow = (next: string[]) => { scope.ids = scope.ids === null ? next : scope.ids.filter((id) => next.includes(id)); };
  if (filters.owner) {
    const owner = filters.owner === 'me' ? viewer.memberId : filters.owner;
    if (!UUID.test(owner)) throw new ApiError(422, 'VALIDATION_ERROR', 'owner is me or a team member id', { reason: 'invalid_filter' });
    narrow(await agentsOwnedBy(service, owner));
  }
  if (filters.project || filters.template) {
    const rows = await readAll<{ agent_id: string }>((from, to) => {
      let query = service.from('project_agents').select('agent_id, id');
      if (filters.project) query = query.eq('project_id', filters.project);
      if (filters.template) query = query.eq('template_key', filters.template);
      return query.order('id').range(from, to);
    }).catch((error) => { throw missingSchema(error) ? migrationPending() : error; });
    narrow([...new Set(rows.map((row) => row.agent_id))]);
  }

  const personal = filters.personal ?? 'exclude';
  const page = (byPersonal: boolean) => {
    let query = service.from('team_members').select(MEMBER_LIST_COLUMNS, { count: 'exact' }).eq('role', 'agent');
    if (scope.ids !== null) query = query.in('id', scope.ids.length ? scope.ids : NO_MATCH);
    if (filters.role) query = query.eq('agent_role', filters.role);
    if (filters.status) query = query.eq('status', filters.status);
    if (filters.search) {
      const term = filters.search.replace(/[,().%*\\]/g, '').trim();
      if (term) query = query.ilike('name', `%${term}%`);
    }
    if (byPersonal && personal === 'exclude') query = query.is('delegate_of', null);
    if (byPersonal && personal === 'only') query = query.not('delegate_of', 'is', null);
    return readPage(query.order('name').order('id'), filters);
  };
  let { data, error, count } = await page(personal !== 'include');
  // Before 20261124001300 there are no personal agents: every agent is shared.
  if (error && personal !== 'include' && /delegate_of/.test(error.message ?? '')) {
    if (personal === 'only') return { rows: [], total: 0 };
    ({ data, error, count } = await page(false));
  }
  if (missingSchema(error)) throw migrationPending();
  if (error) throw error;
  const members = (data ?? []) as unknown as Row[];
  const pageIds = members.map((member) => member.id as string);
  if (pageIds.length === 0) return { rows: [], total: count ?? 0 };

  const [health, runs, owners, counts, templates, access, ownerGroups, chart, audiences] = await Promise.all([
    service.from('agent_health').select('*').in('member_id', pageIds)
      .then(({ data: rows }) => new Map(((rows ?? []) as Row[]).map((row) => [row.member_id as string, row]))),
    service.from('agent_runs').select('*').in('agent_id', pageIds).eq('status', 'running').order('started_at', { ascending: false }).limit(pageIds.length * 3)
      .then(async ({ data: rows, error: runsError }) => {
        if (runsError) return new Map<string, AgentRunSummary>();
        const newest = new Map<string, Row>();
        for (const row of (rows ?? []) as Row[]) if (!newest.has(row.agent_id)) newest.set(row.agent_id, row);
        const presented = await presentStoredRuns(service, [...newest.values()]);
        return new Map(presented.filter((run) => run.status === 'running').map((run) => [run.agent_id, run]));
      }),
    ownersOf(service, pageIds),
    service.from('project_agent_counts').select('agent_id, active, total, project_ids').in('agent_id', pageIds)
      .then(({ data: rows }) => new Map(((rows ?? []) as Row[]).map((row) => [row.agent_id as string, row]))),
    appliedTemplateKeys(service, pageIds),
    memberProjectAccess(service, viewer, pageIds),
    ownerGroupsOf(service, pageIds),
    loadAgentAccess(service, pageIds),
    audienceSummaries(service, pageIds),
  ]);

  const reachAll = accessAllows(viewer.access, 'projects.read_all', viewer.scopes === null ? 'app' : 'api');
  const reach = new Set(viewer.access.project_ids);
  // A run shows only to someone who may read it (runsVisibleTo); an agent's owners manage it.
  const ownedByViewer = new Set(pageIds.filter((id) => (owners.get(id) ?? []).some((owner) => owner.id === viewer.memberId)));
  const seenRuns = await runsVisibleTo(service, viewer, [...runs.values()], ownedByViewer);
  return {
    rows: members.map((member): AgentListItem => {
      const counted = counts.get(member.id);
      return {
        id: member.id,
        name: member.name,
        title: member.title ?? null,
        description: member.description ?? null,
        avatar_url: member.avatar || null,
        status: member.status,
        agent_role: member.agent_role ?? null,
        agent_profile: member.agent_profile ?? 'generic',
        template_key: templates.get(member.id) ?? null,
        owners: owners.get(member.id) ?? [],
        owner_groups: ownerGroups.get(member.id) ?? [],
        project_ids: ((counted?.project_ids ?? []) as string[]).filter((id) => reachAll || reach.has(id)),
        access_project_ids: (access.get(member.id)?.visible ?? []).slice(0, AGENT_LIST_PROJECT_IDS).map((project) => project.id),
        access_total: access.get(member.id)?.total ?? 0,
        assignments: { active: counted?.active ?? 0, total: counted?.total ?? 0 },
        health: health.get(member.id) ?? null,
        current_run: (() => {
          const run = runs.get(member.id);
          return run && seenRuns.has(run.id) ? run : null;
        })(),
        created_at: member.created_at,
        orchestrator_id: chart.get(member.id)?.orchestrator_id ?? null,
        reachable_directly: chart.get(member.id)?.reachable_directly ?? true,
        ask_first: chart.get(member.id)?.ask_first ?? false,
        audience_summary: chart.get(member.id)?.delegate_of
          ? { limited: true, words: 'Only its person' }
          : audiences.get(member.id) ?? audienceWords([]),
      };
    }),
    total: count ?? members.length,
  };
}

/**
 * The runs (an agent's current one) the viewer may see: a run names its task
 * and title and carries its cost, so it follows what the viewer may read.
 * agents.manage sees every run (as the agent_runs row policy); otherwise a
 * run on a task shows only to someone who can read that task (as task reads
 * carry its latest run), one on a project with no task to someone who reads
 * that project's tasks, and one on neither only to the agent itself and its
 * managers (`managedAgentIds`). Answers the visible run ids.
 */
export async function runsVisibleTo(
  service: SupabaseClient,
  viewer: AgentCaller,
  runs: AgentRunSummary[],
  managedAgentIds: ReadonlySet<string> = new Set(),
): Promise<Set<string>> {
  if (callerHolds(viewer, 'agents.manage')) return new Set(runs.map((run) => run.id));
  const channel = callerChannel(viewer);
  const readsAll = accessAllows(viewer.access, 'tasks.read', channel);
  const readsAssigned = accessAllows(viewer.access, 'tasks.read_assigned', channel);
  const taskIds = [...new Set(runs.map((run) => run.task_id).filter((id): id is string => !!id))];
  const tasks = new Map<string, { project_id: string; created_by: string | null; assignees: string[] }>();
  if (taskIds.length > 0 && (readsAll || readsAssigned)) {
    const { data, error } = await service.from('tasks')
      .select('id, project_id, created_by, task_assignees(member_id)')
      .in('id', taskIds)
      .is('deleted_at', null);
    if (error) throw error;
    for (const row of (data ?? []) as { id: string; project_id: string; created_by: string | null; task_assignees: { member_id: string }[] | null }[]) {
      tasks.set(row.id, { project_id: row.project_id, created_by: row.created_by, assignees: (row.task_assignees ?? []).map((a) => a.member_id) });
    }
  }
  const visible = new Set<string>();
  for (const run of runs) {
    if (run.agent_id === viewer.memberId || managedAgentIds.has(run.agent_id)) {
      visible.add(run.id);
      continue;
    }
    if (run.task_id) {
      const task = tasks.get(run.task_id);
      if (!task || !accessAllowsProject(viewer.access, task.project_id, channel)) continue;
      if (readsAll || (readsAssigned && (task.created_by === viewer.memberId || task.assignees.includes(viewer.memberId)))) visible.add(run.id);
      continue;
    }
    if (run.project_id && readsAll && accessAllowsProject(viewer.access, run.project_id, channel)) visible.add(run.id);
  }
  return visible;
}

/** The role labels in use, by how many agents carry each, most first. */
export async function agentRoles(service: SupabaseClient): Promise<{ roles: string[]; counts: Record<string, number> }> {
  let rows: { agent_role: string }[];
  try {
    rows = await readAll<{ agent_role: string }>((from, to) => service.from('team_members').select('id, agent_role').eq('role', 'agent')
      .not('agent_role', 'is', null).order('id').range(from, to));
  } catch (error) {
    if (missingSchema(error as { code?: string; message?: string })) return { roles: [], counts: {} };
    throw error;
  }
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.agent_role] = (counts[row.agent_role] ?? 0) + 1;
  const roles = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  return { roles, counts };
}

// ── One agent ───────────────────────────────────────────────────────────

async function loadAgentRow(service: SupabaseClient, agentId: string): Promise<Row> {
  const { data, error } = await service.from('team_members').select('*').eq('id', agentId).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Agent');
  const row = data as Row;
  if (row.role !== 'agent') throw new ApiError(422, 'VALIDATION_ERROR', `${row.name} is not an agent`, { reason: 'agents_only' });
  return row;
}

function agentView(row: Row) {
  return {
    id: row.id as string,
    name: row.name as string,
    title: (row.title as string | null) ?? null,
    description: (row.description as string | null) ?? null,
    avatar_url: (row.avatar as string) || null,
    status: row.status as 'active' | 'suspended',
    agent_role: (row.agent_role as string | null) ?? null,
    agent_profile: (row.agent_profile as string) ?? 'generic',
    created_at: row.created_at as string,
    /** When it was paused (reads, heartbeats and telemetry only); null while it works. */
    paused_at: (row.agent_paused_at as string | null | undefined) ?? null,
    /** Copies of it that may hold work at once (1 on a database before the setting). */
    max_copies: Number(row.agent_max_copies ?? 1) || 1,
    /** Its chat replies show as they are written in Telegram, Slack and Discord (true on a database before the setting). */
    stream_replies: row.agent_stream_replies !== false,
    /** When it was retired (it is suspended too); null while it is not, or on a database before retiring. */
    retired_at: (row.retired_at as string | null | undefined) ?? null,
    /** Runs on the AI server, which collects its key (false on a database before it). */
    runtime_hosted: row.runtime_hosted === true,
    /** Its own model on the AI server; null: it follows the AI server's model (and on a database before the setting). */
    runtime_model: (row.runtime_model as string | null | undefined) ?? null,
  };
}

export const AGENT_DETAIL_ASSIGNMENTS = 500;

/** An agent's rules as the screens read them, with its escalation group when it has one. */
function rulesWithGroup(row: Row): AgentRules & { agent_escalate_to_group: string | null } {
  return {
    ...agentRulesOf(row as Partial<Record<keyof AgentRules, unknown>>),
    agent_escalate_to_group: typeof row.agent_escalate_to_group === 'string' ? row.agent_escalate_to_group : null,
  };
}

/**
 * One agent as the viewer may see it: who it is, its rules, live health and
 * current run, its assignments on projects the viewer reaches, its owners,
 * its keys (never a secret; with api_keys.manage_all) and webhooks (with
 * webhooks.manage), whether the viewer may manage it and whether they own it
 * (is_owner, in person or through a group). Parts left out are
 * named in omitted.
 */
export async function agentDetail(service: SupabaseClient, viewer: AgentCaller, agentId: string) {
  requireAgentsEnabled(viewer.access);
  const row = await loadAgentRow(service, agentId);
  const canKeys = callerHolds(viewer, 'api_keys.manage_all');
  const canHooks = callerHolds(viewer, 'webhooks.manage');
  const omitted: string[] = [];
  if (!canKeys) omitted.push('keys');
  if (!canHooks) omitted.push('webhooks');
  // A personal agent works for one person (team_members.delegate_of): its keys are theirs to make, its escalation theirs.
  const delegateId = typeof row.delegate_of === 'string' ? row.delegate_of : null;
  const companyOwner = viewer.access.role === 'owner' && !delegateId;
  // The profile and its current run must agree on ownership, including group membership.
  const management = profileOwnership(service, viewer, agentId);
  const keyRead = canKeys ? memberApiKeys(service, agentId) : Promise.resolve(null);
  const [
    health, run, assignments, owners, keys, webhooks, templateKey, access, { canManage, isOwner, ownerGroups },
    limitState, person, heldScopes, audiences, colors, pool, copies, history, origins, moveIssue, chat,
  ] = await Promise.all([
    service.from('agent_health').select('*').eq('member_id', agentId).maybeSingle().then(({ data }) => (data as Row | null) ?? null),
    service.from('agent_runs').select('*').eq('agent_id', agentId).eq('status', 'running').order('started_at', { ascending: false }).limit(1)
      .then(async ({ data, error }) => {
        if (error || !data?.length) return null;
        const [summary] = await presentStoredRuns(service, data as Row[]);
        if (summary?.status !== 'running') return null;
        const managed = (await management).canManage ? new Set([agentId]) : undefined;
        const visible = await runsVisibleTo(service, viewer, [summary], managed);
        return visible.has(summary.id) ? summary : null;
      }),
    listAgentAssignments(service, viewer, agentId, { offset: 0, limit: AGENT_DETAIL_ASSIGNMENTS }).catch((error) => {
      if (error instanceof ApiError && error.statusCode === 503) return { rows: [] as ProjectAgentAssignment[], total: 0, hidden_count: 0 };
      throw error;
    }),
    ownersOf(service, [agentId]).then((map) => map.get(agentId) ?? []),
    keyRead,
    canHooks ? listWebhookEndpoints(service, { memberId: agentId }) : Promise.resolve(null),
    // The full member row already has the template and chart fields on current installs.
    'agent_template_key' in row ? row.agent_template_key as string | null : appliedTemplateKey(service, agentId),
    memberProjectAccess(service, viewer, [agentId]).then((map) => map.get(agentId) ?? { visible: [], total: 0 }),
    management,
    loadLimitState(service, agentId, true),
    delegateId
      ? service.from('team_members').select('id, name, status').eq('id', delegateId).maybeSingle().then(({ data }) => (data as Row | null) ?? null)
      : Promise.resolve(null),
    // What a key for it may carry (checkKeyGrant's rule), for whoever makes its keys.
    canKeys && !delegateId
      ? resolveMemberAccess(service, agentId).then((agentAccess) => (agentAccess ? apiScopesFor(agentAccess) as string[] : []))
      : Promise.resolve(null),
    delegateId ? null : audienceSummaries(service, [agentId]),
    agentColors(service, [agentId]),
    liveInstances(service, agentId),
    loadCopiesState(service, agentId),
    // Only a workspace Owner deciding whether a company agent can be deleted needs history.
    companyOwner ? agentHistory(service, agentId) : undefined,
    keyRead.then(keys => keys?.length ? agentKeyOrigins(service, agentId) : null),
    keyRead.then(keys => companyOwner && row.runtime_hosted === false && keys
      && !keys.some(key => !key.expires_at || Date.parse(key.expires_at) > Date.now())
      ? endedCompanyMoveIssue(service, row) : undefined),
    agentChatState(service, viewer.access, row),
  ]);
  return {
    agent: { ...agentView(row), avatar_tone: colors.get(agentId) ?? null, delegate_of: delegateId },
    // A personal agent's person, and whether they paused it on My Assistant.
    person: delegateId
      ? {
        id: delegateId,
        name: (person?.name as string | undefined) ?? '',
        status: person?.status === 'suspended' ? 'suspended' as const : 'active' as const,
        paused_at: (row.delegate_paused_at as string | null | undefined) ?? null,
      }
      : null,
    rules: rulesWithGroup(row),
    // Its limits (null: none) and what counts against them now; both null on a database before them.
    limits: limitState?.limits ?? null,
    usage: limitState?.usage ?? null,
    health,
    live_instances: pool,
    // Its copies holding work now against max_copies (null on a database before the setting).
    copies,
    current_run: run,
    projects: assignments.rows,
    projects_total: assignments.total,
    projects_hidden: assignments.hidden_count,
    // Its project access (pm.project_members), by the list's rule: what the viewer reaches, the rest counted.
    project_access: { projects: access.visible, hidden_count: access.total - access.visible.length, total: access.total },
    owners,
    owner_groups: ownerGroups,
    keys: keys
      ? keys.map((key) => ({
        id: key.id, name: key.name, prefix: key.key_prefix, scopes: key.scopes ?? [], permissions: key.permissions,
        created_at: key.created_at, last_used_at: key.last_used_at ?? null, revoked_at: key.revoked_at ?? null,
        // An ended key (past its expiry, or switched off) is listed but no longer works.
        expires_at: key.expires_at ?? null, disabled_at: key.disabled_at ?? null,
        // A paused key keeps its secret and is refused until resumed.
        paused_at: key.paused_at ?? null,
        ...origins?.get(key.id),
      }))
      : undefined,
    // The scopes a new key for it may carry (what it holds on the api channel); with its keys only.
    key_scopes_available: heldScopes ?? undefined,
    host_move_blocked: moveIssue,
    webhooks: (webhooks as PublicWebhookEndpoint[] | null) ?? undefined,
    template_key: templateKey,
    // Whether people can chat with it, and why not (null for an assistant, which chats with its person).
    chat,
    can_manage: canManage,
    is_owner: isOwner,
    // Its place in the chart and who can use it (get_agent_access has the whole picture).
    orchestrator_id: (row.orchestrator_id as string | null | undefined) ?? null,
    reachable_directly: row.reachable_directly !== false,
    ask_first: row.ask_first === true,
    audience_summary: delegateId ? { limited: true, words: 'Only its person' } : audiences?.get(agentId) ?? audienceWords([]),
    ...(history !== undefined ? { history } : {}),
    omitted,
  };
}

/**
 * Changes an agent: name, title, description, avatar, role label and rules
 * for whoever may manage it; owners for a workspace Owner or one of its
 * owners. Answers the agent as agentView reads it, its rules and owners.
 */
export async function patchAgent(service: SupabaseClient, caller: AgentCaller, agentId: string, body: PatchAgent) {
  requireAgentsEnabled(caller.access);
  const before = await loadAgentRow(service, agentId);
  const touchesProfile = ['name', 'title', 'description', 'avatar_url', 'agent_role', 'rules', 'paused', 'stream_replies'].some((field) => (body as Row)[field] !== undefined);
  if (touchesProfile) await requireManageAgent(service, caller, agentId);
  if (body.stream_replies !== undefined && !('agent_stream_replies' in before)) {
    throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Streaming replies works once the database update 20261212300000_chat_stream_edits.sql is applied', { reason: 'migration_pending' });
  }
  // Copies at once: a person who may manage it, never an agent (not even its
  // orchestrator): how many of itself an agent runs is a person's decision.
  if (body.max_copies !== undefined) {
    assertPersonCaller(caller.access);
    if (!touchesProfile) await requireManageAgent(service, caller, agentId);
    if (!('agent_max_copies' in before)) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Copies at once works once the database update 20261204100000_agent_parallel_billing.sql is applied', { reason: 'migration_pending' });
    }
  }
  // Where it runs: a workspace Owner's, a company agent's (an assistant always runs on the AI server).
  if (body.runtime_hosted !== undefined) {
    assertPersonCaller(caller.access);
    if (caller.access.role !== 'owner') throw forbidden('Only a workspace Owner chooses where an agent runs', { reason: 'owner_only' });
    if (before.delegate_of) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'An assistant always runs on the AI server', { reason: 'runtime_hosted_company_only' });
    }
    if (!('runtime_hosted' in before)) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Running an agent on the AI server works once the database update 20261205100000_ai_server_runtime.sql is applied', { reason: 'migration_pending' });
    }
  }
  // Its model on the AI server: a workspace Owner's, for an agent the AI server runs (null clears it, for any agent).
  if (body.runtime_model !== undefined) {
    assertPersonCaller(caller.access);
    if (caller.access.role !== 'owner') throw forbidden("Only a workspace Owner chooses an agent's model", { reason: 'owner_only' });
    if (!('runtime_model' in before)) {
      throw new ApiError(503, 'SERVICE_UNAVAILABLE', "Choosing an agent's model works once the database update 20261212500000_runtime_model.sql is applied", { reason: 'migration_pending' });
    }
    const runsOnServer = !!before.delegate_of || (body.runtime_hosted ?? before.runtime_hosted) === true;
    if (body.runtime_model !== null && !runsOnServer) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Only an agent the AI server runs has a model of its own: run it on the AI server first', { reason: 'runtime_model_runtime_only' });
    }
  }
  if (body.chat !== undefined) assertMaySetChat(caller, before);
  // An agent people may already chat with stays open to chat when it moves onto the AI server.
  let chat = body.chat ?? (body.runtime_hosted === true && caller.scopes === null && (await agentChatState(service, caller.access, before))?.on ? true : undefined);
  if (chat) {
    try {
      await assertChatCanOpen(service, caller.access, before, body.runtime_hosted ?? before.runtime_hosted === true);
    } catch (refusal) {
      // Asked for: refused before anything is saved. Only carried along: the move goes ahead without it.
      if (body.chat !== undefined || !(refusal instanceof ApiError)) throw refusal;
      chat = undefined;
    }
  }
  // Limits spend money and set how hard it may run: a workspace Owner's to set.
  if (body.limits !== undefined && caller.access.role !== 'owner') {
    throw forbidden("Only a workspace Owner sets an agent's limits", { reason: 'owner_only' });
  }
  const rules = await agentRulesColumns(service, { id: agentId, role: 'agent' }, rulesColumnsFrom(body.rules));
  const move = body.runtime_hosted === true ? await planAiServerMove(service, before) : null;
  const changes: Row = {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.title !== undefined ? { title: body.title || null } : {}),
    ...(body.description !== undefined ? { description: body.description || null } : {}),
    ...(body.avatar_url !== undefined ? { avatar: body.avatar_url ?? '' } : {}),
    ...(body.agent_role !== undefined ? { agent_role: body.agent_role || null } : {}),
    ...rules,
    // Pausing again keeps when and by whom it was first paused.
    ...(body.paused === true && !before.agent_paused_at ? { agent_paused_at: new Date().toISOString(), agent_paused_by: caller.memberId } : {}),
    ...(body.paused === false && before.agent_paused_at ? { agent_paused_at: null, agent_paused_by: null } : {}),
    ...(body.max_copies !== undefined ? { agent_max_copies: body.max_copies } : {}),
    ...(body.stream_replies !== undefined ? { agent_stream_replies: body.stream_replies } : {}),
    ...move,
    ...(body.runtime_hosted === false && 'runtime_takeover_key_id' in before ? { runtime_takeover_key_id: null } : {}),
    ...(body.runtime_hosted !== undefined ? { runtime_hosted: body.runtime_hosted } : {}),
    ...(body.runtime_model !== undefined ? { runtime_model: body.runtime_model } : {}),
  };
  // Owners are checked (and refused) before anything changes.
  let owners: { added: string[]; removed: string[] } | null = null;
  if (body.owner_ids !== undefined) owners = await setOwners(service, caller, agentId, body.owner_ids);
  let ownerGroupChanges: { added: string[]; removed: string[] } | null = null;
  if (body.owner_group_ids !== undefined) ownerGroupChanges = await setOwnerGroups(service, caller, agentId, body.owner_group_ids);
  let row = before;
  if (Object.keys(changes).length) {
    const { data, error } = await service.from('team_members').update(changes).eq('id', agentId).select().single();
    if (error) throw error;
    row = data as Row;
  }
  // Moved off the AI server: the keys it collected for this agent stop now (its hand-made keys stay).
  let revokedKeyIds: string[] | undefined;
  if (body.runtime_hosted === false && before.runtime_hosted === true) revokedKeyIds = await revokeAiServerCollected(service, agentId);
  if (move?.runtime_key_scopes) await fitAiServerKeysTo(service, caller.access, caller.memberId, agentId, move.runtime_key_scopes);
  if (chat !== undefined) {
    await setAgentChat(service, caller, row, chat);
    // The switch changes the agent's stored scopes too: how it stands is answered from the row as it is now.
    const { data, error } = await service.from('team_members').select('*').eq('id', agentId).single();
    if (error) throw error;
    row = data as Row;
  }
  const limitsBefore = body.limits !== undefined ? await agentLimitsRow(service, agentId) : undefined;
  const limits = body.limits !== undefined ? await setAgentLimits(service, agentId, body.limits, caller.memberId) : undefined;
  return {
    before: { ...agentView(before), rules: rulesWithGroup(before), ...(limitsBefore !== undefined ? { limits: limitsBefore } : {}) },
    agent: agentView(row),
    rules: rulesWithGroup(row),
    ...(limits !== undefined ? { limits } : {}),
    owners: (await ownersOf(service, [agentId])).get(agentId) ?? [],
    owners_changed: owners,
    owner_groups: (await ownerGroupsOf(service, [agentId])).get(agentId) ?? [],
    ...(ownerGroupChanges ? { owner_groups_changed: ownerGroupChanges } : {}),
    ...(revokedKeyIds ? { revoked_key_ids: revokedKeyIds } : {}),
    ...(body.chat !== undefined ? { chat: await agentChatState(service, caller.access, row) } : {}),
  };
}

/** Only the relationship matters for a handoff. Never expose the issuing key's id. */
async function agentKeyOrigins(service: SupabaseClient, agentId: string) {
  const [servers, keys] = await Promise.all([
    service.from('api_keys').select('id').eq('ai_server', true),
    service.from('api_keys').select('id, rotated_from, created_by_key_id').eq('team_member_id', agentId).is('revoked_at', null),
  ]);
  const replacements = await keyReplacements(service, (keys.data ?? []).map(row => row.id));
  const serverIds = new Set((servers.data ?? []).map(row => row.id));
  return new Map((keys.data ?? []).map(row => [row.id, {
    rotated_from: row.rotated_from ?? null,
    collected_by_ai_server: serverIds.has(row.created_by_key_id),
    issued_by_other_key: !!row.created_by_key_id && !serverIds.has(row.created_by_key_id),
    replacement: replacements.get(row.id) ?? null,
  }]));
}

/** Revokes an agent's live keys that an AI server key collected; answers their ids. */
async function revokeAiServerCollected(service: SupabaseClient, agentId: string): Promise<string[]> {
  const { data: servers, error } = await service.from('api_keys').select('id').eq('ai_server', true);
  if (error) throw error;
  const serverIds = ((servers ?? []) as Row[]).map((row) => row.id as string);
  if (serverIds.length === 0) return [];
  const { data, error: revokeError } = await service.from('api_keys').update({ revoked_at: new Date().toISOString() })
    .eq('team_member_id', agentId).is('revoked_at', null).in('created_by_key_id', serverIds).select('id');
  if (revokeError) throw revokeError;
  return ((data ?? []) as Row[]).map((row) => row.id as string);
}

// ── Keys ────────────────────────────────────────────────────────────────

export interface NewAgentKey {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  permissions: string;
  secret: string;
}

/**
 * Makes a key for an agent from the screens: the setup API's rules exactly
 * (checkKeyGrant: an Owner's for an agent, api_keys.manage_all, every scope
 * held by the agent and by the signed-in member). Its secret is in this
 * answer only. An owner of the agent who is not an Owner cannot.
 *
 * A scope its role lacks is given to this one agent first, as at hire
 * (agent-scope-grants.ts: an Owner only, never a never-for-agents scope),
 * and taken back if the key is then refused. A personal agent is never
 * given anything here: its person makes its keys.
 */
export async function mintAgentKey(service: SupabaseClient, caller: AgentCaller, granter: Granter, agentId: string, input: AgentKeyInput): Promise<NewAgentKey & { scopes_given: string[] }> {
  requireAgentsEnabled(caller.access);
  if (!callerHolds(caller, 'api_keys.manage_all')) {
    throw forbidden('Making a key needs api_keys.manage_all', { reason: 'missing_key_scope', needs: 'api_keys.manage_all' });
  }
  const row = await loadAgentRow(service, agentId);
  const scopes = [...new Set(input.scopes)];
  let beyondRole: string[] = [];
  if (!row.delegate_of && row.status === 'active') {
    // What a key can never grant is refused before anything is given.
    const unknown = scopes.filter((scope) => !API_ENDPOINT_PERMISSION_SET.has(scope as PermissionKey));
    if (unknown.length) throw new ApiError(422, 'VALIDATION_ERROR', `Not API scopes: ${unknown.join(', ')}`, { reason: 'unknown_scope' });
    const grantable = grantableScopes(granter);
    const beyondCaller = scopes.filter((scope) => !grantable.has(scope));
    if (beyondCaller.length) {
      throw forbidden(`A key can only carry scopes you hold yourself: ${beyondCaller.join(', ')}`, { reason: 'scope_escalation', beyond_caller: beyondCaller });
    }
    beyondRole = await agentScopesBeyondRole(service, granter, agentId, scopes);
    assertMayGiveAgentScopes(caller.access, beyondRole);
  }
  const given = await addAgentScopeGrants(service, agentId, beyondRole, caller.memberId);
  try {
    const granted = await checkKeyGrant(service, granter, { memberId: agentId, scopes });
    const made = await insertApiKey(service, {
      name: input.name ?? `${row.name} key`,
      memberId: agentId,
      createdBy: caller.memberId,
      createdByKeyId: null,
      scopes: granted.scopes,
      permissions: input.read_only ? 'read_only' : 'scoped',
    });
    return {
      id: made.key.id, name: made.key.name, prefix: made.key.key_prefix, scopes: made.key.scopes ?? [], permissions: made.key.permissions, secret: made.secret,
      // Powers this key gave the agent beyond its role (now its own, as a per-member allow).
      scopes_given: beyondRole,
    };
  } catch (failure) {
    await removeAgentScopeGrants(service, agentId, given).catch((error) => console.error('[agents] key scope grants not undone', error));
    throw failure;
  }
}

/**
 * Revokes one of an agent's keys and every key it made: an Owner or a holder
 * of api_keys.manage_all, as revoking any key someone else holds.
 */
export async function revokeAgentKey(service: SupabaseClient, caller: AgentCaller, agentId: string, keyId: string): Promise<string[]> {
  requireAgentsEnabled(caller.access);
  if (caller.access.role !== 'owner' && !callerHolds(caller, 'api_keys.manage_all')) {
    throw forbidden('Revoking an agent\'s key needs an Owner or api_keys.manage_all', { reason: 'missing_key_scope', needs: 'api_keys.manage_all' });
  }
  const { data, error } = await service.from('api_keys').select('id, team_member_id').eq('id', keyId).maybeSingle();
  if (error) throw error;
  if (!data || (data as Row).team_member_id !== agentId) throw notFound('API key');
  return revokeKeyTree(service, keyId, {
    memberId: caller.memberId,
    apiKeyId: null,
    endpoint: `/api/workspace/agents/${agentId}/keys/${keyId}/revoke`,
    via: 'app',
  });
}

// ── Hiring ──────────────────────────────────────────────────────────────

/** An address only this agent uses, made up when the hire names none: it never signs in. */
export function agentEmailFor(name: string): string {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'agent';
  return `${slug}-${randomBytes(4).toString('hex')}@agents.invalid`;
}

export interface HireResult {
  agent: ReturnType<typeof agentView> & { owners: AgentOwner[]; owner_groups: { id: string; name: string }[] };
  rules: AgentRules & { agent_escalate_to_group: string | null };
  template_key: string | null;
  assignments: ProjectAgentAssignment[];
  access_added: string[];
  /** Scopes the agent role lacks that this hire gave the agent (per-member allows on the API channel). */
  scopes_beyond_role: string[];
  /** Set to run on the AI server: it collects the agent's key (no key in this answer). */
  runtime_hosted: boolean;
  /** Whether people can chat with it, and why not. */
  chat: AgentChatState | null;
  key?: NewAgentKey;
  /** Hired in an AI setup session: key powers that wait for the Owner's Allow on the setup screen. */
  needs_owner_confirm?: NeedsOwnerConfirm;
  connect: ConnectInfo;
}

/**
 * Hires an agent in one call (POST /api/workspace/agents). agents.hire (Owners
 * by default), with the AI agents module on. Every part is checked before the first write; a
 * failure after it undoes what this call made (undoHire).
 */
export async function hireAgent(
  service: SupabaseClient, caller: AgentCaller, granter: Granter, input: HireAgent, appUrl: string,
  /** Over the API (POST /api/v1/agents/hire): the calling key, so the audit row names it and the door it came through. */
  options: { apiKeyId?: string | null } = {},
): Promise<HireResult> {
  const apiKeyId = options.apiKeyId ?? null;
  const via = apiKeyId ? currentAuditVia() : 'app';
  requireAgentsEnabled(caller.access);
  // Hiring is agents.hire (Owners by default, grantable), on the caller's channel: a key must carry it.
  if (!callerHolds(caller, 'agents.hire')) {
    throw forbidden('Ask an Owner for the Create agents permission.', { reason: 'owner_only', needs: 'agents.hire' });
  }

  // 1. Check everything first.
  const templates = await agentTemplateRegistry(service);
  const template = input.template_key ? requireTemplate(caller, input.template_key, templates) : null;
  await assertKnownAgentProfile(service, input.agent_profile ?? template?.profile);
  const projectIds = [...new Set(input.project_ids ?? [])];
  // Whoever hires must also be able to give the agent these projects.
  if (projectIds.length && !canGrantProjectAccess(caller)) throw projectAccessNeeded(projectIds);
  const unknownSettings = Object.keys(input.project_settings ?? {}).filter((id) => !projectIds.includes(id));
  if (unknownSettings.length) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'project_settings names projects not in project_ids', { reason: 'unknown_project', project_ids: unknownSettings });
  }
  if (projectIds.length) {
    const { data, error } = await service.from('projects').select('id').in('id', projectIds).is('deleted_at', null);
    if (error) throw error;
    const live = new Set(((data ?? []) as { id: string }[]).map((row) => row.id));
    const missing = projectIds.filter((id) => !live.has(id));
    if (missing.length) throw new ApiError(404, 'NOT_FOUND', 'Project not found. It may be in Trash.', { reason: 'not_found_or_in_trash', project_ids: missing });
  }
  // Each project's assignment row, checked against the template (agent id filled in after it exists).
  const assignmentRows = projectIds.map((projectId) => {
    const own = input.project_settings?.[projectId] ?? {};
    return newAssignmentRow(caller, projectId, '', { template_key: template?.key ?? null, settings: own.settings, instructions: own.instructions, status: own.status },
      `${projectId}: `, templates);
  });
  // The owners as sent; the hirer only when none are named, so an agent always has one.
  const owners = await checkOwnerIds(service, null, input.owner_ids?.length ? input.owner_ids : [caller.memberId]);
  const ownerGroupIds = input.owner_group_ids?.length ? await checkOwnerGroupIds(service, input.owner_group_ids) : [];
  const rulesInput = { ...(template?.rules ?? {}), ...rulesColumnsFrom(input.rules) };
  await agentRulesColumns(service, { id: '00000000-0000-4000-8000-000000000000', role: 'agent' }, rulesInput);
  // Chat adds its two powers beside the scopes; never when they were left out by choice (chat: false).
  if (input.chat !== undefined && !mayGiveAgentScopes(caller.access)) throw forbidden('Only an Owner chooses whether people can chat with an agent', { reason: 'owner_only' });
  let keyScopes: string[] | null = null;
  let setupConfirm: string[] = [];
  let beyondRole: string[] = [];
  const runtimeHosted = input.runtime_hosted === true;
  if (runtimeHosted) {
    if (input.create_key) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'The AI server collects this agent\'s key: leave create_key off', { reason: 'runtime_hosted_key' });
    }
    const { error } = await service.from('team_members').select('runtime_hosted').limit(1);
    if (error) throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Running an agent on the AI server works once the database update 20261205100000_ai_server_runtime.sql is applied', { reason: 'migration_pending' });
  }
  // On the AI server, the scopes sent (else the template's) go through the same checks as a key's, an AI
  // setup session's cap included, and are stored for the key the AI server collects.
  if (input.create_key || (runtimeHosted && (input.scopes?.length || template?.scopes?.length || input.chat))) {
    if (input.create_key && !callerHolds(caller, 'api_keys.manage_all')) {
      throw forbidden('Making a key needs api_keys.manage_all', { reason: 'missing_key_scope', needs: 'api_keys.manage_all' });
    }
    // On the AI server with no scopes sent: the template's, as far as the hirer may give them.
    keyScopes = runtimeHosted && !input.scopes
      ? [...new Set(template?.scopes ?? [])].filter((scope) => grantableScopes(granter).has(scope))
      : [...new Set(input.scopes ?? template?.scopes ?? [])];
    if (keyScopes.length === 0 && !input.chat) throw new ApiError(422, 'VALIDATION_ERROR', 'A key needs at least one scope: send scopes, or a template', { reason: 'scopes_required' });
    const unknown = keyScopes.filter((scope) => !API_ENDPOINT_PERMISSION_SET.has(scope as PermissionKey));
    if (unknown.length) throw new ApiError(422, 'VALIDATION_ERROR', `Not API scopes: ${unknown.join(', ')}`, { reason: 'unknown_scope' });
    const grantable = grantableScopes(granter);
    const beyond = keyScopes.filter((scope) => !grantable.has(scope));
    if (beyond.length) {
      throw forbidden(`A key can only carry scopes you hold yourself: ${beyond.join(', ')}`, { reason: 'scope_escalation', beyond_caller: beyond });
    }
    // In an AI setup session: the template's powers at most; the sensitive ones wait on the Owner.
    const cap = await capSetupScopes(service, keyScopes, { templateKey: template?.key ?? null });
    keyScopes = cap.granted;
    setupConfirm = cap.confirm;
    if (input.chat !== undefined) {
      const beyondChat = input.chat ? CHAT_POWERS.filter((scope) => !grantable.has(scope)) : [];
      if (beyondChat.length) {
        throw forbidden(`A key can only carry scopes you hold yourself: ${beyondChat.join(', ')}`, { reason: 'scope_escalation', beyond_caller: beyondChat });
      }
      // Acting for people always waits on the Owner in an AI setup session, whatever the template gives.
      const waits = input.chat && !!currentAiSetup();
      keyScopes = withChatPowers(keyScopes, input.chat);
      if (waits) keyScopes = withChatPowers(keyScopes, false);
      setupConfirm = [...withChatPowers(setupConfirm, false), ...(waits ? ['agents.act_for'] : [])];
    }
    if (keyScopes.length === 0) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Every power asked for waits on the Owner, so no key can be made. Ask for the template\'s powers.', { reason: 'ai_setup_nothing_granted', waits_on_owner: setupConfirm });
    }
    // Powers the agent role lacks are given to this agent alone (who manages access only), so the key can carry them.
    beyondRole = await agentScopesBeyondRole(service, granter, null, keyScopes);
    assertMayGiveAgentScopes(caller.access, beyondRole);
  } else if (input.chat && currentAiSetup()) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'chat: true needs something that answers: send runtime_hosted: true (the AI server runs it) or create_key: true (its own host) with it', { reason: 'chat_needs_connection' });
  } else if (input.chat) {
    // No key yet: the agent holds them, and the key it gets later is made with them.
    assertMaySetChat(caller, {});
    beyondRole = await agentScopesBeyondRole(service, granter, null, CHAT_POWERS);
    assertMayGiveAgentScopes(caller.access, beyondRole);
  }

  // 2. One hire per request id: a double click or a retry of the same attempt makes nothing more.
  const requestId = input.request_id ? await claimHireRequest(service, input.request_id, caller.memberId) : null;

  // 3. Write, undoing on a failure.
  const state: HireState = {
    agentId: null, done: [], ownersAdded: [], ownerGroupsAdded: [], accessAdded: [], assignmentIds: [], keyId: null, scopeGrants: { added: [], wasDenied: [] },
  };
  try {
    const member = await createAgentMember(service, caller.access, {
      name: input.name,
      email: input.email ?? agentEmailFor(input.name),
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.avatar_url !== undefined ? { avatar: input.avatar_url } : {}),
      ...(input.agent_profile !== undefined ? { agent_profile: input.agent_profile } : template?.profile ? { agent_profile: template.profile } : {}),
      ...(input.agent_role !== undefined ? { agent_role: input.agent_role } : template?.role ? { agent_role: template.role } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
    });
    const agentId = member.id;
    state.agentId = agentId;
    state.done.push('agent added');

    const columns = await agentRulesColumns(service, { id: agentId, role: 'agent' }, rulesInput);
    let row: Row = member;
    if (Object.keys(columns).length) {
      const { data, error } = await service.from('team_members').update(columns).eq('id', agentId).select().single();
      if (error) throw error;
      row = data as Row;
      state.done.push('rules set');
    }
    // What the hirer chose, else the safe defaults with the template's own limits over them.
    const limits = await applyNewAgentLimits(service, agentId, caller.memberId, input.limits, template?.limits ?? null);
    if (limits) state.done.push('limits set');
    if (beyondRole.length) {
      state.scopeGrants = await addAgentScopeGrants(service, agentId, beyondRole, caller.memberId);
      state.done.push('powers beyond its role given');
    }
    state.ownersAdded = await addOwners(service, agentId, owners, caller.memberId);
    state.ownerGroupsAdded = await addOwnerGroups(service, agentId, ownerGroupIds, caller.memberId);
    // A template for code or money starts with its managers only; the rest keep today's behaviour.
    if (template?.audience === 'managers') {
      await writeManagersOnlyAudience(service, agentId, owners, ownerGroupIds, caller.memberId);
      state.done.push('who can use it set');
    }

    let assignments: ProjectAgentAssignment[] = [];
    if (assignmentRows.length) {
      state.accessAdded = await ensureProjectAccess(service, agentId, projectIds);
      const { data, error } = await service.from('project_agents').insert(assignmentRows.map((r) => ({ ...r, agent_id: agentId }))).select(PROJECT_AGENT_COLUMNS);
      if (error) {
        if (missingSchema(error)) throw migrationPending();
        throw error;
      }
      const inserted = (data ?? []) as Row[];
      state.assignmentIds = inserted.map((r) => r.id as string);
      assignments = await presentAssignments(service, inserted);
    }

    // The template is recorded where the context pack and export look for it.
    const { error: auditError } = await insertAuditRows(service, {
      method: 'POST', endpoint: AGENT_HIRE_ENDPOINT, entity_type: 'team_member', entity_id: agentId, api_key_id: apiKeyId, team_member_id: caller.memberId,
      request_body: { template: template?.key ?? null, project_ids: projectIds, create_key: !!input.create_key, scopes: keyScopes },
      after_snapshot: { agent: agentView(row), assignments: state.assignmentIds }, status_code: 201, via,
    });
    if (auditError) console.error('[agents] hire audit write failed', auditError);
    if (template) await recordTemplateKey(service, agentId, template.key);
    // On the AI server: it lists the agent and collects its key with these scopes (null: the template's).
    if (runtimeHosted) {
      const { error } = await service.from('team_members').update({ runtime_hosted: true, runtime_key_scopes: keyScopes }).eq('id', agentId);
      if (error) throw error;
      state.done.push('set to run on the AI server');
      // The AI server hands on only what its own key carries: without this, a power chosen here would be left out of the agent's key.
      if (keyScopes && mayGiveAgentScopes(caller.access) && !currentAiSetup()) await fitAiServerKeysTo(service, caller.access, caller.memberId, agentId, keyScopes);
      row = { ...row, runtime_hosted: true, runtime_key_scopes: keyScopes };
    }

    // With the workspace's key lifetime, the key says when it ends (null: until revoked).
    let key: (NewAgentKey & { expires_at: string | null }) | undefined;
    if (keyScopes && input.create_key) {
      const granted = await checkKeyGrant(service, granter, { memberId: agentId, scopes: keyScopes });
      const made = await insertApiKey(service, {
        name: input.key_name ?? `${input.name}${template ? ` (${template.label})` : ''}`,
        // Hired over the API: the key records the calling key, so revoking that key revokes this one too.
        memberId: agentId, createdBy: caller.memberId, createdByKeyId: apiKeyId, scopes: granted.scopes, permissions: 'scoped',
        // Left out: the workspace's agent key lifetime, else 90 days. Hiring is an Owner's, so null (until revoked) stands.
        ...(input.key_expires_in_days !== undefined
          ? { expiresAt: input.key_expires_in_days === null ? null : new Date(Date.now() + input.key_expires_in_days * 86_400_000).toISOString() }
          : {}),
      });
      state.keyId = made.key.id;
      key = {
        id: made.key.id, name: made.key.name, prefix: made.key.key_prefix, scopes: made.key.scopes ?? [], permissions: made.key.permissions, secret: made.secret,
        expires_at: (made.key as { expires_at?: string | null }).expires_at ?? null,
      };
    }
    if (requestId) await finishHireRequest(service, requestId, agentId);
    // What waits on the Owner: against the key, or for an agent on the AI server (no key yet) against the agent.
    const waits = setupConfirm.length && (key || runtimeHosted)
      ? (await recordSetupConfirm(service, { kind: 'key_scopes', agentId, apiKeyId: key?.id ?? null, scopes: setupConfirm })) ?? unrecordedConfirm(setupConfirm)
      : null;

    return {
      agent: {
        ...agentView(row),
        owners: (await ownersOf(service, [agentId])).get(agentId) ?? [],
        owner_groups: (await ownerGroupsOf(service, [agentId])).get(agentId) ?? [],
      },
      rules: rulesWithGroup(row),
      template_key: template?.key ?? null,
      assignments,
      access_added: state.accessAdded,
      scopes_beyond_role: beyondRole,
      runtime_hosted: runtimeHosted,
      chat: await agentChatState(service, caller.access, row),
      ...(key ? { key } : {}),
      ...(waits ? { needs_owner_confirm: waits } : {}),
      connect: buildConnectInfo(appUrl),
    };
  } catch (failure) {
    // The attempt did not stick: its request id is free again, so a retry can hire.
    if (requestId) await releaseHireRequest(service, requestId);
    if (!state.agentId) throw failure;
    return undoHire(service, caller, state, failure, { apiKeyId, via });
  }
}

/** pm.agent_hire_requests is missing (new code before 20261127001500): hire without the guard, as before. */
const missingHireRequests = (error: { code?: string; message?: string } | null) =>
  !!error && (error.code === '42P01' || error.code === 'PGRST205'
    || (/agent_hire_requests/.test(error.message ?? '') && /does not exist|schema cache/i.test(error.message ?? '')));

/**
 * Claims a hire's request id in one insert, so two calls racing with the same
 * id cannot both hire. A second call is 409: already_hired (with the agent it
 * made; its key secret is never shown again) or hire_in_progress while the
 * first still runs; an id another person used is 409 request_id_reused.
 * Answers the id when claimed, or null on a database before the table.
 */
async function claimHireRequest(service: SupabaseClient, requestId: string, memberId: string): Promise<string | null> {
  const { error } = await service.from('agent_hire_requests').insert({ request_id: requestId, hired_by: memberId });
  if (!error) return requestId;
  if (missingHireRequests(error)) return null;
  if (error.code !== '23505') throw error;
  const { data, error: readError } = await service.from('agent_hire_requests').select('hired_by, agent_id').eq('request_id', requestId).maybeSingle();
  if (readError) throw readError;
  const row = data as { hired_by: string; agent_id: string | null } | null;
  if (row && row.hired_by !== memberId) {
    throw new ApiError(409, 'CONFLICT', 'That request_id belongs to a different request. Use a new request_id for each new agent.', { reason: 'request_id_reused' });
  }
  if (row?.agent_id) {
    throw new ApiError(409, 'CONFLICT', 'This request already created an agent. Any key secret was shown only in the first response.', {
      reason: 'already_hired', agent_id: row.agent_id,
    });
  }
  // A hire killed half way (the server stopped before it finished or let go)
  // leaves its claim unfinished. After HIRE_CLAIM_STALE_MS it is free: one
  // update takes it over, so of two retries racing only one wins.
  const { data: taken, error: takeError } = await service.from('agent_hire_requests')
    .update({ created_at: new Date().toISOString() })
    .eq('request_id', requestId)
    .is('agent_id', null)
    .lt('created_at', new Date(Date.now() - HIRE_CLAIM_STALE_MS).toISOString())
    .select('request_id');
  if (takeError) throw takeError;
  if ((taken ?? []).length > 0) return requestId;
  throw new ApiError(409, 'CONFLICT', 'Agent creation is already in progress. Wait for the first response.', { reason: 'hire_in_progress' });
}

/** How long an unfinished hire claim holds its request id before a retry may take it over. */
export const HIRE_CLAIM_STALE_MS = 2 * 60_000;

async function finishHireRequest(service: SupabaseClient, requestId: string, agentId: string): Promise<void> {
  const { error } = await service.from('agent_hire_requests').update({ agent_id: agentId }).eq('request_id', requestId);
  if (error) console.error('[agents] hire request not recorded', error);
}

async function releaseHireRequest(service: SupabaseClient, requestId: string): Promise<void> {
  const { error } = await service.from('agent_hire_requests').delete().eq('request_id', requestId).is('agent_id', null);
  if (error) console.error('[agents] hire request not released', error);
}

interface HireState {
  agentId: string | null;
  done: string[];
  ownersAdded: string[];
  ownerGroupsAdded: string[];
  accessAdded: string[];
  assignmentIds: string[];
  keyId: string | null;
  /** Powers given beyond the agent role (per-member allows on the API channel). */
  scopeGrants: { added: string[]; wasDenied: string[] };
}

/**
 * Undoes a hire that failed after the agent was made: its key revoked (with
 * its own audit row), the assignments, owners, project access and powers
 * beyond its role this call added removed, and the agent suspended, so
 * nothing half made can act. A
 * member is never deleted (their login stays, suspended). Throws an answer
 * saying what was undone and what stays.
 */
async function undoHire(service: SupabaseClient, caller: AgentCaller, state: HireState, failure: unknown, door: { apiKeyId: string | null; via: string }): Promise<never> {
  const agentId = state.agentId as string;
  const cause = failure instanceof Error ? failure.message : String((failure as { message?: string })?.message ?? failure);
  const rolledBack: string[] = [];
  const failed: string[] = [];
  const step = async (what: string, run: () => PromiseLike<{ error: unknown } | unknown>) => {
    try {
      const result = await run();
      const error = (result as { error?: unknown } | undefined)?.error;
      if (error) throw error;
      rolledBack.push(what);
    } catch (error) {
      console.error(`[agents] hire rollback: ${what} failed`, error);
      failed.push(what);
    }
  };
  if (state.keyId) {
    const keyId = state.keyId;
    await step('key revoked', () => revokeKeyTree(service, keyId, { memberId: caller.memberId, apiKeyId: null, endpoint: `/api/workspace/agents/${agentId}/keys/${keyId}/revoke`, via: 'app' }));
  }
  if (state.assignmentIds.length) await step('assignments removed', () => service.from('project_agents').delete().in('id', state.assignmentIds));
  if (state.accessAdded.length) await step('project access removed', () => service.from('project_members').delete().eq('member_id', agentId).in('project_id', state.accessAdded));
  if (state.ownersAdded.length) await step('owners removed', () => service.from('agent_owners').delete().eq('agent_id', agentId).in('member_id', state.ownersAdded));
  if (state.ownerGroupsAdded.length) await step('owner groups removed', () => service.from('agent_owner_groups').delete().eq('agent_id', agentId).in('group_id', state.ownerGroupsAdded));
  if (state.scopeGrants.added.length || state.scopeGrants.wasDenied.length) {
    await step('powers beyond its role removed', () => removeAgentScopeGrants(service, agentId, state.scopeGrants));
  }
  await step('agent suspended', () => service.from('team_members').update({ status: 'suspended' }).eq('id', agentId));
  const details = {
    reason: 'hire_incomplete',
    agent_id: agentId,
    rolled_back: rolledBack,
    remains: ['The agent stays in Team, suspended: reactivate it to finish setting it up, or leave it.'],
    ...(failed.length ? { rollback_failed: failed } : {}),
    cause,
  };
  const { error } = await insertAuditRows(service, {
    method: 'POST', endpoint: AGENT_HIRE_ENDPOINT, entity_type: 'team_member', entity_id: agentId, api_key_id: door.apiKeyId, team_member_id: caller.memberId,
    request_body: null, after_snapshot: details, status_code: 500, error: cause, via: door.via,
  });
  if (error) console.error('[agents] hire rollback audit failed', error);
  if (failure instanceof ApiError) {
    throw new ApiError(failure.statusCode, failure.code, `Agent setup stopped. ${failure.message}. Check the agent in Team before trying again.`, {
      ...(typeof failure.details === 'object' && failure.details ? failure.details as Row : {}),
      ...details,
      reason: (failure.details as Row | undefined)?.reason ?? details.reason,
    });
  }
  throw new ApiError(500, 'HIRE_INCOMPLETE', 'Agent setup stopped before it finished. Check the agent in Team before trying again.', details);
}
