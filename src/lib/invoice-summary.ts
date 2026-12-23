import type { Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import {
  billedHourlyPool, buildUnpaidHoursLineItem, ensureLineItems, heldRangesFromInvoices, totalBillableAmount,
} from '@/lib/invoice-utils';
import { toLocalDateKey } from '@/lib/date-utils';
import { invoiceAmountPaid } from '@/lib/invoice-payments';
import { getWorkedHours, isClientBillable } from '@/lib/time-entry-utils';

/**
 * The hours behind a project's billable total and the rates they bill at, in
 * a few words: "7h at $150/hr" with one rate, "5h at $150/hr, 2h at $120/hr"
 * with two (most hours first), "8h across 3 rates" with more. An entry with
 * its own rate (an agent's, a rate schedule's) bills at that rate, not the
 * project's, so the note never quotes one rate for hours billed at another.
 */
export function hoursAtRatesNote(
  entries: { hours: number; hourly_rate?: number | null }[],
  fallbackRate: number,
  formatMoney: (amount: number) => string,
  formatHours: (hours: number) => string,
): string {
  const byRate = new Map<number, number>();
  for (const entry of entries) {
    if (!(entry.hours > 0)) continue;
    const rate = Math.round((entry.hourly_rate ?? fallbackRate) * 100) / 100;
    byRate.set(rate, (byRate.get(rate) ?? 0) + entry.hours);
  }
  const total = [...byRate.values()].reduce((sum, hours) => sum + hours, 0);
  const groups = [...byRate].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
  if (groups.length === 0) return `${formatHours(0)} at ${formatMoney(fallbackRate)}/hr`;
  if (groups.length > 2) return `${formatHours(total)} across ${groups.length} rates`;
  return groups.map(([rate, hours]) => `${formatHours(hours)} at ${formatMoney(rate)}/hr`).join(', ');
}

/**
 * A project's billing totals: what the Billing tab's tiles show and what the
 * Overview quotes, computed in one place so the two never disagree.
 *
 * Outstanding keeps the hourly vs non-hourly rule: an hourly project owes its
 * accrued billable time (invoiced or not) minus what was paid; any other
 * project owes what was invoiced minus what was paid.
 */
export function computeInvoiceSummary(
  project: Project | undefined,
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
) {
  const isHourly = project?.client_time_billing
    ? project.client_time_billing === 'hourly'
    : (project?.hourly_tracking ?? false);
  const hourlyRate = project?.hourly_rate ?? 0;
  const finalizedHourEntries = isHourly
    ? timeEntries
        .filter(isClientBillable)
        .map((te) => ({
          id: te.id,
          start_time: te.start_time,
          end_time: te.end_time,
          hours: getWorkedHours(te),
          hourly_rate: te.hourly_rate,
          description: te.description,
        }))
    : [];
  const totalHours = finalizedHourEntries.reduce((sum, entry) => sum + entry.hours, 0);
  const accruedHourlyTotal = totalBillableAmount(finalizedHourEntries, hourlyRate);
  const hasBudget = project?.budget_type != null && project?.budget_value != null;
  const budgetType = project?.budget_type ?? null;
  const budgetValue = project?.budget_value ?? 0;

  const activeInvoices = invoices.filter((inv) => inv.status !== 'cancelled');
  const totalInvoiced = activeInvoices.reduce((sum, inv) => sum + inv.amount, 0);
  // Part payments count their share of the amount; a paid invoice counts in full.
  const taxRate = project?.tax_rate ?? null;
  const totalPaid = activeInvoices.reduce((sum, inv) => sum + invoiceAmountPaid(inv, taxRate), 0);
  let hourlyInvoiced = 0;
  let serviceInvoiced = 0;
  let reimbursementInvoiced = 0;
  for (const inv of activeInvoices) {
    for (const li of ensureLineItems(inv)) {
      if (li.item_type === 'hourly') hourlyInvoiced += Number(li.amount) || 0;
      else if (li.item_type === 'reimbursement') reimbursementInvoiced += Number(li.amount) || 0;
      else serviceInvoiced += Number(li.amount) || 0;
    }
  }
  const serviceLineTotal = hourlyInvoiced + serviceInvoiced;
  // Billable = service work plus reimbursable charges the client still owes.
  const billableTotal =
    Math.max(accruedHourlyTotal, hourlyInvoiced) + serviceInvoiced + reimbursementInvoiced;
  const outstanding = isHourly
    ? Math.max(0, billableTotal - totalPaid)
    : Math.max(0, totalInvoiced - totalPaid);

  let budgetUsed = 0;
  if (hasBudget) {
    budgetUsed = budgetType === 'hours' ? totalHours : isHourly ? accruedHourlyTotal : serviceLineTotal;
  }
  const budgetPct =
    hasBudget && budgetValue > 0 ? Math.min(100, (budgetUsed / budgetValue) * 100) : 0;

  return {
    isHourly,
    hourlyRate,
    finalizedHourEntries,
    totalHours,
    accruedHourlyTotal,
    hasBudget,
    budgetType,
    budgetValue,
    activeInvoices,
    totalInvoiced,
    taxRate,
    totalPaid,
    billableTotal,
    outstanding,
    budgetUsed,
    budgetPct,
  };
}

/**
 * The tracked hours a new invoice can still bill: finalized client time not
 * covered by paid hourly dollars and not held by another live invoice. The
 * invoice form's "Add tracked time" and the API's unbilled hours both read
 * it, so they never disagree. Pass every invoice of the project, whatever its
 * currency. A period keeps the sessions that start on its days in timezone.
 */
export function unbilledHours(
  project: Project | undefined,
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
  options: { editingId?: string | null; from?: string | null; to?: string | null; timezone?: string } = {},
) {
  const { isHourly, hourlyRate, finalizedHourEntries } = computeInvoiceSummary(project, [], timeEntries);
  const { editingId, from, to, timezone } = options;
  // Paid hourly dollars plus live hourly lines with no sessions behind them
  // (typed over by hand): both are billed, so FIFO starts after them.
  const paidPool = isHourly
    ? billedHourlyPool(editingId ? invoices.filter((invoice) => invoice.id !== editingId) : invoices)
    : 0;
  const held = heldRangesFromInvoices(invoices, editingId);
  const eligibleEntryIds = new Set(
    finalizedHourEntries
      .filter((entry) => {
        if (!from && !to) return true;
        const day = toLocalDateKey(entry.start_time, timezone);
        return (!from || day >= from) && (!to || day <= to);
      })
      .map((entry) => entry.id),
  );
  const draft = isHourly
    ? buildUnpaidHoursLineItem(finalizedHourEntries, paidPool, hourlyRate, eligibleEntryIds, held)
    : null;
  return { isHourly, hourlyRate, finalizedHourEntries, paidPool, held, eligibleEntryIds, draft };
}
