'use client';

import { useEffect, useState } from 'react';
import { getWorkedMs, isRunning, LONG_TIMER_MS, runningSince } from '@/lib/time-entry-utils';
import type { TimeEntry } from '@/lib/types';
import { formatClock } from './time-form';

/** The time now, moving only while `active`. Used by the smallest thing that shows it, so nothing around it renders. */
export function useNow(active: boolean, everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(id);
  }, [active, everyMs]);
  return now;
}

/** An entry's worked time. The only thing on a page that ticks each second. */
export function Elapsed({ entry, className = '' }: { entry: TimeEntry; className?: string }) {
  const now = useNow(isRunning(entry), 1000);
  return <span className={`tabular-nums ${className}`} role="timer" aria-live="off">{formatClock(getWorkedMs(entry, now))}</span>;
}

/** It has run for 8 hours without a pause: likely forgotten. */
export const runsLong = (entry: TimeEntry, now: number) => now - (runningSince(entry) ?? now) >= LONG_TIMER_MS;

/** After 8 hours without a pause: a gentle line, and the way to set the real end. */
export function LongTimerLine({ entry, onStopAt, name, className = '' }: { entry: TimeEntry; onStopAt: () => void; /** The project, where several timers show. */ name?: string; className?: string }) {
  const since = runningSince(entry);
  const now = useNow(since !== null, 30_000);
  if (since === null || !runsLong(entry, now)) return null;
  return (
    <p className={`text-xs text-amber-300 ${className}`}>
      Running for {Math.floor((now - since) / 3_600_000)} hours without a pause.{' '}
      <button type="button" onClick={onStopAt} aria-label={name && `Stop at a time, ${name}`} className="rounded font-medium underline underline-offset-2 hover:decoration-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
        Stop at a time
      </button>
    </p>
  );
}
