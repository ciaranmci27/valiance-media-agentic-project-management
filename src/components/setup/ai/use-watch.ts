'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { warmRead, type Read } from '@/lib/query-cache';

/** The time, ticking while something on screen counts from it. */
export function useNow(everyMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), everyMs);
    return () => window.clearInterval(timer);
  }, [everyMs]);
  return now;
}

export interface Watch {
  /** When PM last answered, or null before its first answer here. */
  checkedAt: number | null;
  checking: boolean;
  /** The last look got no answer (offline, say). */
  failing: boolean;
  check: () => void;
}

/**
 * Looks at a read again every few seconds while this tab is on screen. A
 * slow look is joined, never replaced, so it cannot starve itself.
 */
export function useWatch(read: Read<unknown> | null, everyMs = 5000): Watch {
  const [state, setState] = useState<Omit<Watch, 'check'>>({ checkedAt: null, checking: false, failing: false });
  const latest = useRef(read);
  useEffect(() => { latest.current = read; });
  const key = read?.key ?? null;

  const look = useCallback(async () => {
    const current = latest.current;
    if (!current) return;
    setState((was) => ({ ...was, checking: true }));
    const answer = await warmRead({ ...current, ttlMs: 0 });
    if (latest.current?.key !== current.key) return;
    setState((was) => ({ checking: false, failing: answer === undefined, checkedAt: answer === undefined ? was.checkedAt : Date.now() }));
  }, []);

  useEffect(() => {
    if (!key) return;
    const tick = () => { if (document.visibilityState === 'visible') void look(); };
    const first = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, everyMs);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [key, everyMs, look]);

  return { ...state, check: useCallback(() => void look(), [look]) };
}

/** "Checked just now", "Checked 12 sec ago", "Checked 3 min ago". */
export function checkedWords(checkedAt: number | null, now: number): string {
  if (checkedAt === null) return 'Checking';
  const seconds = Math.max(0, Math.round((now - checkedAt) / 1000));
  if (seconds < 5) return 'Checked just now';
  return seconds < 60 ? `Checked ${seconds} sec ago` : `Checked ${Math.floor(seconds / 60)} min ago`;
}
