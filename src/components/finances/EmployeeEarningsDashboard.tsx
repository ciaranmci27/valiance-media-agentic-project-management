'use client';

import { useMemo, useState } from 'react';
import { CalendarRange, FolderKanban, TrendingUp } from 'lucide-react';
import { Select } from '@/components/ui/inputs/Select';
import { Card } from '@/components/ui/Card';
import { StatStrip } from '@/components/ui/StatStrip';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { BarChart, type BarSeries } from '@/components/ui/BarChart';
import { getWorkedHoursByDay } from '@/lib/time-entry-utils';
import { computeMemberEarningsSummary } from '@/lib/finance/summary';
import { formatHours } from '@/lib/format';
import { useMoney } from '@/lib/region/context';
import type { EmployeeEarningsData, Project } from '@/lib/types';

type RangePreset = '7d' | '30d' | '90d' | 'all';

const RANGE_OPTIONS = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
];

function toDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function niceStep(span: number): number {
  const raw = Math.max(span, 1) / 4;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const residual = raw / magnitude;
  if (residual <= 1) return magnitude;
  if (residual <= 2) return 2 * magnitude;
  if (residual <= 5) return 5 * magnitude;
  return 10 * magnitude;
}

/** About four even steps across the whole span, below zero included. */
function earningsTicks(max: number, min: number): number[] {
  const step = niceStep(max - min);
  const axisMax = Math.max(step, Math.ceil(max / step) * step);
  const axisMin = Math.min(0, Math.floor(min / step) * step);
  const ticks: number[] = [];
  for (let value = axisMin; value <= axisMax + step / 2; value += step) ticks.push(value);
  return ticks;
}

const EARNINGS_SERIES: BarSeries[] = [
  {
    key: 'approved',
    label: 'Approved',
    fill: 'bg-emerald-500',
    hoverFill: 'group-hover:bg-emerald-600',
    negativeFill: 'bg-rose-400',
    chip: 'bg-emerald-500/15',
  },
  { key: 'pending', label: 'Pending', fill: 'bg-amber-300', hoverFill: 'group-hover:bg-amber-400', chip: 'bg-amber-500/15' },
];

// Keep only chart controls mounted while the viewer's payroll is being rechecked.
function useReportControls() {
  const [preset, setPreset] = useState<RangePreset>('30d');
  const [showApproved, setShowApproved] = useState(true);
  const [showPending, setShowPending] = useState(true);
  const [showValues, setShowValues] = useState(false);
  return { preset, setPreset, showApproved, setShowApproved, showPending, setShowPending, showValues, setShowValues };
}

export function EmployeeEarningsDashboard({
  projects,
  data,
  fallback,
}: {
  projects: Project[];
  data: EmployeeEarningsData | null | undefined;
  fallback: React.ReactNode;
}) {
  const controls = useReportControls();
  return data ? <EarningsReport projects={projects} data={data} controls={controls} /> : fallback;
}

function EarningsReport({
  projects,
  data,
  controls,
}: {
  controls: ReturnType<typeof useReportControls>;
  projects: Project[];
  data: EmployeeEarningsData;
}) {
  // Earnings are in the workspace currency, with all its decimals.
  const money = useMoney();
  const formatMoney = money.exact;
  const { locale } = money;
  const { preset, setPreset, showApproved, setShowApproved, showPending, setShowPending, showValues, setShowValues } = controls;
  const period = <span className="text-xs font-medium text-zinc-400">{RANGE_OPTIONS.find((option) => option.value === preset)?.label}</span>;

  const dashboard = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = toDateKey(today);
    const earliestKeys = [
      ...data.entries.map((entry) => toDateKey(new Date(entry.start_time))),
      ...data.adjustments.filter((item) => !item.voided_at).map((item) => item.effective_date),
      ...(data.shareEarnings ?? []).filter((item) => !item.voided_at).map((item) => item.earned_date),
    ].sort();
    const daysBack = preset === '7d' ? 6 : preset === '30d' ? 29 : preset === '90d' ? 89 : null;
    const startDate = new Date(today);
    if (daysBack !== null) startDate.setDate(startDate.getDate() - daysBack);
    const startKey = daysBack === null ? earliestKeys[0] || todayKey : toDateKey(startDate);
    const dayCount = Math.max(
      1,
      Math.round((today.getTime() - new Date(`${startKey}T00:00:00`).getTime()) / 86400000) + 1,
    );
    const bars = Array.from({ length: dayCount }, (_, index) => {
      const date = new Date(`${startKey}T00:00:00`);
      date.setDate(date.getDate() + index);
      const dateKey = toDateKey(date);
      return {
        dateKey,
        label:
          dateKey === todayKey
            ? 'Today'
            : date.toLocaleDateString(locale, { month: 'short', day: 'numeric' }),
        approved: 0,
        pending: 0,
      };
    });
    const barByDate = new Map(bars.map((bar) => [bar.dateKey, bar]));
    const projectRows = new Map<string, { approved: number; pending: number; hours: number }>();
    let pending = 0;
    let hours = 0;

    for (const entry of data.entries) {
      if (entry.approval_status !== 'approved' && entry.approval_status !== 'pending') continue;
      const rate = Number(entry.compensation_rate || 0);
      for (const [dateKey, workedHours] of getWorkedHoursByDay(entry)) {
        if (dateKey < startKey || dateKey > todayKey) continue;
        const amount = workedHours * rate;
        const bar = barByDate.get(dateKey);
        const projectRow = projectRows.get(entry.project_id) || {
          approved: 0,
          pending: 0,
          hours: 0,
        };
        projectRow.hours += workedHours;
        hours += workedHours;
        if (entry.approval_status === 'approved') {
          projectRow.approved += amount;
          if (bar) bar.approved += amount;
        } else {
          pending += amount;
          projectRow.pending += amount;
          if (bar) bar.pending += amount;
        }
        projectRows.set(entry.project_id, projectRow);
      }
    }

    for (const adjustment of data.adjustments) {
      if (
        adjustment.voided_at ||
        adjustment.effective_date < startKey ||
        adjustment.effective_date > todayKey
      )
        continue;
      const amount =
        Number(adjustment.amount) * (adjustment.adjustment_type === 'deduction' ? -1 : 1);
      const bar = barByDate.get(adjustment.effective_date);
      if (bar) bar.approved += amount;
      if (adjustment.project_id) {
        const row = projectRows.get(adjustment.project_id) || { approved: 0, pending: 0, hours: 0 };
        row.approved += amount;
        projectRows.set(adjustment.project_id, row);
      }
    }

    // Revenue-split earnings: settled money only, on the day the client paid.
    for (const earning of data.shareEarnings ?? []) {
      if (earning.voided_at || earning.earned_date < startKey || earning.earned_date > todayKey) continue;
      const amount = Number(earning.amount);
      const bar = barByDate.get(earning.earned_date);
      if (bar) bar.approved += amount;
      if (earning.project_id) {
        const row = projectRows.get(earning.project_id) || { approved: 0, pending: 0, hours: 0 };
        row.approved += amount;
        projectRows.set(earning.project_id, row);
      }
    }

    const paid = data.payouts
      .filter(
        (payout) =>
          !payout.voided_at && payout.payment_date >= startKey && payout.payment_date <= todayKey,
      )
      .reduce((sum, payout) => sum + Number(payout.amount), 0);
    // Headline approved-earned (in range) + all-time owed come from the shared finance
    // summary so they match the Dashboard's "Earned"/"Owed" cards exactly.
    const { earned: approved, owed } = computeMemberEarningsSummary(data, {
      startKey,
      endKey: todayKey,
    });

    const projectLookup = new Map(projects.map((project) => [project.id, project]));
    const byProject = Array.from(projectRows.entries())
      .map(([projectId, values]) => ({
        projectId,
        name: projectLookup.get(projectId)?.name || 'Unknown project',
        color: projectLookup.get(projectId)?.color || '#a1a1aa',
        ...values,
      }))
      .sort((a, b) => b.approved + b.pending - (a.approved + a.pending));

    return { startKey, todayKey, bars, approved, pending, paid, owed, hours, byProject };
  }, [data, preset, projects, locale]);

  type ProjectEarningsRow = (typeof dashboard.byProject)[number];
  const projectColumns: Column<ProjectEarningsRow>[] = [
    {
      key: 'project',
      header: 'Project',
      className: 'pl-5',
      render: (project) => <ProjectName name={project.name} color={project.color} />,
    },
    {
      key: 'approved',
      header: 'Approved',
      align: 'right',
      width: 'w-32',
      render: (project) => <span className="font-semibold tabular-nums text-zinc-200">{formatMoney(project.approved)}</span>,
    },
    {
      key: 'pending',
      header: 'Pending',
      align: 'right',
      width: 'w-32',
      render: (project) => <span className="font-semibold tabular-nums text-zinc-200">{formatMoney(project.pending)}</span>,
    },
    {
      key: 'hours',
      header: 'Hours',
      align: 'right',
      width: 'w-28',
      className: 'pr-5',
      render: (project) => <span className="font-medium tabular-nums text-zinc-200">{formatHours(project.hours)}</span>,
    },
  ];

  // Approved hours with no pay rate in force earn $0, so say why.
  const approvedWithoutRate = data.entries.some(
    (entry) =>
      entry.approval_status === 'approved' &&
      !data.rates.some(
        (rate) =>
          rate.member_id === entry.member_id &&
          new Date(rate.effective_at).getTime() <= new Date(entry.start_time).getTime(),
      ),
  );

  return (
    <div className="space-y-6">
      <Card
        title="Overview"
        icon={<CalendarRange />}
        action={(
          <div className="w-40">
            <Select
              size="sm"
              ariaLabel="Earnings date range"
              value={preset}
              onChange={(value) => setPreset(value as RangePreset)}
              options={RANGE_OPTIONS}
            />
          </div>
        )}
      >
        <StatStrip
          bare
          label="Earnings overview"
          stats={[
            { label: 'Earned', value: formatMoney(dashboard.approved) },
            { label: 'Pending', value: formatMoney(dashboard.pending) },
            { label: 'Paid', value: formatMoney(dashboard.paid) },
            { label: 'Owed', value: formatMoney(dashboard.owed), context: 'All time' },
            { label: 'Hours', value: formatHours(dashboard.hours) },
          ]}
        />
        {approvedWithoutRate && (
          <p className="border-t border-white/[0.06] mt-3 pt-3 text-xs text-amber-300">No pay rate set yet. Ask an Owner.</p>
        )}
      </Card>

      <Card title="Daily earnings" icon={<TrendingUp />} action={period}>
        <BarChart
          label="Daily earnings"
          icon={<TrendingUp />}
          empty={{ title: 'No earnings in this range', description: 'Submitted and approved time will appear here' }}
          noneSelected={{ title: 'No data series selected', description: 'Turn on Approved or Pending below' }}
          bars={dashboard.bars}
          barKey={(bar) => bar.dateKey}
          barLabel={(bar) => bar.label}
          barDescription={(bar) => bar.dateKey}
          formatValue={formatMoney}
          series={EARNINGS_SERIES}
          value={(bar, key) => (key === 'approved' ? bar.approved : bar.pending)}
          visible={{ approved: showApproved, pending: showPending }}
          onToggle={(key) => (key === 'approved' ? setShowApproved((v) => !v) : setShowPending((v) => !v))}
          formatTick={(tick) => money.compact(tick)}
          ticks={earningsTicks}
          renderTooltip={(bar, visible) => (
            <>
              <p className="mb-1 font-semibold text-zinc-200">{bar.label}</p>
              {Math.abs(visible.approved) > 0.005 && (
                <p>
                  Approved{' '}
                  <span className="ml-2 font-semibold">{formatMoney(visible.approved)}</span>
                </p>
              )}
              {visible.pending > 0.005 && (
                <p>
                  Pending{' '}
                  <span className="ml-2 font-semibold">{formatMoney(visible.pending)}</span>
                </p>
              )}
            </>
          )}
        />
        {(showApproved || showPending) && (
          <details className="mt-3 text-xs text-zinc-300" onToggle={(event) => setShowValues(event.currentTarget.open)}>
            <summary className="cursor-pointer py-2 font-medium">Daily values</summary>
            {showValues && (
              <DataTable
                bare
                key={preset}
                columns={[
                  { key: 'day', header: 'Day', render: (bar) => bar.dateKey },
                  ...(showApproved ? [{ key: 'approved', header: 'Approved', align: 'right' as const, render: (bar: typeof dashboard.bars[number]) => formatMoney(bar.approved) }] : []),
                  ...(showPending ? [{ key: 'pending', header: 'Pending', align: 'right' as const, render: (bar: typeof dashboard.bars[number]) => formatMoney(bar.pending) }] : []),
                ]}
                data={dashboard.bars}
                keyExtractor={(bar) => bar.dateKey}
                pageSize={30}
                noun="days"
                mobileCard={(bar) => (
                  <div className="flex flex-wrap justify-between gap-2 py-3 tabular-nums [overflow-wrap:anywhere]">
                    <time dateTime={bar.dateKey}>{bar.dateKey}</time>
                    <div className="text-right">
                      {showApproved && <p>Approved {formatMoney(bar.approved)}</p>}
                      {showPending && <p>Pending {formatMoney(bar.pending)}</p>}
                    </div>
                  </div>
                )}
              />
            )}
          </details>
        )}
      </Card>

      {dashboard.byProject.length > 0 && (
        <Card title="By project" icon={<FolderKanban />} action={period} bodyClassName="pb-1">
          <DataTable
            bare
            columns={projectColumns}
            data={dashboard.byProject}
            keyExtractor={(project) => project.projectId}
            mobileCard={(project) => (
              <div className="px-4 py-3.5">
                <ProjectName name={project.name} color={project.color} />
                <dl className="mt-2.5 flex flex-wrap gap-3 text-sm [overflow-wrap:anywhere] [&>div]:flex-auto">
                  <div>
                    <dt className="text-xs text-zinc-500">Approved</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-zinc-200">{formatMoney(project.approved)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Pending</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums text-zinc-200">{formatMoney(project.pending)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-zinc-500">Hours</dt>
                    <dd className="mt-0.5 font-medium tabular-nums text-zinc-200">{formatHours(project.hours)}</dd>
                  </div>
                </dl>
              </div>
            )}
          />
        </Card>
      )}
    </div>
  );
}

function ProjectName({ name, color }: { name: string; color: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span className="h-2.5 w-2.5 flex-shrink-0 rounded-full" style={{ backgroundColor: color }} />
      <span className="text-sm font-medium text-white [overflow-wrap:anywhere]">{name}</span>
    </div>
  );
}
