import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { getServiceClient } from '@/lib/api/supabase-service';
import { resumeImport } from '@/lib/import/asana/service';
import { kickImport } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** Resumes a paused import where it stopped (a running one is nudged on if no worker has it). */
export const POST = withApi<unknown, { id: string }>(async ({ params, apiKeyId, teamMemberId }) => {
  const startedAt = Date.now();
  const service = getServiceClient();
  const job = await resumeImport(service, params.id);
  if (job.status === 'running' && !job.working && !job.wait_until) kickImport(job.id, { startedAt });
  logAudit(service, { method: 'POST', endpoint: `/api/v1/imports/asana/jobs/${params.id}/resume`, entityType: 'import_job', entityId: params.id, apiKeyId, teamMemberId, statusCode: 200 });
  return success(job);
}, { optionalBody: true, permission: 'data.import' });
