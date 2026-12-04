import { after } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { withDownloadUrls } from '@/lib/storage/sign-stored-file';
import { success } from '@/lib/api/response';
import { updateInvoiceSchema } from '@/lib/schemas';
import { ApiError, badRequest, notFound } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { trashForApi } from '@/lib/api/trash';
import { runDispatch } from '@/lib/webhooks/dispatch';
import { paymentRuleError } from '@/lib/api/invoice-payments';
import { invoiceTaskLines } from '@/lib/api/invoice-task-lines';
import type { SupabaseClient } from '@supabase/supabase-js';

function assertInvoiceTotal(amount: number, lineItems: Array<{ amount: number }>) {
  const lineTotal = lineItems.reduce((sum, item) => sum + item.amount, 0);
  if (Math.round(lineTotal * 100) !== Math.round(amount * 100)) {
    throw badRequest('Invoice amount must equal the sum of its line items');
  }
}

async function fetchInvoice(supabase: SupabaseClient, projectId: string, invoiceId: string) {
  const { data, error } = await supabase
    .from('project_invoices')
    .select('*, invoice_time_entry_allocations(*)')
    .eq('id', invoiceId)
    .eq('project_id', projectId)
    .is('deleted_at', null)
    .maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Invoice');
  return data;
}

export const GET = withApi(async ({ supabase, params }) => {
  const { invoice_time_entry_allocations, ...invoice } = await fetchInvoice(supabase, params.id, params.invoiceId);
  // A stored invoice PDF is private: download_url is a signed link that lasts an hour.
  const allocations = invoice_time_entry_allocations || [];
  const [[withLink], taskLines] = await Promise.all([
    withDownloadUrls(supabase, [invoice], 3600),
    // The hourly work one line per task, grouped by project: the PDF's "Work by task".
    invoiceTaskLines(supabase, params.id, allocations),
  ]);
  return success({ ...withLink, time_allocations: allocations, task_lines: taskLines });
}, { permission: 'invoices.read' });

export const PATCH = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId }) => {
  const before = await fetchInvoice(supabase, params.id, params.invoiceId);
  const { time_allocations, ...updates } = body as ReturnType<typeof updateInvoiceSchema.parse>;
  const amount = updates.amount ?? Number(before.amount);
  const lineItems = updates.line_items ?? before.line_items;
  assertInvoiceTotal(amount, lineItems);

  const { data, error } = await supabase
    .rpc('save_project_invoice_with_allocations', {
      p_invoice_id: params.invoiceId,
      p_invoice: updates,
      p_allocations: time_allocations === undefined ? null : time_allocations,
    })
    .single();
  // Payments recorded by an accounting connection pin the invoice (409).
  const ruleError = paymentRuleError(error);
  if (ruleError) throw ruleError;
  if (error && /invoice|allocation|time session/i.test(error.message)) throw badRequest(error.message);
  if (error) throw error;
  const saved = data as Record<string, unknown>;

  const { data: allocations, error: allocationError } = await supabase
    .from('invoice_time_entry_allocations')
    .select('*')
    .eq('invoice_id', params.invoiceId);
  if (allocationError) throw allocationError;

  const result = { ...saved, time_allocations: allocations || [] };
  logAudit(supabase, {
    method: 'PATCH',
    endpoint: `/api/v1/projects/${params.id}/invoices/${params.invoiceId}`,
    entityType: 'invoice',
    entityId: params.invoiceId,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    beforeSnapshot: before,
    afterSnapshot: result,
    statusCode: 200,
  });
  // Best-effort immediate delivery of any webhook event the DB trigger just
  // enqueued for this change.
  after(() => runDispatch().catch(() => {}));
  return success(result);
}, { schema: updateInvoiceSchema, permission: 'invoices.manage' });

export const DELETE = withApi(async ({ supabase, params, apiKeyId, teamMemberId }) => {
  const before = await fetchInvoice(supabase, params.id, params.invoiceId);
  try {
    await trashForApi(supabase, 'project_invoices', params.invoiceId, teamMemberId, 'Invoice');
  } catch (error) {
    // The only rule that keeps an invoice out of Trash: payments recorded by an
    // accounting connection pin it. It answers with its payment code, as before.
    if (error instanceof ApiError && error.statusCode === 409) {
      throw new ApiError(409, 'PAYMENT_RECORDED_ELSEWHERE', error.message);
    }
    throw error;
  }

  logAudit(supabase, {
    method: 'DELETE',
    endpoint: `/api/v1/projects/${params.id}/invoices/${params.invoiceId}`,
    entityType: 'invoice',
    entityId: params.invoiceId,
    apiKeyId,
    teamMemberId,
    beforeSnapshot: before,
    statusCode: 200,
  });
  after(() => runDispatch().catch(() => {}));
  return success({ deleted: true });
}, { permission: 'invoices.manage' });
