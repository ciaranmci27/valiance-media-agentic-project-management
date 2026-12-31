import type { SupabaseClient } from '@supabase/supabase-js';
import { hasChatPowers } from '@/lib/agent-chat';
import { isLivePowerKey } from '@/lib/agent-access-ui';
import { accessAllows, resolveMemberAccess } from '@/lib/api/access';
import { readAll } from '@/lib/api/read-all';

/**
 * Whether an agent's keys let it answer chat. Reading and answering a
 * person's message needs both chat powers on the agent's own key
 * (lib/agent-chat.ts), so an agent whose working keys all lack one is not
 * open to chat, whatever the agent itself holds: a message to it would never
 * be answered. An agent with no working key is not judged here: its
 * connection state already says it cannot answer.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export interface ChatKey {
  id: string;
  scopes: string[];
  permissions: string;
  rotated_from: string | null;
  created_by_key_id: string | null;
}

/** Each agent's working keys, oldest first. */
export async function workingKeysOf(service: SupabaseClient, ids: readonly string[]): Promise<Map<string, ChatKey[]>> {
  const out = new Map<string, ChatKey[]>();
  const now = Date.now();
  for (let i = 0; i < ids.length; i += 100) {
    const rows = await readAll<Row>((from, to) => service.from('api_keys')
      .select('id, key_prefix, scopes, permissions, expires_at, revoked_at, disabled_at, team_member_id, rotated_from, created_by_key_id')
      .in('team_member_id', ids.slice(i, i + 100)).is('revoked_at', null).neq('permissions', 'connection').order('created_at').order('id').range(from, to));
    for (const row of rows) {
      if (!isLivePowerKey({ ...row, scopes: row.scopes ?? [] } as never, now)) continue;
      out.set(row.team_member_id, [...(out.get(row.team_member_id) ?? []), {
        id: row.id, scopes: row.scopes ?? [], permissions: row.permissions, rotated_from: row.rotated_from ?? null, created_by_key_id: row.created_by_key_id ?? null,
      }]);
    }
  }
  return out;
}

/** A key that can receive and answer chat. */
export const chatKey = (key: ChatKey) => key.permissions !== 'read_only' && hasChatPowers(key.scopes);

/** Of these agents, the ones no working key keeps from answering chat. */
export async function keysAnswerChat(service: SupabaseClient, ids: readonly string[]): Promise<Set<string>> {
  const keys = await workingKeysOf(service, ids);
  return new Set(ids.filter((id) => !keys.get(id)?.length || keys.get(id)!.some(chatKey)));
}

/** Whether people can chat with this company agent: it may act for them, and a key it works with can answer. Null when its access could not be read. */
export async function openToChat(service: SupabaseClient, agentId: string): Promise<boolean | null> {
  const [access, ready] = await Promise.all([resolveMemberAccess(service, agentId).catch(() => null), keysAnswerChat(service, [agentId])]);
  return access ? accessAllows(access, 'agents.act_for', 'api') && ready.has(agentId) : null;
}

/**
 * Whether a message from a chat app is passed to this agent. Wider than
 * openToChat: a key that hears messages but may not act for people can still
 * message someone who just wrote, or be here to send alerts, so it keeps
 * hearing answers. Only an agent whose chat is off, or whose keys cannot hear
 * at all, is not asked. Null when its access could not be read.
 */
export async function hearsChatApps(service: SupabaseClient, agentId: string): Promise<boolean | null> {
  const [access, keys] = await Promise.all([resolveMemberAccess(service, agentId).catch(() => null), workingKeysOf(service, [agentId])]);
  const own = keys.get(agentId) ?? [];
  return access ? accessAllows(access, 'agents.act_for', 'api') && (!own.length || own.some((key) => key.scopes.includes('notifications.manage_own'))) : null;
}
