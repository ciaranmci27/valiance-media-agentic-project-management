'use client';

import { mergeRefs } from './inputs/_shared';
import { useOverlayHost } from './OverlayScope';
import { useState, useRef, useEffect, useLayoutEffect, useCallback, type ReactNode, type RefObject } from 'react';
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
  /** `checked` marks one of several to choose from (role menuitemradio): choosing closes the menu. */
  oneOf?: boolean;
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
  align?: 'start' | 'end';
  /** A follow-up picker can use the same anchor and give focus back here. */
  triggerRef?: RefObject<HTMLButtonElement | null>;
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
 * the menu open, unless it is `oneOf` several.
 */
export function RowActionsMenu({ actions, label = 'Row actions', triggerClassName = '', icon, align = 'end', triggerRef: anchor }: RowActionsMenuProps) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0, maxHeight: 0 });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const overlayHost = useOverlayHost();
  const menuRef = useRef<HTMLDivElement>(null);

  const updatePosition = useCallback(() => {
    const menu = menuRef.current;
    if (!triggerRef.current || !menu) return;
    const rect = triggerRef.current.getBoundingClientRect();
    // The full list can grow while open, for example when List reveals grouping.
    const height = menu.scrollHeight + 2;
    const width = menu.offsetWidth;
    const below = window.innerHeight - rect.bottom - 12;
    const above = rect.top - 12;
    const openAbove = below < height && above > below;
    const maxHeight = Math.min(window.innerHeight - 16, openAbove ? above : below);
    const top = openAbove ? rect.top - Math.min(height, maxHeight) - 4 : rect.bottom + 4;
    const left = align === 'start' ? rect.left : rect.right - width;
    setPos({
      top: Math.max(8, Math.min(top, window.innerHeight - Math.min(height, maxHeight) - 8)),
      left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
      maxHeight,
    });
  }, [align]);

  useLayoutEffect(() => {
    if (open) updatePosition();
  }, [open, updatePosition, actions.length, label]);

  useEffect(() => {
    if (!open) return;
    const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? [])];
    items()[0]?.focus({ preventScroll: true });
    const onScroll = (event: Event) => {
      if (event.target !== menuRef.current) updatePosition();
    };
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
      list[next].focus();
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
        ref={mergeRefs(triggerRef, anchor)}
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
            className={`fixed z-(--z-popover) w-max max-w-[calc(100vw-1rem)] overflow-y-auto bg-surface-overlay rounded-lg shadow-[0_16px_48px_-12px_rgba(0,0,0,0.7)] border border-white/10 py-1 animate-scaleIn ${align === 'start' ? 'origin-top-left' : 'origin-top-right'}`}
            style={{ ...pos, minWidth: MENU_WIDTH }}
          >
            {actions.map((action) => [
              action.divider && <div key={`${action.label}-divider`} role="separator" className="my-1 border-t border-white/[0.06]" />,
              <button
                key={action.label}
                type="button"
                role={action.checked === undefined ? 'menuitem' : action.oneOf ? 'menuitemradio' : 'menuitemcheckbox'}
                aria-checked={action.checked}
                aria-disabled={action.disabled || undefined}
                tabIndex={-1}
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  if (action.disabled) return;
                  if (action.checked === undefined || action.oneOf) {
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
