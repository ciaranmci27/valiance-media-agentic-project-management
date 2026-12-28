'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { isModuleEnabled } from '@/lib/access-control';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { billsClient, billsHourly } from '@/lib/project-billing';
import { useRead, warmReads } from '@/lib/query-cache';
import {
  billingModalReads, projectBillingPlanRead, projectBillingRunsRead, projectForecastRead, projectRatesRead, projectRetainersRead,
  useBillingToday, useIntent,
} from '@/lib/reads';
import { useMoney } from '@/lib/region/context';
import { useApp } from '@/lib/store';
import { billingRights, billingSummary, mayEditBilling, tracksTime } from './billing-setup';
import ProjectBillingModal from './ProjectBillingModal';

/**
 * How a project bills, in plain words, and what it is owed: one card, first on
 * its Billing tab, one row where there is room. The one way into the Billing
 * window. Where the setup is not shown (the home project, a person without the
 * rights) the totals stand alone.
 */
export function ProjectBillingCard({ projectId, totals }: { projectId: string; totals?: (inCard: boolean) => ReactNode }) {
  const { getProject, getPrimaryClient, getInvoicesByProject, invoicesLoading, loadErrors } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const today = useBillingToday();
  const money = useMoney();
  const [open, setOpen] = useState(false);

  const project = getProject(projectId);
  const rights = billingRights(access);
  const billed = billsClient(project);
  const hourly = billsHourly(project);
  const live = billed && !isDemoMode;
  const plan = useRead(billed && rights.read ? projectBillingPlanRead(projectId, isDemoMode) : null);
  const fees = useRead(live && rights.readFees ? projectRetainersRead(projectId, false) : null);
  const forecast = useRead(live && rights.read ? projectForecastRead(projectId, today) : null);
  const runs = useRead(live && hourly && rights.read ? projectBillingRunsRead(projectId) : null);
  const rates = useRead(live && hourly && rights.rate ? projectRatesRead(projectId) : null);
  const reads = [plan, fees, forecast, runs, rates];

  const intentScope = useMemo(() => ({ access, projectId, today, open }), [access, projectId, today, open]);
  const intent = useIntent(intentScope);

  if (!project || project.is_home || !isModuleEnabled(access, 'billing') || !(rights.readFees || rights.rate)) return totals?.(false) ?? null;

  const loading = reads.some((read) => read.loading);
  const failed = reads.filter((read) => read.failed || read.refreshFailed);
  const invoicesKnown = rights.read && !invoicesLoading && !loadErrors.includes('invoices');
  const summary = billingSummary({
    project, rights, today, currency: money.currency,
    plan: plan.data, forecast: forecast.data, runs: runs.data, rates: rates.data,
    fees: isDemoMode ? { retainers: [], amounts: [], periods: [], shares: [] } : fees.data,
    invoices: invoicesKnown ? getInvoicesByProject(projectId) : undefined,
    clientEmail: getPrimaryClient(projectId)?.contact?.email,
    hasClient: Boolean(getPrimaryClient(projectId)?.contact),
  });
  const editable = mayEditBilling(rights, billed);
  const warm = live && rights.read && !open ? intent(() => warmReads(billingModalReads(projectId, today))) : undefined;

  const notes = billed && !loading && (failed.length > 0 || summary.warnings.length > 0);

  return (
    <>
      <section aria-labelledby="project-billing-title" className="@container/billing glass-card overflow-hidden rounded-xl">
        <div className="flex flex-col @4xl/billing:flex-row">
          <div className="min-w-0 flex-[2] px-4 py-3 lg:px-5 @4xl/billing:py-4">
            <div className="flex items-center justify-between gap-3">
              <h2 id="project-billing-title" className="min-w-0 text-sm font-semibold text-white @4xl/billing:text-xs @4xl/billing:font-medium @4xl/billing:text-zinc-500">
                How this project bills
              </h2>
              {editable && (
                <Button size="sm" variant="secondary" className="flex-shrink-0 @4xl/billing:-my-1.5" {...warm} disabled={open} onClick={() => setOpen(true)}
                  aria-label="Edit how this project bills">
                  Edit
                </Button>
              )}
            </div>
            {!billed ? (
              <p className="mt-1.5 text-sm text-zinc-300">Not billed.{rights.timeOn && (tracksTime(project) ? ' Time on it is non-billable.' : ' Time tracking is off.')}</p>
            ) : loading ? (
              <Skeleton label="Loading how this project bills" className="mt-1.5 space-y-0.5">
                {Array.from({ length: Math.max(1, Number(hourly) + Number(project.fixed_price != null)) + 1 }, (_, i) => (
                  <div key={i} className="flex h-5 items-center gap-4">
                    <Bone className="h-3 w-16" />
                    <Bone className={`h-3 ${i % 2 ? 'w-28' : 'w-1/2 max-w-64'}`} />
                  </div>
                ))}
              </Skeleton>
            ) : (
              <dl className="mt-1.5 grid grid-cols-[minmax(4.5rem,max-content)_minmax(0,1fr)] gap-x-4 gap-y-0.5 text-sm">
                {summary.lines.map((line) => (
                  <div key={line.key} className="contents">
                    <dt className="max-w-40 break-words text-zinc-400">{line.label}</dt>
                    <dd className="min-w-0 break-words text-zinc-100 tabular-nums">{line.text}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
          {totals && (
            <div className="min-w-0 flex-[3] has-[li:nth-child(4)]:flex-[4] border-t border-white/[0.06] @4xl/billing:border-l @4xl/billing:border-t-0">{totals(true)}</div>
          )}
        </div>
        {notes && (
          <div className="space-y-1.5 border-t border-white/[0.06] px-4 py-3 text-xs lg:px-5">
            {failed.length > 0 && (
              <div role="status" className="flex flex-wrap items-center gap-2 text-zinc-400">
                <span>{failed.some((read) => read.failed) ? 'Some of this could not load.' : 'Could not refresh this. Showing the last answer.'}</span>
                <Button size="sm" variant="secondary" icon={<RefreshCw size={13} aria-hidden="true" />} onClick={() => failed.forEach((read) => read.reload())}>
                  Try again
                </Button>
              </div>
            )}
            {summary.warnings.length > 0 && (
              <ul className="space-y-1.5 text-amber-300">
                {summary.warnings.map((warning) => (
                  <li key={warning} className="flex items-start gap-2">
                    <AlertTriangle size={14} className="mt-px flex-shrink-0" aria-hidden="true" />
                    <span className="min-w-0">{warning}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
      {open && <ProjectBillingModal projectId={projectId} onClose={() => setOpen(false)} />}
    </>
  );
}
