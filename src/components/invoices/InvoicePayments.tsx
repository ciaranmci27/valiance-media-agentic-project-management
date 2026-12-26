'use client';

import { useState } from 'react';
import { Loader2, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import type { InvoicePayment, ProjectInvoice } from '@/lib/types';
import { invoiceOutstanding, invoicePaidTotal } from '@/lib/invoice-payments';
import { useMoney } from '@/lib/region/context';
import { fmtDate, METHOD_LABELS } from './format';
import { isOpenInvoice } from './invoice-rules';

function recordedBy(payment: InvoicePayment, keyNames: ReadonlyMap<string, string | null>): string {
  if (payment.recorded_via === 'app') return 'Recorded by hand';
  const name = keyNames.get(payment.id);
  return name ? `Recorded by ${name}` : 'Recorded by an API key';
}

/** The payments on one invoice, with Record payment and removal of hand-recorded ones. */
export function InvoicePayments({ invoice, taxRate, keyNames, canRecord, onRecord, onRemove }: {
  invoice: ProjectInvoice;
  taxRate: number | null;
  /** Names of the keys that recorded API payments, by payment id. */
  keyNames: ReadonlyMap<string, string | null>;
  canRecord: boolean;
  onRecord: () => void;
  onRemove: (payment: InvoicePayment) => Promise<void>;
}) {
  const money = useMoney();
  const { currency } = invoice;
  const payments = invoice.payments ?? [];
  const left = invoiceOutstanding(invoice, taxRate);
  // Paid is settled: payments are recorded against a sent or overdue invoice.
  const canTakePayment = canRecord && isOpenInvoice(invoice) && left > 0;
  const [removingId, setRemovingId] = useState<string | null>(null);

  if (payments.length === 0 && !canTakePayment) return null;

  const remove = async (payment: InvoicePayment) => {
    setRemovingId(payment.id);
    await onRemove(payment);
    setRemovingId(null);
  };

  return (
    <div>
      <div className="mb-1.5 flex min-h-7 items-center justify-between gap-2">
        <h4 className="text-[11px] font-semibold text-zinc-400">Payments</h4>
        {canTakePayment && (
          <Button type="button" variant="ghost" size="sm" icon={<Plus size={12} aria-hidden="true" />} onClick={onRecord}>
            Record payment
          </Button>
        )}
      </div>
      {payments.length === 0 ? (
        <p className="text-xs text-zinc-400">No payments recorded yet.</p>
      ) : (
        <ul className="divide-y divide-white/[0.05] rounded-lg border border-white/[0.06]" aria-label={`Payments on invoice ${invoice.invoice_number}`}>
          {payments.map((payment) => (
            <li key={payment.id} className="flex items-center justify-between gap-3 px-3 py-2 text-xs">
              <div className="min-w-0 flex-1">
                <p className="text-zinc-200">
                  <span className="font-semibold tabular-nums text-white">{money.exact(payment.amount, currency)}</span>
                  {` on ${fmtDate(payment.paid_date)}`}
                  {payment.method ? ` by ${METHOD_LABELS[payment.method].replace(/^[A-Z](?=[a-z])/, (letter) => letter.toLowerCase())}` : ''}
                </p>
                <p className="text-[11px] text-zinc-400 wrap-anywhere">
                  {recordedBy(payment, keyNames)}
                  {payment.reference ? `, ref ${payment.reference}` : ''}
                </p>
              </div>
              {canRecord && payment.recorded_via === 'app' && (
                <button
                  type="button"
                  onClick={() => void remove(payment)}
                  disabled={removingId === payment.id}
                  aria-label={`Remove the ${money.exact(payment.amount, currency)} payment on ${fmtDate(payment.paid_date)}`}
                  className="rounded-md p-1.5 text-zinc-400 transition-colors hover:bg-white/[0.03] hover:text-red-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 disabled:opacity-50"
                >
                  {removingId === payment.id
                    ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                    : <Trash2 size={13} aria-hidden="true" />}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {payments.length > 0 && left > 0 && (
        <p className="mt-1.5 text-[11px] text-zinc-400">
          {money.exact(invoicePaidTotal(invoice), currency)} paid, {money.exact(left, currency)} left
        </p>
      )}
    </div>
  );
}
