'use client';

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Filter } from 'lucide-react';
import { CountBadge } from '@/components/ui/CountBadge';
import { IconButton } from '@/components/ui/IconButton';
import { Popover } from '@/components/ui/Popover';

/**
 * The one filter control above a list (DESIGN.md Rule 3): a button that
 * counts the active filters and opens a panel of sections. For two to four
 * views or states use SubNav instead; never a row of Selects or pill chips
 * above a list.
 *
 *   <FilterButton activeCount={n} onClear={clear}>
 *     <FilterSection label="Status">
 *       <FilterOption selected={...} onToggle={...}>In progress</FilterOption>
 *     </FilterSection>
 *   </FilterButton>
 */
export function FilterButton({ activeCount, onClear, label = 'Filter', title = 'Filters', width = 320, align = 'end', size = 'md', iconOnly = false, fillOnPhone = false, focusPanel = false, children }: {
  /** How many filters are on; shown on the button. */
  activeCount: number;
  /** Turns every filter off; shown in the panel while any is on. */
  onClear?: () => void;
  /** Compact action rows keep this label on phones. Use iconOnly for an all-icon group. */
  label?: string;
  /** The panel's heading. */
  title?: string;
  width?: number;
  align?: 'start' | 'end';
  /** Match the buttons and search field in a compact card header. */
  size?: 'sm' | 'md';
  /** Hide the label at every width. 'toolbar' matches adjacent IconButtons and overlays the count. */
  iconOnly?: boolean | 'toolbar';
  /** Fill an equal-width action row on phones and keep the label visible. */
  fillOnPhone?: boolean;
  /** Move keyboard focus to the portalled options and return it on dismissal. */
  focusPanel?: boolean;
  children: ReactNode;
}) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const active = activeCount > 0;
  const compact = size === 'sm';
  const trigger = useRef<HTMLButtonElement>(null);
  const enter = useCallback((panel: HTMLDivElement | null) => {
    panel?.querySelector<HTMLButtonElement>('button[aria-pressed]')?.focus({ preventScroll: true });
  }, []);
  const close = () => {
    setOpen(false);
    if (focusPanel) trigger.current?.focus({ preventScroll: true });
  };

  const name = active ? `${label}, ${activeCount} active` : label;
  const triggerProps = {
    ref: trigger,
    onClick: () => setOpen(!open),
    'aria-expanded': open,
    'aria-haspopup': 'dialog' as const,
  };

  return (
    <div ref={anchorRef} className={iconOnly === 'toolbar' ? 'relative flex shrink-0' : 'relative'}>
      {iconOnly === 'toolbar' ? (
        <IconButton {...triggerProps} size={size} label={name} icon={<Filter />} />
      ) : (
        <button
          {...triggerProps}
          type="button"
          aria-label={name}
          className={`flex items-center rounded-lg transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${fillOnPhone ? 'max-sm:w-full max-sm:justify-center' : ''} ${
            compact ? 'filter-trigger h-7 gap-1.5 px-2.5 text-xs font-medium' : 'h-9 gap-2 px-3 text-sm'
          } ${
            active
              ? `bg-brand-500/15 text-brand-300 ${compact ? 'inset-ring inset-ring-brand-500/30' : 'border border-brand-500/30'}`
              : 'liquid-glass text-zinc-300'
          }`}
        >
          <Filter size={compact ? 15 : 16} aria-hidden="true" className={!compact && fillOnPhone && active && !iconOnly ? 'max-sm:hidden' : undefined} />
          {!iconOnly && <span className={compact || fillOnPhone ? undefined : 'hidden sm:inline'}>{label}</span>}
          {active && !compact && <span className="rounded-full bg-brand-600 px-1.5 py-0.5 text-xs tabular-nums text-white">{activeCount}</span>}
        </button>
      )}

      {/* Compact filters stay the same width as the selection changes. */}
      {active && (compact || iconOnly === 'toolbar') && (
        <div aria-hidden="true" className="pointer-events-none absolute -top-1 -right-1 flex">
          <CountBadge count={activeCount} label={name} />
        </div>
      )}

      <Popover
        anchorRef={anchorRef}
        open={open}
        onClose={close}
        align={align}
        width={width}
        className="bg-surface-raised rounded-xl shadow-xl border border-white/[0.08] p-4 space-y-4"
      >
        <div ref={focusPanel ? enter : undefined} role="dialog" aria-label={title} className="space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium text-zinc-200">{title}</h3>
            {active && onClear && (
              <button
                type="button"
                onClick={() => { onClear(); if (focusPanel) close(); }}
                className="rounded text-xs text-brand-300 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                Clear all
              </button>
            )}
          </div>
          {children}
        </div>
      </Popover>
    </div>
  );
}

/** One group of options inside a FilterButton's panel. */
export function FilterSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label}>
      <p className="mb-2 text-xs font-medium text-zinc-400">{label}</p>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </div>
  );
}

/** One option inside a FilterSection: pressed when on. */
export function FilterOption({ selected, onToggle, children, className = '' }: {
  selected: boolean;
  onToggle: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onToggle}
      className={`inline-flex max-w-full items-center gap-1 rounded-full border px-2 py-1 text-left text-xs wrap-anywhere transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
        selected
          ? 'border-brand-500/30 bg-brand-500/15 text-brand-300'
          : 'border-white/10 bg-white/[0.03] text-zinc-400 hover:border-white/20'
      } ${className}`}
    >
      {children}
    </button>
  );
}
