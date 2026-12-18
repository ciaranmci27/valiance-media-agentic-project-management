import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from './errors';

/** The roster and both automatic renewal paths share the same decision. */
export async function manualAssistantIds(db: SupabaseClient, agentIds: string[]) {
  if (!agentIds.length) return new Set<string>();
  const { data, error } = await db.rpc('manual_assistant_ids', { p_agents: agentIds });
  // Until the migration can establish ownership, leave every existing
  // credential in place and refuse automatic collection and rotation.
  if (error?.code === '42883' || error?.code === 'PGRST202') return new Set(agentIds);
  if (error) throw error;
  if (!Array.isArray(data)) throw new Error('Assistant connection ownership unavailable');
  return new Set<string>(data);
}

export async function assistantKeyManagement(db: SupabaseClient, agentId: string) {
  return (await manualAssistantIds(db, [agentId])).has(agentId) ? 'manual' as const : 'managed' as const;
}

export async function requireManagedConnection(db: SupabaseClient, agentId: string) {
  if (await assistantKeyManagement(db, agentId) === 'manual') {
    throw new ApiError(409, 'CONFLICT', 'This installation manages its own connection.', { reason: 'manual_connection' });
  }
}
