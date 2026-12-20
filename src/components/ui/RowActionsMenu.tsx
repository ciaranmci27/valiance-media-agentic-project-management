'use client';

import { useOverlayHost } from './OverlayScope';
import { useState, useRef, useEffect, useCallback, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, MoreHorizontal } from 'lucide-react';

export interface RowAction {
  label: string;
  icon?: ReactNode;
  onClick: () => void;
  variant?: 'default' | 'danger' | 'success';
  /** Draw a separator above this action, to group related actions. */
  divider?: boolean;
  /**
   * A setting that turns on and off (role menuitemcheckbox): a check on the
   * right when on, and choosing it keeps the menu open so the change shows.
   */
  checked?: boolean;
  /** One short line under the label, in smaller grey text. */
  description?: string;
  /**
   * Not possible right now: shown muted and does nothing when chosen; its
   * description says why. It stays focusable so the reason is read out.
   */
  disabled?: boolean;
}

interface RowActionsMenuProps {
  actions: RowAction[];
  /** Accessible label for the trigger, e.g. "Actions for Jane Doe" */
  label?: string;
  /** Extra trigger classes, e.g. to reveal it only on hover or focus. */
  triggerClassName?: string;
  /** The trigger's icon; vertical dots by default (a toolbar uses horizontal ones). */
  icon?: ReactNode;
}

const MENU_WIDTH = 176;

/**
 * A "..." trigger that opens a dropdown menu rendered through a portal, so it
 * never gets clipped by a table's overflow container. Used for per-row actions
 * (edit / delete / convert, etc.).
 * Keyboard: opening moves focus to the first item; Up and Down move between
 * items (wrapping), Home and End go to the first and last; Escape or Tab
 * closes it and returns focus to the trigger, as choosing an item does.
 * A checkbox item (`checked`) toggles on Enter, Space or a click and keeps
 * the menu open.
 */
export function RowActionsMenu({ actions, label = 'Row actions', triggerClassName = '', icon }: RowActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const overlayHost = useOverlayHost();
  const menuRef = useRef<HTMLDivElement>(null);

  const estHeight = actions.length * 40 + actions.filter(a => a.divider).length * 9 + actions.filter(a => a.description).length * 32 + 8;

  const updatePosition = useCallback(() => {
    if (!triggerRef.current) return;
    const rect = triggerRef.current.getBoundingClientRect();
    // The menu's real size once drawn (a description can make it wider than the minimum).
    const height = menuRef.current?.offsetHeight || estHeight;
    const width = menuRef.current?.offsetWidth || MENU_WIDTH;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openAbove = spaceBelow < height && rect.top > height;
    setPos({
      top: openAbove ? rect.top - height - 4 : rect.bottom + 4,
      left: Math.max(8, rect.right - width),
    });
  }, [estHeight]);

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"], [role="menuitemcheckbox"]') ?? [])];
    items()[0]?.focus({ preventScroll: true });
    const onScroll = () => updatePosition();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      const list = items();
      if (list.length === 0) return;
      const at = list.indexOf(document.activeElement as HTMLElement);
      let next: number;
      switch (e.key) {
        case 'ArrowDown': next = at < 0 ? 0 : (at + 1) % list.length; break;
        case 'ArrowUp': next = at < 0 ? list.length - 1 : (at - 1 + list.length) % list.length; break;
        case 'Home': next = 0; break;
        case 'End': next = list.length - 1; break;
        default: return;
      }
      e.preventDefault();
      e.stopPropagation();
      list[next].focus({ preventScroll: true });
    };
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, updatePosition]);

  const variantClass = (variant?: RowAction['variant']) => {
    switch (variant) {
      case 'danger': return 'text-red-400 hover:bg-red-500/10';
      case 'success': return 'text-emerald-400 hover:bg-emerald-500/10';
      default: return 'text-zinc-200 hover:bg-white/[0.06]';
    }
  };

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(v => !v); }}
        className={`p-1.5 rounded-lg text-zinc-400 hover:text-white hover:bg-white/[0.06] transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1 focus-visible:ring-offset-[var(--color-surface)] ${triggerClassName}`}
      >
        {icon ?? <MoreHorizontal size={16} />}
      </button>

      {open && createPortal(
        <>
          {/* data-row-actions: a Popover holding this menu ignores clicks here. */}
          <div
            data-row-actions=""
            className="fixed inset-0 z-(--z-popover) cursor-default"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen(false); }}
          />
          <div
            ref={menuRef}
            data-row-actions=""
            role="menu"
            aria-label={label}
            className="fixed z-(--z-popover) bg-surface-overlay rounded-lg shadow-[0_16px_48px_-12px_rgba(0,0,0,0.7)] border border-white/10 py-1 animate-scaleIn origin-top-right"
            style={{ top: pos.top, left: pos.left, minWidth: MENU_WIDTH }}
          >
            {actions.map((action) => [
              action.divider && <div key={`${action.label}-divider`} role="separator" className="my-1 border-t border-white/[0.06]" />,
              <button
                key={action.label}
                type="button"
                role={action.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={action.checked}
                aria-disabled={action.disabled || undefined}
                tabIndex={-1}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (action.disabled) return;
                  if (action.checked === undefined) {
                    setOpen(false);
                    triggerRef.current?.focus();
                  }
                  action.onClick();
                }}
                className={`w-full flex gap-2 px-3 py-2 text-left text-sm transition-colors focus:outline-none focus-visible:bg-white/[0.06] ${action.description ? 'items-start' : 'items-center'} ${action.disabled ? 'cursor-not-allowed text-zinc-500' : variantClass(action.variant)}`}
              >
                {action.icon && <span className={`flex flex-shrink-0 ${action.description ? 'h-5 items-center' : ''}`}>{action.icon}</span>}
                <span className="min-w-0 flex-1">
                  {action.label}
                  {action.description && <span className="mt-0.5 block max-w-56 text-xs text-zinc-400">{action.description}</span>}
                </span>
                {action.checked !== undefined && (
                  <Check size={14} aria-hidden="true" className={`flex-shrink-0 text-brand-400 ${action.description ? 'mt-[3px]' : ''} ${action.checked ? '' : 'invisible'}`} />
                )}
              </button>,
            ])}
          </div>
        </>,
        overlayHost ?? document.body,
      )}
    </>
  );
}
