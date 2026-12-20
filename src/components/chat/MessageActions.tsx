'use client';

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Copy, Quote, TextSelect } from 'lucide-react';
import { IconButton } from '@/components/ui/IconButton';
import { plainPreview } from '@/lib/chat/app-chat';

/**
 * What you can do with one message:
 * - In the quiet row under the message (MessageBubble's MetaRow), shown on
 *   hover or keyboard focus: Copy (its Markdown as written) and Quote (the
 *   whole message). Part of it: select the words (SelectionQuote). On a touch
 *   screen the newest answer keeps the row.
 * - On a touch screen, More or a long press on the message opens an action sheet from
 *   the bottom with the same actions, then Quote part (the message in a
 *   reader sheet where the phone's own selection works), and Cancel.
 */

export interface MessageAction {
  id: 'copy' | 'quote' | 'quote-part';
  label: string;
  icon: ReactNode;
  run: () => void;
}

/** A message's actions, in order. Quote part is for the long-press sheet only (a pointer selects words instead). */
export function messageActions({ onCopy, onQuote, onQuotePart }: { onCopy: () => void; onQuote?: () => void; onQuotePart?: () => void }): MessageAction[] {
  return [
    { id: 'copy', label: 'Copy', icon: <Copy />, run: onCopy },
    ...(onQuote ? [{ id: 'quote' as const, label: 'Quote', icon: <Quote />, run: onQuote }] : []),
    ...(onQuotePart ? [{ id: 'quote-part' as const, label: 'Quote part', icon: <TextSelect />, run: onQuotePart }] : []),
  ];
}

/** The message's actions as small icon buttons, in its meta row (which shows and hides them). Quote part stays in the long-press sheet. */
export function HoverActions({ actions }: { actions: MessageAction[] }) {
  return (
    <div role="toolbar" aria-label="Message actions" data-message-actions="" className="flex items-center">
      {actions.filter((action) => action.id !== 'quote-part').map((action) => (
        <IconButton key={action.id} size="sm" icon={action.icon as React.ReactElement<{ size?: number }>} label={action.label} onClick={action.run} />
      ))}
    </div>
  );
}

const LONG_PRESS_MS = 450;
const MOVE_CANCELS_PX = 10;

/** Long press on touch: returns the handlers for the bubble and whether the sheet is open. */
export function useLongPress(onPress: () => void) {
  const timer = useRef<number | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const opened = useRef(false);
  const cancel = () => { if (timer.current) window.clearTimeout(timer.current); timer.current = null; start.current = null; };
  useEffect(() => cancel, []);
  return {
    onTouchStart: (event: React.TouchEvent) => {
      cancel();
      if (event.touches.length !== 1) return;
      opened.current = false;
      const bubble = event.currentTarget;
      const touch = event.touches[0];
      start.current = { x: touch.clientX, y: touch.clientY };
      timer.current = window.setTimeout(() => {
        timer.current = null;
        opened.current = true;
        // WebKit can begin a range before the long press timer fires.
        const selection = document.getSelection();
        if (selection && !selection.isCollapsed && selection.containsNode(bubble, true)) selection.removeAllRanges();
        navigator.vibrate?.(10);
        onPress();
      }, LONG_PRESS_MS);
    },
    onTouchMove: (event: React.TouchEvent) => {
      const touch = event.touches[0];
      if (start.current && Math.hypot(touch.clientX - start.current.x, touch.clientY - start.current.y) > MOVE_CANCELS_PX) cancel();
    },
    onTouchEnd: (event: React.TouchEvent) => {
      // Lifting after a long press can synthesize a click on the sheet under the finger.
      if (opened.current && event.cancelable) event.preventDefault();
      opened.current = false;
      cancel();
    },
    onTouchCancel: cancel,
    // The browser's own long-press menu would cover the sheet.
    onContextMenu: (event: React.MouseEvent) => { if (window.matchMedia('(hover: none)').matches) event.preventDefault(); },
  };
}

/** The long-press action sheet: the message's first words, its actions, Cancel. Escape or a tap outside closes it. */
export function ActionSheet({ text, actions, onClose }: { text: string; actions: MessageAction[]; onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    sheet.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.key !== 'Tab' || !sheet.current) return;
      // Focus stays in the sheet while it is open.
      const buttons = [...sheet.current.querySelectorAll<HTMLButtonElement>('button')];
      const first = buttons[0];
      const last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('keydown', onKey, true); previous?.focus?.(); };
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-(--z-sheet) flex select-none items-end justify-center [-webkit-touch-callout:none]" role="presentation">
      <div className="absolute inset-0 animate-fadeIn bg-black/40" onClick={onClose} aria-hidden="true" />
      <div ref={sheet} role="dialog" aria-modal="true" aria-label="Message actions" className="chat-sheet-in relative max-h-[85dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl bg-surface-overlay px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-[var(--shadow-overlay)]">
        <div className="mx-auto mb-3 h-1 w-9 rounded-full bg-white/[0.16]" aria-hidden="true" />
        <p className="mb-2 line-clamp-2 px-2 text-xs text-zinc-400">{plainPreview(text)}</p>
        <div className="overflow-hidden rounded-xl bg-white/[0.04] ring-1 ring-inset ring-white/[0.06]">
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => { onClose(); action.run(); }}
              className="flex w-full items-center gap-3 border-b border-white/[0.05] px-4 py-3.5 text-left text-sm text-zinc-100 last:border-b-0 active:bg-white/[0.06] focus:outline-none focus-visible:bg-white/[0.06]"
            >
              <span className="text-zinc-400 [&>svg]:h-4 [&>svg]:w-4" aria-hidden="true">{action.icon}</span>
              {action.label}
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose} className="mt-2 w-full rounded-xl bg-white/[0.04] px-4 py-3.5 text-sm font-medium text-zinc-200 ring-1 ring-inset ring-white/[0.06] active:bg-white/[0.06] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
          Cancel
        </button>
      </div>
    </div>,
    document.body,
  );
}

/** The sheet's open state for one bubble. */
export function useActionSheet() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return { open, show: () => setOpen(true), close };
}
