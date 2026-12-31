import type { SupabaseClient } from '@supabase/supabase-js';
import { uuid } from '@/lib/schemas/shared';
import { callerHolds, canManageAgent, type AgentCaller } from './agent-owners';
import { requireAgentsEnabled } from './agents';
import { forbidden, notFound } from './errors';
import { permissionAlternatives } from './middleware';
import { assertPersonCaller } from './people-only';
import { currentConnection } from './request-context';

export async function profileTarget(service: SupabaseClient, caller: AgentCaller, agentId: string, write: boolean) {
  assertPersonCaller(caller.access);
  requireAgentsEnabled(caller.access);
  if (caller.access.role === 'guest' || caller.access.status !== 'active') throw forbidden('You cannot open this profile.');
  if (!uuid.safeParse(agentId).success) throw notFound('Agent');
  const { data: member, error } = await service.from('team_members')
    .select('id, name, title, avatar, description, agent_role, timezone, delegate_of, updated_at')
    .eq('id', agentId).eq('role', 'agent').maybeSingle();
  if (error) throw error;
  if (!member) throw notFound('Agent');
  const delegateId: string | null = member.delegate_of ?? null;
  const self = delegateId === caller.memberId;
  const scoped = (permission: 'team.read' | 'tasks.read' | 'tasks.manage_assigned') =>
    permissionAlternatives(permission).some((key) => callerHolds(caller, key));
  const personalEdit = self && (caller.scopes === null || scoped('tasks.manage_assigned'));
  const personalAccess = personalEdit || (self && !write && scoped('tasks.read'));
  const teamAccess = caller.scopes === null || scoped('team.read');
  // A connected AI tool opens its person's own assistant, never manages a company agent.
  const manager = !personalAccess && teamAccess && !currentConnection() && await canManageAgent(service, caller, member.id);
  const canEdit = personalEdit || manager;
  if (!personalAccess && !canEdit && (write || !teamAccess || !callerHolds(caller, 'agents.manage'))) {
    throw forbidden('Only the person this assistant works for or an agent manager can open this profile.');
  }
  const personal = delegateId !== null;
  const canEditStyle = personal ? personalEdit : canEdit;
  const canEditTimezone = canEdit && !personal && callerHolds(caller, 'team.manage');
  return { member, personalAccess, access: { personal, delegateId, canEdit, canEditStyle, canEditTimezone } };
}

export async function requireProfileTarget(service: SupabaseClient, caller: AgentCaller, agentId: string, write: boolean) {
  return (await profileTarget(service, caller, agentId, write)).access;
}
