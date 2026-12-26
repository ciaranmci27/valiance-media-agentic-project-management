import type { Project, ProjectInvoice, TimeEntry } from '@/lib/types';
import { billedHourlyPool, HELD_HOURS_EPSILON, heldRangesFromInvoices } from '@/lib/invoice-utils';
import { getWorkedHours, isClientBillable } from '@/lib/time-entry-utils';

/** A session on a sent invoice is invoiced, on a paid one paid. */
export type SessionBillingStatus = 'paid' | 'partial' | 'invoiced' | 'not_invoiced';

export interface SessionBilling {
  status: SessionBillingStatus;
  total: number;
  paid: number;
  /** On a sent or overdue invoice. */
  invoiced: number;
  /** On no invoice yet, or on a draft. */
  open: number;
}

const HALF_CENT = 0.005;

/**
 * Where each approved client session stands. An invoice covers the sessions
 * it names. Hourly amounts that name none are credited to the oldest hours no
 * invoice holds, paid money first: the rule the next invoice is drafted by.
 */
export function sessionBilling(
  project: Pick<Project, 'hourly_rate'>,
  invoices: ProjectInvoice[],
  timeEntries: TimeEntry[],
): Map<string, SessionBilling> {
  const paidInvoices = invoices.filter((invoice) => invoice.status === 'paid');
  const sentInvoices = invoices.filter((invoice) => invoice.status === 'sent' || invoice.status === 'overdue');
  const named = {
    paid: heldRangesFromInvoices(paidInvoices),
    invoiced: heldRangesFromInvoices(sentInvoices),
    all: heldRangesFromInvoices(invoices),
  };
  let paidPool = billedHourlyPool(paidInvoices);
  let sentPool = billedHourlyPool(sentInvoices);

  const result = new Map<string, SessionBilling>();
  const sessions = timeEntries.filter(isClientBillable).sort((a, b) => Date.parse(a.start_time) - Date.parse(b.start_time));
  for (const entry of sessions) {
    const rate = Number(entry.hourly_rate ?? project.hourly_rate ?? 0);
    const hours = getWorkedHours(entry);
    const total = hours * rate;
    if (!(total > HALF_CENT)) continue;
    const value = (ranges: ReadonlyArray<readonly [number, number]> | undefined) =>
      Math.min(total, (ranges ?? []).reduce((sum, [start, end]) => sum + Math.max(0, Math.min(end, hours) - start), 0) * rate);
    let paid = value(named.paid.get(entry.id));
    let invoiced = value(named.invoiced.get(entry.id));
    let free = Math.max(0, total - value(named.all.get(entry.id)));
    // What rounding left of a session an invoice holds is billed with it.
    if (named.all.has(entry.id) && free <= HELD_HOURS_EPSILON * rate) {
      if (paid >= invoiced && paid > 0) paid += free;
      else if (invoiced > 0) invoiced += free;
      free = 0;
    }
    const paidCredit = Math.min(free, paidPool);
    paidPool -= paidCredit;
    paid += paidCredit;
    free -= paidCredit;
    const sentCredit = Math.min(free, sentPool);
    sentPool -= sentCredit;
    invoiced += sentCredit;

    const cents = (amount: number) => Math.round(amount * 100) / 100;
    const open = Math.max(0, cents(total) - cents(paid) - cents(invoiced));
    result.set(entry.id, {
      status: paid >= total - HALF_CENT ? 'paid' : paid > HALF_CENT ? 'partial' : invoiced > HALF_CENT ? 'invoiced' : 'not_invoiced',
      total: cents(total),
      paid: cents(paid),
      invoiced: cents(invoiced),
      open: cents(open),
    });
  }
  return result;
}
