import type { Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import { ensureLineItems } from '@/lib/invoice-utils';
import { invoiceOutstanding, invoicePaidTotal, invoiceTaxRate, invoiceTotal } from '@/lib/invoice-payments';
import { unbilledHours } from '@/lib/invoice-summary';
import { invoiceInCurrency } from '@/lib/finance/summary';

/**
 * How a project bills and what it is owed, decided in one place. The billing
 * job and pm.default_work_type rule the same way in SQL.
 */

type BillingFields = Pick<Project, 'bills_client' | 'client_time_billing' | 'fixed_price' | 'is_home'> & Partial<Pick<Project, 'default_work_type'>>;

/** The project is billed to a client at all. The home project never is. */
export function billsClient(project: BillingFields | null | undefined): boolean {
  if (!project || project.is_home) return false;
  return project.bills_client ?? project.client_time_billing === 'hourly';
}

/** Its tracked hours are billed to the client. */
export function billsHourly(project: BillingFields | null | undefined): boolean {
  return billsClient(project) && project?.client_time_billing === 'hourly';
}

/** What new time on the project starts as: the project's choice while it is billed (billable unless it says otherwise), else non-billable. */
export function defaultWorkType(project: BillingFields | null | undefined): 'client' | 'internal' {
  return billsClient(project) ? project?.default_work_type ?? 'client' : 'internal';
}

const cents = (value: number) => Math.round((Number(value) || 0) * 100);

/** The part of the fixed price no live invoice carries yet. Discounts do not add to it. */
export function fixedPriceLeft(project: BillingFields | null | undefined, invoices: ProjectInvoice[]): number {
  if (!billsClient(project) || project?.fixed_price == null) return 0;
  const billed = invoices
    .filter((invoice) => invoice.status !== 'cancelled')
    .flatMap(ensureLineItems)
    .filter((line) => line.item_type === 'fixed' && line.amount > 0)
    .reduce((sum, line) => sum + cents(line.amount), 0);
  return Math.max(0, cents(project.fixed_price) - billed) / 100;
}

export interface ProjectBillingTotals {
  /** "Invoiced, unpaid": sent and not yet paid, tax included, less part payments. */
  unpaid: number;
  /** The part of unpaid past its due date. */
  overdue: number;
  /** "Not invoiced yet": drafts, approved hours and the rest of the fixed price. */
  notInvoiced: number;
  /** The three parts of notInvoiced. */
  drafts: number;
  hours: { hours: number; amount: number };
  fixedLeft: number;
  /** Money received, tax included. */
  received: number;
}

/**
 * The two figures every screen, email and API answer shows for a project.
 * Pass every invoice of the project, and the workspace currency to leave money
 * in any other currency out: hours already on such an invoice still count as billed.
 */
export function projectBillingTotals(
  project: Project | undefined,
  everyInvoice: ProjectInvoice[],
  timeEntries: TimeEntry[],
  currency?: string,
): ProjectBillingTotals {
  const invoices = currency ? everyInvoice.filter(invoiceInCurrency(currency)) : everyInvoice;
  const rate = (invoice: ProjectInvoice) => invoiceTaxRate(invoice, project?.tax_rate);
  const sum = (list: ProjectInvoice[], value: (invoice: ProjectInvoice) => number) =>
    list.reduce((total, invoice) => total + cents(value(invoice)), 0);
  const open = invoices.filter((invoice) => invoice.status === 'sent' || invoice.status === 'overdue');
  const owed = (invoice: ProjectInvoice) => invoiceOutstanding(invoice, rate(invoice));
  const drafts = sum(invoices.filter((invoice) => invoice.status === 'draft'), (invoice) => invoiceTotal(invoice, rate(invoice)));
  const draft = billsHourly(project) ? unbilledHours(project, everyInvoice, timeEntries).draft : null;
  const fixedLeft = fixedPriceLeft(project, invoices);
  return {
    unpaid: sum(open, owed) / 100,
    overdue: sum(open.filter((invoice) => invoice.status === 'overdue'), owed) / 100,
    drafts: drafts / 100,
    hours: { hours: draft?.hours ?? 0, amount: draft?.amount ?? 0 },
    fixedLeft,
    notInvoiced: (drafts + cents(draft?.amount ?? 0) + cents(fixedLeft)) / 100,
    received: sum(invoices.filter((invoice) => invoice.status !== 'cancelled'), invoicePaidTotal) / 100,
  };
}
