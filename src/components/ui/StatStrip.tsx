import { Bone } from './Skeleton';
import Link from 'next/link';
import type { CSSProperties, ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronRight, Minus, type LucideIcon } from 'lucide-react';
import { Tooltip } from '@/components/ui/Tooltip';
import { Sparkline } from '@/components/ui/Sparkline';
import { StatRow } from '@/components/ui/StatRow';

export type StatTone = 'default' | 'success' | 'warning' | 'danger' | 'info';

export interface Stat {
  /** Sentence case, a few words. A string unless it carries a definition tooltip. */
  label: ReactNode;
  /** One sentence on what it counts, on hover or focus of the label. */
  hint?: string;
  /** The figure. null shows `empty` muted, so a missing figure never reads as 0. */
  value: ReactNode | null;
  /** Shown muted in place of a null value. */
  empty?: ReactNode;
  /** One short line: a comparison, a unit, a hint. */
  context?: ReactNode;
  /** Colors the value with the status colors. */
  tone?: StatTone;
  /** A small icon beside the label. */
  icon?: LucideIcon;
  /** Makes the stat a link. */
  href?: string;
  /** Makes the stat a toggle button (aria-pressed), e.g. to pick what a chart shows. */
  onSelect?: () => void;
  selected?: boolean;
  /**
   * Change against the last period (DESIGN.md Rule 16): `value` ("12%"), its `direction`, and `good`
   * when up or down has a clear good or bad meaning (spend up is bad: good 'down'). Green when it
   * moved the good way, red the bad way, neutral without `good`. `against` names the period
   * ("vs last 30 days"); left out, `context` follows instead.
   */
  change?: { value: ReactNode; direction: 'up' | 'down' | 'flat'; good?: 'up' | 'down'; against?: ReactNode };
  /** A small trend line, shown beside the value once the strip is a row. */
  spark?: number[];
  /** React key when the label is not a plain string. */
  id?: string;
}

interface StatStripProps {
  /** Two to eight stats. Falsy entries are skipped, so a conditional stat is `cond && {...}`. */
  stats: (Stat | false | null | undefined)[];
  /**
   * `summary`: compact label and value pairs. Keep qualifications in the label and selection in the chart.
   * `scroll`: always one line, on phones too. What does not fit is reached with the faded edge, or a swipe on touch.
   */
  layout?: 'standard' | 'summary' | 'scroll';
  /** Inside a card already: no surface of its own, edges aligned to the card's content. */
  bare?: boolean;
  /** A section of a card that has the surface: standard padding, hairlines its full height, context in full. */
  flush?: boolean;
  /** Values show as placeholders while the figures load; labels stay. */
  loading?: boolean;
  /** Names the list for screen readers. */
  label?: string;
  className?: string;
}

const TONES: Record<StatTone, string> = {
  default: 'text-white',
  success: 'text-emerald-300',
  warning: 'text-amber-300',
  danger: 'text-red-300',
  info: 'text-sky-300',
};

/** The rem steps the strip's widths snap up to (globals.css, strip-row and strip-line). */
const STEPS = [16, 20, 24, 28, 32, 36, 40, 44, 48, 52, 56, 64, 72, 80, 88, 96];
/** Below this a strip stays a list even when a two-row grid would fit, so phones get the list. */
const GRID_MIN = 32;

function snap(rem: number) {
  return STEPS.find(step => step >= rem);
}

function textLength(node: ReactNode) {
  return typeof node === 'string' || typeof node === 'number' ? String(node).length : null;
}

/**
 * The widths (in rem) where the stats fit as columns without cutting off a
 * label or value: `row` for one line, `grid` for two rows when the count is
 * even. A rough measure from the text lengths: 12px labels, 20px values, a
 * sparkline beside the value. Context wraps to two lines, so it never sets
 * the width.
 */
function fitFor(items: Stat[], bare: boolean, summary: boolean, scroll: boolean) {
  const anySpark = items.some(stat => stat.spark);
  const cell = Math.max(
    ...items.map(stat => {
      const labelChars = textLength(stat.label) ?? 14;
      const label = labelChars * (summary || scroll ? 0.39 : 0.42) + (stat.icon ? 1.25 : 0);
      const valueChars = stat.value === null || stat.value === undefined ? 5 : textLength(stat.value) ?? 7;
      const value = valueChars * 0.72 + (anySpark ? 5.25 : 0);
      return Math.max(label, value, 5.5);
    }),
  ) + (bare ? 2 : 2.5);
  const count = items.length;
  const min = Math.max(8.75, cell);
  // Keep expanded reports in complete rows, including a three by three for nine totals.
  const columns = summary && count === 9 ? 3 : count >= 4 && count % 2 === 0 ? count / 2 : null;
  const grid = columns ? snap(Math.max(GRID_MIN, columns * cell)) : undefined;
  const row = summary && columns && count > 6 ? undefined : snap(Math.max(summary ? GRID_MIN : 0, count * cell));
  return { row, grid, columns: columns ?? count, min };
}

/**
 * A row of numbers as one surface. Wide enough, the stats sit side by side
 * with hairlines between them: label, value, up to two lines of context, all
 * top aligned so labels and values share a line whatever the context. A
 * little narrower, an even count splits into two rows of columns. Narrower
 * still, the same strip is a list: label on the left, value on the right. It
 * never becomes a grid of separate tiles, so an odd stat is never left alone
 * on a row.
 */
export function StatStrip({ stats, layout = 'standard', bare = false, flush = false, loading = false, label, className = '' }: StatStripProps) {
  const items = stats.filter((stat): stat is Stat => !!stat);
  if (items.length === 0) return null;
  const summary = layout === 'summary';
  const scroll = layout === 'scroll';
  const fit = fitFor(items, bare, summary, scroll);

  const cells = items.map((stat, index) => {
    const key = stat.id ?? (typeof stat.label === 'string' ? stat.label : String(index));
    const Icon = stat.icon;
    const interactive = !!stat.href || !!stat.onSelect;
    const pad = summary ? 'px-4 lg:px-5' : bare ? 'py-2.5 strip-row:px-4 strip-row:py-3' : flush ? 'px-4 py-3 lg:px-5 strip-row:py-4' : 'px-4 py-3 strip-row:px-5 strip-row:py-4';
    const cellClass = `relative grid h-full w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 text-left [grid-template-areas:'label_value''context_value'] strip-row:content-start strip-row:items-start strip-row:gap-x-3 strip-row:[grid-template-areas:'label_label''value_spark''context_context'] ${pad} ${
      interactive
        ? `transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 ${
            // Selected: a brand underline (Rule 16), never a boxed tile.
            stat.selected ? 'bg-white/[0.03] after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-brand-400' : 'hover:bg-white/[0.03]'
          }`
        : ''
    }`;

    const body = (
      <>
        <span
          className={`[grid-area:label] flex min-w-0 items-center gap-1.5 text-sm strip-row:text-xs strip-row:font-medium ${
            stat.selected ? 'text-brand-300' : summary ? 'text-zinc-400' : 'text-zinc-300 strip-row:text-zinc-500'
          }`}
        >
          {Icon && <Icon size={14} className={`flex-shrink-0 ${stat.selected ? 'text-brand-400' : 'text-zinc-500'}`} aria-hidden="true" />}
          {stat.hint ? (
            <Tooltip content={<span className="block max-w-[260px] whitespace-normal">{stat.hint}</span>} className="min-w-0">
              <span tabIndex={0} className="block min-w-0 cursor-help truncate rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{stat.label}</span>
            </Tooltip>
          ) : typeof stat.label === 'string' && stat.label.length > 22 ? (
            // A long label may be cut off: the full text shows below on hover.
            <Tooltip content={stat.label} position="bottom" offset={12} className="min-w-0"><span className="block min-w-0 truncate">{stat.label}</span></Tooltip>
          ) : (
            <span className={summary ? 'min-w-0' : 'min-w-0 truncate'}>{stat.label}</span>
          )}
        </span>
        <span className="[grid-area:value] flex min-w-0 items-center justify-end gap-1.5 strip-row:mt-1 strip-row:justify-start">
          {loading ? (
            <Bone className="h-5 w-14 strip-row:my-1 strip-row:w-16" />
          ) : stat.value === null || stat.value === undefined ? (
            <span className="text-sm font-medium text-zinc-500 strip-row:leading-7">{stat.empty ?? 'None'}</span>
          ) : (
            <span className={`min-w-0 ${summary ? 'text-base/5 [overflow-wrap:anywhere]' : 'truncate text-base'} font-semibold tabular-nums strip-row:text-xl strip-row:leading-7 strip-row:tracking-tight ${TONES[stat.tone ?? 'default']}`}>
              {stat.value}
            </span>
          )}
          {stat.href && <ChevronRight size={14} className="flex-shrink-0 text-zinc-600 strip-row:hidden" aria-hidden="true" />}
        </span>
        {stat.spark && !loading && (
          <span className="[grid-area:spark] hidden self-center strip-row:block">
            <Sparkline data={stat.spark} className={stat.selected === false ? 'text-zinc-500' : 'text-brand-400'} />
          </span>
        )}
        {(stat.context || stat.change) && !loading && (
          <span className={`[grid-area:context] block min-w-0 truncate text-xs text-zinc-500 strip-row:mt-0.5 strip-row:whitespace-normal ${flush ? 'strip-row:overflow-visible' : 'strip-row:line-clamp-2'}`}>
            {stat.change && <ChangeMark change={stat.change} />}
            {stat.change ? stat.change.against ?? stat.context : stat.context}
          </span>
        )}
      </>
    );

    return (
      // In columns each stat draws a hairline on its left and top edge;
      // the list clips the ones on its outer edges.
      <li
        key={key}
        className={summary
          ? 'min-w-0 strip-row:[box-shadow:-1px_0_0_rgba(var(--ink),0.07)]'
          : 'min-w-0 strip-row:[box-shadow:-1px_0_0_0_rgba(var(--ink),0.06),0_-1px_0_0_rgba(var(--ink),0.06)]'}
      >
        {stat.href ? (
          <Link href={stat.href} className={cellClass}>{body}</Link>
        ) : stat.onSelect ? (
          <button type="button" onClick={stat.onSelect} aria-pressed={!!stat.selected} className={`${cellClass} cursor-pointer`}>
            {body}
          </button>
        ) : (
          <div className={cellClass}>{body}</div>
        )}
      </li>
    );
  });

  return (
    <div
      data-row={scroll ? 16 : fit.row}
      data-grid={scroll ? undefined : fit.grid}
      style={{ '--strip-n': items.length, '--strip-g': fit.columns } as CSSProperties}
      className={`@container/stat-strip min-w-0 ${flush ? 'overflow-hidden' : bare ? '' : 'glass-card rounded-xl overflow-hidden'} ${className}`}
    >
      {scroll ? (
        <StatRow count={items.length} min={fit.min} label={label} busy={loading}>{cells}</StatRow>
      ) : (
        <ul
          aria-label={label}
          aria-busy={loading || undefined}
          className={`flex flex-col [--strip-cols:var(--strip-g)] strip-row:grid strip-row:grid-cols-[repeat(var(--strip-cols),minmax(0,1fr))] strip-row:divide-y-0 strip-row:overflow-hidden strip-line:[--strip-cols:var(--strip-n)] ${flush ? 'h-full' : ''} ${
            // Bare strips line their stats up with the card's content edges.
            summary ? 'gap-y-1.5 py-3.5 strip-row:gap-y-4 strip-row:py-4' :
              'divide-y divide-white/[0.06] ' + (bare ? '-my-2.5 strip-row:-mx-4 strip-row:-my-3' : '')
          }`}
        >
          {cells}
        </ul>
      )}
    </div>
  );
}

/** "↑ 12%": the change against the last period, green or red only when the direction has a meaning. */
function ChangeMark({ change }: { change: NonNullable<Stat['change']> }) {
  const Icon = change.direction === 'up' ? ArrowUp : change.direction === 'down' ? ArrowDown : Minus;
  const tone = !change.good || change.direction === 'flat'
    ? 'text-zinc-300'
    : change.direction === change.good ? 'text-emerald-300' : 'text-red-300';
  const words = change.direction === 'up' ? 'Up' : change.direction === 'down' ? 'Down' : 'No change,';
  return (
    <span className={`mr-1 inline-flex items-center gap-0.5 font-medium tabular-nums ${tone}`}>
      <Icon size={11} aria-hidden="true" />
      <span className="sr-only">{words} </span>
      {change.value}
    </span>
  );
}
