import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { replaceApiKey } from '@/lib/api/key-replace';
import { currentApiVia } from '@/lib/api/request-context';
import { replaceApiKeySchema, type ReplaceApiKey } from '@/lib/schemas/api-keys';

/**
 * A new secret for the same key, in this answer only. The one in use keeps
 * working until the new one is first used, and after that while something
 * still uses it (30 days at most); stop_old_now ends it at once. A
 * rotation's rules apply, and a key never replaces itself (409 own_key).
 * The Idempotency-Key header is refused because the answer holds a secret.
 *
 * Permission: api_keys.manage_all, or assistants.provision.
 */
export const POST = withApi<ReplaceApiKey, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId }) => {
  const replaced = await replaceApiKey(supabase, {
    caller: { memberId: teamMemberId, access, scopes },
    granter: { memberId: teamMemberId, access, scopes },
    apiKeyId,
    endpoint: `/api/v1/api-keys/${params.id}/replace`,
    via: currentApiVia(),
  }, params.id, body);
  return NextResponse.json({ success: true, data: replaced }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}, { schema: replaceApiKeySchema, optionalBody: true, permission: ['api_keys.manage_all', 'assistants.provision'], returnsSecret: true });
