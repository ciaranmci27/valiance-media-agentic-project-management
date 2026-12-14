import type { SupabaseClient } from '@supabase/supabase-js';
import { badRequest } from './errors';

/** A handoff never adds anyone to a project or task. Only check existing membership in scope. */
export async function assertDeliveryPerson(
  db: SupabaseClient,
  kind: 'lead' | 'reviewer',
  id: string,
  memberId: string,
  replacement?: string[],
) {
  const lead = kind === 'lead';
  const message = lead ? 'Choose an active person already on the project.' : 'Choose a person already assigned to this task.';
  if (replacement && !replacement.includes(memberId)) throw badRequest(message);
  const { data, error } = await db.from(lead ? 'project_members' : 'task_assignees')
    .select('member_id, member:team_members!inner(role,status)')
    .eq(lead ? 'project_id' : 'task_id', id)
    .eq('member_id', memberId)
    .eq('member.status', 'active')
    .in('member.role', ['owner', 'admin', 'member'])
    .maybeSingle();
  if (error) throw error;
  if (!data) throw badRequest(message);
}
