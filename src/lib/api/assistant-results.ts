import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { checkAssistantInvoiceDraft } from './assistant-invoice-draft';
import { checkAssistantPhotoReceipt } from './assistant-photo';
import { ApiError } from './errors';

export const invoiceDraftPath = /^\/api\/v1\/projects\/([^/]+)\/invoice-drafts\/?$/;

export const uncertain = () => new ApiError(409, 'CONFLICT',
  'The saved result could not be verified. Do not retry the action.', { reason: 'assistant_result_unverified' });

/** Read the durable result before trusting an approval status or retrying a
 * lost response. This never replays the operation. Both save functions lock
 * the approved write, so a reset of a running write waits for its commit. */
export async function savedAssistantResult(db: SupabaseClient, agent: string, person: string, write: string,
  path: string, body: { request_id: string }) {
  try {
    const invoice = invoiceDraftPath.exec(path);
    if (!invoice) return await checkAssistantPhotoReceipt(db, agent, person, write, body.request_id);
    // The invoice ledger and proposal are both unique by request. The
    // read-only RPC checks the original request hash and every draft field.
    const { data, error } = await db.from('assistant_invoice_requests').select('invoice_id').eq('request_id', body.request_id).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const project = invoice[1].toLowerCase();
    const draft = await checkAssistantInvoiceDraft(db, agent, person, project, body);
    if (!draft || draft.id !== data.invoice_id) throw uncertain();
    return { ...draft, project_id: project };
  } catch {
    throw uncertain();
  }
}
