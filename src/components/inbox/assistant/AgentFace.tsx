'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import { Pill } from '@/components/ui/Pill';
import { ICONS } from '@/lib/icons';

/** The assistant's voice: its mark, what it is doing, and its words. */

export const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500';
export const LINK = `rounded font-medium text-brand-300 hover:text-brand-200 ${FOCUS}`;

/** Beside an agent's name, so what it says never reads as a person's. */
export function AgentTag() {
  return (
    <Pill tone="info">
      <ICONS.agent size={11} aria-hidden="true" />
      Agent
    </Pill>
  );
}

/** What it is doing right now, in words. */
export function Working({ text }: { text: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-1.5 font-medium text-brand-300">
      <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden="true" />
      {text}
    </span>
  );
}

/**
 * What it made of the email. A long one folds to three lines with "Show
 * more", only when it is really cut off at this width: measured, and
 * measured again when the card resizes.
 */
export function CardSummary({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node || open) return;
    const measure = () => setLong(node.scrollHeight > node.clientHeight + 1);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <div className="mt-2">
      <p ref={ref} className={`whitespace-pre-wrap break-words text-sm leading-relaxed text-zinc-200 [overflow-wrap:anywhere] ${open ? '' : 'line-clamp-3'}`}>{text}</p>
      {long && (
        <button type="button" onClick={() => setOpen((value) => !value)} aria-expanded={open} className={`mt-1 inline-flex items-center gap-1 text-xs ${LINK}`}>
          <ChevronDown size={13} className={`transition-transform motion-reduce:transition-none ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  );
}
