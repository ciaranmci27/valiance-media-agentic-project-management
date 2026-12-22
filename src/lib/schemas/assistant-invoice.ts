import { z } from 'zod';
import { invoiceDraftTarget } from '@/lib/invoice-draft-path';
import { isApiDate, uuid } from './shared';

// project_invoices.amount is numeric(12,2). Compare a round trip through
// integer cents, so 0.29 works but a fraction of a cent never rounds away.
const cents = (value: number) => Math.round(value * 100);
const amount = z.number().positive().max(9_999_999_999.99)
  .refine(value => cents(value) / 100 === value, 'Use at most two decimal places');
const date = z.string().refine(isApiDate, 'Use a real date in YYYY-MM-DD');
const lineType = z.enum(['fixed', 'reimbursement']);
const line = z.object({
  description: z.string().min(1).max(200).refine(value => value.trim().length > 0, 'Describe the work'),
  amount,
  // Never defaulted here: the stored body must stay as sent, so a request
  // already waiting when lines gained a type still matches its approval.
  item_type: lineType.optional(),
}).strict();

const draftFields = z.object({
  request_id: uuid,
  currency: z.string().regex(/^[A-Z]{3}$/),
  date,
  due_date: date.nullable(),
  amount,
  line_items: z.array(line).min(1).max(20),
}).strict();

function consistent<T extends typeof draftFields>(schema: T) {
  return schema
    .refine(body => body.due_date === null || body.due_date >= body.date, { path: ['due_date'], message: 'Due date precedes the invoice date' })
    .refine(body => body.line_items.reduce((sum, item) => sum + cents(item.amount), 0) === cents(body.amount),
      { path: ['amount'], message: 'Invoice amount must equal the sum of its line items' });
}

/** A new draft. A line without item_type is fixed price. */
export const assistantInvoiceDraftSchema = consistent(draftFields);
/** A whole corrected draft, and the updated_at of the one it was read from. */
export const assistantInvoiceEditSchema = consistent(draftFields.extend({ version: z.iso.datetime({ offset: true }) }));

/** The tools make the model choose each line's type, so a reimbursement is never saved as fixed price unnoticed. */
const toolLines = z.array(line.extend({
  item_type: lineType.describe('fixed: a price for work, taxed as the project is. reimbursement: an expense paid back, never taxed.'),
})).min(1).max(20);
export const invoiceDraftToolFields = { ...draftFields.shape, line_items: toolLines };
export const invoiceEditToolFields = {
  ...invoiceDraftToolFields,
  version: z.iso.datetime({ offset: true }).describe('updated_at exactly as get_invoice just returned it'),
};

/** The schema this route's body must pass. */
export function invoiceRequestSchema(path: string) {
  return invoiceDraftTarget(path)?.invoice ? assistantInvoiceEditSchema : assistantInvoiceDraftSchema;
}
