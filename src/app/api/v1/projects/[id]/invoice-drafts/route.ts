import { saveAssistantInvoiceDraft } from '@/lib/api/assistant-invoice-draft';
import { logAudit } from '@/lib/api/audit';
import { forbidden } from '@/lib/api/errors';
import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { assistantInvoiceDraftSchema } from '@/lib/schemas/assistant-invoice';

// Only the app can re-enter this handler with an approved write. No send,
// payment, time allocation, or fallback task is part of this operation.
export const POST = withApi(async ({ supabase, params, body, teamMemberId, apiKeyId, principalPersonal, principalId, approvedWriteId }) => {
  if (!approvedWriteId || !principalPersonal || !principalId) throw forbidden('Only an approved personal assistant request can save a draft.');
  const path = `/api/v1/projects/${params.id}/invoice-drafts`;
  const saved = await saveAssistantInvoiceDraft(supabase, teamMemberId, principalId, path, body, approvedWriteId);
  logAudit(supabase, {
    method: 'POST', endpoint: path, entityType: 'invoice',
    entityId: saved.id, apiKeyId, teamMemberId, afterSnapshot: saved, statusCode: 201,
  });
  return created(saved);
}, { schema: assistantInvoiceDraftSchema, permission: 'invoices.draft' });
