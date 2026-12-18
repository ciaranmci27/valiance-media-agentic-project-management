import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllowsProject, delegateOf, resolveMemberAccess } from './access';
import type { AgentCaller } from './agent-owners';
import { requireAssistantJob } from './assistant-access';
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

/** A later worker or human approver must never lend an assistant authority.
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
    const scopes = await requireAssistantJob(db, agentId, actions, keyId, personId, isAssistantPlan(method, path));
    const access = await resolveMemberAccess(db, agentId);
    if (!scopes || !access || access.principal_id !== personId) throw denied();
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
