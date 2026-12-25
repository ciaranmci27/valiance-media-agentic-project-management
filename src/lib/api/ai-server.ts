import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { API_ENDPOINT_PERMISSION_SET, apiScopesFor, isModuleEnabled, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { ACCOUNT_TROUBLES, troubleHolds } from '@/lib/agent-trouble';
import { findAgentTemplate } from '@/lib/agent-templates';
import {
  aiServerDownByKey, AI_SERVER_KEY_NEVER, AI_SERVER_ROUTE_PERMISSIONS, HEARTBEAT_STALE_SECONDS, MODEL_HOLD_REASONS, MODEL_HOLD_WORDS,
  type AiServerHeartbeat, type AiServerModelHold, type AiServerView, type ModelHoldReason,
} from '@/lib/ai-server';
import { currentVersion } from '@/lib/updates/config';
import type { ApiKey } from '@/lib/types';
import { accessAllows, resolveMemberAccess } from './access';
import { type AgentCaller } from './agent-owners';
import { agentTemplateRegistry } from './agent-registries';
import { checkKeyGrant, grantableScopes, insertApiKey, type Granter } from './agent-setup';
import { requireAgentsEnabled } from './agents';
import { insertAuditRows, logAudit } from './audit';
import { ApiError, forbidden, notFound } from './errors';
import { revokeKeyTree } from './key-revoke';
import { rotateApiKey, ROTATION_OVERLAP_MAX_HOURS } from './key-rotate';
import { accountNotice, accountTroubleByKey, reportedAccount } from './agent-trouble';
import { readBackupSummary } from './ai-server-backups';
import { readAssistantSettings } from './assistant';
import { currentApiKeyId, currentAuditVia } from './request-context';
import { hostKeyBinding } from './host-keys';
import { upsertNotification } from './notifications';
import { claimAssistantKey } from './personal-agents';
import { missingAssistantColumns } from './assistant-schema';
import { manualAssistantIds } from './assistant-connections';
import { readRoutines, type RoutineSetting } from '@/lib/assistant-routines';
import { readAll } from './read-all';
import { agentsPauseState } from './workspace-controls';

/**
 * The AI server on the server side (20261205100000_ai_server_runtime.sql;
 * the contract is docs/agents/runtime.md, the client side lib/ai-server.ts).
 *
 * The AI server key is one Owner's key that carries agents.host and
 * assistants.provision together (api_keys.ai_server). An ordinary host key
 * passes only agents.host routes; withApi lets this one through the routes
 * either opens (AI_SERVER_ROUTE_PERMISSIONS) and nowhere else, still an
 * Owner's and never acting for anyone. Its other scopes, the union of the
 * workspace's agent template scopes minus AI_SERVER_KEY_NEVER, are only the
 * ceiling for the keys it collects. It serves every assistant and every
 * company agent set to run on the AI server (host_all_assistants,
 * host_all_runtime_agents), lists them, collects each one's key once and
 * rotates it, and reports its health.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const missingRuntimeSchema = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (['42P01', '42703', 'PGRST204', 'PGRST205'].includes(error.code ?? '')
    || /ai_server|runtime_hosted|runtime_key_scopes|host_all_runtime_agents|ai_server_heartbeats|ai_server_backups|backups_enabled/.test(error.message ?? ''));

export const aiServerPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'The AI server works once the database update 20261205100000_ai_server_runtime.sql is applied', {
  reason: 'migration_pending',
});

function fail(error: { code?: string; message?: string } | null | undefined): never {
  if (missingRuntimeSchema(error)) throw aiServerPending();
  throw error;
}

function requireOwner(access: AccessContext, what: string) {
  if (access.role !== 'owner' || access.status !== 'active') throw forbidden(`Only an Owner ${what}`, { reason: 'owner_only' });
}

const liveKey = (key: Row) => !key.revoked_at && !(key.expires_at && new Date(key.expires_at).getTime() <= Date.now());

/** Whether a key is the AI server key; false before the migration. */
export async function isAiServerKey(db: SupabaseClient, keyId: string): Promise<boolean> {
  const { data, error } = await db.from('api_keys').select('ai_server').eq('id', keyId).maybeSingle();
  if (error) {
    if (missingRuntimeSchema(error)) return false;
    throw error;
  }
  return (data as Row | null)?.ai_server === true;
}

/**
 * Whether a live AI server key made this key (its created_by_key_id): the
 * keys the AI server collects and rotates for the agents it runs carry that
 * lineage. False before the migration.
 */
export async function keyMadeByAiServer(db: SupabaseClient, keyId: string): Promise<boolean> {
  const { data, error } = await db.from('api_keys').select('created_by_key_id').eq('id', keyId).maybeSingle();
  if (error) {
    if (missingRuntimeSchema(error) || /created_by_key_id/.test(error.message ?? '')) return false;
    throw error;
  }
  const maker = (data as Row | null)?.created_by_key_id as string | null | undefined;
  return maker ? (await liveAiServerKeyIds(db, [maker])).has(maker) : false;
}

/**
 * The agents among these that an AI server serves by key: each one's newest
 * live key was made by a live AI server key. Empty before the migration.
 */
export async function agentsKeyedByAiServer(db: SupabaseClient, memberIds: string[]): Promise<Set<string>> {
  if (memberIds.length === 0) return new Set();
  const { data, error } = await db.from('api_keys').select('team_member_id, created_by_key_id, revoked_at, expires_at, created_at')
    .in('team_member_id', memberIds).is('revoked_at', null).order('created_at', { ascending: false });
  if (error) {
    if (missingRuntimeSchema(error) || /created_by_key_id/.test(error.message ?? '')) return new Set();
    throw error;
  }
  const newest = new Map<string, string | null>();
  for (const key of ((data ?? []) as Row[]).filter(liveKey)) {
    if (!newest.has(key.team_member_id)) newest.set(key.team_member_id as string, (key.created_by_key_id as string | null) ?? null);
  }
  const makers = [...new Set([...newest.values()].filter((id): id is string => !!id))];
  const servers = await liveAiServerKeyIds(db, makers);
  return new Set([...newest].filter(([, maker]) => !!maker && servers.has(maker)).map(([memberId]) => memberId));
}

async function liveAiServerKeyIds(db: SupabaseClient, keyIds: string[]): Promise<Set<string>> {
  if (keyIds.length === 0) return new Set();
  const { data, error } = await db.from('api_keys').select('id, ai_server, revoked_at, expires_at').in('id', keyIds);
  if (error) {
    if (missingRuntimeSchema(error)) return new Set();
    throw error;
  }
  return new Set(((data ?? []) as Row[]).filter((key) => key.ai_server === true && liveKey(key)).map((key) => key.id as string));
}

/** Whether a route asks for one of the permissions an AI server key passes. */
export const aiServerRoute = (required: readonly string[]) => required.some((p) => (AI_SERVER_ROUTE_PERMISSIONS as readonly string[]).includes(p));

export async function requireAiServerKey(db: SupabaseClient, keyId: string): Promise<void> {
  if (!(await isAiServerKey(db, keyId))) {
    throw forbidden('Only the AI server key does this', {
      reason: 'ai_server_key_only',
      hint: 'An Owner makes the AI server key in AI > Setup > AI server.',
    });
  }
}

// ── The key ─────────────────────────────────────────────────────────────

/**
 * The scopes an AI server key carries, for this Owner: agents.host and
 * assistants.provision, plus every scope the workspace's agent templates
 * and its runtime-hosted agents' keys ask for, within what the Owner holds
 * on the API, never an admin power (AI_SERVER_KEY_NEVER).
 */
export async function aiServerKeyScopes(service: SupabaseClient, access: AccessContext): Promise<string[]> {
  const wanted = new Set<string>(AI_SERVER_ROUTE_PERMISSIONS);
  for (const template of await agentTemplateRegistry(service)) for (const scope of template.scopes ?? []) wanted.add(scope);
  const { data } = await service.from('team_members').select('runtime_key_scopes').eq('runtime_hosted', true).not('runtime_key_scopes', 'is', null);
  for (const row of (data ?? []) as Row[]) for (const scope of (row.runtime_key_scopes ?? []) as string[]) wanted.add(scope);
  const never = new Set<string>(AI_SERVER_KEY_NEVER);
  return [...wanted].filter((scope) => !never.has(scope) && API_ENDPOINT_PERMISSION_SET.has(scope as PermissionKey) && accessAllows(access, scope as PermissionKey, 'api')).sort();
}

/**
 * Makes the AI server key for the signed-in Owner, shown once (POST
 * /api/workspace/ai-server/key). App only: it reaches every agent's key,
 * so it is a secret path that never passes through an agent, and it has no
 * MCP tool. It never expires (the fleet never stops on a date nobody saw
 * coming); revoking it revokes every key it collected.
 */
export async function makeAiServerKey(service: SupabaseClient, access: AccessContext, memberId: string, options: { replaceKeyId?: string } = {}): Promise<{ key: Row; secret: string; scopes: string[]; revoked_key_ids?: string[] }> {
  requireOwner(access, 'makes the AI server key');
  // Replace key: the old one must be a live AI server key; it is revoked (with every key it collected) once the new one exists.
  if (options.replaceKeyId !== undefined) {
    if (!UUID.test(options.replaceKeyId)) throw notFound('API key');
    const { data: old, error: oldError } = await service.from('api_keys').select('id, ai_server, revoked_at').eq('id', options.replaceKeyId).maybeSingle();
    if (oldError) fail(oldError);
    if (!old || (old as Row).ai_server !== true || (old as Row).revoked_at) throw notFound('AI server key');
  }
  if (!isModuleEnabled(access, 'agents')) throw forbidden('Turn on AI agents first', { reason: 'agents_off' });
  const { error: schemaError } = await service.from('api_keys').select('ai_server, host_all_runtime_agents').limit(1);
  if (schemaError) fail(schemaError);
  const scopes = await aiServerKeyScopes(service, access);
  if (!scopes.includes('agents.host') || !scopes.includes('assistants.provision')) {
    throw forbidden('Your access lacks agents.host or assistants.provision on the API', { reason: 'missing_member_permission' });
  }
  const { data: names } = await service.from('api_keys').select('name').eq('ai_server', true).is('revoked_at', null);
  const taken = new Set(((names ?? []) as Row[]).map((row) => String(row.name).toLowerCase()));
  let name = 'AI server key';
  for (let n = 2; taken.has(name.toLowerCase()); n++) name = `AI server key ${n}`;
  // A replacement runs exactly what the old key ran: a company-only server stays company-only.
  const runs = options.replaceKeyId !== undefined ? await hostKeyBinding(service, options.replaceKeyId) : null;
  const made = await insertApiKey(service, { name, memberId, createdBy: memberId, createdByKeyId: null, scopes, permissions: 'scoped', expiresAt: null });
  const { error } = await service.from('api_keys').update({
    ai_server: true,
    host_all_assistants: runs ? runs.allAssistants : true,
    host_all_runtime_agents: runs ? runs.allRuntimeAgents : true,
    host_agent_ids: runs ? runs.listed : [],
  }).eq('id', made.key.id);
  if (error) {
    await service.from('api_keys').update({ revoked_at: new Date().toISOString() }).eq('id', made.key.id);
    fail(error);
  }
  const { error: auditError } = await insertAuditRows(service, {
    method: 'POST', endpoint: '/api/workspace/ai-server/key', entity_type: 'api_key', entity_id: made.key.id, team_member_id: memberId,
    request_body: { scopes, ai_server: true }, after_snapshot: made.key, status_code: 201, via: 'app',
  });
  if (auditError) console.error('[ai-server] key audit write failed', auditError);
  const revoked = options.replaceKeyId
    ? await revokeKeyTree(service, options.replaceKeyId, { memberId, apiKeyId: null, endpoint: '/api/workspace/ai-server/key', via: 'app' })
    : undefined;
  return { key: made.key as unknown as Row, secret: made.secret, scopes, ...(revoked ? { revoked_key_ids: revoked } : {}) };
}

const multipleKeys = () => new ApiError(409, 'CONFLICT', 'This agent has more than one current key. Review the connections on its Settings tab.', { reason: 'multiple_live_keys' });
const recoverCompanyKey = 'On the Settings tab, an Owner can turn hosting off if needed, keep or create one active scoped key directly in the app, then turn hosting back on.';
const manualConnection = () => new ApiError(409, 'CONFLICT', `This server cannot take over that connection. ${recoverCompanyKey}`, { reason: 'manual_connection' });

/** Bind an Owner's move to a specific key before changing any settings. */
export async function planAiServerMove(service: SupabaseClient, agent: Row) {
  const live = (await liveKeysOf(service, [agent.id])).get(agent.id) ?? [];
  const current = live.filter(key => !key.replaced);
  if (current.length > 1) throw multipleKeys();
  if (!current.length) {
    // Catch ended connections before changing hosting. A move cannot
    // authorize a manual key the Owner cannot see and confirm.
    await companyRenewalLimit(service, agent, null);
    return null;
  }
  const key = current[0];
  const managed = key.issuer && await isAiServerKey(service, key.issuer);
  // A repair of the current host cannot silently take over a manual key.
  // Nor can a move erase a non-server issuer's revocation lineage.
  if (!managed && key.issuer) {
    throw new ApiError(409, 'CONFLICT', 'A separate connection issued this key. Keep it connected by hand. To move it, first retire that connection and create a single scoped key directly in the app.', { reason: 'external_key_issuer' });
  }
  if (!managed && agent.runtime_hosted && agent.runtime_takeover_key_id !== key.id) throw manualConnection();
  if (!managed && !('runtime_takeover_key_id' in agent)) {
    throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Update the database before moving a manual connection.', { reason: 'migration_pending' });
  }
  if (key.permissions !== 'scoped' || key.paused_at || key.disabled_at) {
    throw new ApiError(409, 'CONFLICT', 'An Owner can move an active scoped key. Check its status on the Settings tab.', { reason: 'key_not_transferable' });
  }
  return {
    runtime_key_scopes: [...new Set(key.scopes)].sort(),
    ...('runtime_takeover_key_id' in agent ? { runtime_takeover_key_id: managed ? null : key.id } : {}),
  };
}

/** On an Owner's move, the host needs to grant the transferred key's
 * scopes to rotate it. Only fit servers that run company agents, within
 * the Owner's permissions and never with admin powers. */
export async function fitAiServerKeysTo(service: SupabaseClient, access: AccessContext, memberId: string, agentId: string, scopes: string[]) {
  requireOwner(access, 'moves an agent onto the AI server');
  const never = new Set<string>(AI_SERVER_KEY_NEVER);
  const grantable = scopes.filter((scope) => !never.has(scope) && API_ENDPOINT_PERMISSION_SET.has(scope as PermissionKey) && accessAllows(access, scope as PermissionKey, 'api'));
  const { data: servers, error: serversError } = await service.from('api_keys').select('id, scopes, revoked_at, expires_at')
    .eq('ai_server', true).eq('host_all_runtime_agents', true).is('revoked_at', null);
  if (serversError) fail(serversError);
  const widened: Array<{ key_id: string; added: string[] }> = [];
  const apiKeyId = currentApiKeyId();
  const via = apiKeyId ? currentAuditVia() : 'app';
  for (const server of ((servers ?? []) as Row[]).filter(liveKey)) {
    const held = new Set<string>((server.scopes ?? []) as string[]);
    const added = grantable.filter((scope) => !held.has(scope));
    if (added.length === 0) continue;
    const next = [...held, ...added].sort();
    const { error } = await service.from('api_keys').update({ scopes: next }).eq('id', server.id);
    if (error) fail(error);
    widened.push({ key_id: server.id as string, added });
    const { error: auditError } = await insertAuditRows(service, {
      method: 'PATCH', endpoint: `/api/v1/agents/${agentId}`, entity_type: 'api_key', entity_id: server.id, team_member_id: memberId, api_key_id: apiKeyId,
      request_body: { runtime_hosted: true, ai_server_key_added_scopes: added }, after_snapshot: { scopes: next }, status_code: 200, via,
    });
    if (auditError) console.error('[ai-server] widen audit write failed', auditError);
  }
  return { scopes, widened };
}

// ── The agents it runs ──────────────────────────────────────────────────

export interface AiServerAgent {
  id: string;
  /** Refresh a hosted profile without sending any of its text in the roster. */
  profile_revision: string;
  kind: 'personal' | 'company';
  key_management?: 'managed' | 'manual';
  assistant_routines?: RoutineSetting[];
  name: string;
  /** Who a personal agent works for; null for a company agent. */
  person: { id: string; name: string } | null;
  template_key: string | null;
  status: 'active' | 'suspended';
  /** Nothing is handed to it: paused by its page, the workspace switch, or with its person. */
  paused: boolean;
  /** Retired: stop running it and drop its key. */
  retired: boolean;
  /** Active, not retired, with no live key: collect one. */
  needs_key: boolean;
  /** When this server’s current key stops working; null when it never does, or it has none. Rotate before then. */
  expires_at: string | null;
  /** Its live keys, never a secret; replaced: a newer key took over and this one ends at its overlap. */
  keys: { id: string; name: string; prefix: string; expires_at: string | null; last_used_at: string | null; created_at: string; replaced: boolean }[];
  /** Its own model (team_members.runtime_model, an Owner's choice); null: it follows the AI server's model. */
  model: string | null;
}

const AGENT_COLUMNS_BEFORE_MODEL = 'id, name, role, status, delegate_of, assistant_template, agent_template_key, delegate_paused_at, agent_paused_at, retired_at, runtime_hosted, runtime_key_scopes, created_at, updated_at';
const AGENT_COLUMNS = `${AGENT_COLUMNS_BEFORE_MODEL}, runtime_model`;

/** The database has not had 20261212500000_runtime_model.sql yet: the column it adds is missing. */
const missingRuntimeModel = (error: unknown) => {
  const { code, message } = (error ?? {}) as { code?: string; message?: string };
  return ['42703', 'PGRST204'].includes(code ?? '') && /runtime_model/.test(message ?? '');
};

/** A read of agents with their runtime_model, read without it (every agent follows the AI server) before 20261212500000. */
async function withAgentColumns<T>(read: (columns: string) => PromiseLike<T>): Promise<T> {
  try {
    return await read(AGENT_COLUMNS);
  } catch (error) {
    if (!missingRuntimeModel(error)) throw error;
    return read(AGENT_COLUMNS_BEFORE_MODEL);
  }
}

/**
 * Every agent the AI server runs: each personal agent while assistants are
 * on (none while they are off), and each company agent set to run on it.
 */
/**
 * What an AI server key runs: assistants while host_all_assistants is on,
 * company agents set to run on the AI server while host_all_runtime_agents
 * is on. Both start on; an Owner turns assistants off for a server that runs
 * company agents only (PUT /api/v1/api-keys/{id}/agents all_assistants:
 * false), so it never takes over an assistant another host runs.
 */
interface AiServerServes { assistants: boolean; company: boolean; listed: string[] }

export async function keyServes(service: SupabaseClient, keyIds: string[]): Promise<AiServerServes> {
  const bindings = await Promise.all(keyIds.map((id) => hostKeyBinding(service, id)));
  return { assistants: bindings.some((b) => b.allAssistants), company: bindings.some((b) => b.allRuntimeAgents), listed: [...new Set(bindings.flatMap((b) => b.listed))] };
}

/** Whether a key runs this agent: its all-assistants or all-runtime-agents setting, or an assistant ticked on it by name (as the feed and leases serve it). */
export function servesAgent(serves: AiServerServes, agent: Row): boolean {
  return agent.delegate_of ? serves.assistants || serves.listed.includes(agent.id) : serves.company;
}

export async function runtimeAgentRows(service: SupabaseClient, serves: AiServerServes, assistantsEnabled?: boolean): Promise<Row[]> {
  const assistantsOn = (serves.assistants || serves.listed.length > 0) && (assistantsEnabled ?? (await readAssistantSettings(service)).enabled);
  const [personal, company] = await Promise.all([
    assistantsOn
      ? withAgentColumns((columns) => readAll<Row>((from, to) => service.from('team_members').select(columns).eq('role', 'agent').not('delegate_of', 'is', null).order('id').range(from, to)))
        .then((rows) => rows.filter((row) => servesAgent(serves, row)))
      : Promise.resolve([] as Row[]),
    serves.company
      ? withAgentColumns((columns) => readAll<Row>((from, to) => service.from('team_members').select(columns).eq('role', 'agent').is('delegate_of', null).eq('runtime_hosted', true).order('id').range(from, to)))
      : Promise.resolve([] as Row[]),
  ]).catch((error) => fail(error));
  return [...personal, ...company];
}

type RuntimeKey = AiServerAgent['keys'][number] & {
  issuer: string | null;
  scopes: string[];
  permissions: string;
  paused_at: string | null;
  disabled_at: string | null;
};

/** The roster, moves and rotation must agree about which keys are current.
 * A paused or disabled key is never replaced with a working one. */
async function liveKeysOf(service: SupabaseClient, ids: string[]): Promise<Map<string, RuntimeKey[]>> {
  const out = new Map<string, RuntimeKey[]>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const keys = await readAll<Row>((from, to) => service.from('api_keys')
      .select('id, name, key_prefix, scopes, permissions, paused_at, disabled_at, expires_at, last_used_at, created_at, revoked_at, team_member_id, rotated_from, created_by_key_id')
      .in('team_member_id', chunk).is('revoked_at', null).neq('permissions', 'connection').order('created_at').order('id').range(from, to));
    const live = keys.filter(key => liveKey(key) && !key.key_prefix.startsWith('pk_setup_'));
    const replaced = new Set(live.map(key => key.rotated_from).filter(Boolean));
    for (const key of live) {
      const list = out.get(key.team_member_id) ?? [];
      list.push({ id: key.id, name: key.name, prefix: key.key_prefix, expires_at: key.expires_at ?? null, last_used_at: key.last_used_at ?? null, created_at: key.created_at,
        replaced: replaced.has(key.id), issuer: key.created_by_key_id ?? null, scopes: key.scopes ?? [], permissions: key.permissions,
        paused_at: key.paused_at, disabled_at: key.disabled_at });
      out.set(key.team_member_id, list);
    }
  }
  return out;
}

/** The owner’s live check and the runtime roster must agree on which agents need keys. */
async function runtimeKeyState(service: SupabaseClient, rows: Row[]) {
  const [keys, manual] = await Promise.all([
    liveKeysOf(service, rows.map(row => row.id)),
    manualAssistantIds(service, rows.filter(row => row.delegate_of).map(row => row.id)),
  ]);
  return (row: Row) => {
    const agentKeys = keys.get(row.id) ?? [];
    const handInstalled = !!row.delegate_of && manual.has(row.id);
    const needsKey = !handInstalled && row.status !== 'suspended' && !row.retired_at && agentKeys.length === 0;
    return { agentKeys, handInstalled, needsKey };
  };
}

/** The live check needs counts only. Skip profiles, preferences, pause details and revision hashes. */
async function runtimeAgentCounts(service: SupabaseClient, rows: Row[]): Promise<AiServerView['agents']> {
  const running = rows.filter(row => !row.retired_at);
  const keyState = await runtimeKeyState(service, running);
  const assistants = running.filter(row => row.delegate_of).length;
  return {
    total: running.length, assistants, company: running.length - assistants,
    needs_key: running.filter(row => keyState(row).needsKey).length,
  };
}

async function presentAgents(service: SupabaseClient, rows: Row[], serverIds: string[]): Promise<AiServerAgent[]> {
  const personIds = [...new Set(rows.map((row) => row.delegate_of).filter(Boolean) as string[])];
  const [people, keyState, pause, preferences] = await Promise.all([
    personIds.length
      ? service.from('team_members').select('id, name, timezone').in('id', personIds).then(({ data }) => new Map(((data ?? []) as Row[]).map((p) => [p.id as string, p])))
      : Promise.resolve(new Map<string, Row>()),
    runtimeKeyState(service, rows),
    agentsPauseState(service),
    readAll<Row>((from, to) => service.from('assistant_preferences')
      .select('agent_id, updated_at, routine_person_id, routines').order('agent_id').range(from, to))
      .catch(error => {
        if (!missingAssistantColumns(error)) throw error;
        return readAll<Row>((from, to) => service.from('assistant_preferences')
          .select('agent_id, updated_at').order('agent_id').range(from, to));
      })
      .then(data => new Map(data.map(p => [p.agent_id, p]))),
  ]);
  return rows.map((row) => {
    const retired = !!row.retired_at;
    const status = row.status === 'suspended' ? 'suspended' : 'active';
    const { agentKeys, handInstalled, needsKey } = keyState(row);
    const owned = agentKeys.filter(key => !key.replaced && key.issuer && serverIds.includes(key.issuer));
    const pref = preferences.get(row.id);
    const routines = pref?.routine_person_id === row.delegate_of ? readRoutines(pref?.routines) : [];
    return {
      id: row.id,
      kind: row.delegate_of ? 'personal' : 'company',
      name: row.name,
      profile_revision: createHash('sha256').update(JSON.stringify([
        row.updated_at, pref?.updated_at, people.get(row.delegate_of)?.timezone, routines, handInstalled,
      ])).digest('hex'),
      person: row.delegate_of ? { id: row.delegate_of, name: people.get(row.delegate_of)?.name ?? '' } : null,
      template_key: row.assistant_template ?? row.agent_template_key ?? null,
      status,
      paused: !retired && (status === 'suspended' || !!row.agent_paused_at || !!row.delegate_paused_at || !!pause.paused_at),
      retired,
      ...(row.delegate_of ? { key_management: handInstalled ? 'manual' as const : 'managed' as const, assistant_routines: routines } : {}),
      needs_key: needsKey,
      expires_at: owned.length === 1 ? owned[0].expires_at : null,
      keys: agentKeys.map(({ id, name, prefix, expires_at, last_used_at, created_at, replaced }) =>
        ({ id, name, prefix, expires_at, last_used_at, created_at, replaced })),
      model: (row.runtime_model as string | null | undefined) ?? null,
    };
  });
}

export interface AiServerCaller extends AgentCaller {
  apiKeyId: string;
}

/**
 * GET /api/v1/ai-server/agents: the assistants and runtime-hosted company
 * agents the AI server runs, by name, paged. needs_key lists only those to
 * collect a key for. A company agent its Owner connects by hand is never
 * listed. The AI server key only.
 */
export async function listAiServerAgents(
  service: SupabaseClient,
  caller: AiServerCaller,
  filters: { needsKey?: boolean; offset: number; limit: number },
): Promise<{ rows: AiServerAgent[]; total: number }> {
  requireAgentsEnabled(caller.access);
  await requireAiServerKey(service, caller.apiKeyId);
  const agents = await presentAgents(service, await runtimeAgentRows(service, await keyServes(service, [caller.apiKeyId])), [caller.apiKeyId]);
  const shown = (filters.needsKey ? agents.filter((agent) => agent.needs_key) : agents)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  return { rows: shown.slice(filters.offset, filters.offset + filters.limit), total: shown.length };
}

export const aiServerKeySchema = z.object({
  /** Renew this server’s current connection or complete an Owner’s handover. */
  rotate: z.boolean().optional(),
  /** On rotate: hours the old key keeps working (default 24, at most 168). */
  overlap_hours: z.number().min(0).max(ROTATION_OVERLAP_MAX_HOURS).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  scopes: z.array(z.string().max(100)).min(1).max(100).optional(),
  read_only: z.boolean().optional(),
}).strict();
export type AiServerKeyInput = z.infer<typeof aiServerKeySchema>;

/**
 * POST /api/v1/ai-server/agents/{id}/key: the AI server collects an agent's
 * key once (409 key_exists while it has a live one), then rotates it with
 * rotate: true (409 no_key when it has none). A personal agent goes by
 * POST /api/v1/assistants/{id}/key's rules; a company agent must be set to
 * run on the AI server (else it reads as missing), active and not retired.
 * The key carries its runtime_key_scopes (else its template's), narrowed
 * to what the agent holds and the AI server key carries (left_out names
 * the rest), and records the AI server key, so revoking that revokes it.
 */
export async function collectAiServerAgentKey(service: SupabaseClient, caller: AiServerCaller, agentId: string, input: AiServerKeyInput, instanceId: string | null = null) {
  requireAgentsEnabled(caller.access);
  await requireAiServerKey(service, caller.apiKeyId);
  await requireAcceptedRuntime(service, caller.apiKeyId, instanceId);
  if (!UUID.test(agentId)) throw notFound('Agent');
  // Its model is the list's business, not the collect's: read without it.
  const { data, error } = await service.from('team_members').select(AGENT_COLUMNS_BEFORE_MODEL).eq('id', agentId).maybeSingle();
  if (error) fail(error);
  const agent = data as Row | null;
  if (!agent || agent.role !== 'agent' || (!agent.delegate_of && agent.runtime_hosted !== true)) throw notFound('Agent');
  // An agent this key does not run reads as missing, rotate included: a server for company agents never takes over an assistant.
  const serves = await keyServes(service, [caller.apiKeyId]);
  if (!servesAgent(serves, agent)) throw notFound('Agent');
  if (agent.retired_at) throw new ApiError(422, 'VALIDATION_ERROR', `${agent.name} is retired`, { reason: 'agent_retired' });
  if (agent.delegate_of && !(await readAssistantSettings(service)).enabled) {
    throw new ApiError(423, 'ASSISTANTS_OFF', 'Assistants are off: an Owner turns them on in AI > Setup', { reason: 'assistants_off' });
  }
  if (agent.status !== 'active') throw new ApiError(422, 'VALIDATION_ERROR', `${agent.name} is paused`, { reason: 'agent_suspended' });
  const granter: Granter = { memberId: caller.memberId, access: caller.access, scopes: caller.scopes ?? [] };
  const endpoint = `/api/v1/ai-server/agents/${agentId}/key`;

  if (input.rotate) {
    const live = (await liveKeysOf(service, [agentId])).get(agentId) ?? [];
    const current = live.filter(key => !key.replaced);
    const owned = current.filter(key => key.issuer === caller.apiKeyId);
    if (!current.length) throw new ApiError(409, 'CONFLICT', `${agent.name} has no key to rotate: collect one first`, { reason: 'no_key' });
    if (owned.length > 1 || (!owned.length && current.length > 1)) throw multipleKeys();
    const key = owned[0] ?? current[0];
    if (!owned.length) {
      if (agent.delegate_of) throw new ApiError(409, 'CONFLICT', 'This installation manages its own connection.', { reason: 'manual_connection' });
      if (key.issuer) throw manualConnection();
      const { data: move, error: moveError } = await service.from('team_members').select('runtime_takeover_key_id')
        .eq('id', agentId).eq('runtime_hosted', true).maybeSingle();
      if (moveError && !missingRuntimeSchema(moveError)) throw moveError;
      if (move?.runtime_takeover_key_id !== key.id) throw manualConnection();
    }
    if (key.disabled_at) throw new ApiError(409, 'CONFLICT', 'This key is switched off.', { reason: 'key_disabled' });
    const rotated = await rotateApiKey(service, { caller, granter, apiKeyId: caller.apiKeyId, endpoint, via: 'rest' }, key.id, { overlap_hours: input.overlap_hours },
      { aiServerAgent: true });
    return { key: rotated.key, secret: rotated.secret, left_out: [] as string[], replaced_key_id: rotated.previous.id, old_key_expires_at: rotated.previous.expires_at };
  }

  // A company agent's key carries exactly what it was set to run with: nothing in the body changes that.
  if (!agent.delegate_of && (input.scopes !== undefined || input.name !== undefined || input.read_only !== undefined)) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'A company agent\'s key carries exactly its own scopes: send no scopes, name or read_only', { reason: 'company_key_fixed' });
  }
  await claimCollect(service, agentId);
  try {
    return await collectOnce(service, caller, granter, agent, input, endpoint);
  } finally {
    await service.from('ai_server_collects').delete().eq('agent_id', agentId);
  }
}

/** A collect older than this is taken as abandoned (its request died) and may be taken over. */
const COLLECT_STALE_MS = 120_000;

/**
 * One collect per agent at a time (pm.ai_server_collects): two at once
 * would each see no key and each make one. The second is 409
 * collect_in_progress; the runtime retries after a moment.
 */
async function claimCollect(service: SupabaseClient, agentId: string): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const { error } = await service.from('ai_server_collects').insert({ agent_id: agentId });
    if (!error) return;
    if (error.code !== '23505') fail(error);
    const { data } = await service.from('ai_server_collects').select('started_at').eq('agent_id', agentId).maybeSingle();
    const started = (data as Row | null)?.started_at;
    if (started && Date.now() - new Date(started).getTime() < COLLECT_STALE_MS) break;
    await service.from('ai_server_collects').delete().eq('agent_id', agentId).lte('started_at', new Date(Date.now() - COLLECT_STALE_MS).toISOString());
  }
  throw new ApiError(409, 'CONFLICT', 'This agent\'s key is being collected right now: list it again in a moment', { reason: 'collect_in_progress' });
}

/**
 * Before the scope trigger, editing a key could leave wider runtime settings.
 * Expiry does not widen the last connection or permit taking a different one.
 * A fresh collection starts a new chain after expiry. Only disjoint chains
 * have a clear last one. A rotation, including its overlap, is a single chain.
 * A null serverId checks an Owner's move before a server has been chosen.
 */
async function companyRenewalLimit(service: SupabaseClient, agent: Row, serverId: string | null): Promise<Set<string> | null> {
  const keys = await readAll<Row>((from, to) => service.from('api_keys')
    .select('id, key_prefix, scopes, permissions, created_at, expires_at, revoked_at, paused_at, disabled_at, rotated_from, created_by_key_id')
    .eq('team_member_id', agent.id).order('created_at').order('id').range(from, to));
  const live = keys.filter(liveKey);
  if (live.length) {
    throw new ApiError(409, 'CONFLICT', `${agent.name} already has a key: rotate it (send rotate: true) instead`, { reason: 'key_exists', key_ids: live.map(key => key.id) });
  }
  const history = keys.filter(key => key.permissions !== 'connection' && !key.key_prefix.startsWith('pk_setup_'));
  if (!history.length) return null;
  const starts = new Map<string, number>();
  const replaced = new Set<string>();
  for (const key of history) {
    starts.set(key.id, starts.get(key.rotated_from) ?? Date.parse(key.created_at));
    if (key.rotated_from) replaced.add(key.rotated_from);
  }
  const tips = history.filter(key => !replaced.has(key.id));
  const previous = tips.pop();
  const start = previous && starts.get(previous.id);
  const endedAt = (key: Row) => Math.min(
    key.expires_at ? Date.parse(key.expires_at) : Infinity,
    key.revoked_at ? Date.parse(key.revoked_at) : Infinity,
  );
  if (!previous || !start || tips.some(key => !(endedAt(key) <= start))) {
    throw new ApiError(409, 'CONFLICT', `More than one connection could be renewed. ${recoverCompanyKey}`, { reason: 'multiple_key_histories' });
  }
  if (previous.permissions !== 'scoped' || previous.paused_at || previous.disabled_at) {
    throw new ApiError(409, 'CONFLICT', `The last key was paused, switched off or not scoped. ${recoverCompanyKey}`, { reason: 'key_not_transferable' });
  }
  if (!previous.created_by_key_id) {
    if (!agent.runtime_hosted || previous.revoked_at) throw manualConnection();
    const { data, error } = await service.from('team_members').select('runtime_takeover_key_id').eq('id', agent.id).eq('runtime_hosted', true).maybeSingle();
    if (error && !missingRuntimeSchema(error)) throw error;
    if (data?.runtime_takeover_key_id !== previous.id) throw manualConnection();
  } else if (previous.created_by_key_id !== serverId) {
    // revoke_api_key_tree stamps the issuer and its workers in one
    // statement. A worker withdrawn separately stays withdrawn.
    const { data, error } = await service.from('api_keys').select('ai_server, revoked_at, expires_at, host_all_runtime_agents')
      .eq('id', previous.created_by_key_id).maybeSingle();
    if (error) throw error;
    const sameHost = !serverId && data?.host_all_runtime_agents && liveKey(data);
    const replacedHost = data?.revoked_at && data.revoked_at === previous.revoked_at;
    if (!data?.ai_server || (!sameHost && !replacedHost)) throw manualConnection();
  }
  // Revoking a worker ends its secret. Its own server may replace it
  // while the assignment remains hosted, including after Undo.
  return new Set(previous.scopes ?? []);
}

/** Match the switch to the move check even when revoked keys are hidden. */
export async function endedCompanyMoveIssue(service: SupabaseClient, agent: Row) {
  try {
    await companyRenewalLimit(service, agent, null);
    return undefined;
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 409) return error.message;
    throw error;
  }
}

async function collectOnce(service: SupabaseClient, caller: AiServerCaller, granter: Granter, agent: Row, input: AiServerKeyInput, endpoint: string) {
  const agentId = agent.id as string;
  let made: { key: ApiKey & { created_by_key_id: string | null }; secret: string; left_out: string[] };
  if (agent.delegate_of) {
    made = await claimAssistantKey(service, { caller, granter, keyId: caller.apiKeyId }, agentId, { name: input.name, scopes: input.scopes, read_only: input.read_only });
  } else {
    const limit = await companyRenewalLimit(service, agent, caller.apiKeyId);
    // Its runtime_key_scopes (else its template's), bounded by what it holds and the AI server key carries.
    const wanted: string[] = (Array.isArray(agent.runtime_key_scopes) ? agent.runtime_key_scopes as string[] : null)
      ?? (agent.agent_template_key ? findAgentTemplate(agent.agent_template_key, await agentTemplateRegistry(service))?.scopes ?? [] : [...(limit ?? [])]);
    const held = new Set<string>(apiScopesFor(await resolveMemberAccess(service, agentId)));
    const grantable = grantableScopes(granter);
    const scopes = wanted.filter((scope) => (!limit || limit.has(scope)) && held.has(scope) && grantable.has(scope));
    if (scopes.length === 0) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'None of this agent\'s scopes can be granted: an Owner gives it powers on its Settings tab', { reason: 'scopes_required', template_scopes: wanted });
    }
    const granted = await checkKeyGrant(service, granter, { memberId: agentId, scopes });
    const key = await insertApiKey(service, {
      name: `${agent.name} key`, memberId: agentId, createdBy: caller.memberId, createdByKeyId: caller.apiKeyId,
      scopes: granted.scopes, permissions: 'scoped',
    });
    made = { ...key, left_out: wanted.filter((scope) => !scopes.includes(scope)) };
  }
  logAudit(service, {
    method: 'POST', endpoint, entityType: 'api_key', entityId: made.key.id, apiKeyId: caller.apiKeyId, teamMemberId: caller.memberId,
    requestBody: { agent_id: agentId, scopes: made.key.scopes }, afterSnapshot: made.key, statusCode: 201,
  });
  return made;
}

// ── Heartbeat and status ────────────────────────────────────────────────

// A runtime always supplies a turn start when busy. Explicit fields avoid
// reading previous health or accepting a different publisher's attributes.
const batchedBeat = z.object({
  member_id: z.string().uuid(),
  receipt: z.string().min(1).max(512),
  working: z.boolean(),
  turn_started_at: z.string().datetime({ offset: true }).optional(),
  status_note: z.string().trim().min(1).max(280),
  expected_interval_seconds: z.literal(60),
}).strict().refine((row) => row.working === !!row.turn_started_at);

const capacityCount = z.number().int().min(0).max(2147483647);
const capacitySchema = z.object({
  limit: z.number().int().min(1).max(32),
  target: capacityCount,
  running: capacityCount,
  queued: capacityCount,
  oldest_wait_seconds: capacityCount,
  skipped_late: capacityCount,
  interrupted: capacityCount,
  pressure: z.enum(['none', 'memory', 'cpu', 'provider']),
}).strict().refine(({ limit, target, running }) => target <= limit && running <= limit);

/** Why a runtime's AI account cannot be used (runtime/agent_runtime/trouble.py). */
export const accountSchema = z.object({
  kind: z.enum(ACCOUNT_TROUBLES),
  since: z.string().datetime({ offset: true }),
  resets_at: z.string().datetime({ offset: true }).optional(),
}).strict();

const updateStateSchema = z.enum(['linked', 'waiting', 'updating', 'failed']);

// Older app versions leave this column untouched on upsert. Never attach
// their latest heartbeat or a moved key to an earlier runtime's sample.
function hostSample(row: Row) {
  const sample = row.capacity;
  if (!sample || sample.instance_id !== row.instance_id || Date.parse(sample.reported_at) !== Date.parse(row.reported_at)) {
    return { capacity: null, update_state: null };
  }
  return {
    capacity: capacitySchema.safeParse(sample.values).data ?? null,
    update_state: updateStateSchema.safeParse(sample.update_state).data ?? null,
  };
}

export const aiServerHeartbeatSchema = z.object({
  capacity: capacitySchema.optional(),
  update_state: updateStateSchema.optional(),
  /** Why its AI account cannot be used, null while it works; left out until a job has shown which (lib/api/agent-trouble.ts). */
  account: accountSchema.nullable().optional(),
  agent_beats: z.array(batchedBeat).min(1).max(64).refine((rows) =>
    new Set(rows.map((row) => row.member_id.toLowerCase())).size === rows.length).optional(),
  version: z.string().trim().max(50).optional(),
  provider: z.string().trim().max(40).optional(),
  provider_ready: z.boolean(),
  feed_connected: z.boolean(),
  agents_hosted: z.number().int().min(0).max(100000),
  chat_workers: z.number().int().min(0).max(1000),
  errors: z.array(z.string().max(300)).max(20).optional(),
  /** This runtime's own id, the same on every beat: one live runtime per key. */
  instance_id: z.string().trim().min(1).max(100).optional(),
  /** Whether its backups are on (BACKUP_PASSPHRASE set). Sent once GET /api/v1/ai-server/backups has answered. */
  backups: z.object({ enabled: z.boolean() }).strict().optional(),
  /** The model it runs now (MODEL=auto follows the provider's newest; docs/agents/runtime.md, Model following). */
  model: z.string().trim().max(100).optional(),
  /** The newer model it holds back from and why; null or left out when nothing is held. */
  model_hold: z.object({
    model: z.string().trim().min(1).max(100),
    reason: z.enum(MODEL_HOLD_REASONS),
    detail: z.string().trim().max(300).optional(),
  }).strict().nullable().optional(),
}).strict();
export type AiServerHeartbeatInput = z.infer<typeof aiServerHeartbeatSchema>;

/** A stored model_hold as the card reads it; null when there is none or it is not one. */
function holdOf(value: unknown): AiServerModelHold | null {
  const hold = value as Row | null | undefined;
  if (!hold || typeof hold !== 'object' || typeof hold.model !== 'string' || !(MODEL_HOLD_REASONS as readonly string[]).includes(hold.reason)) return null;
  return { model: hold.model, reason: hold.reason as ModelHoldReason, detail: typeof hold.detail === 'string' && hold.detail ? hold.detail : null };
}

const presentHeartbeat = (row: Row): AiServerHeartbeat => ({
  version: row.version ?? null,
  provider: row.provider ?? null,
  provider_ready: row.provider_ready === true,
  feed_connected: row.feed_connected === true,
  agents_hosted: Number(row.agents_hosted ?? 0),
  chat_workers: Number(row.chat_workers ?? 0),
  errors: Array.isArray(row.errors) ? (row.errors as unknown[]).map(String) : [],
  reported_at: row.reported_at,
  instance_id: row.instance_id ?? null,
  backups_enabled: typeof row.backups_enabled === 'boolean' ? row.backups_enabled : null,
  model: typeof row.model === 'string' && row.model ? row.model : null,
  model_hold: holdOf(row.model_hold),
  rival: row.rival_instance_id && row.rival_seen_at && Date.now() - new Date(row.rival_seen_at).getTime() <= HEARTBEAT_STALE_SECONDS * 1000
    ? { instance_id: row.rival_instance_id, seen_at: row.rival_seen_at } : null,
});

/** When the accepted runtime was last heard from (its beat, or the Owner moving the key to it). */
const lastSeen = (row: Row): string => ([row.reported_at, row.accepted_at].filter(Boolean) as string[])
  .sort((a, b) => new Date(b).getTime() - new Date(a).getTime())[0];

/** Whether the accepted runtime on a key is still live (heard from in the last few minutes). */
const acceptedLive = (row: Row | null): row is Row => !!row?.instance_id && Date.now() - new Date(lastSeen(row)).getTime() <= HEARTBEAT_STALE_SECONDS * 1000;

function alreadyConnected(row: Row): ApiError {
  return new ApiError(409, 'CONFLICT', 'Another server is already running on this AI server key', {
    reason: 'runtime_already_connected',
    last_seen_at: lastSeen(row),
    hint: 'Stop the other server, or an Owner moves the key to this one in AI > Setup > AI server (Move to this server). It takes over on its own once the other has been quiet for 3 minutes.',
  });
}

async function heartbeatRow(service: SupabaseClient, apiKeyId: string): Promise<Row | null> {
  const { data, error } = await service.from('ai_server_heartbeats').select('*').eq('api_key_id', apiKeyId).maybeSingle();
  if (error) fail(error);
  return (data as Row | null) ?? null;
}

/**
 * A collect or rotate that names its runtime (X-Runtime-Instance) must come
 * from the runtime the key is accepted for, while that one is live: 409
 * runtime_already_connected otherwise. A call that names none is let through
 * (the header is additive).
 */
export async function requireAcceptedRuntime(service: SupabaseClient, apiKeyId: string, instanceId: string | null): Promise<void> {
  if (!instanceId) return;
  const row = await heartbeatRow(service, apiKeyId);
  if (acceptedLive(row) && row.instance_id !== instanceId.trim()) throw alreadyConnected(row);
}

/** POST /api/v1/ai-server/heartbeat: the AI server's health, kept per key (the last one). The AI server key only. */
export async function recordAiServerHeartbeat(service: SupabaseClient, caller: AiServerCaller, input: AiServerHeartbeatInput): Promise<AiServerHeartbeat> {
  await requireAiServerKey(service, caller.apiKeyId);
  const now = new Date().toISOString();
  const row = await heartbeatRow(service, caller.apiKeyId);
  const instance = input.instance_id ?? null;
  // One live runtime per key: a second one is refused, and the card shows it to the Owner.
  if (instance && acceptedLive(row) && row.instance_id !== instance) {
    const { error: rivalError } = await service.from('ai_server_heartbeats').update({ rival_instance_id: instance, rival_seen_at: now }).eq('api_key_id', caller.apiKeyId);
    if (rivalError) fail(rivalError);
    throw alreadyConnected(row);
  }
  const takesOver = !!instance && row?.instance_id !== instance;
  const acceptedInstance = instance ?? row?.instance_id ?? null;
  // A runtime that just restarted does not know yet: what it last said stands until its
  // reset time. Past it, the beat stores none, so its end is told once.
  const accountSaid = input.account !== undefined ? { account: input.account }
    : !takesOver && row?.capacity && 'account' in row.capacity ? { account: row.capacity.account } : null;
  if (accountSaid?.account && !troubleHolds({ resets_at: accountSaid.account.resets_at ?? null })) accountSaid.account = null;
  const beat: Row = {
    api_key_id: caller.apiKeyId,
    instance_id: acceptedInstance,
    accepted_at: takesOver ? now : row?.accepted_at ?? null,
    ...(instance && row?.rival_instance_id === instance ? { rival_instance_id: null, rival_seen_at: null } : {}),
    version: input.version ?? null,
    provider: input.provider ?? null,
    provider_ready: input.provider_ready,
    feed_connected: input.feed_connected,
    agents_hosted: input.agents_hosted,
    chat_workers: input.chat_workers,
    errors: input.errors ?? [],
    reported_at: now,
    capacity: input.capacity || input.update_state || accountSaid ? {
      ...accountSaid, values: input.capacity ?? null, update_state: input.update_state ?? null, reported_at: now, instance_id: acceptedInstance,
    } : null,
    // null when the runtime does not say (an older runtime).
    backups_enabled: input.backups?.enabled ?? null,
    model: input.model || null,
    model_hold: input.model_hold ? { model: input.model_hold.model, reason: input.model_hold.reason, detail: input.model_hold.detail || null } : null,
  };
  const write = (values: Row) => service.from('ai_server_heartbeats').upsert(values, { onConflict: 'api_key_id' }).select().single();
  let { data, error } = await write(beat);
  // A column a later migration adds is missing: the beat is kept without it
  // (backups, model and capacity shipped in three separate migrations).
  for (let retry = 0; retry < 3 && error && missingRuntimeSchema(error); retry++) {
    const message = error.message ?? '';
    const missing = /capacity/.test(message) ? ['capacity'] : /backups_enabled/.test(message) ? ['backups_enabled'] : /model/.test(message) ? ['model', 'model_hold'] : [];
    if (missing.length === 0 || missing.every((column) => !(column in beat))) break;
    for (const column of missing) delete beat[column];
    ({ data, error } = await write(beat));
  }
  if (error) fail(error);
  const stored = data as Row;
  // Only when the beat's model was kept: before the migration there is nothing to compare.
  if ('model' in beat) await tellOwnersOfModel(service, caller.apiKeyId, row, beat);
  if ('capacity' in beat) await tellOwnersOfAccount(service, caller.apiKeyId, row, beat);
  return presentHeartbeat(stored);
}

/**
 * Tells the workspace Owners in-app, once per change: the AI server moved to
 * another model (never on its first model), or it holds back from a newer
 * one for a new reason. A beat that repeats what was stored tells nobody.
 * Never fails the beat.
 */
async function tellOwnersOfModel(service: SupabaseClient, apiKeyId: string, before: Row | null, beat: Row) {
  const notes: { title: string; message: string | null; entityId: string }[] = [];
  const was = typeof before?.model === 'string' && before.model ? before.model as string : null;
  const now = beat.model as string | null;
  if (was && now && was !== now) {
    notes.push({ title: `The AI server moved to ${now} (was ${was}).`, message: 'Agents without a model of their own run on it now.', entityId: `${apiKeyId}:model` });
  }
  const held = holdOf(before?.model_hold);
  const hold = holdOf(beat.model_hold);
  if (hold && (held?.model !== hold.model || held?.reason !== hold.reason)) {
    notes.push({
      // An unreadable model list names no newer model (the runtime sends the one it runs).
      title: hold.reason === 'catalog' ? `The AI server cannot check for a newer model: ${MODEL_HOLD_WORDS.catalog}` : `The AI server is holding ${hold.model}: ${MODEL_HOLD_WORDS[hold.reason]}`,
      message: hold.detail ?? (now ? `It stays on ${now}.` : null),
      entityId: `${apiKeyId}:hold`,
    });
  }
  await tellOwners(service, notes.map((note) => ({ ...note, category: 'agent_activity' })));
}

/** The Owners hear once when the AI account stops working, and once when it works again. */
async function tellOwnersOfAccount(service: SupabaseClient, apiKeyId: string, before: Row | null, beat: Row) {
  const now = reportedAccount(beat);
  if (now === undefined) return;
  // As it was stored, even past its reset time: the end is told by this beat.
  const was = accountSchema.safeParse(before?.capacity?.account).data;
  const note = accountNotice(was ? { ...was, resets_at: null, detail: null } : null, now);
  if (note) await tellOwners(service, [{ ...note, entityId: `${apiKeyId}:account`, category: now ? 'agent_offline' : 'agent_back' }]);
}

/** Never fails the beat. */
async function tellOwners(service: SupabaseClient, notes: { title: string; message: string | null; entityId: string; category: string }[]) {
  if (notes.length === 0) return;
  try {
    const { data: owners, error } = await service.from('team_members').select('id').eq('role', 'owner').eq('status', 'active');
    if (error) throw error;
    for (const owner of (owners ?? []) as Row[]) {
      for (const note of notes) {
        await upsertNotification(service, {
          userId: owner.id as string, title: note.title.slice(0, 200), message: note.message?.slice(0, 500) ?? null, link: '/ai?tab=setup#ai-server',
          entityType: 'ai_server', entityId: note.entityId, category: note.category,
        });
      }
    }
  } catch (error) {
    console.error('[ai-server] could not tell the Owners', error);
  }
}

/**
 * Move to this server (POST /api/v1/ai-server/keys/{id}/move-runtime,
 * MCP move_ai_server_runtime): an Owner accepts the runtime that was refused
 * on this key, so it takes over at its next beat and the other is refused.
 */
export async function moveAiServerRuntime(service: SupabaseClient, access: AccessContext, memberId: string, keyId: string, door: 'rest' | 'app' = 'rest') {
  requireOwner(access, 'moves the AI server');
  if (!UUID.test(keyId)) throw notFound('AI server key');
  const row = await heartbeatRow(service, keyId);
  if (!row) throw notFound('AI server key');
  const waiting = !!row.rival_instance_id && !!row.rival_seen_at && Date.now() - new Date(row.rival_seen_at).getTime() <= HEARTBEAT_STALE_SECONDS * 1000;
  if (!waiting) throw new ApiError(409, 'CONFLICT', 'No other server is waiting on this key', { reason: 'no_other_runtime' });
  const now = new Date().toISOString();
  const { data, error } = await service.from('ai_server_heartbeats')
    .update({
      instance_id: row.rival_instance_id, accepted_at: now, rival_instance_id: row.instance_id, rival_seen_at: null,
      ...('capacity' in row ? { capacity: null } : {}),
    }).eq('api_key_id', keyId).select().single();
  if (error) fail(error);
  const { error: auditError } = await insertAuditRows(service, {
    method: 'POST', endpoint: `/api/v1/ai-server/keys/${keyId}/move-runtime`, entity_type: 'api_key', entity_id: keyId, team_member_id: memberId,
    before_snapshot: { instance_id: row.instance_id }, after_snapshot: { instance_id: row.rival_instance_id }, status_code: 200, ...(door === 'app' ? { via: 'app' } : {}),
  });
  if (auditError) console.error('[ai-server] move audit write failed', auditError);
  return presentHeartbeat(data as Row);
}

const EMPTY_VIEW = (assistantsOn: boolean): AiServerView => ({
  app_version: currentVersion(), assistants_on: assistantsOn, keys: [], heartbeat: null, agents: { total: 0, assistants: 0, company: 0, needs_key: 0 }, collected: 0,
  backup: { state: 'unknown', last_at: null, size_bytes: null, kept: 0 },
});

/** Backup status depends only on the newest heartbeat and the age of its key. */
async function heartbeatsAndBackup(service: SupabaseClient, keys: Row[]) {
  const { data } = await service.from('ai_server_heartbeats').select('*').in('api_key_id', keys.map(key => key.id));
  const beats = (data ?? []) as Row[];
  const newest = [...beats].sort((a, b) => b.reported_at.localeCompare(a.reported_at))[0];
  const latestKey = newest && keys.find(key => key.id === newest.api_key_id);
  const enabled = typeof newest?.backups_enabled === 'boolean' ? newest.backups_enabled : null;
  const backup = await readBackupSummary(service, enabled, latestKey?.created_at ?? null);
  return { beats, latestId: newest?.api_key_id as string | undefined, backup };
}

/**
 * The AI server as an Owner reads it (GET /api/workspace/ai-server, GET
 * /api/v1/ai-server/status): its working keys with each one's last
 * heartbeat, the agents it runs and how many still need a key. Never a
 * secret. Before the migration: nothing connected.
 */
export async function aiServerView(service: SupabaseClient, access: AccessContext): Promise<AiServerView> {
  requireOwner(access, 'reads the AI server');
  const [{ enabled: assistantsOn }, { data, error }] = await Promise.all([
    readAssistantSettings(service),
    service.from('api_keys').select('id, name, key_prefix, created_at, last_used_at, expires_at, revoked_at, paused_at')
      .eq('ai_server', true).is('revoked_at', null).order('created_at', { ascending: false }),
  ]);
  if (error) {
    if (missingRuntimeSchema(error)) return EMPTY_VIEW(assistantsOn);
    throw error;
  }
  const keys = ((data ?? []) as Row[]).filter(liveKey);
  if (keys.length === 0) return EMPTY_VIEW(assistantsOn);
  const ids = keys.map((key) => key.id as string);
  const [{ beats, latestId, backup }, { data: marks }, agents, collected, accounts] = await Promise.all([
    heartbeatsAndBackup(service, keys),
    // The down alert (pm.ai_server_watch). Before the migration there is none: no outage.
    service.from('watchdog_marks').select('subject_id, since').eq('kind', 'ai_server_down').in('subject_id', ids),
    keyServes(service, ids).then(serves => runtimeAgentRows(service, serves, assistantsOn)).then(rows => runtimeAgentCounts(service, rows)),
    readAll<Row>((from, to) => service.from('api_keys').select('team_member_id, expires_at, revoked_at').in('created_by_key_id', ids).is('revoked_at', null).order('id').range(from, to))
      .catch(() => [] as Row[]),
    accountTroubleByKey(service).catch(() => new Map<string, never>()),
  ]);
  const pausedKeys = new Set(keys.filter((key) => key.paused_at).map((key) => key.id as string));
  const downBy = aiServerDownByKey(
    beats.map((row) => ({ api_key_id: row.api_key_id as string, reported_at: row.reported_at as string, watched: !pausedKeys.has(row.api_key_id) })),
    new Map(((marks ?? []) as Row[]).map((row) => [row.subject_id as string, row.since as string])),
  );
  const beatBy = new Map(beats.map((row) => [row.api_key_id as string, { ...presentHeartbeat(row), ...hostSample(row), down_since: downBy.get(row.api_key_id) ?? null,
    account: accounts.get(row.api_key_id) ?? null }]));
  const latest = latestId ? beatBy.get(latestId) ?? null : null;
  return {
    app_version: currentVersion(),
    assistants_on: assistantsOn,
    keys: keys.map((key) => ({
      id: key.id, name: key.name, prefix: key.key_prefix, created_at: key.created_at, last_used_at: key.last_used_at ?? null,
      expires_at: key.expires_at ?? null, paused_at: key.paused_at ?? null, heartbeat: beatBy.get(key.id) ?? null,
    })),
    heartbeat: latest,
    agents,
    collected: new Set(collected.filter(liveKey).map((row) => row.team_member_id as string)).size,
    backup,
  };
}
