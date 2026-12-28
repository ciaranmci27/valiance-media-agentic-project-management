'use client';

import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { statCell } from '@/lib/stat-row';
import { stripFade } from '@/lib/tab-strip';

/** The fade at an edge a chevron sits on: what is under it is gone before it. */
const CHEVRON_FADE = 56;

/**
 * The one line of a `StatStrip` with `layout="scroll"`. Every figure has room
 * for its label and value. When they do not all fit, the last one in sight is
 * cut and faded at the edge: touch swipes, a mouse presses the faded edge, which
 * holds a plain chevron, only at an end with more past it. The keyboard scrolls the row itself.
 */
export function StatRow({ count, min, label, busy, children }: {
  count: number;
  /** The least width of a figure, in rem. */
  min: number;
  label?: string;
  busy?: boolean;
  children: ReactNode;
}) {
  const row = useRef<HTMLUListElement>(null);
  const [fit, setFit] = useState<{ cell: number; whole: number; more: boolean; touch: boolean } | null>(null);
  const [past, setPast] = useState({ start: false, end: false });

  const look = () => {
    const list = row.current;
    if (!list) return;
    const { start, end } = stripFade({ scrolled: list.scrollLeft, available: list.clientWidth, content: list.scrollWidth });
    const wide = fit && !fit.touch;
    const fade = (size: number, side: string) => (size ? `linear-gradient(to ${side}, transparent ${wide ? 24 : 0}px, black ${wide ? CHEVRON_FADE : size}px)` : 'linear-gradient(black, black)');
    list.style.maskImage = start || end ? `${fade(start, 'right')}, ${fade(end, 'left')}` : '';
    list.style.maskComposite = 'intersect';
    setPast((was) => (was.start === !!start && was.end === !!end ? was : { start: !!start, end: !!end }));
  };

  useLayoutEffect(() => {
    const list = row.current;
    if (!list) return;
    const coarse = window.matchMedia('(pointer: coarse)');
    const measure = () => {
      if (!list.clientWidth) return;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const next = { ...statCell({ available: list.clientWidth, min: min * rem, count }), touch: coarse.matches };
      setFit((was) => (was && was.cell === next.cell && was.more === next.more && was.touch === next.touch ? was : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    coarse.addEventListener('change', measure);
    return () => { observer.disconnect(); coarse.removeEventListener('change', measure); };
  }, [count, min]);

  useLayoutEffect(look, [fit, count]);

  const move = (by: 1 | -1) => {
    if (!fit) return;
    row.current?.scrollBy({ left: by * fit.whole * fit.cell, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  };

  return (
    <div className="relative min-w-0">
      <ul
        ref={row}
        aria-label={label}
        aria-busy={busy || undefined}
        tabIndex={fit?.more ? 0 : undefined}
        onScroll={look}
        // Where the row stops, the first whole figure is clear of the fade before it.
        style={{ gridAutoColumns: fit ? `${fit.cell}px` : `minmax(${min}rem, 1fr)`, scrollPaddingLeft: fit?.touch ? 12 : 40 }}
        className="grid min-w-0 snap-x snap-mandatory grid-flow-col overflow-x-auto overscroll-x-contain scrollbar-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 [&>li]:snap-start"
      >
        {children}
      </ul>
      {fit?.more && !fit.touch && ([
        { by: -1, show: past.start, name: 'Previous figures', Icon: ChevronLeft, side: 'left-0 justify-start pl-2' },
        { by: 1, show: past.end, name: 'More figures', Icon: ChevronRight, side: 'right-0 justify-end pr-2' },
      ] as const).map(({ by, show, name, Icon, side }) => (
        // Out of the tab order: the row itself takes focus and scrolls with the arrow keys.
        <button
          key={name}
          type="button"
          aria-label={name}
          tabIndex={-1}
          disabled={!show}
          onClick={() => move(by)}
          className={`absolute inset-y-0 ${side} flex w-12 cursor-pointer items-center text-zinc-500 transition-[opacity,color] duration-200 hover:text-white motion-reduce:transition-none ${show ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
        >
          <Icon size={18} aria-hidden="true" />
        </button>
      ))}
    </div>
  );
}
