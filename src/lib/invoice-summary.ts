import type { Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import {
  billedHourlyPool, buildUnpaidHoursLineItem, heldRangesFromInvoices, invoicedTotalsByItemType, totalBillableAmount,
} from '@/lib/invoice-utils';
import { toLocalDateKey } from '@/lib/date-utils';
import { getWorkedHours, isClientBillable } from '@/lib/time-entry-utils';
import { hasPermission, isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { billsClient, billsHourly } from '@/lib/project-billing';

/**
 * Whether this person reads everything "Not invoiced yet" is made of: the
 * project's rates and price, and everyone's hours when hours are billed.
 * Without them a screen says so instead of showing a smaller figure as the
 * whole one.
 */
export function canTotalNotInvoiced(access: AccessContext | null, project: Project | undefined): boolean {
  if (!billsClient(project)) return true;
  if (!hasPermission(access, 'billing.manage') && !hasPermission(access, 'finance.company.read')) return false;
  if (!billsHourly(project) || !isModuleEnabled(access, 'time')) return true;
  return hasPermission(access, 'time.read_all') || hasPermission(access, 'time.manage_all');
}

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
 * How much of its budget a project has used, the same for the team and in the
 * client's emails: approved client hours for a budget in hours; for a budget in
 * money, those hours at their rates when hours are billed, else what sent
 * invoices bill for the work. A draft never counts, so an email never reveals
 * one. Pass invoices in the budget's currency.
 */
export function projectBudgetUsed(
  project: Project | undefined,
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
): number {
  const work = timeEntries.filter(isClientBillable).map((entry) => ({
    id: entry.id, hours: getWorkedHours(entry), hourly_rate: entry.hourly_rate,
  }));
  if (project?.budget_type === 'hours') return work.reduce((sum, entry) => sum + entry.hours, 0);
  if (billsHourly(project)) return totalBillableAmount(work, project?.hourly_rate ?? 0);
  const billed = invoicedTotalsByItemType(invoices.filter((invoice) => invoice.status !== 'draft'));
  return billed.hourly + billed.fixed + billed.recurring;
}

/** A project's budget as its screens show it. What it is owed comes from projectBillingTotals. */
export function computeInvoiceSummary(
  project: Project | undefined,
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
) {
  const hasBudget = project?.budget_type != null && project?.budget_value != null;
  const budgetValue = project?.budget_value ?? 0;
  const budgetUsed = hasBudget ? projectBudgetUsed(project, invoices, timeEntries) : 0;
  return {
    hasBudget,
    budgetType: project?.budget_type ?? null,
    budgetValue,
    budgetUsed,
    budgetPct: hasBudget && budgetValue > 0 ? Math.min(100, (budgetUsed / budgetValue) * 100) : 0,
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
  const isHourly = project?.bills_client === false ? false : project?.client_time_billing
    ? project.client_time_billing === 'hourly'
    : (project?.hourly_tracking ?? false);
  const hourlyRate = project?.hourly_rate ?? 0;
  const finalizedHourEntries = isHourly
    ? timeEntries.filter(isClientBillable).map((te) => ({
        id: te.id,
        start_time: te.start_time,
        end_time: te.end_time,
        hours: getWorkedHours(te),
        hourly_rate: te.hourly_rate,
        description: te.description,
      }))
    : [];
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
