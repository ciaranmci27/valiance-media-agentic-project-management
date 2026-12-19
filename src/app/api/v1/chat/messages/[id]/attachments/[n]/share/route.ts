import { sharePhoto, sharePhotoSchema } from '@/lib/api/assistant-photo';
import { logAudit } from '@/lib/api/audit';
import { forbidden } from '@/lib/api/errors';
import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';

// Only the in-app decision can enter the handler. The pending write binds
// both the image and its exact destination. The caller supplies no bytes.
export const POST = withApi(async ({ supabase, params, body, teamMemberId, apiKeyId, principalPersonal, principalId, approvedWriteId }) => {
  if (!approvedWriteId || !principalPersonal || !principalId) throw forbidden('An in-app review is required.');
  const path = `/api/v1/chat/messages/${params.id}/attachments/${params.n}/share`;
  const saved = await sharePhoto(supabase, { agent: teamMemberId, person: principalId, key: apiKeyId }, path, body, approvedWriteId);
  logAudit(supabase, {
    method: 'POST', endpoint: path, entityType: saved.task_id ? 'task_file' : 'entity_file',
    entityId: saved.id, apiKeyId, teamMemberId, afterSnapshot: saved, statusCode: 201,
  });
  return created(saved);
}, { schema: sharePhotoSchema, permission: 'files.upload' });
