import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { getServiceClient } from '@/lib/api/supabase-service';
import { startAsanaImport } from '@/lib/import/asana/service';
import { kickImport, startSchema } from '@/lib/import/asana/route-helpers';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Starts importing the chosen Asana projects with the saved token. It runs
 * in the background in short steps; follow it with GET .../jobs/{id}. What
 * is missing here is added, and tasks and comments already here are brought
 * up to date field by field, never over a change made here (rows.ts says
 * exactly what). Nothing is removed. restore_deleted brings back what was imported and then deleted
 * here, in the chosen projects only. One import at a time (409 import_open).
 */
export const POST = withApi<{ workspace_id: string; project_ids: string[]; restore_deleted?: boolean }>(async ({ body, apiKeyId, teamMemberId }) => {
  const startedAt = Date.now();
  const service = getServiceClient();
  const job = await startAsanaImport(service, teamMemberId, body);
  kickImport(job.id, { setUpScheduler: true, startedAt });
  logAudit(service, { method: 'POST', endpoint: '/api/v1/imports/asana/jobs', entityType: 'import_job', entityId: job.id, apiKeyId, teamMemberId, requestBody: body, statusCode: 201 });
  return created(job);
}, { schema: startSchema, permission: 'data.import' });
