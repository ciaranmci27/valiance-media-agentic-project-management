import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { ApiError, notFound } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';

export const dynamic = 'force-dynamic';

const credentialMembersSchema = z.object({
  member_ids: z.array(z.string().uuid()).max(500),
}).strict();

/**
 * Who a project credential is shared with (the credential's Share in the app): exactly member_ids, every one
 * a member of the project (422 otherwise); an empty list shares it with nobody. Values are never read or
 * answered here. A person's own API key only (no connected AI tool carries credentials.manage): an agent never changes who sees a secret
 * (403 people_only). Answers { credential_id, member_ids }.
 */
export const PUT = withApi<z.infer<typeof credentialMembersSchema>>(async ({ supabase, params, body, access, apiKeyId, teamMemberId }) => {
  assertPersonCaller(access);
  const { id, credentialId } = params as { id: string; credentialId: string };
  const { data: credential, error } = await supabase.from('project_credentials').select('id')
    .eq('id', credentialId).eq('project_id', id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!credential) throw notFound('Credential');
  const { data: before, error: beforeError } = await supabase.from('project_credential_members').select('member_id').eq('credential_id', credentialId);
  if (beforeError) throw beforeError;
  const memberIds = [...new Set(body.member_ids.map((member) => member.toLowerCase()))];
  const { error: setError } = await supabase.rpc('set_credential_members_for_api', {
    p_granted_by: teamMemberId, p_credential_id: credentialId, p_member_ids: memberIds,
  });
  if (setError) {
    if (/assigned project members/.test(setError.message ?? '')) {
      throw new ApiError(422, 'VALIDATION_ERROR', 'Credentials can only be shared with members of the project', { reason: 'not_project_member' });
    }
    throw setError;
  }
  const result = { credential_id: credentialId, member_ids: memberIds };
  logAudit(supabase, {
    method: 'PUT', endpoint: `/api/v1/projects/${id}/credentials/${credentialId}/members`, entityType: 'credential', entityId: credentialId,
    apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: { member_ids: (before ?? []).map((row) => (row as { member_id: string }).member_id) },
    afterSnapshot: result, statusCode: 200,
  });
  return success(result);
}, { schema: credentialMembersSchema, permission: 'credentials.manage' });
