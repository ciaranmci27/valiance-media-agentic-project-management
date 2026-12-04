import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { getServiceClient } from '@/lib/api/supabase-service';
import { cancelImport } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/** Cancels the import. What it already added stays; a new import adds the rest. */
export const POST = withApi<unknown, { id: string }>(async ({ params, apiKeyId, teamMemberId }) => {
  const service = getServiceClient();
  const job = await cancelImport(service, params.id);

  logAudit(service, { method: 'POST', endpoint: `/api/v1/imports/asana/jobs/${params.id}/cancel`, entityType: 'import_job', entityId: params.id, apiKeyId, teamMemberId, statusCode: 200 });
  return success(job);
}, { optionalBody: true, permission: 'data.import' });
