'use client';

import { Pill, sentenceCase, type PillTone } from '@/components/ui/Pill';
import { Suspense, useMemo, useState, useRef, useEffect } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useApp } from '@/lib/store';
import { Header } from '@/components/layout/Header';
import { getWorkedHoursByHour, isRunning } from '@/lib/time-entry-utils';
import { DateInput } from '@/components/ui/inputs/DateInput';
import { Tooltip } from '@/components/ui/Tooltip';
import { StatStrip } from '@/components/ui/StatStrip';
import { Bone, Skeleton, SkeletonRows } from '@/components/ui/Skeleton';
import { EmptyState } from '@/components/ui/EmptyState';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { BarChart, type BarSeries } from '@/components/ui/BarChart';
import { Popover } from '@/components/ui/Popover';
import { ensureLineItems, spreadLineItem } from '@/lib/invoice-utils';
import { billsHourly } from '@/lib/project-billing';
import {
  clientHourRate,
  computeFinanceData,
  computeFinanceAttribution,
  invoiceInCurrency,
  projectTimeEntryForBilling,
  serviceAccrualLines,
  type ProjectFinanceRow,
} from '@/lib/finance/summary';
import { useRetainerFinanceInputs } from '@/lib/finance/use-retainer-finance';
import { computeAgentAnalytics, trackedAgentUsageCostByMember } from '@/lib/agent-analytics';
import { toDateKey, localNextDayStartMs, hourVestingRatio } from '@/lib/finance/vesting';
import Link from 'next/link';
import {
  DollarSign,
  TrendingUp,
  Receipt,
  FolderKanban,
  CalendarRange,
  ChevronDown,
  Check,
  Users,
} from 'lucide-react';
import { Avatar } from '@/components/ui/Avatar';
import { InvoicesTab } from '@/components/finances/InvoicesTab';
import { invoiceTaxRate, invoiceTotal } from '@/lib/invoice-payments';
import { PayrollPanel } from '@/components/finances/PayrollPanel';
import { TimesheetView } from '@/components/time/TimesheetView';
import { ProjectTabs, projectPanelId, projectTabId } from '@/components/projects/ProjectTabs';
import { Button } from '@/components/ui/Button';
import { CardHeader } from '@/components/ui/Card';
import { CountBadge } from '@/components/ui/CountBadge';
import { useDemo } from '@/lib/demo-context';
import { earningsSource, memberEarnings, payrollRead } from '@/lib/finance/payroll-read';
import { useRead } from '@/lib/query-cache';
import { FINANCE_TAB_LABELS, companyReportIssue, financeViews, type FinanceTab } from '@/lib/finance/finance-views';
import { EmployeeEarningsDashboard } from '@/components/finances/EmployeeEarningsDashboard';
import { useAuth } from '@/lib/auth-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { toLocalDateKey } from '@/lib/date-utils';
import { excludedNote, formatHours } from '@/lib/format';
import { appLocale, startOfWeek, weekStartDay, type Region, type WeekStart } from '@/lib/region';
import { useMoney, useRegion } from '@/lib/region/context';
import { profileTimeZone } from '@/lib/time-zone';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** "Apr 7", "Apr 7, 2025", "Mon, Apr 7" in en-US; the workspace locale's own order elsewhere. */
function fmtDate(dateStr: string, withWeekday = false, locale = appLocale()): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return date.toLocaleDateString(locale, {
    ...(withWeekday ? { weekday: 'short' } : {}),
    month: 'short',
    day: 'numeric',
    ...(y !== new Date().getFullYear() ? { year: 'numeric' } : {}),
  });
}


/** "12 AM" / "9 AM" / "12 PM" / "11 PM" in en-US: an hour 0..23 on the workspace locale's clock. */
function fmtHourLabel(hour: number, locale = appLocale()): string {
  return new Date(2000, 0, 1, hour).toLocaleTimeString(locale, { hour: 'numeric' });
}

// ---------------------------------------------------------------------------
// Date range presets
// ---------------------------------------------------------------------------

type RangePreset = '7d' | '30d' | '90d' | 'mtd' | 'ytd' | 'all' | 'custom';

const PRESET_OPTIONS: { value: RangePreset; label: string }[] = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'mtd', label: 'Month to date' },
  { value: 'ytd', label: 'Year to date' },
  { value: 'all', label: 'All time' },
  { value: 'custom', label: 'Custom' },
];

/** Resolve a preset to a [start, end] ISO date key pair (local time). */
function resolveRange(
  preset: RangePreset,
  customStart: string,
  customEnd: string,
  earliestDateKey: string | null,
  todayKey: string,
): { startKey: string; endKey: string } {
  const [ty, tm, td] = todayKey.split('-').map(Number);
  const today = new Date(ty, tm - 1, td); // midnight local
  const endKey = todayKey;

  const makeStart = (daysBack: number): string => {
    const d = new Date(today);
    d.setDate(d.getDate() - daysBack);
    return toDateKey(d);
  };

  switch (preset) {
    case '7d': return { startKey: makeStart(6), endKey };
    case '30d': return { startKey: makeStart(29), endKey };
    case '90d': return { startKey: makeStart(89), endKey };
    case 'mtd': {
      const d = new Date(today.getFullYear(), today.getMonth(), 1);
      return { startKey: toDateKey(d), endKey };
    }
    case 'ytd': {
      const d = new Date(today.getFullYear(), 0, 1);
      return { startKey: toDateKey(d), endKey };
    }
    case 'all': {
      // Fall back to 90 days if no historical data
      const start = earliestDateKey ?? makeStart(89);
      return { startKey: start, endKey };
    }
    case 'custom': {
      if (customStart && customEnd) {
        // Ensure start <= end
        return customStart <= customEnd
          ? { startKey: customStart, endKey: customEnd }
          : { startKey: customEnd, endKey: customStart };
      }
      return { startKey: makeStart(29), endKey };
    }
  }
}

/** Number of days (inclusive) between two date keys. */
function daysBetween(startKey: string, endKey: string): number {
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const s = new Date(sy, sm - 1, sd);
  const e = new Date(ey, em - 1, ed);
  return Math.round((e.getTime() - s.getTime()) / 86400000) + 1;
}


/** Format a date range for display: "Apr 1 - Apr 13, 2026" */
function fmtRangeDisplay(startKey: string, endKey: string, locale = appLocale()): string {
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const start = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const now = new Date();
  const day = { month: 'short', day: 'numeric' } as const;
  const dayYear = { month: 'short', day: 'numeric', year: 'numeric' } as const;
  if (sy === ey) {
    return `${start.toLocaleDateString(locale, day)} - ${end.toLocaleDateString(locale, ey !== now.getFullYear() ? dayYear : day)}`;
  }
  return `${start.toLocaleDateString(locale, dayYear)} - ${end.toLocaleDateString(locale, dayYear)}`;
}

const STATUS_TONE: Record<string, PillTone> = {
  draft: 'neutral',
  sent: 'info',
  paid: 'good',
  overdue: 'problem',
  cancelled: 'neutral',
};

// ---------------------------------------------------------------------------
// Earnings-source filter (attribution)
// ---------------------------------------------------------------------------

type EarningsSource = 'company' | 'business' | 'owner' | 'human' | 'agent' | 'member';

const SOURCE_OPTIONS: { value: Exclude<EarningsSource, 'member'>; label: string; hint: string }[] = [
  { value: 'company', label: 'Company', hint: 'Every contributor plus business revenue' },
  { value: 'business', label: 'Business', hint: 'Fixed and recurring accrued revenue' },
  { value: 'owner', label: 'Owner', hint: 'Owner client time' },
  { value: 'human', label: 'Human team', hint: 'Approved client value minus compensation' },
  { value: 'agent', label: 'AI agents', hint: 'Client value minus tracked model cost' },
];

/** The one way a missing measurement renders. Never a fake zero. */
function NotTrackedValue({ reason, className = '' }: { reason: string; className?: string }) {
  return (
    <Tooltip content={<span className="block max-w-[260px] whitespace-normal">{reason}</span>}>
      <span className={`font-medium text-zinc-500 cursor-help ${className}`}>Not tracked</span>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Daily chart data type
// ---------------------------------------------------------------------------

interface DayProjectWork {
  projectId: string;
  projectName: string;
  color?: string;
  hours: number;
  value: number;   // hourly value (hours * rate)
  fixed: number;   // amortized fixed line-item revenue for this project on the day
  recurring: number; // amortized recurring line-item revenue for this project on the day
  teamContribution: number; // employee client revenue minus employee compensation
}

interface DayBar {
  dateKey: string;         // YYYY-MM-DD (bucket start for week/month)
  endKey: string;          // bucket end (same as dateKey for 'day')
  label: string;           // axis label ("Mon 7", "Apr 1", "Apr")
  tooltipDate: string;     // formatted range for tooltip header
  hourlyValue: number;     // hours worked * project hourly rate
  hoursWorked: number;     // raw hours for the tooltip
  fixedRevenue: number;    // amortized fixed line items spread across their service period
  recurringRevenue: number;// amortized recurring line items spread across their service period
  paymentReceived: number; // sum of invoices with paid_date in this bucket
  teamContribution: number; // signed employee margin or internal labor cost
  projectWork: DayProjectWork[]; // per-project breakdown for tooltip
}

type Granularity = 'day' | 'week' | 'month';

/** Pick a chart granularity that keeps bar counts manageable. */
function pickGranularity(rangeDays: number): Granularity {
  if (rangeDays <= 90) return 'day';
  if (rangeDays <= 365) return 'week';
  return 'month';
}

/** Bucket-start key for a date at a given granularity. Weeks start on the workspace's first day. */
function bucketStartKey(dateKey: string, gran: Granularity, firstDay: WeekStart = weekStartDay()): string {
  if (gran === 'day') return dateKey;
  const [y, m, d] = dateKey.split('-').map(Number);
  if (gran === 'month') return `${y}-${String(m).padStart(2, '0')}-01`;
  return toDateKey(startOfWeek(new Date(y, m - 1, d), firstDay));
}

/** Bucket-end key (last day in bucket). For 'week' = start + 6; for 'month' = last day of month. */
function bucketEndKey(startKey: string, gran: Granularity): string {
  if (gran === 'day') return startKey;
  const [y, m, d] = startKey.split('-').map(Number);
  if (gran === 'month') {
    const last = new Date(y, m, 0).getDate(); // day 0 of next month
    return `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
  }
  const end = new Date(y, m - 1, d);
  end.setDate(end.getDate() + 6);
  return toDateKey(end);
}

/** Short axis label for a bucket. */
function bucketAxisLabel(startKey: string, gran: Granularity, todayKey: string, locale = appLocale()): string {
  const [y, m, d] = startKey.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  if (gran === 'day') {
    if (startKey === todayKey) return 'Today';
    return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  }
  if (gran === 'month') {
    const now = new Date();
    return date.toLocaleDateString(locale, y === now.getFullYear() ? { month: 'short' } : { month: 'short', year: '2-digit' });
  }
  return date.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

/** Tooltip header: "Mon, Apr 7" for day, "Apr 1 - 7, 2026" for week, "April 2026" for month. */
function bucketTooltipLabel(startKey: string, endKey: string, gran: Granularity, locale = appLocale()): string {
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const [ey, em, ed] = endKey.split('-').map(Number);
  const start = new Date(sy, sm - 1, sd);
  const end = new Date(ey, em - 1, ed);
  const now = new Date();
  if (gran === 'day') return fmtDate(startKey, true, locale);
  if (gran === 'month') {
    return start.toLocaleDateString(locale, sy === now.getFullYear() ? { month: 'long' } : { month: 'long', year: 'numeric' });
  }
  const sameYear = sy === ey;
  const sameMonth = sameYear && sm === em;
  const startStr = sameYear
    ? start.toLocaleDateString(locale, { month: 'short', day: 'numeric' })
    : start.toLocaleDateString(locale, { month: 'short', day: 'numeric', year: 'numeric' });
  const endStr = sameMonth
    ? end.toLocaleDateString(locale, { day: 'numeric' })
    : end.toLocaleDateString(locale, { month: 'short', day: 'numeric' });
  const suffix = sameYear && ey !== now.getFullYear() ? `, ${ey}` : !sameYear ? `, ${ey}` : '';
  return `${startStr} - ${endStr}${suffix}`;
}

// ---------------------------------------------------------------------------
// Live tick indicator
// ---------------------------------------------------------------------------

/**
 * Small badge that signals the displayed numbers are ticking live.
 */
function LiveTickIndicator({
  timerCount,
  fixedIncomeLive,
  recurringIncomeLive,
}: {
  timerCount: number;
  fixedIncomeLive: boolean;
  recurringIncomeLive: boolean;
}) {
  if (timerCount <= 0 && !fixedIncomeLive && !recurringIncomeLive) return null;
  const liveSources = [
    ...(timerCount > 0 ? [`${timerCount} hourly ${timerCount === 1 ? 'timer' : 'timers'}`] : []),
    ...(fixedIncomeLive ? ['fixed invoices'] : []),
    ...(recurringIncomeLive ? ['recurring invoices'] : []),
  ];
  const tooltip = `Live from ${liveSources.join(', ')}`;

  return (
    <Tooltip content={tooltip} className="ml-1">
      <span
        role="status"
        aria-label={tooltip}
        className="inline-flex items-center gap-1.5 cursor-help"
      >
        <span className="relative inline-flex h-2 w-2" aria-hidden="true">
          <span className="absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75 motion-safe:animate-ping" />
          <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
        </span>
        <span className="text-xs font-semibold text-emerald-400">Live</span>
      </span>
    </Tooltip>
  );
}

// ---------------------------------------------------------------------------
// Earnings chart: series, values and tooltip for the shared BarChart
// ---------------------------------------------------------------------------

type EarningsSeriesKey = 'hourly' | 'recurring' | 'fixed' | 'team' | 'payments';

const EARNINGS_SERIES: (BarSeries & { key: EarningsSeriesKey })[] = [
  { key: 'hourly', label: 'Hourly', fill: 'bg-sky-400', hoverFill: 'group-hover:bg-sky-500', chip: 'bg-sky-500/15' },
  { key: 'recurring', label: 'Recurring', fill: 'bg-amber-400', hoverFill: 'group-hover:bg-amber-500', chip: 'bg-amber-500/15' },
  { key: 'fixed', label: 'Fixed', fill: 'bg-violet-500', hoverFill: 'group-hover:bg-violet-600', chip: 'bg-violet-500/15' },
  {
    key: 'team',
    label: 'Team contribution',
    fill: 'bg-teal-500',
    hoverFill: 'group-hover:bg-teal-600',
    negativeFill: 'bg-rose-400',
    negativeHoverFill: 'group-hover:bg-rose-500',
    chip: 'bg-teal-500/15',
    swatch: <span className="flex w-2.5 h-2.5 overflow-hidden rounded-sm"><span className="w-1/2 bg-teal-500" /><span className="w-1/2 bg-rose-400" /></span>,
  },
  { key: 'payments', label: 'Payments', fill: 'bg-emerald-500', hoverFill: 'group-hover:bg-emerald-600', chip: 'bg-emerald-500/15' },
];

/** Bottom to top: recurring, fixed, hourly, team, then payments on top. */
const EARNINGS_STACK: EarningsSeriesKey[] = ['recurring', 'fixed', 'hourly', 'team', 'payments'];

function earningsValue(day: DayBar, key: string): number {
  switch (key) {
    case 'hourly': return day.hourlyValue;
    case 'recurring': return day.recurringRevenue;
    case 'fixed': return day.fixedRevenue;
    case 'team': return day.teamContribution;
    case 'payments': return day.paymentReceived;
    default: return 0;
  }
}

/**
 * One bar's tooltip: the date, then each earning category's projects (with
 * hours for hourly work), a total when it sums more than one row, and the
 * payments received that day.
 */
function EarningsTooltip({ day, visible }: { day: DayBar; visible: Record<string, number> }) {
  const money = useMoney();
  const visHourlyVal = visible.hourly ?? 0;
  const visFixedVal = visible.fixed ?? 0;
  const visRecurringVal = visible.recurring ?? 0;
  const visPaymentVal = visible.payments ?? 0;
  const visTeamVal = visible.team ?? 0;
  const totalEarnedDay = visHourlyVal + visFixedVal + visRecurringVal + visTeamVal;

  // Grouped by earning category so each amount maps to exactly one category.
  // A one-category day skips the category headers.
  type CategorySection = {
    key: 'hourly' | 'fixed' | 'recurring' | 'team';
    label: string;
    totalAmount: number;
    rows: { projectId: string; projectName: string; color?: string; hours?: number; amount: number }[];
  };
  const sections: CategorySection[] = [];
  if (visHourlyVal > 0) {
    const rows = day.projectWork
      .filter(pw => pw.value > 0)
      .map(pw => ({ projectId: pw.projectId, projectName: pw.projectName, color: pw.color, hours: pw.hours, amount: pw.value }));
    if (rows.length > 0) sections.push({ key: 'hourly', label: 'Hourly', totalAmount: visHourlyVal, rows });
  }
  if (visFixedVal > 0) {
    const rows = day.projectWork
      .filter(pw => pw.fixed > 0)
      .map(pw => ({ projectId: pw.projectId, projectName: pw.projectName, color: pw.color, amount: pw.fixed }));
    if (rows.length > 0) sections.push({ key: 'fixed', label: 'Fixed', totalAmount: visFixedVal, rows });
  }
  if (visRecurringVal > 0) {
    const rows = day.projectWork
      .filter(pw => pw.recurring > 0)
      .map(pw => ({ projectId: pw.projectId, projectName: pw.projectName, color: pw.color, amount: pw.recurring }));
    if (rows.length > 0) sections.push({ key: 'recurring', label: 'Recurring', totalAmount: visRecurringVal, rows });
  }
  if (Math.abs(visTeamVal) > 0.005) {
    const rows = day.projectWork
      .filter(pw => Math.abs(pw.teamContribution) > 0.005)
      .map(pw => ({ projectId: pw.projectId, projectName: pw.projectName, color: pw.color, amount: pw.teamContribution }));
    if (rows.length > 0) sections.push({ key: 'team', label: 'Team contribution', totalAmount: visTeamVal, rows });
  }

  const isMultiCategory = sections.length > 1;
  // A total only when it sums more than one row.
  const showGrandTotal = sections.reduce((n, s) => n + s.rows.length, 0) > 1;

  return (
    <>
      <p className="font-semibold text-zinc-200 mb-1 flex-shrink-0 truncate">{day.tooltipDate}</p>
      {day.projectWork.length > 0 && (
        <div className="flex flex-col min-h-0 flex-1">
          {/* Only this middle part scrolls when the project list is long. */}
          <div className="overflow-y-auto flex-1 min-h-0">
            {sections.map((section, idx) => (
              <div key={section.key} className={idx > 0 ? 'mt-1.5' : ''}>
                {isMultiCategory && (
                  <div className="flex items-baseline gap-1">
                    <span className="text-[11px] text-zinc-500 font-semibold">{section.label}</span>
                    {section.rows.length > 1 && (
                      <span className="text-[11px] text-zinc-500">({money(section.totalAmount)})</span>
                    )}
                  </div>
                )}
                <div className={`space-y-0.5 ${isMultiCategory ? 'mt-0.5' : ''}`}>
                  {section.rows.map(row => (
                    <div key={`${section.key}-${row.projectId}`} className={`flex items-center gap-1.5 ${isMultiCategory ? 'pl-2' : ''}`}>
                      {row.color && (
                        <div className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ backgroundColor: row.color }} />
                      )}
                      <span className="text-zinc-500 flex-1 min-w-0 truncate" title={row.projectName}>{row.projectName}</span>
                      {row.hours !== undefined && row.hours > 0 && (
                        <span className="text-zinc-300 flex-shrink-0">{formatHours(row.hours)}</span>
                      )}
                      <span className={`font-semibold flex-shrink-0 ${row.amount < 0 ? 'text-rose-300' : ''}`}>{money(row.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {showGrandTotal && (
            <div className="mt-1.5 pt-1.5 border-t border-white/10 flex items-center justify-between gap-3 text-zinc-100 flex-shrink-0">
              <span className="text-[11px] text-zinc-500">Total earned</span>
              <span className="font-semibold">{money(totalEarnedDay)}</span>
            </div>
          )}
        </div>
      )}
      {visPaymentVal > 0 && (
        <p className="text-emerald-300 mt-0.5 flex-shrink-0">Payments: <span className="font-semibold">{money(visPaymentVal)}</span></p>
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Bar building
// ---------------------------------------------------------------------------

// Turns one finance-engine pass into the chart's bar array. Shared by the
// company-wide pass and the source-scoped pass so both build identical bars.
function buildRangeBars(
  engine: ReturnType<typeof computeFinanceData>,
  range: { startKey: string; endKey: string },
  todayKey: string,
  region: Region,
): { dailyBars: DayBar[]; maxBarTotal: number; granularity: Granularity } {
  const { workByDay, fixedByDayProject, recurringByDayProject, paymentsByDay, projectLookup } = engine;
  const { startKey, endKey } = range;

  // Build bar array across the range. Pick a granularity (day/week/month)
  // based on span so very wide ranges don't produce hundreds of hairline bars.
  const rangeDays = daysBetween(startKey, endKey);
  const granularity = pickGranularity(rangeDays);
  const [sy, sm, sd] = startKey.split('-').map(Number);
  const startDate = new Date(sy, sm - 1, sd);

  // Bucket accumulator keyed by bucket start date
  interface BucketAgg {
    startKey: string;
    endKey: string;
    hours: number;
    hourly: number;
    fixed: number;
    recurring: number;
    payments: number;
    teamContribution: number;
    projects: Map<string, { hours: number; value: number; fixed: number; recurring: number; teamContribution: number }>;
  }
  const buckets = new Map<string, BucketAgg>();
  const getBucket = (dk: string): BucketAgg => {
    const bStart = bucketStartKey(dk, granularity, region.weekStart);
    let b = buckets.get(bStart);
    if (!b) {
      // Clamp bucket end to range end so partial weeks/months don't overstate span
      const rawEnd = bucketEndKey(bStart, granularity);
      const clampedEnd = rawEnd > endKey ? endKey : rawEnd;
      // Also clamp start up to range start (for the first bucket when week/month
      // begins before the selected range).
      const clampedStart = bStart < startKey ? startKey : bStart;
      b = {
        startKey: clampedStart,
        endKey: clampedEnd,
        hours: 0, hourly: 0, fixed: 0, recurring: 0, payments: 0, teamContribution: 0,
        projects: new Map(),
      };
      buckets.set(bStart, b);
    }
    return b;
  };
  const mergeProject = (b: BucketAgg, pid: string, delta: { hours?: number; value?: number; fixed?: number; recurring?: number; teamContribution?: number }) => {
    const cur = b.projects.get(pid) ?? { hours: 0, value: 0, fixed: 0, recurring: 0, teamContribution: 0 };
    cur.hours += delta.hours ?? 0;
    cur.value += delta.value ?? 0;
    cur.fixed += delta.fixed ?? 0;
    cur.recurring += delta.recurring ?? 0;
    cur.teamContribution += delta.teamContribution ?? 0;
    b.projects.set(pid, cur);
  };

  // Walk every day in the range so empty buckets still get created (keeps
  // the x-axis continuous).
  for (let i = 0; i < rangeDays; i++) {
    const d = new Date(startDate);
    d.setDate(d.getDate() + i);
    const dk = toDateKey(d);
    const b = getBucket(dk);

    const dayProjects = workByDay.get(dk);
    if (dayProjects) {
      for (const [pid, w] of dayProjects) {
        b.hours += w.hours;
        b.hourly += w.value;
        b.teamContribution += w.teamContribution;
        mergeProject(b, pid, { hours: w.hours, value: w.value, teamContribution: w.teamContribution });
      }
    }
    const dayFixed = fixedByDayProject.get(dk);
    if (dayFixed) {
      for (const [pid, dollars] of dayFixed) {
        b.fixed += dollars;
        mergeProject(b, pid, { fixed: dollars });
      }
    }
    const dayRecurring = recurringByDayProject.get(dk);
    if (dayRecurring) {
      for (const [pid, dollars] of dayRecurring) {
        b.recurring += dollars;
        mergeProject(b, pid, { recurring: dollars });
      }
    }
    const dayPayment = paymentsByDay.get(dk);
    if (dayPayment) b.payments += dayPayment;
  }

  const dailyBars: DayBar[] = Array.from(buckets.values())
    .sort((a, b) => a.startKey.localeCompare(b.startKey))
    .map(b => {
      const projectWork: DayProjectWork[] = Array.from(b.projects.entries())
        .map(([pid, w]) => {
          const proj = projectLookup.get(pid);
          return {
            projectId: pid,
            projectName: proj?.name ?? 'Unknown',
            color: proj?.color,
            hours: w.hours,
            value: w.value,
            fixed: w.fixed,
            recurring: w.recurring,
            teamContribution: w.teamContribution,
          };
        })
        .sort((a, b) => (b.value + b.fixed + b.recurring) - (a.value + a.fixed + a.recurring));
      return {
        dateKey: b.startKey,
        endKey: b.endKey,
        label: bucketAxisLabel(b.startKey, granularity, todayKey, region.locale),
        tooltipDate: bucketTooltipLabel(b.startKey, b.endKey, granularity, region.locale),
        hourlyValue: b.hourly,
        hoursWorked: b.hours,
        fixedRevenue: b.fixed,
        recurringRevenue: b.recurring,
        paymentReceived: b.payments,
        teamContribution: b.teamContribution,
        projectWork,
      };
    });

  // Max bar height = max(hourly + fixed + recurring + payment) across the range
  const maxBarTotal = Math.max(
    ...dailyBars.map(d => d.hourlyValue + d.fixedRevenue + d.recurringRevenue + d.paymentReceived + Math.max(0, d.teamContribution)),
    1,
  );

  return { dailyBars, maxBarTotal, granularity };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

/**
 * The company view (Client invoicing): revenue, the earnings chart, invoices
 * and the per-project breakdown, for people who read company finance.
 */
function AllInvoicesLink() {
  const { access } = useAuth();
  if (!financeViews(access).invoices) return null;
  return <Button variant="secondary" size="sm" href="/finances?tab=invoices">All invoices</Button>;
}

function TotalsTitle() {
  return (
    <>
      <DollarSign size={16} aria-hidden="true" className="text-zinc-400" />
      <h2 className="text-sm font-semibold text-white">Totals</h2>
    </>
  );
}

/** One set of totals and what it covers: a period, or now. */
function TotalsGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="border-t border-white/[0.06] px-4 pb-4 pt-3 first-of-type:border-t-0 lg:px-5">
      <p className="mb-3 text-xs text-zinc-400">{title}</p>
      {children}
    </div>
  );
}

function CompanyOverview() {
  const { projects, projectInvoices, timeEntries, team, agentActivity } = useApp();
  const { access, teamMemberId } = useAuth();
  const region = useRegion();
  const money = useMoney();
  const canReadCompanyFinance = hasPermission(access, 'finance.company.read');
  // Agent cost and the AI agents lens belong to the agents module.
  const isAgentsEnabled = isModuleEnabled(access, 'agents');
  const currentMember = team.find(member => member.id === teamMemberId);
  const preferredTimezone = profileTimeZone(currentMember);

  // ── Live-tick clock for active timers ───────────────────────
  // Active timers and today's service revenue both depend on wall-clock time.
  // The 1Hz interval only mounts when something visible is changing.
  const [now, setNow] = useState(() => Date.now());
  const runningCount = useMemo(() => timeEntries.filter(isRunning).length, [timeEntries]);

  // Calendar day of `now`. Stable string so memos depending on it only rerun
  // when the day actually changes (not every second).
  const nowDayKey = toLocalDateKey(new Date(now).toISOString(), preferredTimezone);

  // Roll the range and "today" label over at the preferred-zone midnight even when no
  // timer is running. One-shot timeout that re-arms each day; without this,
  // a page left open across midnight would keep showing yesterday's range.
  useEffect(() => {
    const ms = localNextDayStartMs(nowDayKey, preferredTimezone) - Date.now() + 250;
    const id = window.setTimeout(() => setNow(Date.now()), ms);
    return () => clearTimeout(id);
  }, [nowDayKey, preferredTimezone]);

  // ── Date range state ────────────────────────────────────────
  const [preset, setPreset] = useState<RangePreset>('30d');
  const [customStart, setCustomStart] = useState('');
  const [customEnd, setCustomEnd] = useState('');
  const [rangeOpen, setRangeOpen] = useState(false);
  const rangeDropdownRef = useRef<HTMLDivElement>(null);

  // ── Project filter state ────────────────────────────────────
  // Empty set means "All projects" (no filter applied). Adding ids narrows
  // every metric on the page (chart, totals, project breakdown, invoice list)
  // to just those projects.
  const [selectedProjectIds, setSelectedProjectIds] = useState<Set<string>>(() => new Set());
  const [projectFilterOpen, setProjectFilterOpen] = useState(false);
  const projectFilterDropdownRef = useRef<HTMLDivElement>(null);

  // ── Earnings-source filter state ────────────────────────────
  // Re-scopes the chart and the Overview strip to one earnings source via a
  // second engine pass (see sourceData below). The Invoices card and By
  // Project stay company-wide: a payment belongs to a project, never to one
  // contributor.
  const [sourceFilter, setSourceFilter] = useState<EarningsSource>('company');
  const [sourceMemberId, setSourceMemberId] = useState<string | null>(null);
  const [sourceFilterOpen, setSourceFilterOpen] = useState(false);
  const sourceFilterDropdownRef = useRef<HTMLDivElement>(null);

  // Invoice line splits and not-yet-invoiced retainer months, so the counter
  // shows the company's real take and keeps ticking for arrears retainers.
  // A cached read the boot load primed, one per local day; live sync
  // refreshes it as invoices and retainers change.
  const { lineSharePercent, accruingRetainerLines } = useRetainerFinanceInputs(canReadCompanyFinance);

  const liveServiceRevenue = useMemo(() => {
    const sources = { fixed: false, recurring: false };
    const lines = serviceAccrualLines(
      projectInvoices,
      { accruingRetainerLines },
      (projectId) => selectedProjectIds.size === 0 || selectedProjectIds.has(projectId),
    );

    for (const line of lines) {
      if ((spreadLineItem(line.item, line.fallbackDate).get(nowDayKey) ?? 0) <= 0) continue;
      sources[line.item.item_type as 'fixed' | 'recurring'] = true;
      if (sources.fixed && sources.recurring) return sources;
    }

    return sources;
  }, [projectInvoices, selectedProjectIds, nowDayKey, accruingRetainerLines]);

  const hasLiveServiceRevenue = liveServiceRevenue.fixed || liveServiceRevenue.recurring;
  const shouldLiveTick = runningCount > 0 || hasLiveServiceRevenue;
  useEffect(() => {
    if (!shouldLiveTick) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [shouldLiveTick]);

  // Outside-click + Escape for the range/project dropdowns is handled by the
  // portaled Popover component that renders each menu (see below).

  // Build a lookup: project_id -> hourly_rate (0 when its hours are not billed)
  const rateByProject = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of projects) {
      map.set(p.id, billsHourly(p) ? p.hourly_rate ?? 0 : 0);
    }
    return map;
  }, [projects]);

  // Find earliest data point across invoices and time entries for "All time".
  // Respects the project filter so "All time" with a project selected starts
  // from that project's first data point rather than the workspace-wide one.
  const earliestDateKey = useMemo(() => {
    const includes = (id: string) => selectedProjectIds.size === 0 || selectedProjectIds.has(id);
    let earliest: string | null = null;
    for (const inv of projectInvoices) {
      if (!includes(inv.project_id)) continue;
      if (inv.date && (!earliest || inv.date < earliest)) earliest = inv.date;
    }
    for (const te of timeEntries) {
      if (!te.end_time) continue;
      if (!includes(te.project_id)) continue;
      const k = toLocalDateKey(te.end_time, preferredTimezone);
      if (!earliest || k < earliest) earliest = k;
    }
    return earliest;
  }, [projectInvoices, timeEntries, selectedProjectIds, preferredTimezone]);

  const range = useMemo(
    // Passing nowDayKey makes the range re-resolve at local midnight, sliding
    // "Last 7 days" / "Last 30 days" / etc. forward without needing a refresh.
    () => resolveRange(preset, customStart, customEnd, earliestDateKey, nowDayKey),
    [preset, customStart, customEnd, earliestDateKey, nowDayKey],
  );

  const data = useMemo(() => {
    // All money rules come from the shared finance engine (single source of truth,
    // shared with the Dashboard). Bar building lives in buildRangeBars, shared
    // with the source-scoped pass below - no money logic lives here anymore.
    const engine = computeFinanceData({
      projects, invoices: projectInvoices, timeEntries, team, rateByProject,
      now, timezone: preferredTimezone, range, selectedProjectIds,
      lineSharePercent, accruingRetainerLines,
    });

    // ── Invoices in range (sorted newest first) ─────────────
    const allInvoices = [...engine.invoicesInRange]
      .sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

    return {
      totalInvoiced: engine.invoiced,
      totalEarned: engine.earned,
      totalPaymentsReceived: engine.received,
      unpaid: engine.unpaid,
      overdue: engine.overdue,
      notInvoiced: engine.notInvoiced,
      totalHours: engine.hours,
      totalPendingEarned: engine.pendingEarned,
      activeInvoicesCount: engine.activeInvoicesCount,
      excludedInvoices: engine.excludedInvoices,
      // "Today" axis labels roll over at local midnight (nowDayKey is timezone-aware).
      ...buildRangeBars(engine, range, nowDayKey, region),
      projectBreakdown: engine.projectBreakdown, allInvoices,
      // Exposed for bucket drilldown (week/month → days). Each map is keyed by
      // YYYY-MM-DD and contains the per-day data already used to build
      // dailyBars; the drilldown just re-aggregates those days at day
      // granularity without redoing the time-entry / invoice scans.
      workByDay: engine.workByDay,
      fixedByDayProject: engine.fixedByDayProject,
      recurringByDayProject: engine.recurringByDayProject,
      paymentsByDay: engine.paymentsByDay,
      projectLookup: engine.projectLookup,
    };
  }, [projects, projectInvoices, timeEntries, team, rateByProject, range, now, nowDayKey, preferredTimezone, selectedProjectIds, lineSharePercent, accruingRetainerLines, region]);

  // ── Earnings-source scoping ─────────────────────────────────
  // The source filter re-scopes the chart and the Overview strip through a
  // second engine pass over filtered inputs. People-sources get no invoices
  // at all: fixed/recurring accrual and payments belong to projects, never to
  // one contributor, so those series simply have no data (and the legend
  // hides them) instead of being force-toggled off. The raw `data` pass stays
  // company-wide for the Invoices card and By Project.
  const sourceMemberIds = useMemo<Set<string> | null>(() => {
    switch (sourceFilter) {
      case 'company': return null;
      case 'business': return new Set<string>();
      case 'owner': return new Set(team.filter(m => m.role === 'owner').map(m => m.id));
      // The human bucket must match computeFinanceAttribution's (any
      // non-owner, non-agent member, guests included) or the strip's cost and
      // contribution would disagree with the chart.
      case 'human': return new Set(team.filter(m => m.role !== 'owner' && m.role !== 'agent').map(m => m.id));
      case 'agent': return new Set(team.filter(m => m.role === 'agent').map(m => m.id));
      case 'member': return sourceMemberId ? new Set([sourceMemberId]) : null;
    }
  }, [team, sourceFilter, sourceMemberId]);

  const isPeopleSource = sourceFilter !== 'company' && sourceFilter !== 'business';
  const effectiveTimeEntries = useMemo(
    () => (sourceMemberIds === null ? timeEntries : timeEntries.filter(te => sourceMemberIds.has(te.member_id))),
    [timeEntries, sourceMemberIds],
  );
  const effectiveInvoices = useMemo(
    () => (isPeopleSource ? [] : projectInvoices),
    [isPeopleSource, projectInvoices],
  );
  const effectiveAccruingLines = useMemo(
    () => (isPeopleSource ? [] : accruingRetainerLines),
    [isPeopleSource, accruingRetainerLines],
  );

  const sourceData = useMemo(() => {
    if (sourceFilter === 'company') return null;
    const engine = computeFinanceData({
      projects, invoices: effectiveInvoices, timeEntries: effectiveTimeEntries, team, rateByProject,
      now, timezone: preferredTimezone, range, selectedProjectIds,
      lineSharePercent, accruingRetainerLines: effectiveAccruingLines,
    });
    return {
      totalEarned: engine.earned,
      totalHours: engine.hours,
      ...buildRangeBars(engine, range, nowDayKey, region),
      workByDay: engine.workByDay,
      fixedByDayProject: engine.fixedByDayProject,
      recurringByDayProject: engine.recurringByDayProject,
      paymentsByDay: engine.paymentsByDay,
      projectLookup: engine.projectLookup,
    };
  }, [sourceFilter, projects, effectiveInvoices, effectiveTimeEntries, team, rateByProject, now, nowDayKey, preferredTimezone, range, selectedProjectIds, lineSharePercent, effectiveAccruingLines, region]);

  // What the chart and drilldowns read from: the source-scoped pass when a
  // source is active, the company-wide pass otherwise.
  const chartData = sourceData ?? data;

  // ── Attribution (who produced the value) ────────────────────
  // Agent usage cost is agent-level, not project-attributed. With a project
  // filter active, the global cost map is withheld so a whole-fleet cost is
  // never assigned to one project; agent rows then report cost as not
  // tracked instead of a misleading number.
  const agentUsageCostByMember = useMemo(() => {
    if (!isAgentsEnabled || sourceFilter === 'company' || selectedProjectIds.size > 0) return undefined;
    return trackedAgentUsageCostByMember(computeAgentAnalytics({
      activities: agentActivity, timeEntries, team, projects, range, now,
      timezone: preferredTimezone,
    }));
  }, [isAgentsEnabled, agentActivity, timeEntries, team, projects, range, now, preferredTimezone, selectedProjectIds, sourceFilter]);

  // Cost and contribution for the active source's Overview strip. Earned and
  // hours come from the sourceData engine pass so strip and chart agree.
  const attribution = useMemo(() => {
    if (sourceFilter === 'company') return null;
    return computeFinanceAttribution({
      projects, invoices: projectInvoices, timeEntries, team, rateByProject,
      now, timezone: preferredTimezone, range, selectedProjectIds,
      lineSharePercent, accruingRetainerLines,
      agentUsageCostByMember,
      selectedMemberIds: sourceFilter === 'member' && sourceMemberId ? new Set([sourceMemberId]) : undefined,
      selectedSources: sourceFilter !== 'member' ? new Set([sourceFilter]) : undefined,
    });
  }, [projects, projectInvoices, timeEntries, team, rateByProject, now, preferredTimezone, range, selectedProjectIds, lineSharePercent, accruingRetainerLines, agentUsageCostByMember, sourceFilter, sourceMemberId]);

  // Label for the active source, shown as a pill in the Overview header and
  // as a suffix on the chart heading.
  const sourceLabel = sourceFilter === 'company'
    ? null
    : sourceFilter === 'member'
      ? (team.find(m => m.id === sourceMemberId)?.name ?? 'Contributor')
      : SOURCE_OPTIONS.find(o => o.value === sourceFilter)?.label ?? null;

  const costNotTrackedReason = selectedProjectIds.size > 0
    ? 'Agent usage cost is tracked per agent, not per project, so it cannot be assigned to a project-scoped view. Clear the project filter to see agent cost and contribution.'
    : 'No usage data yet for one or more agents in this selection.';

  // ── Chart state & constants ────────────────────────────────
  const [showHourly, setShowHourly] = useState(true);
  const [showRecurring, setShowRecurring] = useState(true);
  const [showFixed, setShowFixed] = useState(true);
  const [showTeam, setShowTeam] = useState(true);
  const [showPayments, setShowPayments] = useState(true);
  // Drilldown is a two-level stack on top of the main range view:
  //   - drilldownBucket: a [startKey, endKey] window (set when the user clicks
  //     a week/month bar). The chart then shows day-granularity bars inside it.
  //   - drilldownDay: a single YYYY-MM-DD (set when the user clicks a day bar,
  //     either from the main range at day-granularity or from a bucket view).
  //     The chart then shows 24 hour-granularity bars for that day.
  // Both null = main range view. Only `drilldownDay` set = drilled straight
  // from a day-granularity main view. Both set = drilled bucket → day → hour.
  const [drilldownBucket, setDrilldownBucket] = useState<{ startKey: string; endKey: string } | null>(null);
  const [drilldownDay, setDrilldownDay] = useState<string | null>(null);
  const [togglesLoaded, setTogglesLoaded] = useState(false);

  // Exit drilldown when the user changes the range, the project filter, or
  // the earnings source - the drilled level might no longer be relevant under
  // the new scope. Derived-from-props pattern: compare against the last
  // filter snapshot and reset during render rather than in an effect (effect
  // form triggers React's set-state-in-effect lint).
  const filterKey = `${range.startKey}_${range.endKey}_${[...selectedProjectIds].sort().join(',')}_${sourceFilter}_${sourceMemberId ?? ''}`;
  const [prevFilterKey, setPrevFilterKey] = useState(filterKey);
  if (filterKey !== prevFilterKey) {
    setPrevFilterKey(filterKey);
    setDrilldownDay(null);
    setDrilldownBucket(null);
  }

  // Restore toggle state from localStorage on mount
  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      try {
        const raw = localStorage.getItem('finances:chartToggles');
        if (raw) {
          const saved = JSON.parse(raw);
          if (typeof saved.hourly === 'boolean') setShowHourly(saved.hourly);
          if (typeof saved.recurring === 'boolean') setShowRecurring(saved.recurring);
          if (typeof saved.fixed === 'boolean') setShowFixed(saved.fixed);
          if (typeof saved.team === 'boolean') setShowTeam(saved.team);
          if (typeof saved.payments === 'boolean') setShowPayments(saved.payments);
        }
      } catch {
        // ignore malformed storage
      }
      setTogglesLoaded(true);
    }, 0);
    return () => window.clearTimeout(timeoutId);
  }, []);

  // Persist toggle state whenever it changes (after initial load)
  useEffect(() => {
    if (!togglesLoaded) return;
    try {
      localStorage.setItem(
        'finances:chartToggles',
        JSON.stringify({
          hourly: showHourly,
          recurring: showRecurring,
          fixed: showFixed,
          team: showTeam,
          payments: showPayments,
        }),
      );
    } catch {
      // ignore quota / privacy-mode errors
    }
  }, [togglesLoaded, showHourly, showRecurring, showFixed, showTeam, showPayments]);
  // Chart height is flex-driven (min 160px), bars use percentage heights

  // ── Bucket drilldown bars (week/month → days) ──────────────
  // When the user clicks a week or month bar, we surface the days inside that
  // bucket as day-granularity bars. Reuses the per-day maps already built by
  // the `data` useMemo so we don't re-scan time entries or invoices - just
  // pluck out the days in the bucket window and shape them into DayBar[].
  const bucketDayBars = useMemo<DayBar[] | null>(() => {
    if (!drilldownBucket) return null;
    const { startKey, endKey } = drilldownBucket;
    const todayKey = nowDayKey;
    const numDays = daysBetween(startKey, endKey);
    const [sy, sm, sd] = startKey.split('-').map(Number);
    const startDate = new Date(sy, sm - 1, sd);

    const bars: DayBar[] = [];
    for (let i = 0; i < numDays; i++) {
      const d = new Date(startDate);
      d.setDate(d.getDate() + i);
      const dk = toDateKey(d);

      const projectMap = new Map<string, { hours: number; value: number; fixed: number; recurring: number; teamContribution: number }>();
      const bumpProject = (pid: string, delta: { hours?: number; value?: number; fixed?: number; recurring?: number; teamContribution?: number }) => {
        const cur = projectMap.get(pid) ?? { hours: 0, value: 0, fixed: 0, recurring: 0, teamContribution: 0 };
        cur.hours += delta.hours ?? 0;
        cur.value += delta.value ?? 0;
        cur.fixed += delta.fixed ?? 0;
        cur.recurring += delta.recurring ?? 0;
        cur.teamContribution += delta.teamContribution ?? 0;
        projectMap.set(pid, cur);
      };

      let hours = 0, hourly = 0, fixed = 0, recurring = 0, teamContribution = 0;
      const dayWork = chartData.workByDay.get(dk);
      if (dayWork) {
        for (const [pid, w] of dayWork) {
          hours += w.hours;
          hourly += w.value;
          teamContribution += w.teamContribution;
          bumpProject(pid, { hours: w.hours, value: w.value, teamContribution: w.teamContribution });
        }
      }
      const dayFixed = chartData.fixedByDayProject.get(dk);
      if (dayFixed) {
        for (const [pid, dollars] of dayFixed) {
          fixed += dollars;
          bumpProject(pid, { fixed: dollars });
        }
      }
      const dayRecurring = chartData.recurringByDayProject.get(dk);
      if (dayRecurring) {
        for (const [pid, dollars] of dayRecurring) {
          recurring += dollars;
          bumpProject(pid, { recurring: dollars });
        }
      }
      const payments = chartData.paymentsByDay.get(dk) ?? 0;

      const projectWork: DayProjectWork[] = Array.from(projectMap.entries())
        .map(([pid, w]) => {
          const proj = chartData.projectLookup.get(pid);
          return {
            projectId: pid,
            projectName: proj?.name ?? 'Unknown',
            color: proj?.color,
            hours: w.hours,
            value: w.value,
            fixed: w.fixed,
            recurring: w.recurring,
            teamContribution: w.teamContribution,
          };
        })
        .sort((a, b) => (b.value + b.fixed + b.recurring) - (a.value + a.fixed + a.recurring));

      bars.push({
        dateKey: dk,
        endKey: dk,
        label: bucketAxisLabel(dk, 'day', todayKey, region.locale),
        tooltipDate: bucketTooltipLabel(dk, dk, 'day', region.locale),
        hourlyValue: hourly,
        hoursWorked: hours,
        fixedRevenue: fixed,
        recurringRevenue: recurring,
        paymentReceived: payments,
        teamContribution,
        projectWork,
      });
    }
    return bars;
  }, [drilldownBucket, chartData, nowDayKey, region.locale]);

  // ── Hourly drilldown bars ──────────────────────────────────
  // When the user clicks a daily candle we surface a 24-bar view of that day,
  // one bar per local hour. Time worked splits at hour boundaries (a session
  // 9:45–10:15 contributes 15m to hour 9 and 15m to hour 10). Fixed and
  // recurring revenue have no inherent time-of-day, so the day's amortized
  // total for each is spread evenly across the 24 hours. Payments received on
  // the day get the same even spread.
  const hourlyBars = useMemo<DayBar[] | null>(() => {
    if (!drilldownDay) return null;

    interface HourBucket {
      hours: number;
      hourly: number;
      fixed: number;
      recurring: number;
      payments: number;
      teamContribution: number;
      projects: Map<string, { hours: number; value: number; fixed: number; recurring: number; teamContribution: number }>;
    }
    const buckets: HourBucket[] = Array.from({ length: 24 }, () => ({
      hours: 0, hourly: 0, fixed: 0, recurring: 0, payments: 0, teamContribution: 0, projects: new Map(),
    }));

    const bumpProject = (b: HourBucket, pid: string, delta: { hours?: number; value?: number; fixed?: number; recurring?: number; teamContribution?: number }) => {
      const cur = b.projects.get(pid) ?? { hours: 0, value: 0, fixed: 0, recurring: 0, teamContribution: 0 };
      cur.hours += delta.hours ?? 0;
      cur.value += delta.value ?? 0;
      cur.fixed += delta.fixed ?? 0;
      cur.recurring += delta.recurring ?? 0;
      cur.teamContribution += delta.teamContribution ?? 0;
      b.projects.set(pid, cur);
    };

    // Hourly work, split per local hour-of-day. Scans the effective arrays so
    // the drilldown matches the parent chart under both the project filter
    // and the earnings-source filter.
    const includeProject = (id: string) =>
      selectedProjectIds.size === 0 || selectedProjectIds.has(id);
    const payableMemberIds = new Set(
      team.filter(member => member.role !== 'owner' && member.role !== 'agent').map(member => member.id),
    );
    const ownerMemberIds = new Set(team.filter(member => member.role === 'owner').map(member => member.id));
    const projectById = new Map(projects.map(project => [project.id, project]));
    for (const te of effectiveTimeEntries) {
      if (!includeProject(te.project_id)) continue;
      const rate = clientHourRate(te, projectById.get(te.project_id), rateByProject);
      const counts = ownerMemberIds.has(te.member_id) || te.approval_status === 'approved';
      const perHour = getWorkedHoursByHour(projectTimeEntryForBilling(te, now), drilldownDay, now);
      for (let h = 0; h < 24; h++) {
        const hours = perHour[h];
        if (hours <= 0) continue;
        const billableValue = te.work_type === 'internal' ? 0 : hours * rate;
        const isEmployee = payableMemberIds.has(te.member_id);
        // The engine's rule: only the owner's time counts before it is approved.
        const value = isEmployee || !counts ? 0 : billableValue;
        const teamContribution = isEmployee && te.approval_status === 'approved'
          ? billableValue - (hours * Number(te.compensation_rate || 0))
          : 0;
        buckets[h].hours += hours;
        buckets[h].hourly += value;
        buckets[h].teamContribution += teamContribution;
        bumpProject(buckets[h], te.project_id, { hours, value, teamContribution });
      }
    }

    // Fixed and recurring line items vest across the service day. Past hours
    // count fully, the current hour counts partially, and future hours are zero.
    // Same lines and the same company-share rule as the engine, so the day
    // view adds up to the bar it was opened from.
    for (const line of serviceAccrualLines(
      effectiveInvoices,
      { lineSharePercent, accruingRetainerLines: effectiveAccruingLines },
      includeProject,
    )) {
      const dollarsThatDay =
        (spreadLineItem(line.item, line.fallbackDate).get(drilldownDay) ?? 0) * (1 - line.shareRatio);
      // A discount line is negative and comes off the same buckets.
      if (dollarsThatDay === 0) continue;
      const perHourDollars = dollarsThatDay / 24;
      const isRecurring = line.item.item_type === 'recurring';
      for (let h = 0; h < 24; h++) {
        const vestedDollars = perHourDollars * hourVestingRatio(drilldownDay, h, now, preferredTimezone);
        if (vestedDollars === 0) continue;
        if (isRecurring) buckets[h].recurring += vestedDollars;
        else buckets[h].fixed += vestedDollars;
        bumpProject(buckets[h], line.projectId, isRecurring ? { recurring: vestedDollars } : { fixed: vestedDollars });
      }
    }

    // Payments received on this calendar day, spread evenly across the 24
    // hours. paid_date carries no time-of-day so per-hour attribution is a
    // visual convenience, not a claim about when the money arrived.
    let paymentsToday = 0;
    const inCurrency = invoiceInCurrency(region.currency);
    for (const inv of effectiveInvoices) {
      if (!includeProject(inv.project_id) || !inCurrency(inv)) continue;
      if (inv.status === 'paid' && inv.paid_date === drilldownDay) paymentsToday += inv.amount;
    }
    if (paymentsToday > 0) {
      const perHourPayment = paymentsToday / 24;
      for (let h = 0; h < 24; h++) buckets[h].payments = perHourPayment;
    }

    const projectLookup = new Map(projects.map(p => [p.id, p]));
    return buckets.map((b, h) => {
      const projectWork: DayProjectWork[] = Array.from(b.projects.entries())
        .map(([pid, w]) => {
          const proj = projectLookup.get(pid);
          return {
            projectId: pid,
            projectName: proj?.name ?? 'Unknown',
            color: proj?.color,
            hours: w.hours,
            value: w.value,
            fixed: w.fixed,
            recurring: w.recurring,
            teamContribution: w.teamContribution,
          };
        })
        .sort((a, b) => (b.value + b.fixed + b.recurring) - (a.value + a.fixed + a.recurring));
      // dateKey must stay unique per bar (used as React key); embed the hour.
      const key = `${drilldownDay}T${String(h).padStart(2, '0')}`;
      return {
        dateKey: key,
        endKey: key,
        label: fmtHourLabel(h, region.locale),
        tooltipDate: `${fmtHourLabel(h, region.locale)} – ${fmtHourLabel((h + 1) % 24, region.locale)}`,
        hourlyValue: b.hourly,
        hoursWorked: b.hours,
        fixedRevenue: b.fixed,
        recurringRevenue: b.recurring,
        paymentReceived: b.payments,
        teamContribution: b.teamContribution,
        projectWork,
      };
    });
  }, [drilldownDay, effectiveTimeEntries, team, rateByProject, effectiveInvoices, projects, now, preferredTimezone, selectedProjectIds, lineSharePercent, effectiveAccruingLines, region]);

  // What the chart actually renders, in priority order:
  //   hour drilldown → bucket drilldown → main range.
  const chartBars = hourlyBars ?? bucketDayBars ?? chartData.dailyBars;
  const isHourView = hourlyBars !== null;
  const isBucketView = !isHourView && bucketDayBars !== null;
  const isDrilledDown = isHourView || isBucketView;

  const hasAnyChartData = useMemo(
    () => chartBars.some(d => d.hourlyValue > 0 || d.fixedRevenue > 0 || d.recurringRevenue > 0 || d.paymentReceived > 0 || Math.abs(d.teamContribution) > 0.005),
    [chartBars],
  );
  const rangeLabel = preset === 'custom' ? 'Custom range' : PRESET_OPTIONS.find(o => o.value === preset)?.label ?? '';
  const chartIsEmpty = !hasAnyChartData || (!showHourly && !showRecurring && !showFixed && !showTeam && !showPayments);

  // Track which categories have data so legend only shows relevant items
  const categoryHasData = useMemo(() => ({
    hourly: chartBars.some(d => d.hourlyValue > 0),
    recurring: chartBars.some(d => d.recurringRevenue > 0),
    fixed: chartBars.some(d => d.fixedRevenue > 0),
    payments: chartBars.some(d => d.paymentReceived > 0),
    team: chartBars.some(d => Math.abs(d.teamContribution) > 0.005),
  }), [chartBars]);

  return (
    <div className="space-y-4 lg:space-y-6">
        {/* ── Overview + Date Filter ──────────────────────── */}
        <div className="glass-card rounded-xl">
          <div className="px-4 py-3.5 lg:px-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-white/[0.06]">
            <div className="flex items-center gap-2">
              <TotalsTitle />
              {sourceLabel && (
                <Pill tone="info">
                  {sourceLabel}
                </Pill>
              )}
              <LiveTickIndicator
                timerCount={runningCount}
                fixedIncomeLive={liveServiceRevenue.fixed}
                recurringIncomeLive={liveServiceRevenue.recurring}
              />
            </div>

            {/* Three dropdowns no longer fit one mobile row; the source
                filter wraps to its own full-width line below sm. */}
            <div className="card-toolbar grid min-w-0 grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap sm:justify-end">
            <span className="hidden sm:inline text-xs text-zinc-500 font-medium">
              {fmtRangeDisplay(range.startKey, range.endKey)}
            </span>

            {/* Compact date range dropdown */}
            <div ref={rangeDropdownRef} className="relative col-span-2 sm:flex-none">
              <button
                type="button"
                onClick={() => setRangeOpen(o => !o)}
                aria-expanded={rangeOpen}
                aria-haspopup="menu"
                className="liquid-glass flex w-full items-center justify-center gap-1.5 px-2.5 transition-colors sm:w-auto"
              >
                <CalendarRange size={13} className="text-zinc-400 flex-shrink-0" />
                <span className="text-xs font-medium text-zinc-300 whitespace-nowrap">
                  {PRESET_OPTIONS.find(o => o.value === preset)?.label ?? 'Custom'}
                </span>
                <ChevronDown size={13} className={`text-zinc-500 transition-transform duration-150 ${rangeOpen ? 'rotate-180' : ''}`} />
              </button>

              <Popover
                anchorRef={rangeDropdownRef}
                open={rangeOpen}
                onClose={() => setRangeOpen(false)}
                align="end"
                ignoreOutsideSelector='[role="dialog"][aria-label="Date picker"]'
                className="bg-surface-raised border border-white/[0.08] rounded-lg shadow-lg overflow-hidden"
              >
                  <div className="p-1">
                    {PRESET_OPTIONS.map((opt) => {
                      const active = preset === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          onClick={() => {
                            setPreset(opt.value);
                            if (opt.value !== 'custom') setRangeOpen(false);
                          }}
                          className={`w-full text-left text-sm px-2.5 py-1.5 rounded-md transition-colors ${
                            active
                              ? 'bg-brand-500/15 text-brand-300 font-medium'
                              : 'text-zinc-300 hover:bg-white/[0.03]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>

                  {preset === 'custom' && (() => {
                    const todayKeyStr = toDateKey(new Date());
                    const startMin = earliestDateKey ?? undefined;
                    const startMax = customEnd && customEnd < todayKeyStr ? customEnd : todayKeyStr;
                    const endMin = customStart || earliestDateKey || undefined;
                    const endMax = todayKeyStr;
                    return (
                      <div className="border-t border-white/[0.06] bg-white/[0.03] p-3 space-y-2">
                        <DateInput
                          label="Start date"
                          value={customStart}
                          onChange={setCustomStart}
                          minDate={startMin}
                          maxDate={startMax}
                          clearable
                        />
                        <DateInput
                          label="End date"
                          value={customEnd}
                          onChange={setCustomEnd}
                          minDate={endMin}
                          maxDate={endMax}
                          clearable
                        />
                      </div>
                    );
                  })()}
              </Popover>
            </div>

            {/* Project filter dropdown - same compact pattern as the date
                range dropdown. Empty selection = all projects (no filter). */}
            {(() => {
              // Show every non-archived project, sorted alphabetically for
              // predictable scanning. Archived projects can still match the
              // ids in the selection (if archived after selection) but aren't
              // listed here.
              const filterableProjects = projects
                .filter(p => p.status !== 'archived')
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name));
              const selectedCount = selectedProjectIds.size;
              const allSelectedOrNone = selectedCount === 0;
              const buttonLabel = allSelectedOrNone
                ? 'All projects'
                : selectedCount === 1
                  ? (projects.find(p => selectedProjectIds.has(p.id))?.name ?? '1 project')
                  : `${selectedCount} projects`;

              return (
                <div ref={projectFilterDropdownRef} className="relative min-w-0 sm:flex-none">
                  <button
                    type="button"
                    onClick={() => setProjectFilterOpen(o => !o)}
                    aria-expanded={projectFilterOpen}
                    aria-haspopup="menu"
                    className="liquid-glass flex w-full items-center justify-center gap-1.5 px-2.5 transition-colors sm:w-auto"
                  >
                    <FolderKanban size={13} className="text-zinc-400 flex-shrink-0" />
                    <span className="text-xs font-medium text-zinc-300 truncate max-w-[140px]">{buttonLabel}</span>
                    <ChevronDown size={13} className={`text-zinc-500 transition-transform duration-150 ${projectFilterOpen ? 'rotate-180' : ''}`} />
                  </button>

                  <Popover
                    anchorRef={projectFilterDropdownRef}
                    open={projectFilterOpen}
                    onClose={() => setProjectFilterOpen(false)}
                    align="end"
                    className="bg-surface-raised border border-white/[0.08] rounded-lg shadow-lg overflow-hidden"
                  >
                      <div className="px-2.5 py-2 border-b border-white/[0.06] flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-zinc-400">
                          Projects
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedProjectIds(new Set())}
                          disabled={allSelectedOrNone}
                          className="text-[11px] font-medium text-zinc-400 hover:text-brand-300 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                        >
                          Clear
                        </button>
                      </div>
                      <div className="max-h-[320px] overflow-y-auto py-1">
                        {filterableProjects.length === 0 ? (
                          <p className="px-2.5 py-2 text-xs text-zinc-500">No active projects</p>
                        ) : (
                          filterableProjects.map((p) => {
                            const checked = selectedProjectIds.has(p.id);
                            return (
                              <button
                                key={p.id}
                                type="button"
                                role="menuitemcheckbox"
                                aria-checked={checked}
                                onClick={() => {
                                  setSelectedProjectIds(prev => {
                                    const next = new Set(prev);
                                    if (next.has(p.id)) next.delete(p.id);
                                    else next.add(p.id);
                                    return next;
                                  });
                                }}
                                className="w-full text-left text-sm px-2.5 py-1.5 hover:bg-white/[0.03] transition-colors flex items-center gap-2"
                              >
                                <span
                                  className={`flex items-center justify-center w-4 h-4 rounded border transition-colors flex-shrink-0 ${
                                    checked
                                      ? 'bg-brand-600 border-brand-600 text-white'
                                      : 'border-white/[0.12] bg-surface-raised'
                                  }`}
                                >
                                  {checked && <Check size={11} strokeWidth={3} />}
                                </span>
                                {p.color && (
                                  <span
                                    className="w-2 h-2 rounded-full flex-shrink-0"
                                    style={{ backgroundColor: p.color }}
                                  />
                                )}
                                <span className="text-zinc-300 truncate flex-1 min-w-0">{p.name}</span>
                              </button>
                            );
                          })
                        )}
                      </div>
                  </Popover>
                </div>
              );
            })()}

            {/* Earnings-source filter - re-scopes the chart and the Overview
                strip. Same compact pattern as the date and project dropdowns. */}
            {(() => {
              const members = team
                .filter(m => m.role !== 'guest' && m.status !== 'suspended' && (isAgentsEnabled || m.role !== 'agent'))
                .slice()
                .sort((a, b) => a.name.localeCompare(b.name));
              const sourceOptions = isAgentsEnabled ? SOURCE_OPTIONS : SOURCE_OPTIONS.filter(o => o.value !== 'agent');
              const buttonLabel = sourceFilter === 'member'
                ? (team.find(m => m.id === sourceMemberId)?.name ?? 'Contributor')
                : (SOURCE_OPTIONS.find(o => o.value === sourceFilter)?.label ?? 'Company');
              return (
                <div ref={sourceFilterDropdownRef} className="relative min-w-0 sm:flex-none">
                  <button
                    type="button"
                    onClick={() => setSourceFilterOpen(o => !o)}
                    aria-expanded={sourceFilterOpen}
                    aria-haspopup="menu"
                    className="liquid-glass flex w-full items-center justify-center gap-1.5 px-2.5 transition-colors sm:w-auto"
                  >
                    <Users size={13} className="text-zinc-400 flex-shrink-0" aria-hidden="true" />
                    <span className="text-xs font-medium text-zinc-300 truncate max-w-[140px]">{buttonLabel}</span>
                    <ChevronDown size={13} className={`text-zinc-500 transition-transform duration-150 ${sourceFilterOpen ? 'rotate-180' : ''}`} aria-hidden="true" />
                  </button>

                  <Popover
                    anchorRef={sourceFilterDropdownRef}
                    open={sourceFilterOpen}
                    onClose={() => setSourceFilterOpen(false)}
                    align="end"
                    className="bg-surface-raised border border-white/[0.08] rounded-lg shadow-lg overflow-hidden"
                  >
                    <div className="px-2.5 py-2 border-b border-white/[0.06]">
                      <span className="text-[11px] font-semibold text-zinc-400">Earnings source</span>
                    </div>
                    <div className="p-1">
                      {sourceOptions.map(opt => {
                        const active = sourceFilter === opt.value;
                        return (
                          <button
                            key={opt.value}
                            type="button"
                            role="menuitemradio"
                            aria-checked={active}
                            onClick={() => {
                              setSourceFilter(opt.value);
                              setSourceMemberId(null);
                              setSourceFilterOpen(false);
                            }}
                            className={`w-full text-left px-2.5 py-1.5 rounded-md transition-colors ${
                              active ? 'bg-brand-500/15' : 'hover:bg-white/[0.03]'
                            }`}
                          >
                            <span className={`block text-sm ${active ? 'text-brand-300 font-medium' : 'text-zinc-300'}`}>{opt.label}</span>
                            <span className="block text-[11px] text-zinc-500">{opt.hint}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="border-t border-white/[0.06]">
                      <p className="px-2.5 pt-2 pb-1 text-[11px] font-semibold text-zinc-400">Individual contributor</p>
                      <div className="max-h-[240px] overflow-y-auto pb-1 px-1">
                        {members.map(m => {
                          const active = sourceFilter === 'member' && sourceMemberId === m.id;
                          return (
                            <button
                              key={m.id}
                              type="button"
                              role="menuitemradio"
                              aria-checked={active}
                              onClick={() => {
                                setSourceFilter('member');
                                setSourceMemberId(m.id);
                                setSourceFilterOpen(false);
                              }}
                              className={`w-full text-left text-sm px-1.5 py-1.5 rounded-md transition-colors flex items-center gap-2 ${
                                active ? 'bg-brand-500/15 text-brand-300 font-medium' : 'text-zinc-300 hover:bg-white/[0.03]'
                              }`}
                            >
                              <Avatar name={m.name} src={m.avatar || undefined} size="xs" />
                              <span className="truncate flex-1 min-w-0">{m.name}</span>
                              {m.role === 'agent' && (
                                <Pill tone="info">AI</Pill>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </Popover>
                </div>
              );
            })()}
            </div>
          </div>

          {sourceData && attribution ? (
            /* Source view: the contributor lens. Invoice metrics are
               company money, so they only render in the company view. */
            <StatStrip
              bare
              className="px-4 py-4 lg:px-5"
              label="Contributor totals"
              stats={[
                { label: 'Earned', value: money(sourceData.totalEarned) },
                {
                  label: 'Recorded cost',
                  value: attribution.recordedCost !== null ? money(attribution.recordedCost) : null,
                  empty: <NotTrackedValue reason={costNotTrackedReason} />,
                                  },
                {
                  label: 'Contribution',
                  value: attribution.contribution !== null ? money(attribution.contribution) : null,
                  empty: <NotTrackedValue reason={costNotTrackedReason} />,
                                  },
                { label: 'Hours', value: formatHours(sourceData.totalHours) },
              ]}
            />
          ) : (
            <>
            {/* Balances do not follow the period, so they sit apart from it. */}
            <TotalsGroup title="As of now">
              <StatStrip
                bare
                label="Balances as of now"
                stats={[
                  {
                    label: 'Invoiced, unpaid',
                    value: money(data.unpaid),
                    context: data.overdue > 0 ? <span className="text-red-300">Overdue {money(data.overdue)}</span> : undefined,
                  },
                  { label: 'Not invoiced yet', value: money(data.notInvoiced), context: 'Drafts, approved hours and fixed prices' },
                ]}
              />
            </TotalsGroup>
            <TotalsGroup title={rangeLabel}>
            <StatStrip
              bare
              label={`Totals, ${rangeLabel}`}
              stats={[
                { label: 'Earned', value: money(data.totalEarned) },
                // Worked but unapproved value. Shown rather than folded into
                // Earned so reviewing a session can only ever move this number
                // into Earned, never make Earned fall.
                data.totalPendingEarned > 0.005 && {
                  id: 'pending',
                  label: (
                    <Tooltip content="Worked time awaiting your approval. It becomes Earned once approved.">
                      <span className="cursor-help">Pending</span>
                    </Tooltip>
                  ),
                  value: money(data.totalPendingEarned),
                  context: 'Awaiting approval',
                },
                { label: 'Invoiced', value: money(data.totalInvoiced) },
                { label: 'Received', value: money(data.totalPaymentsReceived) },
                { label: 'Total hours', value: formatHours(data.totalHours) },
                // Every currency counts here; the money totals add the workspace
                // currency only, so this is where the strip says what they leave out.
                { label: 'Invoices', value: data.activeInvoicesCount, context: excludedNote(data.excludedInvoices, 'invoice', true) || undefined },
              ]}
            />
            </TotalsGroup>
            </>
          )}
        </div>

        {/* ── Main Grid ───────────────────────────────────── */}
        <div className="card-row lg:grid-cols-3">

          {/* ── Daily earnings chart (2/3) ──────────────────── */}
          {/* An empty chart stays short on phones instead of a tall blank card. */}
          <div className={`lg:col-span-2 glass-card rounded-xl overflow-hidden flex flex-col ${chartIsEmpty ? 'min-h-[200px] lg:min-h-[300px]' : 'min-h-[500px]'}`}>
            <CardHeader toolbar className="shrink-0 border-b border-white/[0.06]"
              title={isHourView
                ? `Hourly earnings · ${fmtDate(drilldownDay!, true)}`
                : isBucketView
                  ? `Daily earnings · ${fmtRangeDisplay(drilldownBucket!.startKey, drilldownBucket!.endKey)}`
                  : `${chartData.granularity === 'month' ? 'Monthly' : chartData.granularity === 'week' ? 'Weekly' : 'Daily'} earnings${sourceLabel ? ` · ${sourceLabel}` : ''}`}
              icon={<TrendingUp />}
              afterTitle={<LiveTickIndicator timerCount={runningCount} fixedIncomeLive={liveServiceRevenue.fixed} recurringIncomeLive={liveServiceRevenue.recurring} />}
              action={isDrilledDown ? (
                <>
                  <span className="hidden text-xs text-zinc-400 sm:inline">{isHourView ? 'Select an hour to pin it' : 'Select a day to view hours'}</span>
                  <Button variant="secondary" size="sm" aria-label="Back one level" icon={<ChevronDown size={14} className="rotate-90" />}
                    onClick={() => {
                      if (isHourView) setDrilldownDay(null);
                      else setDrilldownBucket(null);
                    }}>Back</Button>
                </>
              ) : (
                <span className="hidden text-xs text-zinc-400 sm:inline">{rangeLabel}</span>
              )}
            />

            <div className="px-5 pt-5 pb-4 flex-1 flex flex-col">
              <BarChart
                key={filterKey}
                className="flex-1"
                plotClassName="flex-1 min-h-[160px]"
                sheen
                label="Earnings over time"
                formatValue={value => money.exact(value)}
                barDescription={day => day.tooltipDate}
                drillLevel={isHourView ? 2 : isBucketView ? 1 : 0}
                drillLabel={isBucketView || chartData.granularity === 'day' ? 'View hours' : 'View days'}
                icon={<TrendingUp />}
                empty={{ title: 'No earnings in this range', description: 'Try a different date range or log some client time.' }}
                noneSelected={{ title: 'No data series selected', description: 'Toggle a legend below to view earnings data.' }}
                bars={chartBars}
                barKey={(day) => day.dateKey}
                barLabel={(day) => day.label}
                series={EARNINGS_SERIES.filter((s) => categoryHasData[s.key])}
                stackOrder={EARNINGS_STACK}
                value={earningsValue}
                visible={{ hourly: showHourly, recurring: showRecurring, fixed: showFixed, team: showTeam, payments: showPayments }}
                onToggle={(key) => {
                  if (key === 'hourly') setShowHourly((v) => !v);
                  else if (key === 'recurring') setShowRecurring((v) => !v);
                  else if (key === 'fixed') setShowFixed((v) => !v);
                  else if (key === 'team') setShowTeam((v) => !v);
                  else if (key === 'payments') setShowPayments((v) => !v);
                }}
                formatTick={(tick) => money.compact(tick)}
                labelEvery={isHourView ? 6 : undefined}
                // Drilldown ladder: week/month bar to its days, day bar to its
                // 24 hours; an hour bar only pins its tooltip.
                canDrill={() => (!isDrilledDown && chartData.granularity !== 'day') || (!isHourView && (isBucketView || chartData.granularity === 'day'))}
                onDrill={(day) => {
                  if (!isDrilledDown && chartData.granularity !== 'day') setDrilldownBucket({ startKey: day.dateKey, endKey: day.endKey });
                  else setDrilldownDay(day.dateKey);
                }}
                renderTooltip={(day, visible) => <EarningsTooltip day={day} visible={visible} />}
              />
            </div>
          </div>

          {/* ── Invoices (1/3) ──────────────────────── */}
          <div className="glass-card card-fill rounded-xl overflow-hidden">
            <CardHeader title="Invoices" icon={<Receipt />} toolbar
              className="shrink-0 border-b border-white/[0.06]"
              afterTitle={<CountBadge tone="neutral" showZero count={data.allInvoices.length} label={`${data.allInvoices.length} invoices in this period`} />}
              action={<AllInvoicesLink />}
            />

            {data.allInvoices.length > 0 ? (
              <div className="card-scroll divide-y divide-white/[0.06]">
                {data.allInvoices.map((inv) => {
                  const project = projects.find(p => p.id === inv.project_id);
                  const items = ensureLineItems(inv);
                  const isMulti = items.length > 1;
                  const singleItemType = items[0]?.item_type;
                  return (
                    <Link
                      key={inv.id}
                      href={`/projects/${inv.project_id}`}
                      className="flex items-center gap-3 px-4 py-3 hover:bg-white/[0.03] transition-colors"
                    >
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium text-white">{inv.invoice_number}</span>
                          <Pill tone={STATUS_TONE[inv.status] ?? 'neutral'} dot>{sentenceCase(inv.status)}</Pill>
                          <Pill>{isMulti ? `${items.length} items` : sentenceCase(singleItemType ?? inv.invoice_type)}</Pill>
                        </div>
                        <p className="text-xs text-zinc-400 mt-0.5 truncate">{project?.name || 'Unknown project'}</p>
                      </div>
                      <div className="text-right flex-shrink-0">
                        <p className="text-sm font-semibold text-white">{money.exact(invoiceTotal(inv, invoiceTaxRate(inv, project?.tax_rate)), inv.currency)}</p>
                        <p className="text-[11px] text-zinc-500">{fmtDate(inv.date)}</p>
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <EmptyState compact icon={<Receipt />} title="No invoices in this range" description="Try a different date range or create an invoice." className="flex-1" />
            )}
          </div>
        </div>

        {/* ── Project Breakdown ────────────────────────────── */}
        <div className="glass-card rounded-xl overflow-hidden flex flex-col min-h-[260px]">
            <div className="px-4 py-3.5 lg:px-5 flex items-center justify-between gap-3 border-b border-white/[0.06] flex-shrink-0">
              <div className="flex shrink-0 items-center gap-2">
                <FolderKanban size={16} aria-hidden="true" className="text-zinc-400" />
                <h2 className="text-sm font-semibold text-white">By project</h2>
                <LiveTickIndicator
                  timerCount={runningCount}
                  fixedIncomeLive={liveServiceRevenue.fixed}
                  recurringIncomeLive={liveServiceRevenue.recurring}
                />
              </div>
              <span className="text-right text-xs text-zinc-500">{rangeLabel}, balances as of now</span>
            </div>

            {data.projectBreakdown.length > 0 ? (
              <ProjectBreakdownTable
                rows={data.projectBreakdown}
                totals={{
                  earned: data.totalEarned,
                  received: data.totalPaymentsReceived,
                  invoiced: data.totalInvoiced,
                  unpaid: data.unpaid,
                  overdue: data.overdue,
                  notInvoiced: data.notInvoiced,
                  hours: data.totalHours,
                }}
              />
            ) : (
              <EmptyState compact icon={<FolderKanban />} title="No project activity in this range" description="Projects with invoices, logged hours or money still to invoice will appear here." className="flex-1" />
            )}
          </div>
    </div>
  );
}

/** A balance cell: a dash when there is nothing. */
function Balance({ value }: { value: number }) {
  const money = useMoney();
  return <span className={`tabular-nums ${value !== 0 ? 'font-medium' : 'text-zinc-600'}`}>{value !== 0 ? money(value) : '-'}</span>;
}

/** What is invoiced and unpaid, with its overdue part under it. */
function Unpaid({ row }: { row: Pick<ProjectFinanceRow, 'unpaid' | 'overdue'> }) {
  const money = useMoney();
  return (
    <>
      <Balance value={row.unpaid} />
      {row.overdue > 0 && <span className="block text-[11px] font-normal text-red-300">Overdue {money(row.overdue)}</span>}
    </>
  );
}

/**
 * By project: earned, received, invoiced and hours in the range, and what is
 * unpaid and not invoiced as of now, with their totals pinned below. The shared DataTable, inside the
 * card above it; a card per project on phones. A row opens its project.
 */
function ProjectBreakdownTable({ rows, totals }: {
  rows: ProjectFinanceRow[];
  totals: Pick<ProjectFinanceRow, 'earned' | 'received' | 'invoiced' | 'unpaid' | 'overdue' | 'notInvoiced' | 'hours'>;
}) {
  const money = useMoney();
  const router = useRouter();
  const columns: Column<ProjectFinanceRow>[] = [
    {
      key: 'project',
      header: 'Project',
      className: 'lg:pl-5',
      render: (p) => {
        const receivedPct = p.earned > 0 ? (p.received / p.earned) * 100 : 0;
        return (
          <div className="flex items-center gap-2.5 min-w-0">
            {p.color && (
              <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: p.color }} />
            )}
            <div className="min-w-0">
              <Link
                href={`/projects/${p.id}`}
                onClick={(e) => e.stopPropagation()}
                className="text-sm font-medium text-white truncate block rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {p.name}
              </Link>
              <div className="flex items-center gap-2 mt-0.5">
                <div className="w-16 h-1 bg-white/[0.06] rounded-full overflow-hidden">
                  <div className="h-full rounded-full bg-emerald-400" style={{ width: `${Math.min(receivedPct, 100)}%` }} />
                </div>
                {p.isHourly && p.hourlyRate && (
                  <span className="text-[11px] text-zinc-500">{money(p.hourlyRate)}/hr</span>
                )}
              </div>
            </div>
          </div>
        );
      },
      footer: <span className="text-zinc-300">Total</span>,
    },
    {
      key: 'earned',
      header: 'Earned',
      align: 'right',
      width: 'w-32',
      render: (p) => <span className="font-semibold text-white tabular-nums">{money(p.earned)}</span>,
      footer: <span className="tabular-nums">{money(totals.earned)}</span>,
    },
    {
      key: 'received',
      header: 'Received',
      align: 'right',
      width: 'w-32',
      render: (p) => <span className="font-medium tabular-nums">{money(p.received)}</span>,
      footer: <span className="tabular-nums">{money(totals.received)}</span>,
    },
    {
      key: 'invoiced',
      header: 'Invoiced',
      align: 'right',
      width: 'w-32',
      render: (p) => <span className="font-medium tabular-nums">{money(p.invoiced)}</span>,
      footer: <span className="tabular-nums">{money(totals.invoiced)}</span>,
    },
    {
      key: 'unpaid',
      header: 'Invoiced, unpaid',
      align: 'right',
      width: 'w-36',
      render: (p) => <Unpaid row={p} />,
      footer: <Unpaid row={totals} />,
    },
    {
      key: 'notInvoiced',
      header: 'Not invoiced yet',
      align: 'right',
      width: 'w-36',
      render: (p) => <Balance value={p.notInvoiced} />,
      footer: <Balance value={totals.notInvoiced} />,
    },
    {
      key: 'hours',
      header: 'Hours',
      align: 'right',
      width: 'w-28',
      className: 'lg:pr-5',
      render: (p) => (
        <span className={`tabular-nums ${p.hours > 0 ? 'font-medium' : 'text-zinc-600'}`}>
          {p.hours > 0 ? formatHours(p.hours) : '-'}
        </span>
      ),
      footer: <span className="tabular-nums">{formatHours(totals.hours)}</span>,
    },
  ];

  return (
    <DataTable
      bare
      columns={columns}
      data={rows}
      keyExtractor={(p) => p.id}
      onRowClick={(p) => router.push(`/projects/${p.id}`)}
      mobileCard={(p) => (
        <div className="p-4 hover:bg-white/[0.03] transition-colors">
          <div className="flex items-center gap-2 mb-2">
            {p.color && <div className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: p.color }} />}
            <Link
              href={`/projects/${p.id}`}
              onClick={(e) => e.stopPropagation()}
              className="text-sm font-medium text-white truncate rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
            >
              {p.name}
            </Link>
          </div>
          <StatStrip
            bare
            label={`${p.name} totals`}
            stats={[
              { label: 'Earned', value: money(p.earned) },
              { label: 'Received', value: money(p.received) },
              {
                label: 'Invoiced, unpaid', value: p.unpaid > 0 ? money(p.unpaid) : null, empty: '-',
                context: p.overdue > 0 ? <span className="text-red-300">Overdue {money(p.overdue)}</span> : undefined,
              },
              { label: 'Not invoiced yet', value: p.notInvoiced !== 0 ? money(p.notInvoiced) : null, empty: '-' },
              { label: 'Hours', value: p.hours > 0 ? formatHours(p.hours) : null, empty: '-' },
            ]}
          />
        </div>
      )}
    />
  );
}

// ---------------------------------------------------------------------------
// The page: one header, the tabs this person may see
// ---------------------------------------------------------------------------

/**
 * Finances, for whoever has a money view: the company Overview (Client
 * invoicing), Time (the shared timesheet), Team pay (for whoever runs pay) or My earnings (Team pay, for everyone else who is paid). The
 * name and the tabs come from `financeViews`, which the sidebar reads too,
 * so the two always agree. Someone with no money view has the timesheet
 * alone, at /time, and is sent there.
 */
export default function FinancesPage() {
  // useSearchParams (the open tab) needs a Suspense boundary on a static page.
  return (
    <Suspense fallback={null}>
      <FinancesTabs />
    </Suspense>
  );
}

function OverviewLoading() {
  return (
    <Skeleton label="Loading company totals" className="space-y-4 lg:space-y-6">
      <div className="glass-card rounded-xl">
        <div className="flex flex-col gap-3 border-b border-white/[0.06] px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between lg:px-5">
          <div className="flex items-center gap-2"><TotalsTitle /></div>
          <div className="card-toolbar grid min-w-0 grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap sm:justify-end">
            <Bone className="hidden h-4 w-28 sm:block" />
            <Bone className="col-span-2 h-9 rounded-lg sm:w-36" />
            <Bone className="h-9 rounded-lg sm:w-32" />
            <Bone className="h-9 rounded-lg sm:w-28" />
          </div>
        </div>
        <TotalsGroup title="As of now">
          <StatStrip bare loading label="Balances as of now"
            stats={['Invoiced, unpaid', 'Not invoiced yet'].map(label => ({ label, value: null }))} />
        </TotalsGroup>
        <TotalsGroup title="Last 30 days">
          <StatStrip bare loading label="Totals"
            stats={['Earned', 'Invoiced', 'Received', 'Total hours', 'Invoices'].map(label => ({ label, value: null }))} />
        </TotalsGroup>
      </div>
      <div className="card-row lg:grid-cols-3">
        <div className="glass-card flex min-h-[500px] flex-col overflow-hidden rounded-xl lg:col-span-2">
          <CardHeader toolbar title="Daily earnings" icon={<TrendingUp />}
            className="shrink-0 border-b border-white/[0.06]" action={<Bone className="hidden h-4 w-24 sm:block" />} />
          <div className="flex flex-1 flex-col gap-4 p-4 lg:p-5">
            <div className="flex flex-1 flex-col justify-between" aria-hidden="true">
              {[0, 1, 2, 3, 4].map(i => (
                <div key={i} className="flex items-center gap-3">
                  <Bone className="h-3 w-8" />
                  <Bone className="h-px flex-1" />
                </div>
              ))}
            </div>
            <Bone className="ml-11 h-4" />
            <Bone className="h-7 w-48" />
          </div>
        </div>
        <div className="glass-card card-fill overflow-hidden rounded-xl">
          <CardHeader toolbar title="Invoices" icon={<Receipt />}
            className="shrink-0 border-b border-white/[0.06]" action={<AllInvoicesLink />} />
          <SkeletonRows rows={4} action label="Loading invoices" />
        </div>
      </div>
    </Skeleton>
  );
}

function FinancesTabs() {
  const { team, projects, invoicesLoading, loadErrors, retryFailedLoads } = useApp();
  const { access } = useAuth();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const views = financeViews(access);
  const issue = companyReportIssue(access, loadErrors);
  const goesToTime = views.entry?.href === '/time';

  useEffect(() => {
    if (goesToTime) router.replace('/time');
  }, [goesToTime, router]);

  if (!views.entry || goesToTime) return null;

  const requested = searchParams.get('tab') as FinanceTab | null;
  const active: FinanceTab | null = requested && views.tabs.includes(requested) ? requested : views.tabs[0] ?? null;
  // The open tab is the URL's ?tab=, so it can be linked to and survives a
  // reload; the default tab keeps the bare URL.
  const setActive = (tab: FinanceTab) => {
    const next = new URLSearchParams(searchParams.toString());
    if (tab === views.tabs[0]) next.delete('tab');
    else next.set('tab', tab);
    const query = next.toString();
    window.history.pushState(null, '', query ? `${pathname}?${query}` : pathname);
  };

  const canReadAllTime = hasPermission(access, 'time.read_all');
  const subtitles: Record<FinanceTab, string> = {
    overview: views.invoices ? 'Compare revenue and invoices across your projects.' : 'Compare project revenue over the period you choose.',
    invoices: 'Send invoices, record payments and see what clients owe.',
    time: canReadAllTime ? 'Review the hours you and your team log each week.' : 'Review the hours you log each week by project.',
    payroll: 'Review pay rates, approved hours and team payouts.',
    earnings: 'Check your approved hours, pay rates and payouts.',
  };
  const hasPayableTeam = team.some(member => member.role !== 'owner' && member.role !== 'agent');

  return (
    <div className="animate-fadeIn min-h-screen">
      <Header
        title={views.entry.label}
        subtitle={active ? subtitles[active] : undefined}
        subtitleOptions={views.tabs.map(tab => subtitles[tab])}
      />

      <div className="p-4 lg:p-6 space-y-6">
        {views.tabs.length > 1 && active && (
          <ProjectTabs
            label={views.entry.label}
            tabs={views.tabs.map(tab => ({ key: tab, label: FINANCE_TAB_LABELS[tab] }))}
            active={active}
            onChange={setActive}
          />
        )}

        {active && (
          <div
            id={projectPanelId(active)}
            role={views.tabs.length > 1 ? 'tabpanel' : undefined}
            aria-labelledby={views.tabs.length > 1 ? projectTabId(active) : undefined}
          >
            {active === 'overview' && (!issue ? (
              invoicesLoading ? <OverviewLoading /> : <CompanyOverview />
            ) : issue === 'failed' ? (
              <EmptyState framed variant="error" title="Could not load company totals"
                description="Try again to see the latest revenue and balances." onRetry={() => void retryFailedLoads()} />
            ) : (
              <FinanceEmpty
                title="Company totals unavailable"
                body={`Ask an owner for access to ${issue === 'time' ? 'team hours' : issue} to see the full report.`}
                action={<AllInvoicesLink />}
              />
            ))}
            {active === 'invoices' && <InvoicesTab />}
            {active === 'time' && <TimesheetView />}
            {active === 'payroll' && (hasPayableTeam
              ? <PayrollPanel team={team} projects={projects} />
              : (
                <FinanceEmpty
                  title="No one to pay yet"
                  body="Owners are not paid through Team pay. Invite a teammate, then set their pay rate here."
                  action={<Button href="/team" variant="secondary" size="sm">Open Team</Button>}
                />
              ))}
            {active === 'earnings' && <MyEarnings />}
          </div>
        )}
      </div>
    </div>
  );
}

function MyEarnings() {
  const { projects, employeeEarnings, earningsUpdating, loadErrors, retryFailedLoads } = useApp();
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const onDemand = !isDemoMode && !!teamMemberId && teamMemberId === access?.member_id && earningsSource(access) === 'tab';
  const payroll = useRead(onDemand ? payrollRead : null);
  const personal = useMemo(() => payroll.data && teamMemberId
    ? memberEarnings(payroll.data, teamMemberId) : null, [payroll.data, teamMemberId]);
  const data = onDemand ? personal : employeeEarnings;
  const failed = onDemand ? payroll.failed || payroll.refreshFailed : loadErrors.includes('employeeEarnings');
  return (
    <>
      {!failed && data && (payroll.revalidating || earningsUpdating) && (
        <p role="status" className="mb-3 text-xs text-zinc-300">
          <Pill tone="waiting" dot>Updating</Pill> Showing your previous earnings.
        </p>
      )}
      <EmployeeEarningsDashboard
        projects={projects}
        data={failed ? null : data}
        fallback={failed ? (
          <EmptyState variant="error" framed title="Could not load your earnings" description="Try again to check your latest hours and pay."
            onRetry={onDemand ? payroll.reload : () => void retryFailedLoads()} />
        ) : (
          <SkeletonRows rows={4} leading="icon" label="Loading your earnings" className="glass-card rounded-xl" />
        )}
      />
    </>
  );
}

function FinanceEmpty({ title, body, action }: { title: string; body: string; action?: React.ReactNode }) {
  return (
    <div className="glass-card rounded-xl px-6 py-12 text-center">
      <p className="text-sm font-medium text-zinc-200">{title}</p>
      <p className="mx-auto mt-1 max-w-sm text-xs text-zinc-400">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
