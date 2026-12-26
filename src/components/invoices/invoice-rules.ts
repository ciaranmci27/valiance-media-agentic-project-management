import type { InvoiceLineItem, InvoicePayment, InvoiceStatus, Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import { ensureLineItems, newLineItemId } from '@/lib/invoice-utils';
import { invoiceOutstanding, invoicePaidTotal, invoiceTaxRate } from '@/lib/invoice-payments';
import { projectBillingTotals, type ProjectBillingTotals } from '@/lib/project-billing';

/** What the invoice list, its status menu and Send decide, apart from any screen. */

export type InvoiceFilter = 'all' | 'open' | 'draft' | 'paid';

/** What a person picks. Overdue is not one: a sent invoice turns overdue by itself. */
export const STATUS_CHOICES = ['draft', 'sent', 'paid', 'cancelled'] as const;
export type StatusChoice = (typeof STATUS_CHOICES)[number];

export const isOpenInvoice = (invoice: Pick<ProjectInvoice, 'status'>) => invoice.status === 'sent' || invoice.status === 'overdue';

const inFilter = (invoice: ProjectInvoice, filter: InvoiceFilter) =>
  filter === 'all' || (filter === 'open' ? isOpenInvoice(invoice) : invoice.status === filter);

export interface InvoiceNames {
  project: string;
  client: string;
}

/** Newest first, narrowed to a project and a search. The status filter is left to `inStatus`, so its counts follow the rest. */
export function searchInvoices(
  invoices: ProjectInvoice[],
  { query = '', projectIds, names }: {
    query?: string;
    /** Only these projects; every project when left out or empty. */
    projectIds?: ReadonlySet<string>;
    names?: ReadonlyMap<string, InvoiceNames>;
  },
): ProjectInvoice[] {
  const needle = query.trim().toLowerCase();
  return invoices
    .filter((invoice) => {
      if (projectIds?.size && !projectIds.has(invoice.project_id)) return false;
      if (!needle) return true;
      const name = names?.get(invoice.project_id);
      return [invoice.invoice_number, invoice.description, name?.project, name?.client, ...ensureLineItems(invoice).map((line) => line.description)]
        .some((text) => (text ?? '').toLowerCase().includes(needle));
    })
    .sort((a, b) => b.date.localeCompare(a.date) || b.created_at.localeCompare(a.created_at));
}

export const inStatus = (invoices: ProjectInvoice[], filter: InvoiceFilter) => invoices.filter((invoice) => inFilter(invoice, filter));

export function filterCounts(invoices: ProjectInvoice[]): Record<InvoiceFilter, number> {
  const counts = { all: invoices.length, open: 0, draft: 0, paid: 0 };
  for (const invoice of invoices) {
    if (isOpenInvoice(invoice)) counts.open++;
    else if (invoice.status === 'draft' || invoice.status === 'paid') counts[invoice.status]++;
  }
  return counts;
}

/** Sent is overdue once its due date has passed, as the hourly job rules it. */
export function sentStatus(dueDate: string | null | undefined, today: string): 'sent' | 'overdue' {
  return dueDate && dueDate.slice(0, 10) < today ? 'overdue' : 'sent';
}

export type StatusMove =
  | { kind: 'none' }
  /** Acts at once, with Undo. */
  | { kind: 'apply'; updates: StatusUpdates; undo: StatusUpdates }
  /** Asks what was received first. */
  | { kind: 'pay'; amount: number }
  /** These payments go with it, so it asks first. */
  | { kind: 'confirm'; updates: StatusUpdates; payments: InvoicePayment[] }
  | { kind: 'blocked'; reason: string };

export interface StatusUpdates {
  status: InvoiceStatus;
  paid_date: string | null;
}

/** What choosing a status on an invoice does, following the payment rules in SQL. */
export function statusMove(
  invoice: ProjectInvoice,
  choice: StatusChoice,
  { today, projectTaxRate }: { today: string; projectTaxRate: number | null | undefined },
): StatusMove {
  const current = invoice.status === 'overdue' ? 'sent' : invoice.status;
  if (current === choice) return { kind: 'none' };
  const undo = { status: invoice.status, paid_date: invoice.paid_date };
  if (choice === 'paid') {
    const amount = invoiceOutstanding(invoice, invoiceTaxRate(invoice, projectTaxRate));
    if (amount > 0) return { kind: 'pay', amount };
    return { kind: 'apply', updates: { status: 'paid', paid_date: today }, undo };
  }
  const updates: StatusUpdates = { status: choice === 'sent' ? sentStatus(invoice.due_date, today) : choice, paid_date: null };
  const payments = invoice.payments ?? [];
  if (payments.length === 0) return { kind: 'apply', updates, undo };
  if (payments.some((payment) => payment.recorded_via === 'api')) {
    return { kind: 'blocked', reason: 'This invoice has payments recorded by an accounting connection. Remove them there first.' };
  }
  return { kind: 'confirm', updates, payments };
}

/** The statuses a payment leaves an invoice in where no database derives them (the demo). */
export function statusAfterPayments(invoice: ProjectInvoice, today: string, projectTaxRate: number | null | undefined): StatusUpdates {
  const settled = invoicePaidTotal(invoice) > 0 && invoiceOutstanding(invoice, invoiceTaxRate(invoice, projectTaxRate)) === 0;
  if (settled) {
    const last = (invoice.payments ?? []).map((payment) => payment.paid_date).sort().at(-1) ?? today;
    return { status: 'paid', paid_date: last };
  }
  return { status: invoice.status === 'paid' ? sentStatus(invoice.due_date, today) : invoice.status, paid_date: null };
}

/** What Send is on an invoice: the main action on a draft, a quiet repeat once it is out. */
export function sendAction(invoice: Pick<ProjectInvoice, 'status'>): 'send' | 'again' {
  return invoice.status === 'draft' ? 'send' : 'again';
}

/** The due date the project's payment terms give (0 days: due on receipt). */
export function dueDateFor(issued: string, termsDays: number): string {
  const [year, month, day] = issued.split('-').map(Number);
  if (!year || !month || !day) return '';
  return new Date(Date.UTC(year, month - 1, day + Math.max(0, termsDays))).toISOString().slice(0, 10);
}

/**
 * The lines a copy starts with. Hourly lines stay behind, since the same hours
 * cannot bill twice, and a retainer line is no longer that retainer's month.
 */
export function duplicateLines(invoice: ProjectInvoice): { lines: InvoiceLineItem[]; hoursLeftOut: boolean } {
  const all = ensureLineItems(invoice);
  const kept = all.filter((line) => line.item_type !== 'hourly');
  return {
    lines: kept.map((line, position) => ({ ...line, id: newLineItemId(), position, retainer_id: null })),
    hoursLeftOut: kept.length < all.length,
  };
}

function groupByProject<T extends { project_id: string | null }>(rows: T[]): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    if (!row.project_id) continue;
    const group = groups.get(row.project_id);
    if (group) group.push(row);
    else groups.set(row.project_id, [row]);
  }
  return groups;
}

const cents = (value: number) => Math.round((Number(value) || 0) * 100);

/** The two figures and what was paid, added up over projects in one currency. */
export function billingTotalsAcross(
  projects: Project[],
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
  currency: string,
): ProjectBillingTotals {
  const byInvoice = groupByProject(invoices);
  const byEntry = groupByProject(timeEntries);
  const sum = { unpaid: 0, overdue: 0, notInvoiced: 0, drafts: 0, hourAmount: 0, fixedLeft: 0, received: 0 };
  let hours = 0;
  for (const project of projects) {
    const totals = projectBillingTotals(project, byInvoice.get(project.id) ?? [], byEntry.get(project.id) ?? [], currency);
    sum.unpaid += cents(totals.unpaid);
    sum.overdue += cents(totals.overdue);
    sum.notInvoiced += cents(totals.notInvoiced);
    sum.drafts += cents(totals.drafts);
    sum.hourAmount += cents(totals.hours.amount);
    sum.fixedLeft += cents(totals.fixedLeft);
    sum.received += cents(totals.received);
    hours += totals.hours.hours;
  }
  return {
    unpaid: sum.unpaid / 100,
    overdue: sum.overdue / 100,
    notInvoiced: sum.notInvoiced / 100,
    drafts: sum.drafts / 100,
    hours: { hours, amount: sum.hourAmount / 100 },
    fixedLeft: sum.fixedLeft / 100,
    received: sum.received / 100,
  };
}
