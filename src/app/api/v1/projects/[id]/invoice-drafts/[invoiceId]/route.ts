import { saveAssistantInvoiceDraft } from '@/lib/api/assistant-invoice-draft';
import { logAudit } from '@/lib/api/audit';
import { forbidden } from '@/lib/api/errors';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { assistantInvoiceEditSchema } from '@/lib/schemas/assistant-invoice';

// A personal assistant corrects an unsent draft it made. As for a new draft,
// only the app can re-enter this handler, with the approved write.
export const POST = withApi<unknown, { id: string; invoiceId: string }>(async ({ supabase, params, body, teamMemberId, apiKeyId, principalPersonal, principalId, approvedWriteId }) => {
  if (!approvedWriteId || !principalPersonal || !principalId) throw forbidden('Only an approved personal assistant request can correct a draft.');
  const path = `/api/v1/projects/${params.id}/invoice-drafts/${params.invoiceId}`;
  const saved = await saveAssistantInvoiceDraft(supabase, teamMemberId, principalId, path, body, approvedWriteId);
  logAudit(supabase, { method: 'POST', endpoint: path, entityType: 'invoice', entityId: saved.id, apiKeyId, teamMemberId, afterSnapshot: saved, statusCode: 200 });
  return success(saved);
}, { schema: assistantInvoiceEditSchema, permission: 'invoices.draft' });
