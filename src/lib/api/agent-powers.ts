import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { apiScopesFor } from '@/lib/access-control';
import { isLivePowerKey, mergedPowers, powersOutOfStep, powersPlan } from '@/lib/agent-access-ui';
import type { ApiKey } from '@/lib/types';
import { resolveMemberAccess } from './access';
import { callerHolds, type AgentCaller } from './agent-owners';
import { mayGiveAgentScopes } from './agent-scope-grants';
import { memberApiKeys } from './agent-setup';
import { requireAgentsEnabled } from './agents';
import { insertAuditRows } from './audit';
import { ApiError, forbidden, notFound } from './errors';
import { editApiKey, editApiKeyOverApi } from './key-edit';

/**
 * A company agent's powers summarize the permissions carried by its live
 * keys and those given in Team. Only a single matching key can be changed
 * here. All other edits use an explicit key ID. Key-managed grants follow
 * key-edit.ts, and separate Team grants remain under Team's control.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export const setAgentPowersSchema = z.object({
  /** The replacement scopes of the sole matching key. */
  scopes: z.array(z.string().min(1).max(100)).min(1, 'Choose at least one thing it may do').max(300),
}).strict();
export type SetAgentPowers = z.infer<typeof setAgentPowersSchema>;

export interface AgentPowersView {
  agent_id: string;
  name: string;
  personal: boolean;
  /** What it may do: one list. */
  scopes: string[];
  /** What it holds now on the API channel (its role and anything given to it): a key may carry these. */
  held: string[];
  /** Powers given to it on its own, beyond or beside its role. */
  given: string[];
  live_keys: { id: string; name: string; scopes: string[] }[];
  /** At least one key has narrower scopes than the summary. */
  out_of_step: boolean;
  /** The caller may save the list. */
  can_edit: boolean;
  /** The caller may add a power the agent's role lacks (an Owner). */
  can_give_beyond_role: boolean;
}

async function loadAgent(db: SupabaseClient, agentId: string): Promise<Row> {
  const { data, error } = await db.from('team_members').select('id, name, role, status, delegate_of').eq('id', agentId).maybeSingle();
  if (error) throw error;
  const row = data as Row | null;
  if (!row) throw notFound('Agent');
  if (row.role !== 'agent') throw new ApiError(422, 'VALIDATION_ERROR', `${row.name} is not an agent`, { reason: 'agents_only' });
  return row;
}

async function ownAllows(db: SupabaseClient, agentId: string): Promise<string[]> {
  const { data, error } = await db.from('team_member_permissions').select('permission_key')
    .eq('member_id', agentId).eq('access_channel', 'api').eq('effect', 'allow');
  if (error) throw error;
  return (data ?? []).map(row => row.permission_key as string);
}

function liveKeys(keys: ApiKey[], now: number): ApiKey[] {
  return keys.filter((key) => key.permissions !== 'connection' && isLivePowerKey(key, now));
}

function mayRead(caller: AgentCaller): void {
  if (!callerHolds(caller, 'api_keys.manage_all')) {
    throw forbidden('Only who manages every API key sees what an agent may do', { reason: 'not_key_manager' });
  }
}

export async function getAgentPowers(db: SupabaseClient, caller: AgentCaller, agentId: string, now: number = Date.now()): Promise<AgentPowersView> {
  requireAgentsEnabled(caller.access);
  const agent = await loadAgent(db, agentId);
  mayRead(caller);
  const [keys, ownScopes, access] = await Promise.all([memberApiKeys(db, agentId), ownAllows(db, agentId), resolveMemberAccess(db, agentId)]);
  const live = liveKeys(keys, now);
  const differs = powersOutOfStep(live, ownScopes, now);
  const personal = !!agent.delegate_of;
  return {
    agent_id: agent.id,
    name: agent.name,
    personal,
    scopes: mergedPowers(live, ownScopes, now),
    held: access ? (apiScopesFor(access) as string[]) : [],
    given: [...new Set(ownScopes)].sort(),
    live_keys: live.map((key) => ({ id: key.id, name: key.name, scopes: [...(key.scopes ?? [])] })),
    out_of_step: differs,
    can_edit: !personal && agent.status === 'active' && live.length === 1 && !differs && caller.memberId !== agentId,
    can_give_beyond_role: !personal && mayGiveAgentScopes(caller.access),
  };
}

/** How a save reaches the keys: the screens' edit (signed in) or the API's (a calling key). */
export type PowersVia =
  | { kind: 'app' }
  | { kind: 'api'; scopes: string[]; apiKeyId: string; via: 'rest' | 'mcp' | 'app' };

export async function setAgentPowers(
  db: SupabaseClient, caller: AgentCaller, agentId: string, body: SetAgentPowers, via: PowersVia = { kind: 'app' }, now: number = Date.now(),
): Promise<AgentPowersView> {
  requireAgentsEnabled(caller.access);
  const agent = await loadAgent(db, agentId);
  if (caller.memberId === agentId) throw forbidden('An agent never changes what it may do itself', { reason: 'own_powers' });
  mayRead(caller);
  if (agent.delegate_of) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'A personal assistant does what its person allows: its person changes its key on Your assistant', { reason: 'personal_agent' });
  }
  if (agent.status !== 'active') {
    throw new ApiError(422, 'VALIDATION_ERROR', `${agent.name} is suspended: reactivate it to change what it may do`, { reason: 'member_suspended' });
  }
  const [keys, own] = await Promise.all([memberApiKeys(db, agentId), ownAllows(db, agentId)]);
  const plan = powersPlan(liveKeys(keys, now), own, body.scopes, now);
  if (plan.reason) {
    const message = plan.reason === 'no_live_key' ? `${agent.name} has no working key. Make one first.`
      : plan.reason === 'multiple_live_keys' ? 'This agent has multiple keys. Edit the specific key on its Settings tab.'
        : 'This agent has separate Team permissions. Edit its key directly on the Settings tab.';
    throw new ApiError(409, 'CONFLICT', message, { reason: plan.reason, hint: 'For an existing key, use update_api_key with its ID and its own scopes.' });
  }
  const [keyId] = plan.keysToChange;
  if (keyId) {
    if (via.kind === 'app') {
      const result = await editApiKey(db, { memberId: caller.memberId, access: caller.access }, keyId, { scopes: plan.scopes });
      if (result.status !== 200) {
        const message = (result.body as { error: string }).error;
        throw new ApiError(result.status, result.status === 403 ? 'FORBIDDEN' : result.status === 404 ? 'NOT_FOUND' : result.status === 409 ? 'CONFLICT' : result.status === 422 ? 'VALIDATION_ERROR' : 'INTERNAL_ERROR', message, { reason: 'key_edit_refused', key_id: keyId });
      }
    } else {
      await editApiKeyOverApi(db, { memberId: caller.memberId, access: caller.access, scopes: via.scopes, apiKeyId: via.apiKeyId, via: via.via }, keyId, { scopes: plan.scopes });
    }
    const { error: auditError } = await insertAuditRows(db, {
      method: 'PUT',
      endpoint: via.kind === 'app' ? `/api/workspace/agents/${agentId}/powers` : `/api/v1/agents/${agentId}/powers`,
      entity_type: 'team_member',
      entity_id: agentId,
      api_key_id: via.kind === 'api' ? via.apiKeyId : null,
      team_member_id: caller.memberId,
      request_body: { scopes: plan.scopes, keys_changed: plan.keysToChange, powers_taken_away: [] },
      status_code: 200,
      ...(via.kind === 'app' ? { via: 'app' } : via.via !== 'rest' ? { via: via.via } : {}),
    });
    if (auditError) console.error('[API] agent powers audit write failed', auditError);
  }
  return getAgentPowers(db, caller, agentId, now);
}
