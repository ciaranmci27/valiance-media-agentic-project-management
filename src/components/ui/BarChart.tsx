'use client';

import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { Button } from './Button';
import { EmptyState } from './EmptyState';

/**
 * Stacked bars over time (DESIGN.md Rule 16): one bar per day, week or hour,
 * each split into the series a person can switch on and off in the legend
 * below. Values under zero hang below a stronger zero line. Hover or tap a
 * bar for its tooltip (the caller draws what is in it); a tap pins it, and a
 * separate action opens a closer view (range to day to hour). On a
 * phone the plot shows about 30 bars and scrolls sideways, with the labels
 * following. Pure presentation: pass new bars and it redraws, so live
 * numbers tick in place. Loading and empty, it says what will appear.
 */

export interface BarSeries {
  key: string;
  /** Legend label ("Hourly"). */
  label: string;
  /** Segment fill and its hover shade: "bg-sky-400", "group-hover:bg-sky-500". */
  fill: string;
  hoverFill?: string;
  /** Fill for values below zero; leave out for a series that never goes negative. */
  negativeFill?: string;
  negativeHoverFill?: string;
  /** Legend chip tint while the series is on ("bg-sky-500/15"). */
  chip: string;
  /** A custom legend swatch while on (a split color, say); defaults to a square of `fill`. */
  swatch?: ReactNode;
}

export interface BarChartProps<T> {
  bars: T[];
  /** Stable key per bar (also the pinned-tooltip key). */
  barKey: (bar: T) => string;
  /** Axis label under a bar ("Nov 3", "6 AM"). */
  barLabel: (bar: T) => string;
  /** Legend order. Leave out a series with no data to hide its legend chip. */
  series: BarSeries[];
  /** Stack order, bottom to top, by series key. Defaults to the legend order. */
  stackOrder?: string[];
  /** The value of one series in one bar. */
  value: (bar: T, seriesKey: string) => number;
  /** Which series are on. Controlled, so the caller can remember the choice. */
  visible: Record<string, boolean>;
  onToggle: (seriesKey: string) => void;
  /** Axis label for a tick ("$2K"). */
  formatTick: (value: number) => string;
  /** Ticks from the visible maximum and minimum (min <= 0). Defaults to about four round steps. */
  ticks?: (max: number, min: number) => number[];
  /** Tooltip body for a bar; the visible values are passed in. Return null for none. */
  renderTooltip?: (bar: T, visible: Record<string, number>) => ReactNode;
  /** Full date and exact values for users who cannot read the plot. */
  barDescription?: (bar: T) => string;
  formatValue?: (value: number) => string;
  /** Depth in the caller's drill history, for returning to the same bar. */
  drillLevel?: number;
  drillLabel?: string;
  canDrill?: (bar: T) => boolean;
  onDrill?: (bar: T) => void;
  /** Label every Nth bar (hours: 6). Defaults to about six labels, first and last included. */
  labelEvery?: number;
  /** Names the chart for screen readers; the visible title sits above it in its card. */
  label: string;
  loading?: boolean;
  /** What will appear here, when the range has nothing. */
  empty: { title: string; description: string };
  /** Shown when every series is switched off. */
  noneSelected?: { title: string; description: string };
  icon?: ReactElement<{ size?: number; className?: string; 'aria-hidden'?: boolean | 'true' }>;
  /** Plot height classes. Default a fixed 288px; "flex-1 min-h-[160px]" fills a flex card. */
  plotClassName?: string;
  /** The glass sheen on bars (the Finances overview look). */
  sheen?: boolean;
  className?: string;
}

/** About `count` round ticks from 0 to just past max. */
export function niceBarTicks(maxVal: number, count = 4): number[] {
  if (maxVal <= 0) return [0];
  const rawStep = maxVal / count;
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const residual = rawStep / mag;
  const step = residual <= 1.5 ? mag : residual <= 3.5 ? 2 * mag : residual <= 7.5 ? 5 * mag : 10 * mag;
  const ticks: number[] = [0];
  let v = step;
  while (v <= maxVal * 1.05) {
    ticks.push(v);
    v += step;
  }
  if (ticks[ticks.length - 1] < maxVal) ticks.push(v);
  return ticks;
}

/** Default ticks: round steps above zero, and two below when something is negative. */
function defaultTicks(max: number, min: number): number[] {
  const positive = niceBarTicks(max, min < 0 ? 3 : 4);
  if (min >= 0) return positive;
  const negative = niceBarTicks(Math.abs(min), 2).slice(1).map((v) => -v).reverse();
  return [...negative, ...positive];
}

const MIN_SEGMENT = 1.5;
const MIN_NEGATIVE = 2;

export function BarChart<T>({
  bars,
  barKey,
  barLabel,
  series,
  stackOrder,
  value,
  visible,
  onToggle,
  formatTick,
  ticks: makeTicks = defaultTicks,
  renderTooltip,
  barDescription = barLabel,
  formatValue = formatTick,
  drillLevel = 0,
  drillLabel = 'View details',
  canDrill,
  onDrill,
  labelEvery,
  label,
  loading = false,
  empty,
  noneSelected = { title: 'No data series selected', description: 'Turn on a series below to see it.' },
  icon,
  plotClassName = 'h-72',
  sheen = false,
  className = '',
}: BarChartProps<T>) {
  const [pinned, setPinned] = useState<string | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const previousLevel = useRef(drillLevel);
  const history = useRef(new Map<number, string>());
  const barsScroll = useRef<HTMLDivElement>(null);
  const labelsScroll = useRef<HTMLDivElement>(null);

  const { rows, stack, byKey, anyData } = useMemo(() => {
    const byKey = new Map(series.map((s) => [s.key, s]));
    const stack = (stackOrder ?? series.map((s) => s.key)).filter((k) => byKey.has(k));
    const enabled = series.filter((item) => visible[item.key]);
    // Compute exact labels once per dataset, not again on every pointer move.
    const rows = bars.map((bar) => {
      const values: Record<string, number> = {};
      let positive = 0;
      let negative = 0;
      let hasSourceData = false;
      for (const key of stack) {
        const raw = value(bar, key);
        if (Math.abs(raw) > 0.005) hasSourceData = true;
        const v = visible[key] ? raw : 0;
        values[key] = v;
        if (v > 0) positive += v;
        else negative += v;
      }
      const amounts = enabled.map((item) => `${item.label} ${formatValue(values[item.key] ?? 0)}`);
      const description = [barDescription(bar), ...amounts].join(', ');
      return { bar, values, positive, negative, description, hasSourceData, hasData: positive > 0 || negative < -0.005 };
    });
    return { rows, stack, byKey, anyData: rows.some((row) => row.hasSourceData) };
  }, [bars, series, stackOrder, visible, value, formatValue, barDescription]);

  // One tab stop for the whole plot. Moving focus pins a single detail card,
  // outside the scrolling plot so even the edge bars can show full amounts.
  const pinnedIndex = rows.findIndex(({ bar }) => barKey(bar) === pinned);
  const firstData = rows.findIndex(({ hasData }) => hasData);
  const activeIndex = pinnedIndex >= 0 ? pinnedIndex : Math.max(0, firstData);
  const detailIndex = pinnedIndex >= 0 ? pinnedIndex : rows.findIndex(({ bar }) => barKey(bar) === hovered);
  const detail = rows[detailIndex];
  const tip = detail?.hasData && renderTooltip?.(detail.bar, detail.values);
  const drillable = detail?.hasData && onDrill && canDrill?.(detail.bar);

  useLayoutEffect(() => {
    if (previousLevel.current === drillLevel) return;
    const returning = drillLevel < previousLevel.current;
    previousLevel.current = drillLevel;
    const buttons = barsScroll.current?.querySelectorAll('button');
    if (!buttons) return;
    const target = returning ? history.current.get(drillLevel) : undefined;
    const restored = Array.from(buttons).find((button) => button.dataset.bar === target);
    (restored ?? buttons[Math.max(0, firstData)])?.focus();
  }, [drillLevel, firstData]);

  const anyOn = stack.some((k) => visible[k]);

  const ticks = makeTicks(
    Math.max(1, ...rows.map((r) => r.positive)),
    Math.min(0, ...rows.map((r) => r.negative)),
  );
  const axisMin = Math.min(0, ticks[0] || 0);
  const axisMax = Math.max(1, ticks[ticks.length - 1] || 1);
  const axisRange = axisMax - axisMin;
  const zeroBottomPct = (Math.abs(axisMin) / axisRange) * 100;
  const positiveAreaPct = (axisMax / axisRange) * 100;
  const negativeAreaPct = (Math.abs(axisMin) / axisRange) * 100;
  const step = labelEvery ?? Math.max(1, Math.min(10, Math.ceil(bars.length / 5)));
  const stripStyle = { '--bar-count': bars.length, width: `max(100%, ${bars.length * 7}px)` } as CSSProperties;

  let body: ReactNode;
  if (loading) {
    body = <div role="status" aria-label={`${label}: loading`} className={`${plotClassName} rounded-lg bg-white/[0.03] motion-safe:animate-pulse`} />;
  } else if (!anyOn && series.length > 0) {
    body = <EmptyState compact icon={icon} title={noneSelected.title} description={noneSelected.description} className={plotClassName} />;
  } else if (!anyData) {
    body = <EmptyState compact icon={icon} title={empty.title} description={empty.description} className={plotClassName} />;
  } else {
    body = (
      <>
        <div
          role="group"
          aria-label={label}
          className={`relative flex ${plotClassName}`}
          onMouseLeave={() => setHovered(null)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setPinned(null);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && detail) {
              event.preventDefault();
              barsScroll.current?.querySelectorAll('button')[activeIndex]?.focus();
              setPinned(null);
              setHovered(null);
            }
          }}
        >
          {/* Y-axis labels */}
          <div className="flex w-11 flex-col justify-between flex-shrink-0 pr-2" aria-hidden="true">
            {[...ticks].reverse().map((tick) => (
              <span key={tick} className="text-[11px] text-zinc-500 font-medium leading-none text-right" style={{ minWidth: 36 }}>
                {formatTick(tick)}
              </span>
            ))}
          </div>

          <div className="flex-1 relative min-w-0">
            {ticks.map((tick) => (
              <div
                key={`grid-${tick}`}
                className={`absolute left-0 right-0 border-t ${tick === 0 && axisMin < 0 ? 'border-white/[0.12]' : 'border-white/[0.06]'}`}
                style={{ top: `${axisRange > 0 ? ((axisMax - tick) / axisRange) * 100 : 0}%` }}
              />
            ))}

            {/* About 30 bars on a phone; more scroll sideways and the labels follow. */}
            <div
              ref={barsScroll}
              onScroll={(e) => {
                if (labelsScroll.current) labelsScroll.current.scrollLeft = e.currentTarget.scrollLeft;
              }}
              onClick={() => setPinned(null)}
              tabIndex={-1}
              className="absolute inset-0 overflow-x-auto no-scrollbar"
            >
              <div
                className="chart-scroll-content flex items-end gap-[3px] relative z-[1] h-full"
                style={stripStyle}
              >
                {rows.map(({ bar, values, positive, negative, hasData, description }, index) => {
                  const key = barKey(bar);
                  const isPinned = pinned === key;
                  const pct = (v: number) => (axisMax > 0 ? (v / axisMax) * 100 : 0);
                  const positiveSegments = stack.filter((k) => values[k] > 0);
                  const top = positiveSegments[positiveSegments.length - 1];
                  const negativeSegments = stack.filter((k) => values[k] < 0);
                  const sheenPct = positiveSegments.reduce((sum, k) => sum + Math.max(pct(values[k]), MIN_SEGMENT), 0) / 100 * positiveAreaPct;
                  return (
                    <button
                      type="button"
                      key={key}
                      data-bar={key}
                      aria-label={description}
                      aria-pressed={isPinned}
                      tabIndex={index === activeIndex ? 0 : -1}
                      className="flex-1 min-w-0 flex flex-col justify-end group relative h-full cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-500 aria-pressed:bg-white/[0.06]"
                      onFocus={() => setPinned(key)}
                      onMouseEnter={() => setHovered(key)}
                      onClick={(event) => {
                        event.stopPropagation();
                        setPinned(key);
                      }}
                      onKeyDown={(event) => {
                        const target = event.key === 'ArrowRight' ? index + 1
                          : event.key === 'ArrowLeft' ? index - 1
                            : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null;
                        if (target === null) return;
                        event.preventDefault();
                        barsScroll.current?.querySelectorAll('button')[target]?.focus();
                      }}
                    >
                      {hasData ? (
                        <>
                          <div
                            className="absolute inset-x-0 flex flex-col-reverse justify-start"
                            style={{ bottom: `${zeroBottomPct}%`, height: `${positiveAreaPct}%` }}
                          >
                            {positiveSegments.map((k) => {
                              const s = byKey.get(k)!;
                              return (
                                <div
                                  key={k}
                                  className={`w-full ${s.fill} transition-colors duration-150 ${s.hoverFill ?? ''} ${k === top ? 'rounded-t' : ''}`}
                                  style={{ height: `${Math.max(pct(values[k]), MIN_SEGMENT)}%` }}
                                />
                              );
                            })}
                          </div>
                          {sheen && positive > 0 && (
                            <div
                              className="chart-bar pointer-events-none absolute inset-x-0 rounded-t overflow-hidden"
                              style={{ bottom: `${zeroBottomPct}%`, height: `${sheenPct}%` }}
                              aria-hidden="true"
                            />
                          )}
                          {negative < 0 && (
                            <div className="absolute inset-x-0" style={{ top: `${positiveAreaPct}%`, height: `${negativeAreaPct}%` }}>
                              {negativeSegments.map((k, i) => {
                                const s = byKey.get(k)!;
                                return (
                                  <div
                                    key={k}
                                    className={`w-full ${s.negativeFill ?? s.fill} transition-colors duration-150 ${s.negativeHoverFill ?? ''} ${i === negativeSegments.length - 1 ? 'rounded-b' : ''}`}
                                    style={{ height: `${Math.max(axisMin < 0 ? (Math.abs(values[k]) / Math.abs(axisMin)) * 100 : 0, MIN_NEGATIVE)}%` }}
                                  />
                                );
                              })}
                            </div>
                          )}
                        </>
                      ) : (
                        <div className="absolute inset-x-0 bg-white/[0.06]" style={{ bottom: `${zeroBottomPct}%`, height: 2 }} />
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
          {detail && (tip || pinnedIndex >= 0) && (
            <div
              className={`absolute top-1 z-10 flex max-h-[min(60vh,95%)] max-w-full flex-col rounded-md border border-white/[0.08] bg-surface-overlay px-2.5 py-1.5 text-[11px] leading-relaxed text-white shadow-lg [overflow-wrap:anywhere] sm:max-w-[300px] ${detailIndex < bars.length / 2 ? 'right-0' : 'left-0'} ${pinnedIndex < 0 ? 'pointer-events-none' : ''}`}
            >
              {tip || <p>{detail.description}</p>}
              {pinnedIndex >= 0 && drillable && (
                <Button size="sm" variant="secondary" className="mt-2 shrink-0" onClick={() => {
                  history.current.set(drillLevel, barKey(detail.bar));
                  setPinned(null);
                  setHovered(null);
                  onDrill?.(detail.bar);
                }}>
                  {drillLabel}
                </Button>
              )}
            </div>
          )}
        </div>

        {/* Bar labels, aligned to the bars; they follow the bars' sideways scroll on a phone. */}
        <div className="mt-2" style={{ marginLeft: 44 }} aria-hidden="true">
          <div ref={labelsScroll} className="overflow-x-hidden no-scrollbar">
            <div className="chart-scroll-content flex gap-[3px]" style={stripStyle}>
              {bars.map((bar, i) => {
                const last = i === bars.length - 1;
                const show = labelEvery ? i % step === 0 : i === 0 || last || (i % step === 0 && bars.length - i - 1 >= step);
                const skipOnPhone = !last && i % (2 * step) !== 0;
                const align = i === 0 ? 'left-0' : last ? 'right-0' : 'left-1/2 -translate-x-1/2';
                return (
                  <div key={`lbl-${barKey(bar)}`} className="relative h-4 min-w-0 flex-1">
                    {show && <span className={`absolute whitespace-nowrap text-[11px] text-zinc-500 font-medium ${align} ${skipOnPhone ? 'hidden sm:block' : ''}`}>{barLabel(bar)}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </>
    );
  }

  return (
    <div className={`chart-vivid flex flex-col ${className}`}>
      {body}
      {series.length > 0 && !loading && (
        <div className="flex items-center gap-3 mt-3 pt-3 border-t border-white/[0.06] flex-wrap">
          {series.map((s) => {
            const on = !!visible[s.key];
            return (
              <button
                key={s.key}
                type="button"
                aria-pressed={on}
                onClick={() => onToggle(s.key)}
                className={`flex items-center gap-1.5 px-2 py-1 rounded-md transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${on ? s.chip : 'opacity-40 hover:opacity-70'}`}
              >
                {on && s.swatch ? s.swatch : <span className={`w-2.5 h-2.5 rounded-sm ${on ? s.fill : 'bg-zinc-300'}`} />}
                <span className="text-[11px] text-zinc-300 font-medium">{s.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
