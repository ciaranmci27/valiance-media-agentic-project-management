'use client';

import { useLayoutEffect, useRef, type MouseEvent } from 'react';

/** The usual double-click time: a press this soon is the second half of the one before. */
const SECOND_TAP_MS = 500;

/** Who is now where another one was. A place that held nobody had no press meant for someone else. */
export const movedInto = (before: string[], now: string[]): string[] => now.filter((id, i) => before[i] !== undefined && before[i] !== id);

/**
 * For controls that take each other's place: Stop removes a timer and the next
 * one moves up under the same finger. A press on one that only just came there
 * was meant for what left, so it goes to nobody. `ids`: who is in each place,
 * in order, joined by commas. Give the result every click on one, as it is captured.
 */
export function useSecondTap(ids: string): (id: string, event: MouseEvent) => void {
  const places = useRef<string[]>([]);
  const moved = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const now = ids.split(',');
    for (const id of movedInto(places.current, now)) moved.current.set(id, performance.now());
    places.current = now;
  }, [ids]);
  return (id, event) => {
    const at = moved.current.get(id);
    if (at === undefined || performance.now() - at >= SECOND_TAP_MS) return;
    event.preventDefault();
    event.stopPropagation();
  };
}
