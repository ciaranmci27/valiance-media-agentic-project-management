import type { InvoiceLineItem, InvoiceLineItemType, InvoiceType, ProjectInvoice, RecurrenceFrequency } from './types';

/**
 * Generate a stable client-side UUID for line items. Crypto.randomUUID is
 * available in all modern browsers and Node 19+.
 */
export function newLineItemId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return crypto.randomUUID();
  }
  // Fallback (vanishingly rare path)
  return 'li_' + Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Lazy migration: when an invoice has no line_items, synthesize a single
 * line item from the legacy invoice_type + amount + description. This lets
 * pre-line-item rows behave like simple one-line invoices everywhere.
 */
export function ensureLineItems(invoice: ProjectInvoice): InvoiceLineItem[] {
  if (Array.isArray(invoice.line_items) && invoice.line_items.length > 0) {
    return invoice.line_items;
  }
  // Legacy rows store their copy at the invoice level (invoice.description).
  // Leave the synthesized line item's description blank so consumers that
  // render both don't double-print the same text.
  return [
    {
      id: 'legacy:' + invoice.id,
      position: 0,
      item_type: invoice.invoice_type,
      amount: invoice.amount,
      description: '',
      service_start_date: null,
      service_end_date: null,
      recurrence_frequency: null,
    },
  ];
}

/** Sum of all line-item amounts. */
export function lineItemsTotal(items: InvoiceLineItem[]): number {
  return items.reduce((s, li) => s + (Number(li.amount) || 0), 0);
}

/**
 * Total dollars of hourly line items across paid invoices. Drives the FIFO
 * "paid hours" pool. Filtering on the invoice-level `invoice_type` would
 * miscount mixed invoices: a primarily-hourly invoice with recurring line
 * items would inflate the pool, and an hourly line item inside a
 * primarily-recurring invoice would never be credited.
 */
export function paidHourlyLineItemTotal(invoices: ProjectInvoice[]): number {
  let total = 0;
  for (const inv of invoices) {
    if (inv.status !== 'paid') continue;
    for (const li of ensureLineItems(inv)) {
      if (li.item_type === 'hourly') total += Number(li.amount) || 0;
    }
  }
  return total;
}

/** Statuses whose hours are billed. A cancelled invoice holds nothing. */
const HELD_STATUSES = new Set(['draft', 'sent', 'overdue', 'paid']);

/**
 * The FIFO pool for drafting: hourly dollars on live invoices, paid or not,
 * that no session allocation backs (an amount typed over by hand detaches its
 * sessions). They are credited to the oldest hours nobody holds; allocated
 * lines are held slice by slice instead (heldRangesFromInvoices), so hours
 * approved late never soak up what another session was paid with. Same rule
 * as invoice_billed_hourly_pool.
 */
export function billedHourlyPool(invoices: ProjectInvoice[]): number {
  let total = 0;
  for (const inv of invoices) {
    if (!HELD_STATUSES.has(inv.status)) continue;
    const allocated = new Set((inv.time_allocations ?? []).map((allocation) => allocation.line_item_id));
    const items = ensureLineItems(inv);
    const legacy = !(Array.isArray(inv.line_items) && inv.line_items.length > 0);
    for (const li of items) {
      if (li.item_type !== 'hourly') continue;
      if (legacy ? allocated.size === 0 : !allocated.has(li.id)) total += Number(li.amount) || 0;
    }
  }
  return total;
}

/**
 * Sum invoiced dollars across all non-draft invoices, broken down by line-item
 * type. Use this instead of bucketing by the invoice-level `invoice_type`,
 * which would misclassify mixed invoices.
 *
 * Cancelled invoices are excluded; pass already-filtered input if you also
 * want to exclude drafts.
 */
export function invoicedTotalsByItemType(
  invoices: ProjectInvoice[],
): { hourly: number; fixed: number; recurring: number; reimbursement: number } {
  const totals: Record<InvoiceLineItemType, number> = { hourly: 0, fixed: 0, recurring: 0, reimbursement: 0 };
  for (const inv of invoices) {
    if (inv.status === 'cancelled') continue;
    for (const li of ensureLineItems(inv)) {
      const amt = Number(li.amount) || 0;
      if (li.item_type === 'hourly') totals.hourly += amt;
      else if (li.item_type === 'fixed') totals.fixed += amt;
      else if (li.item_type === 'recurring') totals.recurring += amt;
      else if (li.item_type === 'reimbursement') totals.reimbursement += amt;
    }
  }
  return totals;
}

export type PaymentStatus = 'paid' | 'partial' | 'unpaid';

export interface PaymentBreakdown {
  status: PaymentStatus;
  totalAmount: number;
  paidAmount: number;
  unpaidAmount: number;
}

export interface BillableEntry {
  id: string;
  hours: number;
  hourly_rate?: number | null;
  start_time?: string;
  end_time?: string | null;
}

export interface TimeAllocationDraft {
  time_entry_id: string;
  start_offset_hours: number;
  allocated_hours: number;
  allocated_amount: number;
}

interface UnpaidEntryPortion {
  startOffsetHours: number;
  hours: number;
}

export interface UnpaidHoursLineItemDraft {
  description: string;
  amount: number;
  hours: number;
  startDate: string;
  endDate: string;
  allocations: TimeAllocationDraft[];
}

function reconcileAllocationCents(
  allocations: TimeAllocationDraft[],
  targetAmount: number,
): TimeAllocationDraft[] {
  if (allocations.length === 0) return allocations;
  const targetCents = Math.round(targetAmount * 100);
  const cents = allocations.map(allocation => Math.round(allocation.allocated_amount * 100));
  let difference = targetCents - cents.reduce((sum, value) => sum + value, 0);
  if (difference === 0) return allocations;

  // Spread reconciliation across rows one cent at a time. Concentrating the
  // whole difference in the final row can make that row disagree with its
  // session rate when an invoice contains many sub-cent allocations.
  const direction = difference > 0 ? 1 : -1;
  let cursor = 0;
  while (difference !== 0) {
    const index = cursor % cents.length;
    if (direction > 0 || cents[index] > 0) {
      cents[index] += direction;
      difference -= direction;
    }
    cursor += 1;
  }

  return allocations.map((allocation, index) => ({
    ...allocation,
    allocated_amount: cents[index] / 100,
  }));
}

// Invoice line items are stored in dollars and cents. Time entries can produce
// sub-cent values, so FIFO comparisons need a half-cent tolerance.
const MONEY_EPSILON = 0.005000001;

// Hours are entered and displayed to four decimal places. Treat a remainder
// below half of the smallest visible unit as rounding noise so it cannot
// create a phantom allocation that renders as 0 hrs / $0.
const HOURS_EPSILON = 0.000050001;

// Allocations are stored rounded: under 0.001 h left of a session an invoice
// holds is billed. A session no invoice holds bills however short it is.
export const HELD_HOURS_EPSILON = 0.000999999;

function hasUsablePool(pool: number): boolean {
  return pool > MONEY_EPSILON;
}

function poolCoversCost(pool: number, cost: number): boolean {
  return pool + MONEY_EPSILON >= cost;
}

function subtractCost(pool: number, cost: number): number {
  const remaining = pool - cost;
  return remaining > MONEY_EPSILON ? remaining : 0;
}

/**
 * FIFO waterfall against a pool of paid hourly dollars: walk entries oldest-
 * first, draining the pool by each entry's billable cost. Returns a map of
 * entry id → payment status. Entries must be passed in oldest-first order.
 *
 * Decoupled from the time-entry type so both the admin tracker and the
 * portal API can reuse it without depending on each other.
 */
function rateForEntry(entry: BillableEntry, fallbackRate: number): number {
  return entry.hourly_rate ?? fallbackRate;
}

export function billableAmountForEntry(entry: BillableEntry, fallbackRate = 0): number {
  return entry.hours * rateForEntry(entry, fallbackRate);
}

export function totalBillableAmount(entries: BillableEntry[], fallbackRate = 0): number {
  return entries.reduce((sum, entry) => sum + billableAmountForEntry(entry, fallbackRate), 0);
}

export function fifoPaymentStatuses(
  entries: BillableEntry[],
  paidPool: number,
  fallbackRate = 0,
): Map<string, PaymentStatus> {
  return new Map(
    [...fifoPaymentBreakdowns(entries, paidPool, fallbackRate)]
      .map(([id, breakdown]) => [id, breakdown.status]),
  );
}

/** FIFO payment status plus paid and unpaid dollar amounts for each entry. */
export function fifoPaymentBreakdowns(
  entries: BillableEntry[],
  paidPool: number,
  fallbackRate = 0,
): Map<string, PaymentBreakdown> {
  const map = new Map<string, PaymentBreakdown>();
  let pool = paidPool;
  for (const entry of entries) {
    const cost = billableAmountForEntry(entry, fallbackRate);
    if (cost <= MONEY_EPSILON) continue;
    const totalCents = Math.round(cost * 100);
    if (poolCoversCost(pool, cost)) {
      map.set(entry.id, {
        status: 'paid',
        totalAmount: totalCents / 100,
        paidAmount: totalCents / 100,
        unpaidAmount: 0,
      });
      pool = subtractCost(pool, cost);
    } else if (hasUsablePool(pool)) {
      const paidCents = Math.min(totalCents, Math.round(pool * 100));
      map.set(entry.id, {
        status: 'partial',
        totalAmount: totalCents / 100,
        paidAmount: paidCents / 100,
        unpaidAmount: (totalCents - paidCents) / 100,
      });
      pool = 0;
    } else {
      map.set(entry.id, {
        status: 'unpaid',
        totalAmount: totalCents / 100,
        paidAmount: 0,
        unpaidAmount: totalCents / 100,
      });
    }
  }
  return map;
}

/**
 * Same FIFO walk as `fifoPaymentStatuses`, but returns the per-entry billable
 * hours that remain unpaid. A fully-paid entry contributes 0; a partial entry
 * contributes only the slice past the drained pool; an unpaid entry contributes
 * its full hours. Used to build a single rolled-up hourly line item.
 */
export function unpaidHoursByEntry(
  entries: BillableEntry[],
  paidPool: number,
  fallbackRate = 0,
): Map<string, number> {
  return new Map(
    [...unpaidPortionsByEntry(entries, paidPool, fallbackRate)]
      .map(([id, portion]) => [id, portion.hours]),
  );
}

function unpaidPortionsByEntry(
  entries: BillableEntry[],
  paidPool: number,
  fallbackRate = 0,
): Map<string, UnpaidEntryPortion> {
  const out = new Map<string, UnpaidEntryPortion>();
  let pool = paidPool;
  for (const entry of entries) {
    const rate = rateForEntry(entry, fallbackRate);
    const cost = entry.hours * rate;
    if (rate <= 0 || cost <= MONEY_EPSILON) continue;
    if (poolCoversCost(pool, cost)) {
      pool = subtractCost(pool, cost);
      continue;
    }
    if (hasUsablePool(pool)) {
      const unpaidValue = cost - pool;
      if (unpaidValue > MONEY_EPSILON) {
        const paidHours = pool / rate;
        out.set(entry.id, {
          startOffsetHours: paidHours,
          hours: unpaidValue / rate,
        });
      }
      pool = 0;
    } else {
      out.set(entry.id, { startOffsetHours: 0, hours: entry.hours });
    }
  }
  return out;
}

/**
 * Hours already on a live invoice (draft, sent, overdue or paid), per time
 * entry, as [start, end) offsets in worked hours. They are billed, so the next
 * invoice must not take them again. The same rule lives in SQL
 * (invoice_unbilled_slices), so a scheduled draft and this form agree.
 */
export type HeldRanges = ReadonlyMap<string, ReadonlyArray<readonly [number, number]>>;

export function heldRangesFromInvoices(invoices: ProjectInvoice[], excludeInvoiceId?: string | null): HeldRanges {
  const held = new Map<string, Array<[number, number]>>();
  for (const invoice of invoices) {
    if (invoice.id === excludeInvoiceId || !HELD_STATUSES.has(invoice.status)) continue;
    for (const allocation of invoice.time_allocations ?? []) {
      const start = Number(allocation.start_offset_hours) || 0;
      const end = start + (Number(allocation.allocated_hours) || 0);
      if (end <= start) continue;
      const list = held.get(allocation.time_entry_id) ?? [];
      list.push([start, end]);
      held.set(allocation.time_entry_id, list);
    }
  }
  return held;
}

interface UnbilledSlice<E extends BillableEntry> {
  entry: E;
  startOffsetHours: number;
  hours: number;
}

/** [start, end) minus every held range, keeping the pieces in order. */
function subtractHeld(
  start: number,
  end: number,
  held: ReadonlyArray<readonly [number, number]>,
): Array<[number, number]> {
  let pieces: Array<[number, number]> = [[start, end]];
  for (const [heldStart, heldEnd] of held) {
    pieces = pieces.flatMap(([s, e]): Array<[number, number]> => {
      if (heldEnd <= s || heldStart >= e) return [[s, e]];
      const out: Array<[number, number]> = [];
      if (heldStart > s) out.push([s, heldStart]);
      if (heldEnd < e) out.push([heldEnd, e]);
      return out;
    });
  }
  return pieces;
}

/**
 * The unbilled time, oldest first: each entry minus what live invoices hold,
 * after the pool has paid for the oldest of it: at most one slice per entry.
 */
function unbilledSlices<E extends BillableEntry>(
  sorted: E[],
  billedPool: number,
  fallbackRate: number,
  held?: HeldRanges,
): Array<UnbilledSlice<E>> {
  const slices: Array<UnbilledSlice<E>> = [];
  let pool = billedPool;
  for (const entry of sorted) {
    const rate = rateForEntry(entry, fallbackRate);
    if (rate <= 0 || entry.hours * rate <= MONEY_EPSILON) continue;
    // An invoice line holds one allocation per session, so a session split by
    // a held piece in its middle offers its first free piece now and the
    // rest to the next invoice. The SQL walk does the same.
    const taken = held?.get(entry.id) ?? [];
    const leftover = taken.length > 0 ? HELD_HOURS_EPSILON : HOURS_EPSILON;
    const pieces = subtractHeld(0, entry.hours, taken).sort((a, b) => a[0] - b[0]);
    for (const [pieceStart, end] of pieces) {
      if (end - pieceStart <= leftover) continue;
      let start = pieceStart;
      if (hasUsablePool(pool)) {
        const cost = (end - start) * rate;
        if (poolCoversCost(pool, cost)) {
          pool = subtractCost(pool, cost);
          continue;
        }
        start += pool / rate;
        pool = 0;
      }
      if (end - start <= leftover) continue;
      slices.push({ entry, startOffsetHours: start, hours: end - start });
      break;
    }
  }
  return slices;
}

/**
 * Format an ISO datetime (or YYYY-MM-DD) into MM/DD/YYYY in the viewer's local
 * timezone. Naïve YYYY-MM-DD slicing was a bug for non-UTC users: an entry
 * tracked at 11pm PST renders as 2026-04-04 in UTC but the user thinks of it
 * as April 3, so the description would show the wrong day.
 */
function fmtMDY(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const y = date.getFullYear();
  return `${m}/${d}/${y}`;
}

/**
 * Roll up unpaid time entries into a single hourly line-item draft.
 * Returns null when there are no unpaid hours. Caller is responsible for
 * assigning a fresh `id` and `position` before inserting into the form.
 *
 * The description follows the user's preferred format:
 *   "{hours} hours worked between MM/DD/YYYY and MM/DD/YYYY"
 * Date span is the oldest entry's start through the newest entry's end. The
 * caller is expected to pass only finalized entries (end_time non-null) since
 * unfinalized entries don't have billable hours yet.
 */
export function buildUnpaidHoursLineItem(
  entries: Array<BillableEntry & { start_time: string; end_time: string | null }>,
  paidPool: number,
  fallbackRate = 0,
  eligibleEntryIds?: ReadonlySet<string>,
  held?: HeldRanges,
): UnpaidHoursLineItemDraft | null {
  // Oldest-first ordering is required by the FIFO walk. Sort defensively.
  const sorted = [...entries].sort((a, b) => a.start_time.localeCompare(b.start_time));
  const slices = unbilledSlices(sorted, paidPool, fallbackRate, held);
  if (slices.length === 0) return null;

  let totalHours = 0;
  let earliestStart: string | null = null;
  let latestEnd: string | null = null;
  let totalAmount = 0;
  const allocations: TimeAllocationDraft[] = [];
  for (const { entry, startOffsetHours, hours } of slices) {
    if (eligibleEntryIds && !eligibleEntryIds.has(entry.id)) continue;
    totalHours += hours;
    const amount = hours * rateForEntry(entry, fallbackRate);
    totalAmount += amount;
    allocations.push({
      time_entry_id: entry.id,
      start_offset_hours: startOffsetHours,
      allocated_hours: hours,
      allocated_amount: Math.round(amount * 100) / 100,
    });
    if (!earliestStart || entry.start_time < earliestStart) earliestStart = entry.start_time;
    const end = entry.end_time ?? entry.start_time;
    if (!latestEnd || end > latestEnd) latestEnd = end;
  }
  if (totalHours <= 0 || !earliestStart || !latestEnd) return null;

  return {
    description: formatUnpaidHoursDescription(totalHours, earliestStart, latestEnd),
    amount: Math.round(totalAmount * 100) / 100,
    hours: totalHours,
    startDate: earliestStart,
    endDate: latestEnd,
    allocations: reconcileAllocationCents(allocations, totalAmount),
  };
}

/**
 * Format an unpaid-hours line-item description: "{hours} hours worked
 * between MM/DD/YYYY and MM/DD/YYYY". Used by both the full and partial
 * builders so the description shape stays consistent.
 */
export function formatUnpaidHoursDescription(hours: number, startDate: string, endDate: string): string {
  // Round a half up, as the SQL drafter does: 4.15975 is stored as
  // 4.15974999... in a float, which toFixed alone would print as 4.1597.
  const hoursStr = (Math.round(hours * 10000 + 1e-7) / 10000).toFixed(4).replace(/\.?0+$/, '');
  return `${hoursStr} hours worked between ${fmtMDY(startDate)} and ${fmtMDY(endDate)}`;
}

/**
 * Build a partial unpaid-hours line item by walking unpaid entries in FIFO
 * order and stopping once the target hours threshold is reached. The line
 * item's date span reflects what's actually being invoiced — earliest unpaid
 * entry's start, through the end of the entry where the cutoff lands —
 * NOT the full unpaid range. So if you invoice 37.5 of 82.5 unpaid hours,
 * the description shows the dates corresponding to those first 37.5 hours.
 *
 * Returns null when there are no unpaid hours or targetHours is non-positive.
 * targetHours larger than the available unpaid balance is clamped silently.
 */
export function buildPartialUnpaidHoursLineItem(
  entries: Array<BillableEntry & { start_time: string; end_time: string | null }>,
  paidPool: number,
  fallbackRate: number,
  targetHours: number,
  eligibleEntryIds?: ReadonlySet<string>,
  held?: HeldRanges,
): UnpaidHoursLineItemDraft | null {
  if (targetHours <= 0) return null;
  const sorted = [...entries].sort((a, b) => a.start_time.localeCompare(b.start_time));
  const slices = unbilledSlices(sorted, paidPool, fallbackRate, held);
  if (slices.length === 0) return null;

  let acc = 0;
  let earliestStart: string | null = null;
  let cutoffEnd: string | null = null;
  let amount = 0;
  const allocations: TimeAllocationDraft[] = [];

  for (const { entry, startOffsetHours, hours: sliceHours } of slices) {
    if (eligibleEntryIds && !eligibleEntryIds.has(entry.id)) continue;
    const remainingHours = targetHours - acc;
    if (remainingHours <= HOURS_EPSILON) break;

    const used = Math.min(sliceHours, remainingHours);
    if (used <= HOURS_EPSILON) continue;
    if (!earliestStart) earliestStart = entry.start_time;
    acc += used;
    const usedAmount = used * rateForEntry(entry, fallbackRate);
    amount += usedAmount;
    allocations.push({
      time_entry_id: entry.id,
      start_offset_hours: startOffsetHours,
      allocated_hours: used,
      allocated_amount: Math.round(usedAmount * 100) / 100,
    });
    cutoffEnd = entry.end_time ?? entry.start_time;
  }

  if (acc <= 0 || !earliestStart || !cutoffEnd) return null;

  const finalHours = acc;
  return {
    description: formatUnpaidHoursDescription(finalHours, earliestStart, cutoffEnd),
    amount: Math.round(amount * 100) / 100,
    hours: finalHours,
    startDate: earliestStart,
    endDate: cutoffEnd,
    allocations: reconcileAllocationCents(allocations, amount),
  };
}

/** Build the same FIFO draft when the user chooses a dollar amount. */
export function buildPartialUnpaidHoursLineItemByAmount(
  entries: Array<BillableEntry & { start_time: string; end_time: string | null }>,
  paidPool: number,
  fallbackRate: number,
  targetAmount: number,
  eligibleEntryIds?: ReadonlySet<string>,
  held?: HeldRanges,
): UnpaidHoursLineItemDraft | null {
  if (targetAmount <= 0) return null;
  const sorted = [...entries].sort((a, b) => a.start_time.localeCompare(b.start_time));
  const slices = unbilledSlices(sorted, paidPool, fallbackRate, held);
  let remaining = targetAmount;
  let hours = 0;
  let amount = 0;
  let earliestStart: string | null = null;
  let cutoffEnd: string | null = null;
  const allocations: TimeAllocationDraft[] = [];

  for (const { entry, startOffsetHours, hours: unpaidHours } of slices) {
    if (!hasUsablePool(remaining)) break;
    if (eligibleEntryIds && !eligibleEntryIds.has(entry.id)) continue;
    const rate = rateForEntry(entry, fallbackRate);
    if (unpaidHours <= 0 || rate <= 0) continue;
    if (!earliestStart) earliestStart = entry.start_time;
    const availableAmount = unpaidHours * rate;
    const usedAmount = Math.min(availableAmount, remaining);
    const usedHours = usedAmount / rate;
    hours += usedHours;
    amount += usedAmount;
    remaining -= usedAmount;
    cutoffEnd = entry.end_time ?? entry.start_time;
    allocations.push({
      time_entry_id: entry.id,
      start_offset_hours: startOffsetHours,
      allocated_hours: usedHours,
      allocated_amount: Math.round(usedAmount * 100) / 100,
    });
  }

  if (hours <= 0 || !earliestStart || !cutoffEnd) return null;
  return {
    description: formatUnpaidHoursDescription(hours, earliestStart, cutoffEnd),
    amount: Math.round(amount * 100) / 100,
    hours,
    startDate: earliestStart,
    endDate: cutoffEnd,
    allocations: reconcileAllocationCents(allocations, amount),
  };
}

/**
 * Dominant line-item type by amount. Used to set the legacy `invoice_type`
 * column so existing filters keep working.
 */
export function dominantInvoiceType(items: InvoiceLineItem[]): InvoiceType {
  if (items.length === 0) return 'fixed';
  const totals: Record<InvoiceType, number> = { hourly: 0, fixed: 0, recurring: 0 };
  for (const li of items) {
    if (li.item_type === 'reimbursement') continue;
    totals[li.item_type] += Number(li.amount) || 0;
  }
  let best: InvoiceType = 'fixed';
  let bestVal = 0;
  (Object.keys(totals) as InvoiceType[]).forEach((t) => {
    if (totals[t] > bestVal) {
      bestVal = totals[t];
      best = t;
    }
  });
  return best;
}

/**
 * Add `months` to `date` in place, clamping the day to the last day of the
 * target month if the original day doesn't exist there. Without clamping,
 * JS's native setMonth overflows: Jan 31 + 1 month → Mar 3, not Feb 28.
 */
function advanceMonthsClamped(date: Date, months: number): void {
  const originalDay = date.getDate();
  date.setDate(1);
  date.setMonth(date.getMonth() + months);
  const lastDayOfNewMonth = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(originalDay, lastDayOfNewMonth));
}

/**
 * Suggest a service end date given a start + frequency. Returns YYYY-MM-DD.
 * "monthly" → start + 1 month - 1 day, etc. Used to autofill the form when
 * the user picks a recurrence_frequency.
 */
export function suggestServiceEnd(startKey: string, frequency: RecurrenceFrequency): string {
  const [y, m, d] = startKey.split('-').map(Number);
  const start = new Date(y, m - 1, d);
  const end = new Date(start);
  switch (frequency) {
    case 'weekly':    end.setDate(end.getDate() + 6); break;
    case 'monthly':   advanceMonthsClamped(end, 1); end.setDate(end.getDate() - 1); break;
    case 'quarterly': advanceMonthsClamped(end, 3); end.setDate(end.getDate() - 1); break;
    case 'annual':    advanceMonthsClamped(end, 12); end.setDate(end.getDate() - 1); break;
  }
  return `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, '0')}-${String(end.getDate()).padStart(2, '0')}`;
}

/**
 * Number of days (inclusive) between two YYYY-MM-DD keys.
 */
export function daysInclusive(startKey: string, endKey: string): number {
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const ms = new Date(ey, em - 1, ed).getTime() - new Date(sy, sm - 1, sd).getTime();
  return Math.max(1, Math.round(ms / 86400000) + 1);
}

/**
 * Iterate every YYYY-MM-DD key in [startKey, endKey] inclusive.
 */
export function* iterDateKeys(startKey: string, endKey: string): Generator<string> {
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const cursor = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  while (cursor.getTime() <= end.getTime()) {
    yield `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
    cursor.setDate(cursor.getDate() + 1);
  }
}

/**
 * Spread a fixed or recurring line item's amount across the days it covers.
 * - Items with both service_start_date and service_end_date amortize evenly.
 * - Items without service dates fall on `fallbackDate` as a single-day amount.
 * - A discount (a negative line) spreads the same way and subtracts.
 * Hourly and reimbursement items contribute nothing here.
 *
 * Returns a Map<YYYY-MM-DD, dollars>.
 */
export function spreadLineItem(item: InvoiceLineItem, fallbackDate: string): Map<string, number> {
  const out = new Map<string, number>();
  if (item.item_type === 'hourly' || item.item_type === 'reimbursement') return out;
  const amount = Number(item.amount) || 0;
  if (amount === 0) return out;

  // Pick a start/end pair. If only one bound is set, treat the item as a
  // single-day charge on that date. If neither is set, fall back to the
  // invoice date so the amount still appears somewhere on the chart.
  const rawStart = item.service_start_date || item.service_end_date;
  const rawEnd = item.service_end_date || item.service_start_date;
  if (!rawStart || !rawEnd) {
    out.set(fallbackDate, (out.get(fallbackDate) ?? 0) + amount);
    return out;
  }
  const start = rawStart <= rawEnd ? rawStart : rawEnd;
  const end = rawStart <= rawEnd ? rawEnd : rawStart;
  const days = daysInclusive(start, end);
  const perDay = amount / days;
  for (const k of iterDateKeys(start, end)) {
    out.set(k, (out.get(k) ?? 0) + perDay);
  }
  return out;
}
