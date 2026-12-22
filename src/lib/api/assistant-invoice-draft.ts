import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { invoiceDraftTarget } from '@/lib/invoice-draft-path';
import { invoiceRequestSchema } from '@/lib/schemas/assistant-invoice';
import { uuid } from '@/lib/schemas/shared';
import { ApiError, badRequest, conflict, forbidden } from './errors';

const savedDraft = z.object({ id: uuid, status: z.literal('draft') }).strict();
type SavedDraft = z.infer<typeof savedDraft>;

async function draft(
  db: SupabaseClient, agentId: string, personId: string, path: string, body: unknown, writeId: string | null,
): Promise<SavedDraft | null> {
  const target = invoiceDraftTarget(path);
  if (!target) throw forbidden();
  const request = {
    p_agent: agentId, p_person: personId, p_project: uuid.parse(target.project),
    p_body: invoiceRequestSchema(path).parse(body), p_write: writeId,
  };
  const { data, error } = target.invoice
    ? await db.rpc('assistant_invoice_edit', { ...request, p_invoice: uuid.parse(target.invoice) })
    : await db.rpc('assistant_invoice_draft', request);
  if (error) {
    if (error.message === 'DRAFT_REQUEST_DENIED') throw forbidden('A recent private request from your person and their in-app approval are required.');
    if (error.message === 'DRAFT_REQUEST_CLOSED') throw conflict('This approval ended or belongs to another draft. Ask for a new private request.');
    if (error.message === 'DRAFT_CURRENCY') throw badRequest('Use the project billing plan currency, or the workspace currency when there is no plan.');
    if (error.message === 'DRAFT_AMOUNT') throw badRequest('Check the amounts and the invoice total.');
    if (error.message === 'DRAFT_NOT_OWN') throw new ApiError(404, 'NOT_FOUND', 'No invoice draft you made has this id on this project. You can only correct your own drafts.');
    if (error.message === 'DRAFT_NOT_EDITABLE') throw conflict('This invoice was already sent, paid or cancelled, so it cannot be corrected here. Tell the person.');
    if (error.message === 'DRAFT_STALE') throw conflict('The draft changed since you read it. Read the invoice again before asking.', { reason: 'draft_changed' });
    if (error.message === 'DRAFT_UNSUPPORTED') {
      throw conflict('This draft now has hours, a retainer, a discount or service dates, which this action would lose. Ask the person to change it in the app.', { reason: 'draft_unsupported' });
    }
    if (error.message === 'DRAFT_UNCHANGED') throw badRequest('The draft already says exactly this. Nothing to change.');
    const twin = error.message === 'DRAFT_CONFLICT' && /^duplicate:(.{1,100})$/.exec(error.details ?? '')?.[1];
    if (twin) {
      throw conflict(`Invoice ${twin} already has these lines and amounts on this date. If it is your own unsent draft, correct it instead of making another.`, { reason: 'duplicate_invoice' });
    }
    if (error.message === 'DRAFT_CONFLICT' || error.code === '23505') throw conflict('An invoice already exists or the draft changed. Check invoices before trying again.');
    throw error;
  }
  if (data === null && writeId === null) return null;
  const saved = savedDraft.safeParse(data);
  if (!saved.success) throw new Error('The saved invoice draft could not be verified');
  return saved.data;
}

/** Before asking for approval or returning a retry, verify the source and look up the live receipt. */
export function checkAssistantInvoiceDraft(db: SupabaseClient, agentId: string, personId: string, path: string, body: unknown) {
  return draft(db, agentId, personId, path, body, null);
}

export async function saveAssistantInvoiceDraft(
  db: SupabaseClient, agentId: string, personId: string, path: string, body: unknown, approvedWriteId: string,
): Promise<SavedDraft> {
  const saved = await draft(db, agentId, personId, path, body, uuid.parse(approvedWriteId));
  if (!saved) throw new Error('The saved invoice draft could not be verified');
  return saved;
}
