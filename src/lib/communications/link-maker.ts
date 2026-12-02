import type { SupabaseClient } from '@supabase/supabase-js';

/** A task link as far as who made it goes. */
export interface LinkOrigin {
  task_id: string;
  triage_id?: unknown;
  linked_by?: unknown;
}

/**
 * Who made each task link to an email: 'agent' or 'person'. An agent when its
 * triage made the link, when the member who linked it is an agent (a link made
 * through the API, with no triage), or, with no one recorded (older rows, or a
 * member since removed), when an agent created the task. Otherwise a person:
 * a person linking an agent's task is still the person's link.
 *
 * creators maps each task id to its tasks.created_by.
 */
export async function linkMaker(
  service: SupabaseClient,
  links: LinkOrigin[],
  creators: Map<string, string | null>,
): Promise<(link: LinkOrigin) => 'agent' | 'person'> {
  const ids = [...new Set([...links.map((link) => link.linked_by as string | null), ...creators.values()]
    .filter((id): id is string => !!id))];
  let agents = new Set<string>();
  if (ids.length) {
    const { data, error } = await service.from('team_members').select('id').eq('role', 'agent').in('id', ids);
    if (error) throw error;
    agents = new Set(((data ?? []) as { id: string }[]).map((row) => row.id));
  }
  return (link) => {
    if (link.triage_id) return 'agent';
    const maker = (link.linked_by as string | null) ?? creators.get(link.task_id) ?? null;
    return maker && agents.has(maker) ? 'agent' : 'person';
  };
}
