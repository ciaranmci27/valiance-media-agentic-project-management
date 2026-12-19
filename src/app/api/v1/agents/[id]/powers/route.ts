import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { currentAiSetup, currentApiVia } from '@/lib/api/request-context';
import { capSetupScopes } from '@/lib/api/ai-setup-guard';
import { forbidden } from '@/lib/api/errors';
import { permissionLabel } from '@/lib/access-control';
import { getAgentPowers, setAgentPowers, setAgentPowersSchema, type SetAgentPowers } from '@/lib/api/agent-powers';

/**
 * What a company agent may do, as one list: scopes (everything its live
 * keys carry and every power given to it on its own), held (what a key for
 * it may carry now), given (its own powers), live_keys, out_of_step (some
 * live key lacks part of the list) and can_edit.
 *
 * Permission: api_keys.manage_all, with the AI agents module on.
 */
export const GET = withApi<unknown, { id: string }>(async ({ supabase, params, access, scopes, teamMemberId }) => {
  return success(await getAgentPowers(supabase, { memberId: teamMemberId, access, scopes }, params.id));
}, { permission: 'api_keys.manage_all' });

/**
 * Replaces scopes on a single key when the summary matches it. Separate
 * Team permissions stay. For multiple keys or extra Team grants use PATCH
 * /api-keys/{id}. Minting rules apply to additions.
 *
 * Permission: api_keys.manage_all, with the AI agents module on.
 */
export const PUT = withApi<SetAgentPowers, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId }) => {
  const caller = { memberId: teamMemberId, access, scopes };
  if (currentAiSetup()) {
    // An AI setup session adds at most the agent's template powers, and never a
    // sensitive one (deep security review finding 8): those are the Owner's to
    // add on the agent's Access.
    // Check pending approvals first, including on ambiguous key sets.
    const current = await getAgentPowers(supabase, caller, params.id);
    const added = [...new Set(body.scopes)].filter((scope) => current.live_keys.length === 0
      ? !current.scopes.includes(scope)
      : current.live_keys.some((key) => !key.scopes.includes(scope)));
    const cap = await capSetupScopes(supabase, added, { agentId: params.id });
    if (cap.confirm.length) {
      throw forbidden(`While setting up with AI, these powers are added by the Owner on the agent's Access: ${cap.confirm.map(permissionLabel).join(', ')}.`, {
        reason: 'ai_setup_needs_owner',
        needs_owner: cap.confirm,
        hint: 'Leave them out. Tell the Owner to add them on the agent\'s Access after the session.',
      });
    }
  }
  return success(await setAgentPowers(supabase, caller, params.id, body, { kind: 'api', scopes, apiKeyId, via: currentApiVia() }));
}, { schema: setAgentPowersSchema, permission: 'api_keys.manage_all' });
