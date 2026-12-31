import type { SupabaseClient } from '@supabase/supabase-js';
import { apiScopesFor, type AccessContext } from '@/lib/access-control';
import { CHAT_POWERS, hasChatPowers, withChatPowers, type AgentChatState } from '@/lib/agent-chat';
import { chatKey, workingKeysOf, type ChatKey } from '@/lib/chat/chat-ready';
import { resolveMemberAccess } from './access';
import { appliedTemplateKey } from './agent-context';
import { callerHolds, type AgentCaller } from './agent-owners';
import { agentTemplateRegistry } from './agent-registries';
import { addAgentScopeGrants, mayGiveAgentScopes, removeAgentScopeGrants } from './agent-scope-grants';
import { grantableScopes } from './agent-setup';
import { fitAiServerKeysTo } from './ai-server';
import { insertAuditRows } from './audit';
import { ApiError, forbidden } from './errors';
import { editApiKey, editApiKeyOverApi } from './key-edit';
import { assertPersonCaller } from './people-only';
import { currentAiSetup, currentApiKeyId, currentAuditVia } from './request-context';

/**
 * "People can chat with this agent" (lib/agent-chat.ts), read and written as
 * one switch. The agent and the key it works with both need the two chat
 * powers; an agent on the AI server also needs them in the scopes its next
 * key is collected with, and on the AI server's own key, which can only hand
 * on what it carries. Turning it on sets all of them or none. Company agents
 * only: an assistant always chats with its person.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

/** The key that answers chat for it: the one that already can, else its only one, else the one that already hears messages. */
function answeringKey(keys: ChatKey[]): ChatKey | null {
  const replaced = new Set(keys.map((key) => key.rotated_from).filter(Boolean));
  const usable = keys.filter((key) => key.permissions === 'scoped' && !replaced.has(key.id));
  const ready = usable.filter(chatKey);
  if (ready.length) return ready[ready.length - 1];
  if (usable.length === 1) return usable[0];
  const hears = usable.filter((key) => key.scopes.includes('notifications.manage_own'));
  return hears.length === 1 ? hears[0] : null;
}

async function anyRow(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<boolean> {
  const { data, error } = await query;
  // A table or column an older database lacks: nothing there to hear chat.
  return !error && ((data ?? []) as unknown[]).length > 0;
}

/** Whether something hears this agent's chat: the AI server, a webhook or a host key for it, or it has answered before. */
async function hearsChat(service: SupabaseClient, agent: Row): Promise<boolean> {
  if (agent.runtime_hosted === true) return true;
  const hosted = service.from('api_keys').select('expires_at').contains('host_agent_ids', [agent.id]).is('revoked_at', null)
    .then(({ data, error }) => !error && ((data ?? []) as Row[]).some((key) => !key.expires_at || Date.parse(key.expires_at) > Date.now()));
  const found = await Promise.all([
    anyRow(service.from('webhook_endpoints').select('id').eq('is_active', true).eq('member_id', agent.id).contains('events', ['chat.message']).limit(1)),
    hosted,
    anyRow(service.from('chat_messages').select('id').eq('agent_id', agent.id).eq('direction', 'outbound').eq('status', 'sent').limit(1)),
  ]);
  return found.some(Boolean);
}

/** The scopes its next key on the AI server is collected with. */
async function storedScopes(service: SupabaseClient, agent: Row): Promise<string[]> {
  if (Array.isArray(agent.runtime_key_scopes)) return agent.runtime_key_scopes as string[];
  const key = await appliedTemplateKey(service, agent.id);
  return key ? (await agentTemplateRegistry(service)).find((template) => template.key === key)?.scopes ?? [] : [];
}

const everHadKey = (service: SupabaseClient, agentId: string) =>
  anyRow(service.from('api_keys').select('id').eq('team_member_id', agentId).neq('permissions', 'connection').not('key_prefix', 'like', 'pk_setup_%').limit(1));

/** The switch as this viewer sees it; null for an assistant, which has none. */
export async function agentChatState(service: SupabaseClient, access: AccessContext, agent: Row): Promise<AgentChatState | null> {
  if (agent.role !== 'agent' || agent.delegate_of) return null;
  const [agentAccess, keyMap, hears] = await Promise.all([
    resolveMemberAccess(service, agent.id), workingKeysOf(service, [agent.id]), hearsChat(service, agent),
  ]);
  const keys = keyMap.get(agent.id) ?? [];
  const holds = hasChatPowers(agentAccess ? apiScopesFor(agentAccess) : []);
  const hosted = agent.runtime_hosted === true;
  const on = holds && (keys.length ? keys.some(chatKey) : !hosted || hasChatPowers(await storedScopes(service, agent)));
  const settled = keys.length ? !!answeringKey(keys) : hosted && !(await everHadKey(service, agent.id));
  return {
    on,
    answers: hears,
    issue: on ? null : !hears ? 'no_listener' : settled ? null : hosted && !keys.length ? 'connecting' : 'keys',
    can_change: mayGiveAgentScopes(access) && agent.status === 'active' && !agent.retired_at,
  };
}

function editRefused(result: { status: number; body: unknown }, keyId: string): ApiError {
  const message = (result.body as { error?: string }).error ?? 'The key could not be changed';
  const code = result.status === 403 ? 'FORBIDDEN' : result.status === 404 ? 'NOT_FOUND' : result.status === 409 ? 'CONFLICT' : result.status === 422 ? 'VALIDATION_ERROR' : 'INTERNAL_ERROR';
  return new ApiError(result.status, code, message, { reason: 'key_edit_refused', key_id: keyId });
}

/** Sets one key's scopes as Settings does, or over the API as update_api_key does. */
async function setKeyScopes(service: SupabaseClient, caller: AgentCaller, key: ChatKey, scopes: string[]): Promise<void> {
  if (caller.scopes === null) {
    const result = await editApiKey(service, { memberId: caller.memberId, access: caller.access }, key.id, { scopes });
    if (result.status !== 200) throw editRefused(result, key.id);
    return;
  }
  await editApiKeyOverApi(service, {
    memberId: caller.memberId, access: caller.access, scopes: caller.scopes, apiKeyId: currentApiKeyId()!, via: currentAuditVia() === 'rest' ? 'rest' : 'mcp',
  }, key.id, { scopes });
}

/** Checked before anything about the agent changes. */
export function assertMaySetChat(caller: AgentCaller, agent: Row): void {
  assertPersonCaller(caller.access);
  if (agent.delegate_of) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'An assistant always chats with its person: this switch is for company agents', { reason: 'chat_company_only' });
  }
  if (!mayGiveAgentScopes(caller.access)) throw forbidden('Only an Owner chooses whether people can chat with an agent', { reason: 'owner_only' });
  if (!callerHolds(caller, 'api_keys.manage_all')) {
    throw forbidden('Changing who can chat with an agent changes its key, which needs api_keys.manage_all', { reason: 'missing_key_scope', needs: 'api_keys.manage_all' });
  }
  if (caller.scopes !== null) {
    const grantable = grantableScopes({ memberId: caller.memberId, access: caller.access, scopes: caller.scopes });
    const beyond = CHAT_POWERS.filter((scope) => !grantable.has(scope));
    if (beyond.length) throw forbidden(`A key can only grant scopes it holds itself: ${beyond.join(', ')}`, { reason: 'scope_escalation', beyond_caller: beyond });
  }
  if (currentAiSetup()) {
    throw forbidden('While setting up with AI, send chat: true when you hire the agent: the Owner then allows it on the setup screen', { reason: 'ai_setup_owner_allows' });
  }
}

/** Turns chat on or off for a company agent. Answers whether anything changed. */
export async function setAgentChat(service: SupabaseClient, caller: AgentCaller, agent: Row, on: boolean): Promise<boolean> {
  assertActive(agent);
  const before = await agentChatState(service, caller.access, agent);
  if (before?.on === on) return false;
  if (on) await turnOn(service, caller, agent);
  else await turnOff(service, caller, agent);
  // Over the API the route records the whole change itself.
  if (caller.scopes !== null) return true;
  const { error } = await insertAuditRows(service, {
    method: 'PATCH', endpoint: `/api/workspace/agents/${agent.id}`, entity_type: 'team_member', entity_id: agent.id, api_key_id: null,
    team_member_id: caller.memberId, request_body: { chat: on }, before_snapshot: { chat: !on }, after_snapshot: { chat: on }, status_code: 200, via: 'app',
  });
  if (error) console.error('[agents] chat switch audit write failed', error);
  return true;
}

/**
 * The key chat is turned on for; null when the AI server makes its first one.
 * Refuses, changing nothing, when no key or no clear key answers for it: one
 * that had a key before gets a new one with at most what the last could do
 * (companyRenewalLimit), so chat waits until that key exists.
 */
async function keyToOpen(service: SupabaseClient, agent: Row): Promise<ChatKey | null> {
  const keys = (await workingKeysOf(service, [agent.id])).get(agent.id) ?? [];
  const key = answeringKey(keys);
  if (key) return key;
  if (keys.length) {
    throw new ApiError(409, 'CONFLICT', `${agent.name} has more than one key, or one that only reads. Choose the one that answers chat on its Settings tab.`, { reason: 'multiple_live_keys' });
  }
  if (agent.runtime_hosted === true && !(await everHadKey(service, agent.id))) return null;
  throw new ApiError(409, 'CONFLICT', agent.runtime_hosted === true
    ? `Your AI server is still connecting ${agent.name}. Turn chat on once it has its key.` : `${agent.name} has no working key. Connect it on its Settings tab first.`, { reason: 'no_live_key' });
}

/** Everything that can refuse turning chat on, before an edit that also moves the agent (hosted: where it runs after it) writes anything. */
export async function assertChatCanOpen(service: SupabaseClient, access: AccessContext, agent: Row, hosted: boolean): Promise<void> {
  assertActive(agent);
  const was = agent.runtime_hosted === true;
  if (was && !hosted) {
    throw new ApiError(422, 'VALIDATION_ERROR', `Moving ${agent.name} off the AI server stops its key. Connect its own host first, then turn chat on.`, { reason: 'no_live_key' });
  }
  if (was === hosted && (await agentChatState(service, access, agent))?.on) return;
  await keyToOpen(service, { ...agent, runtime_hosted: hosted });
}

function assertActive(agent: Row): void {
  if (agent.status !== 'active') {
    throw new ApiError(422, 'VALIDATION_ERROR', `${agent.name} is suspended: reactivate it first`, { reason: 'member_suspended' });
  }
}

async function turnOn(service: SupabaseClient, caller: AgentCaller, agent: Row): Promise<void> {
  const hosted = agent.runtime_hosted === true;
  const key = await keyToOpen(service, agent);
  const access = await resolveMemberAccess(service, agent.id);
  const held = new Set<string>(access ? apiScopesFor(access) : []);
  const given = await addAgentScopeGrants(service, agent.id, CHAT_POWERS.filter((scope) => !held.has(scope)), caller.memberId, key?.id ?? null);
  try {
    if (hosted) {
      // The AI server's own key first: until it carries them, the next key it collects would leave them out.
      await fitAiServerKeysTo(service, caller.access, caller.memberId, agent.id, [...CHAT_POWERS]);
      const base = Array.isArray(agent.runtime_key_scopes) ? agent.runtime_key_scopes as string[] : key?.scopes ?? await storedScopes(service, agent);
      if (!hasChatPowers(agent.runtime_key_scopes)) await storeScopes(service, agent.id, withChatPowers(base, true));
    }
    if (key && !chatKey(key)) await setKeyScopes(service, caller, key, withChatPowers(key.scopes, true));
  } catch (failure) {
    if (hosted) await storeScopes(service, agent.id, agent.runtime_key_scopes ?? null).catch((error) => console.error('[agents] chat scopes not put back', error));
    await removeAgentScopeGrants(service, agent.id, given).catch((error) => console.error('[agents] chat grants not undone', error));
    throw failure;
  }
}

async function storeScopes(service: SupabaseClient, agentId: string, scopes: string[] | null): Promise<void> {
  const { error } = await service.from('team_members').update({ runtime_key_scopes: scopes }).eq('id', agentId);
  if (error) throw error;
}

/**
 * Off takes acting for people away from the agent first, which closes chat at
 * once everywhere, then off its keys. A grant an Owner made in Team goes too;
 * when the agent role itself gives it, this agent alone is denied it.
 */
async function turnOff(service: SupabaseClient, caller: AgentCaller, agent: Row): Promise<void> {
  const [power] = CHAT_POWERS;
  const own = () => service.from('team_member_permissions');
  const { error } = await own().delete().eq('member_id', agent.id).eq('access_channel', 'api').eq('permission_key', power).eq('effect', 'allow');
  if (error) throw error;
  const access = await resolveMemberAccess(service, agent.id);
  if (access && (apiScopesFor(access) as string[]).includes(power)) {
    const { error: denyError } = await own().upsert(
      { member_id: agent.id, permission_key: power, access_channel: 'api', effect: 'deny', created_by: caller.memberId },
      { onConflict: 'member_id,permission_key,access_channel' });
    if (denyError) throw denyError;
  }
  for (const key of (await workingKeysOf(service, [agent.id])).get(agent.id) ?? []) {
    if (key.scopes.includes(power)) await setKeyScopes(service, caller, key, withChatPowers(key.scopes, false));
  }
  if (agent.runtime_hosted === true) {
    const { data, error: readError } = await service.from('team_members').select('runtime_key_scopes').eq('id', agent.id).maybeSingle();
    if (readError) throw readError;
    const stored = await storedScopes(service, { ...agent, ...(data as Row | null) });
    if (stored.includes(power)) await storeScopes(service, agent.id, withChatPowers(stored, false));
  }
}
