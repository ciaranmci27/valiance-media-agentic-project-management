'use client';

import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { ICONS } from '@/lib/icons';
import { needsSummary, type HubItem } from '@/lib/ai-home';
import type { AgentNeedsYou } from '@/lib/agents-tab';
import { NeedsYouView } from '@/components/agent/NeedsYouView';

/**
 * Company AI's Needs you, once, on the Agents view: a one-line strip (how
 * many things wait and of what kind, "2 stuck, 1 decision") that opens into
 * the full list (answer in place, Decided, all suggestions), with Hide in
 * its header to fold it back. Nothing waiting, the strip says so and still
 * opens to Decided. Focus follows: to the card's Hide on open, back to the
 * strip on Hide, so a keyboard or screen reader user never lands on the page.
 */
export function NeedsYouStrip({ needs, items, onOpenTask }: {
  needs: AgentNeedsYou;
  items: HubItem[];
  onOpenTask: (taskId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLButtonElement>(null);
  // Set by a person opening or folding it, so focus never moves on the first draw.
  const moved = useRef(false);
  useEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    if (open) card.current?.querySelector<HTMLElement>('[data-collapse]')?.focus();
    else strip.current?.focus();
  }, [open]);
  const toggle = (next: boolean) => {
    moved.current = true;
    setOpen(next);
  };

  if (open) {
    return (
      <div ref={card}>
        <NeedsYouView scope="company" needs={needs} items={items} onOpenTask={onOpenTask} onCollapse={() => toggle(false)} />
      </div>
    );
  }

  const Zap = ICONS.needsYou;
  const summary = needsSummary(items);
  return (
    <section className="glass-card overflow-hidden rounded-xl" aria-label="Needs you">
      <button ref={strip} type="button" aria-expanded={false} onClick={() => toggle(true)}
        className="flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-white/[0.03] focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500 lg:px-5">
        <Zap size={16} className={`flex-shrink-0 ${items.length ? 'text-amber-300' : 'text-zinc-500'}`} aria-hidden="true" />
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5">
          <span className="text-sm font-semibold text-white">Needs you</span>
          {items.length > 0 && <span className="text-xs tabular-nums text-zinc-500">{items.length}</span>}
          <span className="min-w-0 text-xs text-zinc-400">{summary ?? 'Nothing is waiting on you. Open to see what was decided lately.'}</span>
        </span>
        <span className="hidden flex-shrink-0 text-xs font-medium text-zinc-300 sm:inline">{items.length ? 'Open' : 'Decided'}</span>
        <ChevronRight size={15} aria-hidden="true" className="flex-shrink-0 text-zinc-500" />
      </button>
    </section>
  );
}
