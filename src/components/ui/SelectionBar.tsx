'use client';

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { CloudOff, X } from 'lucide-react';
import { Checkbox } from '@/components/ui/inputs/Checkbox';
import { IconButton } from '@/components/ui/IconButton';
import { useBottomInset } from '@/components/ui/panel-stack';

/**
 * Select mode for a list of things to decide (an agent's suggestions, task
 * suggestions in review): a checkbox per row, and this bar pinned to the
 * bottom of the list's scroll area with the count, Select all, the list's
 * own bulk actions and a way out. One bar everywhere a list offers it, so
 * selecting reads the same on every screen.
 *
 * - `useSelectMode` holds the selection: a click toggles, Shift+click
 *   selects the range from the last click, Escape leaves select mode, and
 *   ids that leave the list (handled meanwhile) drop out of it.
 * - Offline, the bar says the actions will wait for the connection.
 */
export function SelectionBar({ count, total, onSelectAll, onExit, offline = false, children, label = 'Selection' }: {
  count: number;
  total: number;
  /** Selects every row, or clears them all once every row is selected. */
  onSelectAll: () => void;
  /** Leaves select mode (Escape does the same). */
  onExit: () => void;
  /** Actions made now wait for the connection: says so. */
  offline?: boolean;
  /** The bulk actions, primary last ("Skip 3", "Add 3"). */
  children: ReactNode;
  /** The bar's accessible name. */
  label?: string;
}) {
  const all = total > 0 && count === total;
  // Pinned 12px above the screen's bottom: the floating Ask button and toasts rise above it.
  const ref = useRef<HTMLDivElement>(null);
  useBottomInset(ref, true, 12);
  return (
    <div
      ref={ref}
      role="toolbar"
      aria-label={label}
      className="sticky bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] z-(--z-sticky) mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-white/10 bg-surface-overlay px-3 py-2 shadow-overlay motion-safe:animate-fadeIn"
    >
      <Checkbox
        size="sm"
        checked={all}
        indeterminate={count > 0 && !all}
        onChange={onSelectAll}
        ariaLabel={all ? 'Clear the selection' : `Select all ${total}`}
        label={<span className="text-xs text-zinc-300">{count ? `${count} selected` : 'Select all'}</span>}
      />
      {offline && (
        <span className="inline-flex items-center gap-1 text-[11px] text-zinc-400">
          <CloudOff size={12} aria-hidden="true" />
          Offline: saved here until you reconnect
        </span>
      )}
      <span className="ml-auto flex flex-wrap items-center justify-end gap-1.5">
        {children}
        <IconButton size="sm" label="Done selecting" icon={<X size={14} aria-hidden="true" />} onClick={onExit} />
      </span>
    </div>
  );
}

/** A row's checkbox in select mode: Space toggles it; Shift+click selects the range. */
export function SelectCheckbox({ checked, label, onToggle, className = '' }: {
  checked: boolean;
  /** What the row is, for its accessible name ("Select: Send the size chart"). */
  label: string;
  onToggle: (range: boolean) => void;
  className?: string;
}) {
  // The change event has no Shift key, and a click on the label reaches the
  // input without it: the pointer press before it has the real modifiers.
  const shift = useRef(false);
  return (
    <span
      className={`inline-flex select-none ${className}`}
      onPointerDownCapture={(event) => { shift.current = event.shiftKey; }}
      onKeyDownCapture={() => { shift.current = false; }}
    >
      <Checkbox
        size="sm"
        checked={checked}
        ariaLabel={`Select: ${label}`}
        onChange={() => { onToggle(shift.current); shift.current = false; }}
      />
    </span>
  );
}

export interface SelectMode {
  active: boolean;
  start: () => void;
  exit: () => void;
  selected: ReadonlySet<string>;
  /** The selected ids still in the list, in list order. */
  chosen: string[];
  isSelected: (id: string) => boolean;
  /** Toggles one row; with range, every row from the last one clicked takes its new state. */
  toggle: (id: string, range?: boolean) => void;
  /** Selects every row, or none once all are. */
  toggleAll: () => void;
  clear: () => void;
}

/**
 * The selection for one list, ids in the order they show. `onEnter` is the
 * list's main bulk action: Enter on a row's checkbox runs it.
 */
export function useSelectMode(ids: readonly string[], options: { onEnter?: () => void } = {}): SelectMode {
  const [active, setActive] = useState(false);
  const onEnter = useRef(options.onEnter);
  useEffect(() => { onEnter.current = options.onEnter; });
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const exit = useCallback(() => {
    setActive(false);
    setPicked(new Set());
    anchor.current = null;
  }, []);
  const start = useCallback(() => setActive(true), []);
  useEffect(() => {
    if (!active) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const target = event.target as HTMLElement | null;
      if (event.key === 'Enter' && target instanceof HTMLInputElement && target.type === 'checkbox' && target.closest('[data-select-list]') && onEnter.current) {
        event.preventDefault();
        onEnter.current();
        return;
      }
      if (event.key !== 'Escape') return;
      // A dialog or menu open over the list closes first.
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      exit();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active, exit]);
  const idKey = ids.join('|');
  const chosen = useMemo(() => ids.filter((id) => picked.has(id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- keyed on the ids' content, not the array
    [idKey, picked]);
  const toggle = useCallback((id: string, range = false) => {
    // Read now: the updater runs later, after the anchor has moved to this row.
    const from = range && anchor.current ? ids.indexOf(anchor.current) : -1;
    const to = ids.indexOf(id);
    setPicked((prev) => {
      const next = new Set(prev);
      const on = !prev.has(id);
      if (from >= 0 && to >= 0) {
        const [a, b] = from < to ? [from, to] : [to, from];
        for (const each of ids.slice(a, b + 1)) {
          if (on) next.add(each);
          else next.delete(each);
        }
      } else if (on) next.add(id);
      else next.delete(id);
      return next;
    });
    anchor.current = id;
  }, [ids]);
  const toggleAll = useCallback(() => {
    setPicked((prev) => (ids.length > 0 && ids.every((id) => prev.has(id)) ? new Set() : new Set(ids)));
  }, [ids]);
  const clear = useCallback(() => setPicked(new Set()), []);
  const isSelected = useCallback((id: string) => picked.has(id), [picked]);
  return { active, start, exit, selected: picked, chosen, isSelected, toggle, toggleAll, clear };
}
