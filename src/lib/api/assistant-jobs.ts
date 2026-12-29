import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllowsProject, delegateOf } from './access';
import type { AgentCaller } from './agent-owners';
import { assistantJobCaller } from './assistant-access';
import { assistantRouteActions, isAssistantPlan } from './assistant-routes';
import { forbidden } from './errors';
import { apiRequestContext, currentApiKeyId } from './request-context';
import { withRequestMemo } from './request-memo';

type Origin = { assistant_key_id: string | null; assistant_person_id: string | null };
const denied = () => forbidden('This assistant no longer has access to the requested work.', { reason: 'assistant_action_unavailable' });

/** Save the trusted requester when creating a queue entry, or replacing
 * what a schedule makes. A temporary delegation is not a personal binding.
 */
export async function assistantJobOrigin(db: SupabaseClient, access: AccessContext, keyId = currentApiKeyId()): Promise<Origin> {
  const request = apiRequestContext.getStore();
  if (request?.personal) {
    if (!keyId || request.keyId !== keyId || !request.principalId || request.principalId !== access.principal_id) throw denied();
    return { assistant_person_id: request.principalId, assistant_key_id: keyId };
  }
  if (access.role === 'agent' && access.principal_id && request?.personal === undefined) {
    const person = await delegateOf(db, access.member_id);
    if (!keyId || person !== access.principal_id) throw denied();
    return { assistant_person_id: person, assistant_key_id: keyId };
  }
  return { assistant_person_id: null, assistant_key_id: null };
}

/**
 * A person deciding, in person, what their own assistant proposed. That is
 * their work, done with their own access: it goes through whatever has
 * become of the assistant since (a new key, a switch turned off, a proposal
 * from before the app recorded who it was for). It has to be their assistant
 * now, and the proposal has to have been made for them.
 */
export async function decidesForThemself(db: SupabaseClient, person: AccessContext, agentId: string | null, origin: Record<string, unknown>): Promise<boolean> {
  if (!agentId || person.role === 'agent' || person.principal_id) return false;
  const madeFor = origin.assistant_person_id as string | null;
  if (madeFor && madeFor !== person.member_id) return false;
  // Read with the proposal: nobody's assistant needs no second look.
  if ((origin.proposer as { delegate_of: string | null } | null | undefined)?.delegate_of === null) return false;
  return await delegateOf(db, agentId) === person.member_id;
}

/** A later worker or another approver must never lend an assistant authority.
 * Share reads within this check only. An earlier step may have lost access.
 */
export function checkAssistantJob(
  db: SupabaseClient, agentId: string | null, origin: Record<string, unknown>,
  method: string, path: string, body: unknown, projectId?: string | null,
): Promise<AgentCaller | null> {
  return withRequestMemo(async () => {
    const personId = origin.assistant_person_id as string | null;
    const keyId = origin.assistant_key_id as string | null;
    if (!agentId) {
      if (personId || keyId) throw denied();
      return null;
    }
    if (!personId && !keyId && !await delegateOf(db, agentId)) return null;
    const actions = assistantRouteActions(method, path, body);
    if (!personId || !keyId || !actions?.length) throw denied();
    const caller = await assistantJobCaller(db, agentId, actions, keyId, personId, isAssistantPlan(method, path) ? 'plan' : undefined);
    if (!caller || caller.access.principal_id !== personId) throw denied();
    const { access, scopes } = caller;
    if (projectId) {
      if (!accessAllowsProject(access, projectId, 'api')) throw denied();
      const { data, error } = await db.from('project_agents').select('status')
        .eq('agent_id', agentId).eq('project_id', projectId).maybeSingle();
      if (error) throw error;
      if (data?.status === 'paused') throw denied();
    }
    return { memberId: agentId, access, scopes };
  });
}
