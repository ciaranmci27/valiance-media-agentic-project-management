'use client';

import type { ReactNode } from 'react';
import { ChartNoAxesCombined } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Select } from '@/components/ui/Select';
import { Tooltip } from '@/components/ui/Tooltip';
import { TimeSeriesChart, type TimePoint } from '@/components/ui/TimeSeriesChart';
import { formatMoney, formatMoneyCompact, formatMoneyExact, formatNumber } from '@/lib/format';
import type { MetricFormat, MetricKey, PeriodChange } from '@/lib/agent-analytics-model';
import { fmtCount, fmtDuration } from './shared';

export function formatMetric(value: number, format: MetricFormat): string {
  switch (format) {
    case 'currency': return formatMoney(value);
    case 'duration': return fmtDuration(value);
    case 'tokens': return fmtCount(value);
    case 'count': return formatNumber(value, { maximumFractionDigits: 0 });
  }
}

const HOUR = 3_600_000;
const MINUTE = 60_000;

export function axisScale(format: MetricFormat, max: number, unit: string) {
  if (format === 'duration') {
    if (max >= 2 * HOUR) return { divide: HOUR, unit: 'hours' };
    return max >= MINUTE ? { divide: MINUTE, unit: 'minutes' } : { divide: 1000, unit: 'seconds' };
  }
  if (format === 'tokens') {
    if (max >= 10_000_000) return { divide: 1_000_000, unit: 'million tokens' };
    if (max >= 10_000) return { divide: 1000, unit: 'thousand tokens' };
    return { divide: 1, unit: 'tokens' };
  }
  return { divide: 1, unit: format === 'currency' ? '' : unit };
}

function tooltip(value: number, format: MetricFormat, unit: string) {
  if (format === 'currency') return formatMoneyExact(value);
  if (format === 'duration') return value > 0 ? fmtDuration(value) : 'No work time recorded';
  return [formatNumber(value), format === 'tokens' ? 'tokens' : unit].filter(Boolean).join(' ');
}

interface Comparison {
  days: number;
  change: PeriodChange | null;
  active: boolean;
  toggle: () => void;
  currentDates: string;
  priorDates: string;
  includesToday: boolean;
}

function Compare({ days, change, active, toggle }: Comparison) {
  const tone = !change?.good || change.direction === 'flat' ? 'text-zinc-300'
    : change.direction === change.good ? 'text-emerald-300' : 'text-red-300';
  const direction = change?.direction === 'up' ? '↑ ' : change?.direction === 'down' ? '↓ ' : '';
  const caption = days === 1 ? 'previous day' : `prior ${days} days`;
  return (
    <Tooltip content={active ? 'Hide the previous period' : 'Compare with the previous period'}>
      <Button size="sm" variant={active ? 'secondary' : 'ghost'} aria-label="Compare periods" aria-pressed={active} onClick={toggle}
        aria-description={change ? `${direction}${change.value} vs ${caption}` : undefined}
        className="max-sm:min-h-9" icon={<ChartNoAxesCombined size={14} aria-hidden="true" />}>
        {change ? <><span className={`tabular-nums ${tone}`}>{direction}{change.value}</span><span className="hidden font-normal text-zinc-400 sm:inline">vs {caption}</span></> : 'Compare'}
      </Button>
    </Tooltip>
  );
}

/** The summary stays still while the chosen metric drives both the plot and the breakdown. */
export function AnalyticsChart({ title, metric, options, onPick, totalsAction, context, coverageNote, points, format, unit, loading, empty, comparison, runsHref }: {
  title: string;
  metric: MetricKey | null;
  options: { value: MetricKey; label: string }[];
  onPick: (value: MetricKey) => void;
  totalsAction?: ReactNode;
  context?: string;
  coverageNote?: string;
  points: TimePoint[];
  format: MetricFormat;
  unit: string;
  loading: boolean;
  empty: string;
  comparison?: Comparison;
  runsHref: string | null;
}) {
  const hasData = points.some(p => !!p.value || !!p.previous?.value);
  const max = points.reduce((n, p) => Math.max(n, Math.abs(p.value ?? 0), Math.abs(p.previous?.value ?? 0)), 0);
  const scale = axisScale(format, max, unit);
  const selectedLabel = options.find(o => o.value === metric)?.label;
  const tick = (n: number) => format === 'currency'
    ? Math.abs(n) >= 1000 ? formatMoneyCompact(n) : formatMoney(n)
    : formatNumber(n / scale.divide, { maximumFractionDigits: 2 });
  return (
    <div className="min-w-0 border-t border-white/[0.06] px-4 py-4 lg:px-5">
      <div role="group" aria-label="Chart and totals"
        className={`mb-2 flex items-center justify-between gap-x-2 gap-y-1 ${comparison ? 'flex-wrap' : ''}`}>
        {metric && !loading ? (
          <Select
            size="sm" compact className="w-fit min-w-0 max-w-full"
            triggerClassName="min-h-8 py-1 pr-1.5 text-sm font-semibold hover:bg-input-bg-hover max-sm:min-h-9"
            ariaLabel={`Chart metric, ${selectedLabel}`} options={options}
            value={metric} onChange={key => onPick(key as MetricKey)}
          >
            <span>{selectedLabel}</span>
          </Select>
        ) : <h3 className="py-1.5 text-sm font-semibold text-zinc-300">{title}</h3>}
        {(comparison || totalsAction) && (
          <div className={`flex max-w-full flex-wrap items-center justify-between gap-2 ${comparison && totalsAction ? 'max-sm:grow' : 'shrink-0'}`}>
            {comparison && <Compare {...comparison} />}
            {totalsAction}
          </div>
        )}
      </div>
      <TimeSeriesChart
        kind="bars" label={title} points={hasData ? points : []} tickLabel={tick}
        minStep={format === 'currency' ? 0.01 : 1}
        format={n => tooltip(n, format, unit)} unit={scale.unit}
        empty={empty} loading={loading}
      />
      {comparison?.active && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-zinc-400">
          <span className="inline-flex items-center gap-1.5"><span className="w-4 border-t-2 border-brand-400" />{comparison.currentDates}</span>
          <span className="inline-flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed border-zinc-400" />{comparison.priorDates}</span>
          {comparison.includesToday && <span>Today is still in progress.</span>}
        </div>
      )}
      {!loading && (context || coverageNote || runsHref) && (
        <div className="card-toolbar mt-3 flex flex-wrap items-center justify-between gap-2">
          {(context || coverageNote) && (
            <div className="min-w-0 flex-1 basis-40 text-balance text-xs text-zinc-400">
              {context && <p>{context}</p>}
              {coverageNote && <p>{coverageNote}</p>}
            </div>
          )}
          {runsHref && <Button variant="secondary" size="sm" href={runsHref}>See these runs</Button>}
        </div>
      )}
    </div>
  );
}
