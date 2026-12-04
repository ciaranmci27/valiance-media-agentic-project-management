import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { getServiceClient } from '@/lib/api/supabase-service';
import { pauseImport } from '@/lib/import/asana/service';

export const dynamic = 'force-dynamic';

/** Pauses the import after the step it is on. Nothing is lost; resume picks up there. */
export const POST = withApi<unknown, { id: string }>(async ({ params, apiKeyId, teamMemberId }) => {
  const service = getServiceClient();
  const job = await pauseImport(service, params.id);

  logAudit(service, { method: 'POST', endpoint: `/api/v1/imports/asana/jobs/${params.id}/pause`, entityType: 'import_job', entityId: params.id, apiKeyId, teamMemberId, statusCode: 200 });
  return success(job);
}, { optionalBody: true, permission: 'data.import' });
