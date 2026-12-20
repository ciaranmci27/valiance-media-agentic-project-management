'use client';

import { useCallback, useId, useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Bone, Skeleton } from './Skeleton';

/** One measure, in time order. Null is a gap, not a measured zero. */
export interface TimePoint {
  label: string;
  title: string;
  value: number | null;
  note?: string;
  previous?: { value: number; title: string };
}

interface TimeSeriesProps {
  points: TimePoint[];
  /** The tooltip keeps the original units, even with a condensed axis. */
  format: (value: number) => string;
  tickLabel?: (value: number) => string;
  unit: string;
  label: string;
  empty?: string;
  loading?: boolean;
  kind?: 'line' | 'bars';
  /** Prevent fractional count labels, while allowing small prices and durations. */
  minStep?: number;
}

const HEIGHT = 220;
const TOP = 20;
const BOTTOM = HEIGHT - 26;

function scale(points: TimePoint[], minStep: number) {
  let min = 0, max = 0;
  for (const p of points) {
    min = Math.min(min, p.value ?? 0, p.previous?.value ?? 0);
    max = Math.max(max, p.value ?? 0, p.previous?.value ?? 0);
  }
  const raw = (max - min || 1) / 4;
  const base = Math.pow(10, Math.floor(Math.log10(raw)));
  const ratio = raw / base;
  const step = Math.max(minStep, (ratio <= 1.5 ? 1 : ratio <= 3.5 ? 2 : ratio <= 7.5 ? 5 : 10) * base);
  const first = Math.floor(min / step);
  const last = Math.max(first + 1, Math.ceil(max / step));
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => Number(((first + i) * step).toPrecision(12)));
  return { ticks, low: first * step, high: last * step };
}

/** Shared geometry and input for a trend or per-period totals. The optional reference is never stacked. */
export function TimeSeriesChart({
  points, format, tickLabel = String, unit, label, empty = 'Data shows here once there is some',
  loading = false, kind = 'line', minStep = 1,
}: TimeSeriesProps) {
  const [width, setWidth] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const id = useId();
  const measure = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const { ticks, low, high } = useMemo(() => scale(points, minStep), [points, minStep]);

  if (loading) {
    return (
      <Skeleton label={`Loading ${label}`} className="flex flex-col justify-between pt-4" style={{ height: HEIGHT }}>
        <div className="flex flex-1 flex-col justify-between" aria-hidden="true">
          {[0, 1, 2, 3, 4].map(i => (
            <div key={i} className="flex items-center gap-3">
              <Bone className="h-2.5 w-7" />
              <span className="h-px flex-1 bg-white/[0.06]" />
            </div>
          ))}
        </div>
        <div className="mt-3 flex justify-between pl-10 pb-1">
          {[0, 1, 2].map(i => <Bone key={i} className="h-2.5 w-12" />)}
        </div>
      </Skeleton>
    );
  }
  if (points.length === 0) {
    return <div className="flex items-center justify-center px-6 text-center text-sm text-zinc-400" style={{ height: HEIGHT }}>{empty}</div>;
  }

  const bars = kind === 'bars';
  const left = Math.max(30, ...ticks.map(t => 11 + tickLabel(t).length * 7));
  const inner = Math.max(0, width - left - 10);
  const count = points.length;
  const step = inner / Math.max(1, bars ? count : count - 1);
  const barWidth = Math.min(36, step * 0.74);
  const x = (i: number) => left + (count === 1 ? inner / 2 : (i + (bars ? 0.5 : 0)) * step);
  const y = (value: number) => BOTTOM - (value - low) * (BOTTOM - TOP) / (high - low);
  const across = Math.min(count, inner < 340 ? 3 : inner < 540 ? 4 : 6);
  const labels = Array.from({ length: across }, (_, i) => Math.round(i * (count - 1) / Math.max(1, across - 1)));
  const at = Math.min(active ?? count - 1, count - 1);
  const shown = points[at];
  const read = (p: TimePoint) => p.value === null ? 'Unpriced' : format(p.value) + (p.note ? ` (${p.note})` : '');
  const say = (p: TimePoint) => `${p.title}: ${read(p)}${p.previous ? `, previous ${p.previous.title}: ${format(p.previous.value)}` : ''}`;
  const move = (i: number) => setActive(Math.max(0, Math.min(i, count - 1)));
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    if (!step) return;
    const offset = (event.clientX - event.currentTarget.getBoundingClientRect().left - left) / step;
    move(bars ? Math.floor(offset) : Math.round(offset));
  };
  const onKey = (event: KeyboardEvent<SVGSVGElement>) => {
    switch (event.key) {
      case 'ArrowRight': case 'ArrowUp': move(at + 1); break;
      case 'ArrowLeft': case 'ArrowDown': move(at - 1); break;
      case 'Home': move(0); break;
      case 'End': move(count - 1); break;
      case 'Escape': setActive(null); break;
      default: return;
    }
    event.preventDefault();
  };
  const path = (previous: boolean) => {
    let start = true;
    return points.map((point, i) => {
      const v = previous ? point.previous?.value : point.value;
      if (v == null) { start = true; return ''; }
      const command = start ? 'M' : 'L';
      start = false;
      return command + x(i).toFixed(2) + ',' + y(v).toFixed(2);
    }).join(' ');
  };
  const compare = points.some(p => p.previous);
  const line = bars ? '' : path(false);
  const tipWidth = Math.min(192, width);
  return (
    <div ref={measure} className="relative w-full" style={{ height: HEIGHT }}>
      <p id={id} className="sr-only">Use the arrow keys to read each period. Home and End jump to the first and last values.</p>
      {width > 0 && (
        <svg
          width={width} height={HEIGHT} tabIndex={0} role="slider"
          aria-label={label} aria-describedby={id} aria-valuemin={1} aria-valuemax={count}
          aria-valuenow={at + 1} aria-valuetext={say(shown)}
          onPointerMove={pick} onPointerDown={pick}
          onPointerLeave={event => { if (event.pointerType !== 'touch') setActive(null); }}
          onFocus={() => setActive(i => i ?? count - 1)}
          onBlur={() => setActive(null)} onKeyDown={onKey}
          className="block cursor-crosshair touch-pan-y rounded-lg text-brand-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
        >
          <defs>
            <linearGradient id={id + '-bar'} x1="0" y1="0" x2="0" y2="1">
              <stop stopColor="currentColor" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".72" />
            </linearGradient>
          </defs>
          {ticks.map(t => (
            <g key={t}>
              <line x1={left} x2={left + inner} y1={y(t)} y2={y(t)} stroke={t === 0 && low < 0 ? 'rgba(var(--ink),0.24)' : 'rgba(var(--ink),0.07)'} />
              <text x={left - 8} y={y(t)} dy="0.35em" textAnchor="end" className="fill-zinc-500 text-[11px] tabular-nums">{tickLabel(t)}</text>
            </g>
          ))}
          {bars ? points.map(({ value }, i) => {
            if (!value) return null;
            const h = Math.abs(y(value) - y(0));
            return <rect key={i} x={x(i) - barWidth / 2} y={Math.min(y(value), y(0))} width={barWidth}
              height={h} rx={Math.min(3, barWidth / 4, h / 3)} fill={`url(#${id}-bar)`} opacity={value < 0 ? 0.7 : 1} />;
          }) : (
            <>
              {count > 1 && <path d={`${line} L${x(count - 1)},${y(0)} L${x(0)},${y(0)} Z`} fill="currentColor" opacity={0.08} />}
              <path d={line} fill="none" stroke="currentColor" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
              {count === 1 && shown.value != null && <circle cx={x(0)} cy={y(shown.value)} r={3} fill="currentColor" />}
            </>
          )}
          {compare && <path d={path(true)} fill="none" stroke="currentColor" className="text-zinc-400" strokeWidth={1.6} strokeDasharray="4 4" />}
          {compare && count === 1 && shown.previous && <circle cx={x(0)} cy={y(shown.previous.value)} r={3} className="fill-zinc-400" />}
          {labels.map(i => (
            <text key={i} x={count === 1 ? x(0) : i === 0 ? left : i === count - 1 ? left + inner : x(i)}
              y={HEIGHT - 6} textAnchor={count === 1 ? 'middle' : i === 0 ? 'start' : i === count - 1 ? 'end' : 'middle'}
              className="fill-zinc-500 text-[11px]">{points[i].label}</text>
          ))}
          {active !== null && (
            <g aria-hidden="true">
              <line x1={x(at)} x2={x(at)} y1={TOP} y2={BOTTOM} stroke="rgba(var(--ink),0.32)" strokeDasharray="3 3" />
              {shown.value !== null && <circle cx={x(at)} cy={y(shown.value)} r={4} fill="currentColor" stroke="var(--color-surface-raised)" strokeWidth={2} />}
              {shown.previous && <circle cx={x(at)} cy={y(shown.previous.value)} r={3} className="fill-zinc-400" />}
            </g>
          )}
        </svg>
      )}
      <span className="pointer-events-none absolute left-0 top-0 text-[11px] text-zinc-500" aria-hidden="true">{unit}</span>
      {active !== null && (
        <div aria-hidden="true" className="pointer-events-none absolute top-1 z-10 rounded-md border border-white/10 bg-surface-overlay px-2.5 py-1.5 text-xs shadow-overlay"
          style={{ maxWidth: tipWidth, ...(x(at) > width / 2 ? { right: Math.max(0, Math.min(width - x(at) + 8, width - tipWidth)) }
            : { left: Math.min(x(at) + 8, width - tipWidth) }) }}>
          <span className="block text-zinc-400">{shown.title}</span>
          <span className="block font-semibold tabular-nums text-white">{read(shown)}</span>
          {shown.previous && <>
            <span className="mt-1 block text-zinc-400">Previous · {shown.previous.title}</span>
            <span className="block font-semibold tabular-nums text-white">{format(shown.previous.value)}</span>
          </>}
        </div>
      )}
    </div>
  );
}
