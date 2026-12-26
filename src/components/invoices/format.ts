import { formatMoney, formatMoneyExact, formatNumber } from '@/lib/format';
import { appLocale } from '@/lib/region';
import type { InvoicePaymentMethod, InvoiceStatus } from '@/lib/types';
import type { PillTone } from '@/components/ui/Pill';

export const STATUS_TONES: Record<InvoiceStatus, PillTone> = {
  draft: 'neutral',
  sent: 'info',
  paid: 'good',
  overdue: 'problem',
  cancelled: 'neutral',
};

export const METHOD_LABELS: Record<InvoicePaymentMethod, string> = {
  ach: 'ACH',
  wire: 'Wire',
  check: 'Check',
  card: 'Card',
  cash: 'Cash',
  other: 'Other',
};

/**
 * "$1,000" for a whole amount, "$1,234.50" with cents, "-$1,000" for a
 * discount. Pass the invoice's own currency; left out, the workspace's.
 */
export function invoiceMoney(value: number, currency?: string | null): string {
  return value % 1 === 0 ? formatMoney(value, { currency }) : formatMoneyExact(value, { currency });
}

export function invoiceHours(value: number): string {
  if (value > 0 && value < 0.0001) return `<${formatNumber(0.0001, { maximumFractionDigits: 4 })}`;
  return formatNumber(value, { maximumFractionDigits: 4 });
}

/** YYYY-MM-DD as "Apr 1", with the year when it is not this one. */
export function fmtDate(day: string): string {
  const [y, m, d] = day.slice(0, 10).split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(appLocale(), {
    month: 'short',
    day: 'numeric',
    year: y !== new Date().getFullYear() ? 'numeric' : undefined,
  });
}

/** A moment (a session's start) as a day. */
export function fmtTrackedDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString(appLocale(), {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  });
}

export function fmtMonth(day: string): string {
  const [year, month] = day.split('-').map(Number);
  return new Date(year, month - 1, 1).toLocaleDateString(appLocale(), { month: 'short', year: 'numeric' });
}

/** A service period: "Apr 1 – Apr 30", or one date. */
export function fmtServicePeriod(start: string | null, end: string | null): string | null {
  if (!start && !end) return null;
  if (start && end && start !== end) return `${fmtDate(start)} – ${fmtDate(end)}`;
  return fmtDate(start ?? end!);
}

/** "2.5", never "2.5000": an hours figure as someone would type it. */
export const typedHours = (hours: number) => hours.toFixed(4).replace(/\.?0+$/, '');
