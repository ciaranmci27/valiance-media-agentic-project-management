'use client';

import { StatStrip, type Stat } from '@/components/ui/StatStrip';
import { excludedNote, formatHours } from '@/lib/format';
import { useMoney } from '@/lib/region/context';
import type { ProjectBillingTotals } from '@/lib/project-billing';

/** What clients owe and what is still to invoice, one strip for a project and for every project. */
export function InvoiceTotalsStrip({ totals, notInvoicedKnown, excluded = 0, loading = false, flush = false, extra }: {
  totals: ProjectBillingTotals;
  /** False when this person cannot read all it is made of (canTotalNotInvoiced). */
  notInvoicedKnown: boolean;
  /** Invoices in another currency, left out and named. */
  excluded?: number;
  loading?: boolean;
  /** Inside the project's billing card. */
  flush?: boolean;
  extra?: Stat | null;
}) {
  const money = useMoney();
  const parts = [
    totals.drafts !== 0 && `Drafts ${money(totals.drafts)}`,
    totals.hours.hours > 0 && `Hours ${money(totals.hours.amount)} (${formatHours(totals.hours.hours)})`,
    totals.fixedLeft > 0 && `Fixed price ${money(totals.fixedLeft)}`,
  ].filter(Boolean).join(', ');
  return (
    <div className={flush ? 'flex h-full flex-col' : undefined}>
      <StatStrip
        flush={flush}
        className={flush ? 'flex-1' : ''}
        label="Invoice totals"
        loading={loading}
        stats={[
          {
            label: 'Invoiced, unpaid',
            value: money(totals.unpaid),
            context: totals.overdue > 0 ? <span className="text-red-300">Overdue {money(totals.overdue)}</span> : 'Nothing overdue',
          },
          {
            label: 'Not invoiced yet',
            value: notInvoicedKnown ? money(totals.notInvoiced) : null,
            empty: 'Unavailable',
            // Its parts wrap on a phone, where the strip would cut them off.
            context: notInvoicedKnown ? parts ? <span className="whitespace-normal">{parts}</span> : 'Nothing waiting' : 'Needs access to team hours and rates',
          },
          { label: 'Paid', value: money(totals.received), context: 'Received so far' },
          extra,
        ]}
      />
      {excluded > 0 && <p className={`text-xs text-zinc-400 ${flush ? 'border-t border-white/[0.06] px-4 py-2 lg:px-5' : 'mt-2'}`}>{excludedNote(excluded)}</p>}
    </div>
  );
}
