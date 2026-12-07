import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { getServiceClient } from '@/lib/api/supabase-service';
import { clearImportPerson, personId, pickSchema, setImportPerson } from '@/lib/import/asana/people';

export const dynamic = 'force-dynamic';

/**
 * One Asana person's pick: a teammate, or Nobody (member_id null). Every
 * later import uses it in place of email matching. DELETE drops the pick,
 * back to email matching only.
 */
export const PUT = withApi<{ member_id: string | null }, { id: string }>(async ({ params, body, apiKeyId, teamMemberId }) => {
  const service = getServiceClient();
  const saved = await setImportPerson(service, personId(params.id), body.member_id, teamMemberId);
  logAudit(service, { method: 'PUT', endpoint: `/api/v1/imports/asana/people/${params.id}`, entityType: 'import_person', apiKeyId, teamMemberId, requestBody: { asana_user: params.id, member_id: body.member_id }, statusCode: 200 });
  return success(saved);
}, { schema: pickSchema, permission: 'data.import' });

export const DELETE = withApi<unknown, { id: string }>(async ({ params, apiKeyId, teamMemberId }) => {
  const service = getServiceClient();
  const cleared = await clearImportPerson(service, personId(params.id));
  logAudit(service, { method: 'DELETE', endpoint: `/api/v1/imports/asana/people/${params.id}`, entityType: 'import_person', apiKeyId, teamMemberId, requestBody: { asana_user: params.id }, statusCode: 200 });
  return success(cleared);
}, { permission: 'data.import' });
