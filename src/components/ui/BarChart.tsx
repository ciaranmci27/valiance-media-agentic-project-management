'use client';

import { useRef, useState, type CSSProperties, type ReactElement, type ReactNode } from 'react';
import { EmptyState } from './EmptyState';

/**
 * Stacked bars over time (DESIGN.md Rule 16): one bar per day, week or hour,
 * each split into the series a person can switch on and off in the legend
 * below. Values under zero hang below a stronger zero line. Hover or tap a
 * bar for its tooltip (the caller draws what is in it); a tap pins it, and a
 * bar the caller can open further (range to day to hour) drills instead. On a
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
  /** Whether a bar opens a closer view; then a tap drills instead of pinning the tooltip. */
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
  const barsScroll = useRef<HTMLDivElement>(null);
  const labelsScroll = useRef<HTMLDivElement>(null);

  const byKey = new Map(series.map((s) => [s.key, s]));
  const stack = (stackOrder ?? series.map((s) => s.key)).filter((k) => byKey.has(k));

  // Visible values per bar, split by sign.
  const rows = bars.map((bar) => {
    const values: Record<string, number> = {};
    let positive = 0;
    let negative = 0;
    for (const key of stack) {
      const v = visible[key] ? value(bar, key) : 0;
      values[key] = v;
      if (v > 0) positive += v;
      else negative += v;
    }
    return { bar, values, positive, negative, hasData: positive > 0 || negative < -0.005 };
  });

  const anyOn = stack.some((k) => visible[k]);
  const anyData = bars.some((bar) => stack.some((k) => Math.abs(value(bar, k)) > 0.005));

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
  const step = labelEvery ?? Math.max(1, Math.floor(bars.length / 6));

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
        <div role="group" aria-label={label} className={`flex ${plotClassName}`}>
          {/* Y-axis labels */}
          <div className="flex flex-col justify-between flex-shrink-0 pr-2" aria-hidden="true">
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
              className="absolute inset-0 overflow-x-auto sm:overflow-visible no-scrollbar"
            >
              <div
                className="chart-scroll-content flex items-end gap-[3px] relative z-[1] h-full"
                style={{ '--bar-count': bars.length } as CSSProperties}
              >
                {rows.map(({ bar, values, positive, negative, hasData }, index) => {
                  const key = barKey(bar);
                  const isPinned = pinned === key;
                  const pct = (v: number) => (axisMax > 0 ? (v / axisMax) * 100 : 0);
                  const positiveSegments = stack.filter((k) => values[k] > 0);
                  const top = positiveSegments[positiveSegments.length - 1];
                  const negativeSegments = stack.filter((k) => values[k] < 0);
                  const sheenPct = positiveSegments.reduce((sum, k) => sum + Math.max(pct(values[k]), MIN_SEGMENT), 0) / 100 * positiveAreaPct;
                  const tip = hasData && renderTooltip ? renderTooltip(bar, values) : null;

                  return (
                    <div
                      key={key}
                      className="flex-1 flex flex-col justify-end group relative h-full cursor-pointer"
                      onClick={(e) => {
                        e.stopPropagation();
                        if (hasData && canDrill?.(bar) && onDrill) {
                          setPinned(null);
                          onDrill(bar);
                          return;
                        }
                        setPinned(isPinned ? null : key);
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

                      {tip && (() => {
                        // Edge-aware: bars in the outer thirds anchor the tooltip to
                        // their own edge so it never spills out of the card. A bar
                        // too tall for the tooltip above it gets it at the top.
                        const edgeZone = Math.max(4, Math.floor(bars.length / 3));
                        const nearLeft = index < edgeZone;
                        const nearRight = !nearLeft && index >= bars.length - edgeZone;
                        const alignCls = nearRight ? 'right-0' : nearLeft ? 'left-0' : 'left-1/2 -translate-x-1/2';
                        const totalPct = axisRange > 0 ? (positive / axisRange) * 100 : 0;
                        const flipBelow = totalPct > 65;
                        const posStyle: CSSProperties = flipBelow ? { top: 0 } : { bottom: `${Math.min(zeroBottomPct + totalPct, 95)}%` };
                        return (
                          <div
                            className={`absolute ${flipBelow ? 'mt-1' : 'mb-1'} z-10 pointer-events-none ${isPinned ? 'block' : 'hidden group-hover:block'} ${alignCls}`}
                            style={posStyle}
                          >
                            <div
                              className="bg-surface-overlay border border-white/[0.08] text-white text-[11px] leading-relaxed px-2.5 py-1.5 rounded-md whitespace-nowrap shadow-lg max-w-[300px] max-h-[60vh] flex flex-col pointer-events-auto"
                              // Taps inside the tooltip (scrolling it on a phone) must not drill or unpin the bar.
                              onClick={(e) => e.stopPropagation()}
                            >
                              {tip}
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>

        {/* Bar labels, aligned to the bars; they follow the bars' sideways scroll on a phone. */}
        <div className="mt-2" style={{ marginLeft: 44 }} aria-hidden="true">
          <div ref={labelsScroll} className="overflow-x-hidden sm:overflow-visible no-scrollbar">
            <div className="chart-scroll-content flex gap-[3px]" style={{ '--bar-count': bars.length } as CSSProperties}>
              {bars.map((bar, i) => {
                const show = labelEvery ? i % step === 0 : i === 0 || i === bars.length - 1 || i % step === 0;
                return (
                  <div key={`lbl-${barKey(bar)}`} className="flex-1 text-center">
                    <span className="text-[11px] text-zinc-500 font-medium truncate block">{show ? barLabel(bar) : ''}</span>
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
