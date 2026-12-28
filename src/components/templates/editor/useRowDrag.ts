'use client';

import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';

/**
 * Reordering a list by its handles: drag with a mouse, a pen or a finger, or
 * hold the handle's focus and use the arrow keys (Home and End for the ends).
 * Each row carries `data-row={index}`. While dragging, `drag.to` is the place
 * the row would land; Escape puts it back.
 */
export function useRowDrag(count: number, onMove: (from: number, to: number, by: 'drag' | 'keys') => void) {
  const listRef = useRef<HTMLOListElement | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const live = useRef<{ from: number; to: number; pointer: number; y: number; frame: number } | null>(null);

  const placeAt = (y: number): number => {
    const from = live.current!.from;
    let to = 0;
    for (const row of listRef.current?.querySelectorAll<HTMLElement>(':scope > [data-row]') ?? []) {
      const index = Number(row.dataset.row);
      const box = row.getBoundingClientRect();
      if (index !== from && y > box.top + box.height / 2) to = index < from ? index + 1 : index;
    }
    return Math.min(count - 1, to);
  };
  const track = () => {
    const at = live.current;
    if (!at) return;
    // Near the top or bottom of the screen the page follows.
    const edge = 72;
    const by = at.y < edge ? at.y - edge : at.y > window.innerHeight - edge ? at.y - (window.innerHeight - edge) : 0;
    if (by) window.scrollBy(0, by / 5);
    const to = placeAt(at.y);
    if (to !== at.to) { at.to = to; setDrag({ from: at.from, to }); }
    at.frame = requestAnimationFrame(track);
  };
  const stop = (commit: boolean) => {
    const at = live.current;
    if (!at) return;
    cancelAnimationFrame(at.frame);
    live.current = null;
    setDrag(null);
    if (commit && at.to !== at.from) onMove(at.from, at.to, 'drag');
  };

  const handle = (index: number) => ({
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || live.current) return;
      event.currentTarget.setPointerCapture(event.pointerId);
      live.current = { from: index, to: index, pointer: event.pointerId, y: event.clientY, frame: 0 };
      setDrag({ from: index, to: index });
      live.current.frame = requestAnimationFrame(track);
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => { if (live.current?.pointer === event.pointerId) live.current.y = event.clientY; },
    onPointerUp: () => stop(true),
    onPointerCancel: () => stop(false),
    onLostPointerCapture: () => stop(false),
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Escape' && live.current) { event.preventDefault(); event.stopPropagation(); stop(false); return; }
      const to = event.key === 'ArrowUp' ? index - 1 : event.key === 'ArrowDown' ? index + 1 : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : index;
      if (to === index || to < 0 || to >= count) return;
      event.preventDefault();
      onMove(index, to, 'keys');
    },
    style: { touchAction: 'none' as const },
  });
  return { listRef, drag, handle };
}
