import type { SupabaseClient } from '@supabase/supabase-js';

/** Initials colors are shared appearance. Never fetch private notes or
 * examples when displaying a list of agents. */
export async function agentColors(service: SupabaseClient, ids: string[]): Promise<Map<string, number>> {
  const tones = new Map<string, number>();
  if (!ids.length) return tones;
  const { data } = await service.from('assistant_preferences').select('agent_id, avatar_tone').in('agent_id', ids);
  for (const row of data ?? []) {
    if (row.avatar_tone != null) tones.set(row.agent_id, row.avatar_tone);
  }
  return tones;
}
