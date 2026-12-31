import type { SupabaseClient } from '@supabase/supabase-js';
import { NextResponse } from 'next/server';
import { hasPermission, intersectAccess, isModuleEnabled, type AccessContext, type PermissionKey, type TeamRole } from '@/lib/access-control';
import { createClient } from '@/lib/supabase/server';
import { sessionUser, type SessionUser } from '@/lib/supabase/session-user';
import { getActorClient, getServiceClient } from '@/lib/api/supabase-service';
import { readEnabledModules } from '@/lib/modules/server';
import { moduleOfPermission, type ModuleId } from '@/lib/modules/registry';
import { ApiError, MODULE_OFF, moduleOffMessage } from '@/lib/api/errors';
import { accessMemoKey, memoized } from '@/lib/api/request-memo';
import { currentConnection } from '@/lib/api/request-context';

export interface SessionAccessResult {
  user: SessionUser;
  memberId: string;
  /** The member's row with the columns asked for in `memberColumns`, when asked. */
  memberRow: Record<string, unknown> | null;
  access: AccessContext;
  service: SupabaseClient;
  client: SupabaseClient;
}

type SessionAccessResponse =
  | { data: SessionAccessResult; error: null }
  | { data: null; error: NextResponse };

// A permission resolver must fail CLOSED. We only fall back to the legacy path
// during the pre-migration bootstrap window, which is identifiable by the DB
// reporting the new columns/tables as not existing. Every other error
// (transient, connectivity, RLS) returns null upstream so a restricted or
// suspended member is never silently escalated to a full-access context.
function isSchemaMissingError(
  error: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!error) return false;
  const code = error.code || '';
  // 42P01 undefined_table, 42703 undefined_column, 42883 undefined_function,
  // PGRST205/PGRST204 PostgREST schema-cache misses for missing table/column.
  if (['42P01', '42703', '42883', 'PGRST205', 'PGRST204'].includes(code)) return true;
  const message = (error.message || '').toLowerCase();
  return message.includes('does not exist') || message.includes('schema cache');
}

/** The database could not say who someone is. Never the same as "no access": the caller refuses for now, and asking again may work. */
function accessUnavailable(error: { code?: string | null; message?: string | null } | null, step: string) {
  console.error('[access] could not check access:', step, error?.code || error?.message || 'no answer');
  return new ApiError(503, 'SERVICE_UNAVAILABLE', 'Could not check your access just now. Try again.');
}

/** What a member may do, or null when they may do nothing. A failed check also reads as null: closed. */
export async function resolveMemberAccess(service: SupabaseClient, memberId: string): Promise<AccessContext | null> {
  try {
    return await checkMemberAccess(service, memberId);
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 503) return null;
    throw error;
  }
}

/** The same, but a check that failed throws a 503, so a screen can retry instead of saying access was taken away. */
export async function checkMemberAccess(
  service: SupabaseClient,
  memberId: string,
): Promise<AccessContext | null> {
  // Asked again in the same request (a bulk action, an assignee who is the caller): read once (request-memo.ts).
  return memoized(accessMemoKey(memberId), () => resolveMemberAccessFresh(service, memberId));
}

async function resolveMemberAccessFresh(
  service: SupabaseClient,
  memberId: string,
): Promise<AccessContext | null> {
  // delegate_of in the same read: a personal agent needs it next (one round trip, not two).
  let memberResult = await service
    .from('team_members')
    .select('id, role, status, delegate_of')
    .eq('id', memberId)
    .maybeSingle();
  // A database before 20261124001300_personal_agents_secrets.sql has no delegate_of.
  if (memberResult.error && isSchemaMissingError(memberResult.error)) {
    memberResult = await service.from('team_members').select('id, role, status').eq('id', memberId).maybeSingle() as typeof memberResult;
  }

  // This fallback keeps a code-first deployment usable during the short window
  // before the additive authorization migration is applied. It is only safe to
  // enter when the schema is genuinely missing; any other error fails closed.
  if (memberResult.error) {
    if (!isSchemaMissingError(memberResult.error)) throw accessUnavailable(memberResult.error, 'member');
    const { data: legacyMember } = await service
      .from('team_members')
      .select('id, role')
      .eq('id', memberId)
      .maybeSingle();
    if (!legacyMember) return null;
    const legacyRole = legacyMember.role as TeamRole;
    const { data: projectRows } = await service
      .from('project_members')
      .select('project_id')
      .eq('member_id', memberId);
    const legacyManagement = legacyRole === 'admin' || legacyRole === 'owner';
    return {
      member_id: legacyMember.id,
      role: legacyRole,
      status: 'active',
      app_permissions: legacyManagement ? ['*'] : [],
      api_permissions: legacyManagement ? ['*'] : [],
      project_ids: (projectRows || []).map((row) => row.project_id),
    };
  }

  const member = memberResult.data;

  if (!member) return null;

  const { delegate_of: delegate, ...row } = member as typeof member & { delegate_of?: string | null };
  const access = await accessForMember(service, row);
  if (!access || access.role !== 'agent') return access;
  // A personal agent never holds more than its person, whoever asks.
  const person: string | null = delegate ?? null;
  if (!person) return access;
  const personAccess = await checkMemberAccess(service, person);
  if (!personAccess || personAccess.role === 'agent') return null;
  return personalAgentAccess(access, personAccess);
}

/**
 * The person a personal agent works for (team_members.delegate_of), or null.
 * A database before 20261124001300_personal_agents_secrets.sql has none.
 */
export async function delegateOf(service: SupabaseClient, memberId: string): Promise<string | null> {
  const { data, error } = await service.from('team_members').select('delegate_of').eq('id', memberId).maybeSingle();
  if (error) {
    if (isSchemaMissingError(error)) return null;
    throw error;
  }
  return (data as { delegate_of?: string | null } | null)?.delegate_of ?? null;
}

/**
 * A personal agent's access: its own and its person's together
 * (intersectAccess), with principal_id naming the person. It reaches exactly
 * the projects its person reaches: viewing assigned projects counts as
 * viewing every project before the intersection, so its own project
 * memberships add nothing and the person's reach decides. Its own
 * bookkeeping (PERSONAL_AGENT_OWN_PERMISSIONS: recording its own runs and
 * events) stays its own, since people never hold it and it reads nothing of
 * theirs. So does working its person's own inbox ("Sort my inbox"): people
 * hold no Inbox permission on the API, and inbox-visibility lets an agent
 * acting for a person reach only that person's personal inboxes they shared
 * with it, so it still reads nothing they cannot.
 */
export function personalAgentAccess(agent: AccessContext, person: AccessContext): AccessContext {
  const reachAll = (list: AccessContext['api_permissions']): AccessContext['api_permissions'] =>
    (list.includes('projects.read') && !list.includes('projects.read_all') ? [...list, 'projects.read_all'] : list);
  const withOwn = (theirs: AccessContext['api_permissions'], mine: AccessContext['api_permissions']): AccessContext['api_permissions'] =>
    [...theirs, ...PERSONAL_AGENT_OWN_PERMISSIONS.filter((permission) => mine.includes(permission) && !theirs.includes(permission))];
  // A draft-only scope is distinct from managing invoices on the agent.
  // The person must already be allowed to create invoices on both channels.
  const personApi = hasPermission(person, 'invoices.manage') && hasPermission(person, 'invoices.manage', 'api')
    ? [...person.api_permissions, 'invoices.draft' as const] : person.api_permissions;
  return intersectAccess(
    { ...agent, app_permissions: reachAll(agent.app_permissions), api_permissions: reachAll(agent.api_permissions) },
    { ...person, app_permissions: withOwn(person.app_permissions, agent.app_permissions), api_permissions: withOwn(personApi, agent.api_permissions) },
  );
}

/** What a personal agent keeps of its own when its access meets its person's: writing its own activity, and the Inbox (narrowed to its person's own inboxes they shared with it). */
export const PERSONAL_AGENT_OWN_PERMISSIONS: readonly PermissionKey[] = ['agent_activity.write', 'inbound_email.read', 'inbound_email.triage', 'inbound_email.signal'];

/**
 * The permission half of resolveMemberAccess, for a caller that has already
 * read the member's id, role and status from the current schema.
 */
async function accessForMember(
  service: SupabaseClient,
  member: { id: string; role: string; status: string | null },
): Promise<AccessContext | null> {
  const memberId = member.id;
  const role = member.role as TeamRole;
  const [roleResult, overrideResult, projectResult, modules] = await Promise.all([
    role === 'owner'
      ? Promise.resolve({ data: [], error: null })
      // Shared defaults only within this request. Grants, overrides and
      // project membership still resolve independently for every member.
      : memoized(`role-permissions:${role}`, async () => service
          .from('role_permissions')
          .select('permission_key, access_channel')
          .eq('role', role)
          .order('access_channel')
          .order('permission_key')),
    service
      .from('team_member_permissions')
      .select('permission_key, access_channel, effect')
      .eq('member_id', memberId)
      .order('access_channel')
      .order('permission_key'),
    // A project in Trash grants nothing: it is out of reach until restored.
    service
      .from('project_members')
      .select('project_id, project:projects!inner(id)')
      .eq('member_id', memberId)
      .is('project.deleted_at', null)
      .order('project_id'),
    memoized('access-modules', () => readEnabledModules(service)),
  ]);

  // Which parts of the app are switched on decides what any permission means.
  if (!modules) throw accessUnavailable(null, 'features');

  // An admin running against the pre-migration schema should retain the legacy
  // management experience. New roles remain closed by default until migrated.
  // Only bootstrap when the permission tables are genuinely absent; a transient
  // error on either query fails closed rather than escalating to '*'. Real
  // suspension state (already read above) is always honored.
  if (role !== 'owner' && (roleResult.error || overrideResult.error)) {
    const errors = [roleResult.error, overrideResult.error].filter(Boolean);
    if (!errors.every((err) => isSchemaMissingError(err))) throw accessUnavailable(errors.find((err) => !isSchemaMissingError(err)) ?? null, 'permissions');
    const legacyManagement = role === 'admin';
    return {
      member_id: member.id,
      role,
      status: member.status === 'suspended' ? 'suspended' : 'active',
      app_permissions: legacyManagement ? ['*'] : [],
      api_permissions: legacyManagement ? ['*'] : [],
      project_ids: (projectResult.data || []).map((row) => row.project_id),
      modules,
    };
  }

  // Missing rows here would read as "on no projects", which is a different answer.
  if (projectResult.error && !isSchemaMissingError(projectResult.error)) throw accessUnavailable(projectResult.error, 'projects');

  const roleRows = roleResult.data;
  const overrideRows = overrideResult.data;
  const projectRows = projectResult.data;

  const app = new Set<string>();
  const api = new Set<string>();
  if (role === 'owner') {
    app.add('*');
    api.add('*');
  } else {
    for (const row of roleRows || []) {
      (row.access_channel === 'api' ? api : app).add(row.permission_key);
    }
    // Apply allow overrides first, then deny overrides, so a deny always wins
    // over a conflicting allow for the same member/permission/channel regardless
    // of row order returned by the database.
    const overrides = overrideRows || [];
    for (const row of overrides) {
      if (row.effect !== 'allow') continue;
      (row.access_channel === 'api' ? api : app).add(row.permission_key);
    }
    for (const row of overrides) {
      if (row.effect === 'allow') continue;
      (row.access_channel === 'api' ? api : app).delete(row.permission_key);
    }
  }

  return {
    member_id: member.id,
    role,
    status: member.status === 'suspended' ? 'suspended' : 'active',
    app_permissions: [...app] as AccessContext['app_permissions'],
    api_permissions: [...api] as AccessContext['api_permissions'],
    project_ids: (projectRows || []).map((row) => row.project_id),
    modules,
  };
}

export type ProjectAccessLevel = 'all' | 'member' | 'none';

const PROJECT_REACH_RANK: Record<ProjectAccessLevel, number> = { none: 0, member: 1, all: 2 };

/**
 * Project reach for many members in two reads, with the same precedence as
 * resolveMemberAccess (owner is everything, role grants, then allow
 * overrides, then deny overrides). Either channel counts: an agent often
 * holds its project access on the API channel only and still works tasks.
 * Suspended members reach nothing.
 */
export async function resolveProjectAccessLevels(
  service: SupabaseClient,
  members: { id: string; role: string; status?: string | null }[],
): Promise<Map<string, ProjectAccessLevel>> {
  const keys = ['projects.read', 'projects.read_all'];
  const [roleResult, overrideResult] = await Promise.all([
    service.from('role_permissions').select('role, permission_key, access_channel').in('permission_key', keys),
    service.from('team_member_permissions').select('member_id, permission_key, access_channel, effect').in('permission_key', keys),
  ]);
  const levels = new Map<string, ProjectAccessLevel>();
  for (const member of members) {
    if (member.status === 'suspended') { levels.set(member.id, 'none'); continue; }
    if (member.role === 'owner') { levels.set(member.id, 'all'); continue; }
    let best: ProjectAccessLevel = 'none';
    for (const channel of ['app', 'api']) {
      const granted = new Set(
        (roleResult.data || [])
          .filter((row) => row.role === member.role && row.access_channel === channel)
          .map((row) => row.permission_key),
      );
      const overrides = (overrideResult.data || [])
        .filter((row) => row.member_id === member.id && row.access_channel === channel);
      for (const row of overrides) if (row.effect === 'allow') granted.add(row.permission_key);
      for (const row of overrides) if (row.effect !== 'allow') granted.delete(row.permission_key);
      const level: ProjectAccessLevel = granted.has('projects.read_all') ? 'all' : granted.has('projects.read') ? 'member' : 'none';
      if (PROJECT_REACH_RANK[level] > PROJECT_REACH_RANK[best]) best = level;
    }
    levels.set(member.id, best);
  }
  return levels;
}

export function accessAllows(
  access: AccessContext,
  permission: PermissionKey,
  channel: 'app' | 'api' = 'app',
): boolean {
  // The same rule as the app's: status, the module switch, then the grant.
  return hasPermission(access, permission, channel);
}

/**
 * The switched-off module behind a refusal: set only when every permission
 * that would do belongs to a module that is off. Null when any of them is
 * core or on, so a missing grant still reads as a missing grant.
 */
export function moduleOffFor(access: AccessContext, permissions: readonly PermissionKey[]): ModuleId | null {
  let off: ModuleId | null = null;
  for (const permission of permissions) {
    const mod = moduleOfPermission(permission);
    if (mod === 'core' || isModuleEnabled(access, mod)) return null;
    off ??= mod;
  }
  return off;
}

/** The session-route refusal for a switched-off module: { error } plus a stable code. */
export function moduleOffResponse(id: ModuleId): NextResponse {
  return NextResponse.json({ error: moduleOffMessage(id), code: MODULE_OFF, module: id }, { status: 403 });
}

/** A session route's 403 when none of `permissions` is held: the module-off answer when that is why. */
export function deniedResponse(access: AccessContext, permissions: readonly PermissionKey[]): NextResponse {
  const off = moduleOffFor(access, permissions);
  return off ? moduleOffResponse(off) : NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

export function accessAllowsProject(
  access: AccessContext,
  projectId: string,
  channel: 'app' | 'api' = 'app',
): boolean {
  return accessAllows(access, 'projects.read_all', channel)
    || (accessAllows(access, 'projects.read', channel) && access.project_ids.includes(projectId));
}

export function apiKeyAllows(
  access: AccessContext,
  scopes: string[],
  permission: PermissionKey,
): boolean {
  return scopes.includes(permission) && accessAllows(access, permission, 'api');
}

export async function accessAllowsEntity(
  service: SupabaseClient,
  access: AccessContext,
  memberId: string,
  entityType: string,
  entityId: string,
  channel: 'app' | 'api' = 'api',
  options: { includeTrashed?: boolean } = {},
): Promise<boolean> {
  // What is in Trash (or belongs to something in Trash) is out of reach,
  // except for the notice that it went there: includeTrashed answers who could
  // open it before.
  const includeTrashed = options.includeTrashed === true;
  // Project membership read directly: access.project_ids leaves out projects in Trash.
  const reachesProject = async (projectId: string) => {
    if (!includeTrashed) return accessAllowsProject(access, projectId, channel);
    if (accessAllows(access, 'projects.read_all', channel)) return true;
    if (!accessAllows(access, 'projects.read', channel)) return false;
    const { data: membership } = await service.from('project_members').select('project_id')
      .eq('project_id', projectId).eq('member_id', memberId).maybeSingle();
    return Boolean(membership);
  };

  if (entityType === 'project') {
    if (!(await reachesProject(entityId))) return false;
    if (includeTrashed) return true;
    const { data: project } = await service.from('projects').select('id').eq('id', entityId).is('deleted_at', null).maybeSingle();
    return Boolean(project);
  }

  if (entityType === 'task') {
    // includes-deleted: filtered below unless this is a Trash notice
    let taskQuery = service
      .from('tasks')
      .select('project_id, project:projects!inner(id)')
      .eq('id', entityId);
    if (!includeTrashed) taskQuery = taskQuery.is('deleted_at', null).is('project.deleted_at', null);
    const { data: task } = await taskQuery.maybeSingle();
    return Boolean(task && await reachesProject(task.project_id));
  }

  if (entityType === 'contact') {
    // includes-deleted: filtered below unless this is a Trash notice
    let contactQuery = service.from('contacts').select('id').eq('id', entityId);
    if (!includeTrashed) contactQuery = contactQuery.is('deleted_at', null);
    const { data: contact } = await contactQuery.maybeSingle();
    if (!contact) return false;
    if (accessAllows(access, 'contacts.read_all', channel)) return true;
    if (!accessAllows(access, 'contacts.read', channel) || access.project_ids.length === 0) return false;
    const { data: link } = await service
      .from('project_contacts')
      .select('project_id')
      .eq('contact_id', entityId)
      .in('project_id', access.project_ids)
      .limit(1)
      .maybeSingle();
    return Boolean(link);
  }

  if (entityType === 'lead') {
    // includes-deleted: filtered below unless this is a Trash notice
    let leadQuery = service.from('leads').select('assigned_to').eq('id', entityId);
    if (!includeTrashed) leadQuery = leadQuery.is('deleted_at', null);
    const { data: lead } = await leadQuery.maybeSingle();
    if (!lead) return false;
    if (accessAllows(access, 'leads.read_all', channel)) return true;
    if (!accessAllows(access, 'leads.read', channel)) return false;
    if (lead.assigned_to === memberId) return true;
    const { data: membership } = await service
      .from('lead_members')
      .select('lead_id')
      .eq('lead_id', entityId)
      .eq('member_id', memberId)
      .maybeSingle();
    return Boolean(membership);
  }

  return false;
}

/** Client rates are visible to whoever manages billing or reads company finance. */
function canReadRevenueInputs(access: AccessContext, channel: 'app' | 'api'): boolean {
  return accessAllows(access, 'billing.manage', channel) || accessAllows(access, 'finance.company.read', channel);
}

export function sanitizeProjectForAccess<T extends Record<string, unknown>>(
  project: T,
  access: AccessContext,
  channel: 'app' | 'api' = 'app',
): T {
  const sanitized: Record<string, unknown> = { ...project };
  if (!accessAllows(access, 'billing.manage', channel)) {
    Object.assign(sanitized, {
      budget_type: null,
      budget_value: null,
      billing_address: null,
      billing_email: null,
      tax_rate: null,
      invoice_pdf_options: undefined,
    });
    // The rate and the fixed price are inputs to the revenue figures a
    // company-finance reader is entitled to; withheld, those come out short.
    // Reading it is not editing it: billing.manage still gates every write.
    if (!canReadRevenueInputs(access, channel)) {
      Object.assign(sanitized, { hourly_rate: null, fixed_price: null, client_time_billing: undefined });
      // Whether it bills a client at all is not money, and everyone who tracks
      // time needs it: without it their client work would start as internal and
      // never be invoiced. A database before the column answers from the mode.
      if ('bills_client' in project || 'client_time_billing' in project) {
        sanitized.bills_client = project.bills_client ?? project.client_time_billing === 'hourly';
      }
    }
  }
  // The agent block that used to live here is gone on purpose.
  //
  // autonomous_enabled, auto_merge_enabled, integration_branch,
  // production_branch, suggestion_queue_cap, audit_interval_hours,
  // suggestions_per_cycle and repo_path are OPERATING PARAMETERS the agents read to
  // decide what to do. They are not secrets and they are not settings from the
  // reader's point of view: changing any of them still requires agents.manage,
  // enforced in the PATCH handlers, which is where the boundary belongs.
  //
  // Blanking them was silently catastrophic, twice, because a zeroed parameter
  // is a valid instruction rather than an error. autonomous_enabled forced to
  // false told every scheduled loop that no project anywhere wanted work, and
  // cost 25 hours of downtime in which the dev agent answered its idle token
  // roughly 50 times with an approved task assigned to it. Fixing only that
  // field left the concurrency field reading 0, which said it may run no tasks
  // at all, so it investigated the work properly and then declined it. Every
  // request returned 200 and every container stayed healthy through both.
  //
  // A read path that quietly rewrites values into a legal-looking lie is worse
  // than one that refuses. If a caller should not see these, deny the endpoint.
  return sanitized as T;
}

export function sanitizeTimeEntryForAccess<T extends Record<string, unknown>>(
  entry: T,
  access: AccessContext,
  channel: 'app' | 'api' = 'app',
): T {
  const sanitized: Record<string, unknown> = { ...entry };
  if (!canReadRevenueInputs(access, channel)) {
    sanitized.hourly_rate = undefined;
    sanitized.billing_multiplier = undefined;
  }
  const isOwnEntry = entry.member_id === access.member_id;
  // Pay is never a connected AI tool's, whatever its person holds (lib/connect-ai.ts).
  const canSeeCompensation = !currentConnection() && (accessAllows(access, 'compensation.manage', channel)
    || accessAllows(access, 'payouts.manage', channel)
    || (isOwnEntry && accessAllows(access, 'earnings.own.read', channel)));
  if (!canSeeCompensation) sanitized.compensation_rate = undefined;
  return sanitized as T;
}

export async function requireSessionAccess(options?: {
  permission?: PermissionKey;
  projectId?: string;
  /**
   * More team_members columns to read in the same lookup, returned as
   * `memberRow`, so a caller that needs the member's own row skips a read.
   */
  memberColumns?: string;
}): Promise<SessionAccessResponse> {
  const sessionClient = await createClient();
  const user = await sessionUser(sessionClient, { unavailable: 'throw' }).catch((error: unknown) => {
    console.error('[access] could not check the session:', (error as { message?: string } | null)?.message ?? 'no answer');
    return 'unavailable' as const;
  });
  if (user === 'unavailable') {
    return { data: null, error: NextResponse.json({ error: 'Could not check your sign-in just now. Try again.' }, { status: 503 }) };
  }
  if (!user) {
    return { data: null, error: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }) };
  }

  // One read of the member serves both the lookup and the permission
  // resolution. Before the authorization migration the status column is
  // missing, and the original two-step path (which carries the legacy
  // fallback) answers instead.
  const service = getServiceClient();
  const columns = [...new Set(
    `id, role, status, ${options?.memberColumns ?? ''}`.split(',').map((c) => c.trim()).filter(Boolean),
  )].join(', ');
  const lookup = await service
    .from('team_members')
    .select(columns)
    .eq('auth_user_id', user.id)
    .maybeSingle();
  let member: { id: string } | null = null;
  let memberRow: Record<string, unknown> | null = null;
  let access: AccessContext | null = null;
  try {
    if (lookup.error && !isSchemaMissingError(lookup.error)) throw accessUnavailable(lookup.error, 'session');
    if (lookup.error && isSchemaMissingError(lookup.error)) {
      const { data: legacyMember } = await service
        .from('team_members')
        .select('id')
        .eq('auth_user_id', user.id)
        .maybeSingle();
      member = legacyMember;
      if (member) access = await checkMemberAccess(service, member.id);
    } else if (lookup.data) {
      const row = lookup.data as unknown as { id: string; role: string; status: string | null } & Record<string, unknown>;
      member = row;
      memberRow = options?.memberColumns ? row : null;
      access = await accessForMember(service, row);
    }
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    return { data: null, error: NextResponse.json({ error: error.message }, { status: error.statusCode }) };
  }
  if (!member) {
    return { data: null, error: NextResponse.json({ error: 'Team member not found' }, { status: 403 }) };
  }

  if (!access || access.status !== 'active') {
    return { data: null, error: NextResponse.json({ error: 'Account suspended' }, { status: 403 }) };
  }
  if (options?.permission && !accessAllows(access, options.permission, 'app')) {
    const off = moduleOffFor(access, [options.permission]);
    if (off) return { data: null, error: moduleOffResponse(off) };
    return { data: null, error: NextResponse.json({ error: 'Forbidden' }, { status: 403 }) };
  }
  if (options?.projectId && !accessAllowsProject(access, options.projectId)) {
    return { data: null, error: NextResponse.json({ error: 'Project access denied' }, { status: 403 }) };
  }

  return {
    // Writes through `service` are logged as this member's in the team activity log.
    data: { user, memberId: member.id, memberRow, access, service: getActorClient(member.id, 'app'), client: sessionClient },
    error: null,
  };
}
