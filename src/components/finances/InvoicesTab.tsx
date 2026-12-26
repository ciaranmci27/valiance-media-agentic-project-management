'use client';

import { useMemo } from 'react';
import { InvoicesView } from '@/components/invoices/InvoicesView';
import { InvoiceTotalsStrip } from '@/components/invoices/InvoiceTotalsStrip';
import { billingTotalsAcross } from '@/components/invoices/invoice-rules';
import { useAuth } from '@/lib/auth-context';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { canTotalNotInvoiced } from '@/lib/invoice-summary';
import { useMoney } from '@/lib/region/context';
import { useApp } from '@/lib/store';

/** Finances, Invoices: every client's invoices in one list, with what they add up to. */
export function InvoicesTab() {
  const { projects, projectInvoices, timeEntries, invoicesLoading, loading, loadErrors } = useApp();
  const { access } = useAuth();
  const { currency } = useMoney();
  const totals = useMemo(
    () => billingTotalsAcross(projects, projectInvoices, timeEntries, currency),
    [projects, projectInvoices, timeEntries, currency],
  );
  const excluded = useMemo(() => {
    const counted = invoiceInCurrency(currency);
    return projectInvoices.filter((invoice) => invoice.status !== 'cancelled' && !counted(invoice)).length;
  }, [projectInvoices, currency]);
  const notInvoicedKnown = useMemo(
    () => !loadErrors.includes('timeEntries') && projects.every((project) => canTotalNotInvoiced(access, project)),
    [loadErrors, projects, access],
  );
  return (
    <InvoicesView totals={
      <InvoiceTotalsStrip totals={totals} notInvoicedKnown={notInvoicedKnown} excluded={excluded} loading={loading || (invoicesLoading && projectInvoices.length === 0)} />
    } />
  );
}
