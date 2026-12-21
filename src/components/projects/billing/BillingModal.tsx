'use client';

import { useMemo, useState } from 'react';
import Modal from '@/components/ui/Modal';
import RetainersModal from '@/components/projects/RetainersModal';
import { createClient } from '@/lib/supabase/client';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { setReadData, useRead } from '@/lib/query-cache';
import { projectBillingPlanRead, projectBillingRunsRead, projectForecastUntilRead, projectRetainersRead } from '@/lib/reads';
import type { ProjectInvoice, TeamMember } from '@/lib/types';
import { BillingForecastList } from './BillingForecastList';
import { HoursBillingForm, describePlan } from './HoursBillingForm';

export type BillingTab = 'upcoming' | 'retainers' | 'hours';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  invoices: ProjectInvoice[];
  team: TeamMember[];
  today: string;
  canManage: boolean;
  canManageSplits: boolean;
  isDemoMode: boolean;
  initialTab?: BillingTab;
}

const TABS: Array<{ key: BillingTab; label: string }> = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'retainers', label: 'Retainers' },
  { key: 'hours', label: 'Hours & terms' },
];

function addMonths(date: string, months: number): string {
  const d = new Date(`${date}T12:00:00`);
  d.setMonth(d.getMonth() + months);
  return d.toISOString().slice(0, 10);
}

/**
 * Everything that bills this project on its own: what is coming (forecast),
 * the retainers (unchanged), and when hours are drafted plus payment terms.
 * Drafts only; nothing here sends an invoice. Mount it only while open, so
 * each opening starts on initialTab.
 */
export default function BillingModal({
  isOpen, onClose, projectId, invoices, team, today, canManage, canManageSplits, isDemoMode, initialTab = 'upcoming',
}: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [tab, setTab] = useState<BillingTab>(initialTab);
  const [months, setMonths] = useState(12);
  // The same cached reads as the Billing tab. Each keeps its last answer and retries independently.
  const enabled = isOpen && !isDemoMode;
  const planRead = projectBillingPlanRead(projectId);
  const schedule = useRead(enabled ? planRead : null);
  const runs = useRead(enabled ? projectBillingRunsRead(projectId) : null);
  const retainers = useRead(enabled ? projectRetainersRead(projectId, false) : null);
  const forecast = useRead(enabled ? projectForecastUntilRead(projectId, addMonths(today, months)) : null);
  const plan = schedule.data;
  const active = retainers.data?.retainers.filter(retainer =>
    retainer.status === 'active' && (!retainer.end_date || retainer.end_date >= today));
  const hasRetainer = Boolean(active?.length);
  const continues = active?.some(retainer => !retainer.end_date)
    || Boolean(plan && plan.hours_trigger !== 'manual' && !plan.ends_on && !plan.paused);

  // Keep the editors mounted after the first visit so a tab switch or a retry preserves unsaved changes.
  const [visited, setVisited] = useState<BillingTab[]>([initialTab]);
  const changeTab = (next: BillingTab) => {
    setTab(next);
    setVisited(current => current.includes(next) ? current : [...current, next]);
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Project billing" size="2xl">
      <p className="sr-only">
        What bills this project on its own: upcoming invoices, retainers, and when hours are drafted. Drafts are never sent without you.
      </p>
      <div className="seg-track mb-5" role="tablist" aria-label="Billing">
        {TABS.map((item) => (
          <button
            key={item.key}
            type="button"
            role="tab"
            aria-selected={tab === item.key}
            onClick={() => changeTab(item.key)}
            className={`seg-item ${tab === item.key ? 'is-active' : ''}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {isDemoMode && tab !== 'retainers' && (
        <p className="text-sm text-zinc-400">Billing schedules are disabled in demo mode.</p>
      )}

      {enabled && tab !== 'retainers' && (schedule.failed || schedule.refreshFailed) && (
        <EmptyState compact variant="error" title={schedule.failed ? 'Could not load the schedule' : 'Could not refresh the schedule'}
          description={plan ? 'Showing the last schedule.' : undefined} onRetry={schedule.reload} />
      )}
      {enabled && tab !== 'retainers' && (retainers.failed || retainers.refreshFailed) && (
        <EmptyState compact variant="error" title="Could not check active retainers" onRetry={retainers.reload} />
      )}

      {tab === 'upcoming' && enabled && (
        <div className="space-y-4">
          {plan && active && <p className="text-xs text-zinc-400">{describePlan(plan, hasRetainer)}</p>}
          {forecast.failed || forecast.refreshFailed ? (
            <EmptyState compact variant="error"
              title={forecast.failed ? 'Could not load the billing forecast' : 'Could not refresh the billing forecast'}
              description={forecast.data?.length ? 'Showing the last forecast.' : undefined} onRetry={forecast.reload} />
          ) : forecast.loading || (forecast.revalidating && !forecast.data?.length) ? (
            <SkeletonRows label="Loading the billing forecast" action />
          ) : null}
          {forecast.data && (forecast.data.length > 0 || (!forecast.refreshFailed && !forecast.revalidating)) && (
            <BillingForecastList
              items={forecast.data}
              continues={continues}
              onShowMore={months < 24 ? () => setMonths(24) : undefined}
              emptyText={`No drafts scheduled in the next ${months} months.`}
              currency={plan?.currency}
            />
          )}
        </div>
      )}

      {visited.includes('retainers') && (
        <div hidden={tab !== 'retainers'}>
          <RetainersModal
            key={`${projectId}:${canManage}:${canManageSplits}`}
            embedded
            plainRead={retainers}
            isOpen={isOpen}
            onClose={onClose}
            projectId={projectId}
            invoices={invoices}
            team={team}
            today={today}
            canManage={canManage}
            canManageSplits={canManageSplits}
            isDemoMode={isDemoMode}
            onChanged={() => {
              // The editor refreshes its own bundle. Shares use a different cache key.
              if (canManageSplits) retainers.reload();
              forecast.reload();
              runs.reload();
            }}
          />
        </div>
      )}

      {visited.includes('hours') && enabled && (
        <div hidden={tab !== 'hours'}>
          {schedule.loading && <SkeletonRows label="Loading the schedule" action />}
          {plan && (
            <HoursBillingForm
              key={`${projectId}:${canManage}`}
              visible={tab === 'hours'}
              supabase={supabase}
              projectId={projectId}
              plan={plan}
              runs={runs.data?.slice(0, 8) ?? []}
              hasRetainer={hasRetainer}
              canManage={canManage}
              today={today}
              onSaved={(saved) => {
                setReadData(planRead, () => saved);
                forecast.reload();
                runs.reload();
              }}
            />
          )}
          {(runs.failed || runs.refreshFailed) && (
            <EmptyState compact variant="error" title="Could not load recent runs" onRetry={runs.reload} />
          )}
        </div>
      )}
    </Modal>
  );
}
