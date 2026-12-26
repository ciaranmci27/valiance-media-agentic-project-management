'use client';

import { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarClock } from 'lucide-react';
import { Header, HeaderBack } from '@/components/layout/Header';
import { Select } from '@/components/ui/inputs/Select';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { StatStrip } from '@/components/ui/StatStrip';
import { useMoney } from '@/lib/region/context';
import { forecastTotals } from '@/lib/finance/billing-forecast';
import { BillingForecastList } from '@/components/projects/billing/BillingForecastList';
import { useDemo } from '@/lib/demo-context';
import { FilterButton, FilterOption, FilterSection } from '@/components/ui/FilterButton';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { billingCalendarRead, useBillingToday } from '@/lib/reads';

const RANGES = [
  { value: '3', label: 'Next 3 months' },
  { value: '6', label: 'Next 6 months' },
  { value: '12', label: 'Next 12 months' },
];

/**
 * Every invoice that bills on its own, across projects: retainers and
 * scheduled hours, by month, with exact amounts apart from estimates.
 * Answers "what will I bill in November" in one place. Read only.
 */
export default function BillingCalendarPage() {
  const router = useRouter();
  const { isDemoMode } = useDemo();
  const { access } = useAuth();
  const today = useBillingToday();
  const [months, setMonths] = useState('6');
  const [selected, setSelected] = useState<string[]>([]);
  const canRead = hasPermission(access, 'invoices.read');
  const { data: items, failed, refreshFailed, revalidating, reload } = useRead(
    canRead && !isDemoMode ? billingCalendarRead(today, Number(months)) : null,
  );

  const projects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of items ?? []) if (item.project_id && item.project_name) seen.set(item.project_id, item.project_name);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [items]);
  const visible = (items ?? []).filter((item) => !selected.length || (!!item.project_id && selected.includes(item.project_id)));
  const money = useMoney();
  const totals = forecastTotals(visible, money.currency);
  const amounts = (field: 'exact' | 'estimated') => {
    const values = totals.filter(total => total[field] !== 0);
    if (!values.length) return null;
    return values.map(total => (
      <span key={total.currency} className="block">{money.exact(total[field], total.currency)}</span>
    ));
  };
  const drafted = visible.filter((item) => item.status === 'draft').length;

  const back = <HeaderBack href="/finances?tab=invoices">Invoices</HeaderBack>;

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header title="Upcoming invoices" subtitle="See which invoices are scheduled for each month." back={back} />

      <div className="p-4 lg:p-6 space-y-6">
        {isDemoMode ? (
          <EmptyState framed icon={<CalendarClock />} title="Upcoming invoices are unavailable in the demo" description="Upcoming invoices show here in a real workspace." />
        ) : !canRead ? (
          <EmptyState framed icon={<CalendarClock />} title="Invoice access required" description="Ask a workspace owner for access to invoices." />
        ) : (
          <Card toolbar mobileActionRow
            title="Billing calendar"
            icon={<CalendarClock />}
            description={revalidating ? (
              <span role="status" className="inline-flex flex-wrap items-center gap-2">
                <Pill tone="waiting" dot>Updating</Pill>
                Showing the previous forecast.
              </span>
            ) : 'Review upcoming retainers and scheduled hourly drafts.'}
            action={(
              <>
                {(projects.length > 1 || selected.length > 0) && (
                  <FilterButton fillOnPhone focusPanel title="Filter invoices" activeCount={selected.length} onClear={() => setSelected([])}>
                    <FilterSection label="Projects">
                      {projects.map(([id, name]) => (
                        <FilterOption key={id} selected={selected.includes(id)}
                          onToggle={() => setSelected(current => current.includes(id)
                            ? current.filter(value => value !== id) : [...current, id])}>
                          <span className="truncate">{name}</span>
                        </FilterOption>
                      ))}
                    </FilterSection>
                  </FilterButton>
                )}
                <div className="min-w-0 flex-1 sm:w-40 sm:flex-none">
                  <Select ariaLabel="Range" value={months} onChange={setMonths} options={RANGES} />
                </div>
              </>
            )}
            bodyClassName="px-4 pb-4 lg:px-5 lg:pb-5 space-y-4"
          >
            {!refreshFailed && totals.length > 0 && (
              <StatStrip
                bare
                layout="summary"
                className="-mx-4 border-y border-white/[0.06] lg:-mx-5"
                label="Billing totals"
                stats={[
                  { label: 'Exact amounts', value: amounts('exact') },
                  { label: 'Hours (estimated)', value: amounts('estimated') },
                  { label: 'Drafts to review', value: drafted },
                ]}
              />
            )}

            {failed || refreshFailed ? (
              <EmptyState compact variant="error" title="Upcoming invoices could not load" description="Check your connection and try again." onRetry={reload} />
            ) : !items ? (
              <SkeletonRows label="Loading upcoming invoices" rows={4} leading="icon" action />
            ) : !visible.length && selected.length ? (
              <EmptyState compact variant="filtered" title="No invoices match" description="Choose a different range or clear the project filters." onClearFilters={() => setSelected([])} />
            ) : visible.length === 0 ? (
              <EmptyState
                compact
                icon={<CalendarClock />}
                title="Nothing bills on its own in this range"
                description="Add a retainer or schedule hourly drafts on a project's Billing tab to see what is coming."
              />
            ) : (
              <BillingForecastList
                items={visible}
                showProject
                emptyText="Nothing bills on its own in this range."
                onOpenProject={(projectId) => router.push(`/projects/${projectId}?tab=billing`)}
              />
            )}
          </Card>
        )}
      </div>
    </div>
  );
}
