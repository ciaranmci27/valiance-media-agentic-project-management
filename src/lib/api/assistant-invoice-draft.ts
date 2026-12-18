import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { isApiDate, uuid } from '@/lib/schemas/shared';
import { badRequest, conflict, forbidden } from './errors';

// project_invoices.amount is numeric(12,2). Compare a round trip through
// integer cents, so 0.29 works but a fraction of a cent never rounds away.
const cents = (value: number) => Math.round(value * 100);
const amount = z.number().positive().max(9_999_999_999.99)
  .refine(value => cents(value) / 100 === value, 'Use at most two decimal places');
const date = z.string().refine(isApiDate, 'Use a real date in YYYY-MM-DD');
const line = z.object({
  description: z.string().min(1).max(200).refine(value => value.trim().length > 0, 'Describe the work'),
  amount,
}).strict();

export const assistantInvoiceDraftSchema = z.object({
  request_id: uuid,
  currency: z.string().regex(/^[A-Z]{3}$/),
  date,
  due_date: date.nullable(),
  amount,
  line_items: z.array(line).min(1).max(20),
}).strict()
  .refine(body => body.due_date === null || body.due_date >= body.date, { path: ['due_date'], message: 'Due date precedes the invoice date' })
  .refine(body => body.line_items.reduce((sum, item) => sum + cents(item.amount), 0) === cents(body.amount),
    { path: ['amount'], message: 'Invoice amount must equal the sum of its line items' });

const savedDraft = z.object({ id: uuid, status: z.literal('draft') }).strict();
type SavedDraft = z.infer<typeof savedDraft>;

async function draft(
  db: SupabaseClient, agentId: string, personId: string, projectId: string, body: unknown, writeId: string | null,
): Promise<SavedDraft | null> {
  const { data, error } = await db.rpc('assistant_invoice_draft', {
    p_agent: agentId, p_person: personId, p_project: uuid.parse(projectId),
    p_body: assistantInvoiceDraftSchema.parse(body), p_write: writeId,
  });
  if (error) {
    if (error.message === 'DRAFT_REQUEST_DENIED') throw forbidden('A recent private request from your person and their in-app approval are required.');
    if (error.message === 'DRAFT_REQUEST_CLOSED') throw conflict('This approval ended or belongs to another draft. Ask for a new private request.');
    if (error.message === 'DRAFT_CURRENCY') throw badRequest('Use the project billing plan currency, or the workspace currency when there is no plan.');
    if (error.message === 'DRAFT_AMOUNT') throw badRequest('Check the amounts and the invoice total.');
    if (error.message === 'DRAFT_CONFLICT' || error.code === '23505') throw conflict('An invoice already exists or the draft changed. Check invoices before trying again.');
    throw error;
  }
  if (data === null && writeId === null) return null;
  const saved = savedDraft.safeParse(data);
  if (!saved.success) throw new Error('The saved invoice draft could not be verified');
  return saved.data;
}

/** Before asking for approval or returning a retry, verify the source and look up the live receipt. */
export function checkAssistantInvoiceDraft(db: SupabaseClient, agentId: string, personId: string, projectId: string, body: unknown) {
  return draft(db, agentId, personId, projectId, body, null);
}

export async function saveAssistantInvoiceDraft(
  db: SupabaseClient, agentId: string, personId: string, projectId: string, body: unknown, approvedWriteId: string,
): Promise<SavedDraft> {
  const saved = await draft(db, agentId, personId, projectId, body, uuid.parse(approvedWriteId));
  if (!saved) throw new Error('The saved invoice draft could not be verified');
  return saved;
}
