import type { PortalData, Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import type { InvoicePdfData } from '@/lib/invoice-pdf/types';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { invoiceOutstanding, invoiceTaxRate, invoiceTotal } from '@/lib/invoice-payments';
import { billsHourly, projectBillingTotals } from '@/lib/project-billing';

/** An invoice the client may know about: sent at some point and not called off. */
export function clientSeesInvoice(invoice: Pick<ProjectInvoice, 'status'>): boolean {
  return invoice.status !== 'draft' && invoice.status !== 'cancelled';
}

/**
 * The money and hours a client sees, from the totals the team sees. A draft is
 * left out before counting, so hours it holds still read as not invoiced and
 * nothing tells the client a draft exists.
 */
export function portalBilling({ project, invoices, entries, currency, showInvoices, showHours }: {
  project: Project;
  invoices: ProjectInvoice[];
  entries: TimeEntry[];
  currency: string;
  /** Client invoicing is on and the portal shows invoices. */
  showInvoices: boolean;
  /** Time tracking is on and the portal shows hours. */
  showHours: boolean;
}): { balance: PortalData['balance']; notInvoiced: PortalData['hours']['not_invoiced'] } {
  const seen = invoices.filter(clientSeesInvoice);
  const totals = projectBillingTotals(project, seen, entries, currency);
  return {
    balance: showInvoices ? {
      unpaid: totals.unpaid,
      overdue: totals.overdue,
      excluded: seen.length - seen.filter(invoiceInCurrency(currency)).length,
    } : null,
    notInvoiced: showHours && billsHourly(project)
      ? { hours: totals.hours.hours, amount: showInvoices ? totals.hours.amount : null }
      : null,
  };
}

/** The invoice fields a client gets: what it comes to and what is left, tax included. */
export function portalInvoice(invoice: ProjectInvoice, project: Pick<Project, 'tax_rate'>): PortalData['invoices'][number] {
  const rate = invoiceTaxRate(invoice, project.tax_rate);
  return {
    id: invoice.id,
    invoice_number: invoice.invoice_number,
    currency: invoice.currency ?? null,
    status: invoice.status,
    date: invoice.date,
    due_date: invoice.due_date,
    paid_date: invoice.paid_date,
    total: invoiceTotal(invoice, rate),
    owed: invoice.status === 'paid' ? 0 : invoiceOutstanding(invoice, rate),
    file_url: invoice.file_url,
    file_name: invoice.file_name,
    file_size: invoice.file_size,
    mime_type: invoice.mime_type,
  };
}

/** The invoice document without the session rows and notes it does not print. */
export function portalInvoicePdf(data: InvoicePdfData): InvoicePdfData {
  return {
    ...data,
    timeLogEntries: data.options.showTimeLogs ? data.timeLogEntries : [],
    taskLines: data.options.showTaskLines ? data.taskLines : [],
    notes: data.options.showNotes ? data.notes : '',
  };
}
