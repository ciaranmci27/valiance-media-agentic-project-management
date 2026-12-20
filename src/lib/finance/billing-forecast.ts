import type { BillingForecastItem } from '@/lib/types';

/** Keep the calendar, month headings and plan preview on the same basis.
 * An inactive schedule can explain a missing draft without adding to the bill. */
export function forecastTotals(items: readonly BillingForecastItem[], fallback: string) {
  const totals = new Map<string, { currency: string; exact: number; estimated: number }>();
  for (const item of items) {
    if (!['upcoming', 'draft', 'sent', 'overdue', 'paid'].includes(item.status)) continue;
    const currency = item.currency || fallback;
    const total = totals.get(currency) ?? { currency, exact: 0, estimated: 0 };
    total.exact += item.exact;
    total.estimated += item.estimated;
    totals.set(currency, total);
  }
  return [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

export function forecastKey(item: BillingForecastItem) {
  return [item.project_id, item.date, item.currency, item.status, item.sources, item.invoice_id].join(':');
}
