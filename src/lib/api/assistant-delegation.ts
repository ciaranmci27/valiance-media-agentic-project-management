import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext, PermissionKey } from '@/lib/access-control';
import { ASSISTANT_SWITCHES } from '@/lib/assistant';
import { actionRules, assistantPolicy } from '@/lib/assistant-actions';
import type { FeatureMode } from '@/lib/assistant-management';
import { missingAssistantTable } from './assistant-schema';
import { memoized } from './request-memo';

export interface Addition {
  id: string;
  permission: PermissionKey;
  /** An originally held permission still has to be held. */
  member: boolean;
}
export interface Delegation {
  id: string;
  agent_id: string;
  person_id: string;
  api_key_id: string;
  setting: string;
  state: 'pending' | 'approved' | 'enabled' | 'denied' | 'closed';
  source: 'owner' | 'policy' | 'manual';
  additions: Addition[];
  decided_by: string | null;
}

export const delegatedSettings = ASSISTANT_SWITCHES.filter(s =>
  Object.values(actionRules).some(rule => rule.setting === s && rule.any.length));
export const policyMode = (modes: Map<string, FeatureMode>, setting: string) => modes.get(setting) ?? 'ask';
export async function delegationDefaults(db: SupabaseClient) {
  return memoized('assistant:defaults', async () => {
    const { data, error } = await db.from('assistant_delegation_defaults').select('setting, mode').order('setting');
    if (missingAssistantTable(error)) return new Map<string, FeatureMode>();
    if (error) throw error;
    return new Map<string, FeatureMode>((data ?? []).map(row => [row.setting, row.mode]));
  });
}

export async function delegationRows(db: SupabaseClient, agentId: string) {
  return memoized('assistant:decisions:' + agentId, async () => {
    const { data, error } = await db.from('assistant_delegations')
      .select('id, agent_id, person_id, api_key_id, setting, state, source, additions, decided_by')
      .eq('agent_id', agentId).order('setting');
    if (missingAssistantTable(error)) return [];
    if (error) throw error;
    return (data ?? []) as Delegation[];
  });
}

export async function restrictions(db: SupabaseClient, agentId: string, personId: string) {
  return memoized('assistant:restricted:' + agentId + ':' + personId, async () => {
    const { data, error } = await db.from('team_member_permissions').select('permission_key')
      .in('member_id', [agentId, personId]).eq('effect', 'deny');
    if (error) throw error;
    return new Set<string>((data ?? []).map(row => row.permission_key));
  });
}

// No user-provided permission names. Only the narrow first permission for
// the action can be added. Alternative, broader grants are never created.
export function actionAddition(agent: AccessContext, id: string): Addition | undefined {
  const permission = actionRules[id]?.any[0];
  return permission ? { id, permission, member: !agent.api_permissions.includes(permission) } : undefined;
}

export function allowedAdditions(rows: Delegation[], modes: Map<string, FeatureMode>, denied: Set<string>, agent: AccessContext, keyId: string) {
  const rules: Addition[] = [];
  for (const row of rows) {
    if (row.state !== 'enabled' || row.person_id !== agent.principal_id || row.api_key_id !== keyId || row.source === 'manual') continue;
    const mode = policyMode(modes, row.setting);
    if (mode === 'off' || (row.source === 'policy' && mode !== 'allow') || (row.source === 'owner' && !row.decided_by)) continue;
    if (!row.additions.every(extra => {
      const rule = actionRules[extra.id];
      return rule && rule.any[0] === extra.permission && policyMode(modes, rule.setting) !== 'off'
        && (row.source !== 'policy' || policyMode(modes, rule.setting) === 'allow')
        && !denied.has(extra.permission) && (extra.member || agent.api_permissions.includes(extra.permission));
    })) continue;
    rules.push(...row.additions);
  }
  return rules;
}

/** Reads what was delegated. The answer is decided per key, against the agent's own access. */
export async function delegatedFor(db: SupabaseClient, agentId: string, personId: string): Promise<(keyId: string, agent: AccessContext) => Addition[]> {
  const rows = await delegationRows(db, agentId);
  if (!rows.some(r => r.state === 'enabled' && r.person_id === personId && r.source !== 'manual')) return () => [];
  const [modes, denied] = await Promise.all([delegationDefaults(db), restrictions(db, agentId, personId)]);
  return (keyId, agent) => allowedAdditions(rows, modes, denied, agent, keyId);
}

/** Use grants only for the named active actions, never on the caller's
 * identity, unrelated routes or generic API keys. */
export function delegatedCaller(agent: AccessContext, scopes: string[], additions: Addition[], actions: string[]) {
  // Requested replies need the approved read prerequisite even with sorting
  // off. Only draft routes project inbox.drafts then. Never add inbox.read
  // to the enabled actions, which would unlock unrelated mail.
  const permissions = additions.filter(add => actions.includes(add.id)
    || (add.id === 'inbox.read' && actions.includes('inbox.drafts'))).map(add => add.permission);
  if (!permissions.length) return { access: agent, scopes };
  return {
    access: { ...agent, api_permissions: [...new Set([...agent.api_permissions, ...permissions])] },
    scopes: [...new Set([...scopes, ...permissions])],
  };
}

export function withDelegation(input: Parameters<typeof assistantPolicy>[0], additions: Addition[]) {
  return assistantPolicy({ ...input, delegated: input.readOnly || !input.supported ? [] : additions });
}
