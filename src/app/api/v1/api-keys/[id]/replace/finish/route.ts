import { withApi } from '@/lib/api/middleware';
import { finishKeyReplace } from '@/lib/api/key-replace';
import { currentApiVia } from '@/lib/api/request-context';
import { success } from '@/lib/api/response';
import { finishKeyReplaceSchema, type FinishKeyReplace } from '@/lib/schemas/api-keys';

/**
 * Settles a key's replacement: keep new stops the old secret now, keep old
 * drops the new one before it is used (409 nothing_to_finish when there is
 * nothing to stop or drop).
 *
 * Permission: api_keys.manage_all, or assistants.provision.
 */
export const POST = withApi<FinishKeyReplace, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId }) => success(
  await finishKeyReplace(supabase, {
    caller: { memberId: teamMemberId, access, scopes },
    granter: { memberId: teamMemberId, access, scopes },
    apiKeyId,
    endpoint: `/api/v1/api-keys/${params.id}/replace/finish`,
    via: currentApiVia(),
  }, params.id, body),
), { schema: finishKeyReplaceSchema, permission: ['api_keys.manage_all', 'assistants.provision'] });
