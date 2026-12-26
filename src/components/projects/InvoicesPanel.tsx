'use client';

import { useMemo } from 'react';
import { billingTotalsAcross } from '@/components/invoices/invoice-rules';
import { InvoicesView } from '@/components/invoices/InvoicesView';
import { InvoiceTotalsStrip } from '@/components/invoices/InvoiceTotalsStrip';
import { ProjectBillingCard } from '@/components/projects/billing/ProjectBillingCard';
import type { Stat } from '@/components/ui/StatStrip';
import { useAuth } from '@/lib/auth-context';
import { invoiceInCurrency } from '@/lib/finance/summary';
import { formatHours } from '@/lib/format';
import { canTotalNotInvoiced, computeInvoiceSummary } from '@/lib/invoice-summary';
import { useMoney } from '@/lib/region/context';
import { useApp } from '@/lib/store';

/** A project's Billing tab: how it bills and what it is owed in one card, then its invoices. */
export default function InvoicesPanel({ projectId }: { projectId: string; projectColor?: string }) {
  const { projectInvoices, timeEntries: everyEntry, invoicesLoading, loadErrors, getProject } = useApp();
  const { access } = useAuth();
  const money = useMoney();
  const project = getProject(projectId);
  const invoices = useMemo(() => projectInvoices.filter((invoice) => invoice.project_id === projectId), [projectInvoices, projectId]);
  const entries = useMemo(() => everyEntry.filter((entry) => entry.project_id === projectId), [everyEntry, projectId]);
  const totals = useMemo(() => billingTotalsAcross(project ? [project] : [], invoices, entries, money.currency), [project, invoices, entries, money.currency]);
  const counted = useMemo(() => invoices.filter(invoiceInCurrency(money.currency)), [invoices, money.currency]);
  const excluded = invoices.filter((invoice) => invoice.status !== 'cancelled').length - counted.filter((invoice) => invoice.status !== 'cancelled').length;

  const budget = useMemo(() => computeInvoiceSummary(project, counted, entries), [project, counted, entries]);
  const { hasBudget, budgetType, budgetUsed, budgetValue } = budget;
  const usedShare = budgetValue > 0 ? Math.round((budgetUsed / budgetValue) * 100) : 0;
  const budgetStat: Stat | null = hasBudget ? {
    label: 'Budget used',
    value: `${usedShare}%`,
    tone: usedShare >= 90 ? 'danger' : usedShare >= 75 ? 'warning' : 'default',
    context: budgetType === 'hours'
      ? `${formatHours(budgetUsed)} of ${formatHours(budgetValue)}`
      : `${money(Math.round(budgetUsed))} of ${money(budgetValue)}`,
  } : null;

  const invoicesFailed = loadErrors.includes('invoices');

  return (
    <div className="space-y-6">
      <ProjectBillingCard
        projectId={projectId}
        totals={invoicesFailed ? undefined : (inCard) => (
          <InvoiceTotalsStrip
            flush={inCard}
            totals={totals}
            notInvoicedKnown={canTotalNotInvoiced(access, project) && !loadErrors.includes('timeEntries')}
            excluded={excluded}
            loading={invoicesLoading && invoices.length === 0}
            extra={budgetStat}
          />
        )}
      />
      <InvoicesView projectId={projectId} />
    </div>
  );
}
