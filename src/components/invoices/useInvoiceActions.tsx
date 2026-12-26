'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { toast } from '@/components/ui/Toast';
import { useDemo } from '@/lib/demo-context';
import { invoiceOutstanding, invoiceTaxRate } from '@/lib/invoice-payments';
import { useMoney } from '@/lib/region/context';
import { useApp } from '@/lib/store';
import type { InvoicePayment, ProjectInvoice } from '@/lib/types';
import { fmtDate } from './format';
import { sentStatus, statusAfterPayments, statusMove, type StatusChoice, type StatusMove } from './invoice-rules';
import { RecordPaymentDialog, type NewPayment } from './RecordPaymentDialog';

const DONE: Record<StatusChoice, string> = {
  draft: 'is a draft again',
  sent: 'marked as sent',
  paid: 'marked as paid',
  cancelled: 'cancelled',
};

/**
 * Status changes and payments on an invoice, the same from every list. The
 * database derives the status from payments; the demo, which has none, does
 * it here by the same rules.
 */
export function useInvoiceActions(today: string): {
  chooseStatus: (invoice: ProjectInvoice, choice: StatusChoice) => void;
  recordPayment: (invoice: ProjectInvoice) => void;
  removePayment: (invoice: ProjectInvoice, payment: InvoicePayment) => Promise<void>;
  dialogs: ReactNode;
} {
  const store = useApp();
  const { isDemoMode } = useDemo();
  const money = useMoney();
  // Undo runs later, on the invoices as they are then.
  const latest = useRef(store);
  useEffect(() => { latest.current = store; });
  const [paying, setPaying] = useState<ProjectInvoice | null>(null);
  const [leaving, setLeaving] = useState<{ invoice: ProjectInvoice; choice: StatusChoice; move: Extract<StatusMove, { kind: 'confirm' }> } | null>(null);

  const projectTax = (invoice: ProjectInvoice) => store.getProject(invoice.project_id)?.tax_rate;
  const left = (invoice: ProjectInvoice) => invoiceOutstanding(invoice, invoiceTaxRate(invoice, projectTax(invoice)));

  const chooseStatus = (invoice: ProjectInvoice, choice: StatusChoice) => {
    const move = statusMove(invoice, choice, { today, projectTaxRate: projectTax(invoice) });
    if (move.kind === 'pay') setPaying(invoice);
    else if (move.kind === 'blocked') toast('error', move.reason);
    else if (move.kind === 'confirm') setLeaving({ invoice, choice, move });
    else if (move.kind === 'apply') {
      void store.updateInvoice(invoice.id, move.updates).then((saved) => {
        if (!saved) return;
        toast('success', `${invoice.invoice_number} ${DONE[choice]}`, {
          action: { label: 'Undo', onClick: () => void latest.current.updateInvoice(invoice.id, move.undo) },
        });
      });
    }
  };

  const addPayment = async (invoice: ProjectInvoice, payment: NewPayment): Promise<boolean> => {
    if (!(await latest.current.recordInvoicePayment(invoice.id, payment))) return false;
    if (isDemoMode) {
      const paid = { ...invoice, payments: [...(invoice.payments ?? []), { ...payment } as InvoicePayment] };
      await latest.current.updateInvoice(invoice.id, statusAfterPayments(paid, today, projectTax(invoice)));
    }
    return true;
  };

  const submitPayment = async (payment: NewPayment): Promise<boolean> => {
    if (!paying) return false;
    // Only a sent invoice takes payments, so a draft or a cancelled one goes out first.
    const before = { status: paying.status, paid_date: paying.paid_date };
    const unsent = paying.status === 'draft' || paying.status === 'cancelled';
    const sent = { status: sentStatus(paying.due_date, today), paid_date: null };
    if (unsent && !(await store.updateInvoice(paying.id, sent))) return false;
    if (!(await addPayment(unsent ? { ...paying, ...sent } : paying, payment))) {
      if (unsent) await latest.current.updateInvoice(paying.id, before);
      return false;
    }
    toast('success', Math.round(payment.amount * 100) < Math.round(left(paying) * 100)
      ? `Payment recorded, ${money.exact(left(paying) - payment.amount, paying.currency)} left on ${paying.invoice_number}`
      : `${paying.invoice_number} is paid`);
    setPaying(null);
    return true;
  };

  const removePayment = async (invoice: ProjectInvoice, payment: InvoicePayment) => {
    if (!(await store.removeInvoicePayment(invoice.id, payment.id))) return;
    const rest = { ...invoice, payments: (invoice.payments ?? []).filter((row) => row.id !== payment.id) };
    if (isDemoMode) await latest.current.updateInvoice(invoice.id, statusAfterPayments(rest, today, projectTax(invoice)));
    toast('success', 'Payment removed', {
      action: {
        label: 'Undo',
        onClick: () => void addPayment(
          { ...rest, status: invoice.status === 'paid' ? sentStatus(invoice.due_date, today) : invoice.status },
          { amount: payment.amount, paid_date: payment.paid_date, method: payment.method, reference: payment.reference },
        ),
      },
    });
  };

  const leave = async () => {
    if (!leaving) return;
    const { invoice, choice, move } = leaving;
    setLeaving(null);
    // The database lets the payments go with the status; the demo does both here.
    const saved = await store.updateInvoice(invoice.id, isDemoMode ? { ...move.updates, payments: [] } : move.updates);
    if (saved) toast('success', `${invoice.invoice_number} ${DONE[choice]}`);
  };

  const going = leaving?.move.payments ?? [];
  const named = going.slice(0, 3).map((payment) => `${money.exact(payment.amount, leaving?.invoice.currency)} on ${fmtDate(payment.paid_date)}`);
  if (going.length > 3) named.push(`${going.length - 3} more`);

  const dialogs = (
    <>
      {paying && (
        <RecordPaymentDialog
          key={paying.id}
          invoiceNumber={paying.invoice_number}
          left={left(paying)}
          currency={paying.currency}
          today={today}
          onClose={() => setPaying(null)}
          onSubmit={submitPayment}
        />
      )}
      <ConfirmDialog
        isOpen={Boolean(leaving)}
        onClose={() => setLeaving(null)}
        onConfirm={() => void leave()}
        title={going.length === 1 ? 'Remove its payment?' : `Remove its ${going.length} payments?`}
        message={leaving
          ? `${leaving.invoice.invoice_number} has ${going.length === 1 ? 'a payment' : 'payments'} of ${named.length > 1 ? `${named.slice(0, -1).join(', ')} and ${named.at(-1)}` : named[0]}. ${
            { draft: 'Making it a draft', sent: 'Making it unpaid', paid: '', cancelled: 'Cancelling it' }[leaving.choice]} removes ${going.length === 1 ? 'it' : 'them'}.`
          : ''}
        confirmLabel={going.length === 1 ? 'Remove payment' : 'Remove payments'}
      />
    </>
  );

  return { chooseStatus, recordPayment: setPaying, removePayment, dialogs };
}
