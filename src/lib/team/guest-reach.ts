import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';

/**
 * What a Guest (a client) may know about the people in the workspace: only
 * the people on the projects they are on, and of them only a name, a
 * picture, whether it is a person or an agent, and whether they are active.
 * Never an email, title, time zone, role, task counts or anyone else.
 *
 * Every read of team members that a guest can reach (the team directory,
 * GET /api/v1/team-members and its MCP tool list_team, a member's profile,
 * chat references, and pm.get_team_directory() in the database) narrows to
 * this. The guest's own row is theirs to read in full where the read
 * already allowed it.
 */

/**
 * Whether this access is held to the guest rule: a guest themselves, or an
 * agent acting for one (their own assistant, or any agent with an X-Act-For
 * token naming them: intersectAccess carries the person's role as
 * principal_role).
 */
export function isGuestReader(access: Pick<AccessContext, 'role' | 'principal_role'> | null | undefined): boolean {
  return access?.role === 'guest' || access?.principal_role === 'guest';
}

/** The guest the rule is about: the person an agent acts for, or the caller. */
function guestIdOf(access: Pick<AccessContext, 'member_id' | 'principal_id' | 'principal_role'>): string {
  return access.principal_role === 'guest' && access.principal_id ? access.principal_id : access.member_id;
}

/**
 * The live projects (not in Trash) the guest is a member of. Membership
 * only: what else a guest was granted (projects.read_all) never widens it.
 */
export async function guestProjectIds(service: SupabaseClient, access: Pick<AccessContext, 'member_id' | 'principal_id' | 'principal_role'>): Promise<string[]> {
  const { data, error } = await service
    .from('project_members')
    .select('project_id, project:projects!inner(id)')
    .eq('member_id', guestIdOf(access))
    .is('project.deleted_at', null);
  if (error) throw error;
  return [...new Set(((data ?? []) as { project_id: string }[]).map((row) => row.project_id))];
}

/**
 * The members a guest shares a live project with, themselves included (and
 * the caller, when an agent acts for them).
 */
export async function guestPeerIds(service: SupabaseClient, access: Pick<AccessContext, 'member_id' | 'principal_id' | 'principal_role'>): Promise<Set<string>> {
  const peers = new Set<string>([access.member_id, guestIdOf(access)]);
  const projectIds = await guestProjectIds(service, access);
  if (!projectIds.length) return peers;
  const { data, error } = await service.from('project_members').select('member_id').in('project_id', projectIds);
  if (error) throw error;
  for (const row of (data ?? []) as { member_id: string }[]) peers.add(row.member_id);
  return peers;
}

/** A person shows as 'member' and an agent as 'agent': the kind, never the role behind it. */
export function guestVisibleRole(role: string | null | undefined): 'agent' | 'member' {
  return role === 'agent' ? 'agent' : 'member';
}

export interface GuestVisibleMember {
  id: string;
  name: string;
  avatar: string;
  role: 'agent' | 'member';
  status: 'active' | 'suspended';
}

/** A co-member as a guest sees them. */
export function guestVisibleMember(member: { id: string; name?: string | null; avatar?: string | null; role?: string | null; status?: string | null }): GuestVisibleMember {
  return {
    id: member.id,
    name: member.name ?? '',
    avatar: member.avatar ?? '',
    role: guestVisibleRole(member.role),
    status: member.status === 'suspended' ? 'suspended' : 'active',
  };
}
