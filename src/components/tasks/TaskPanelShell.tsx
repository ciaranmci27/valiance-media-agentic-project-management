'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft } from 'lucide-react';
import { focusPanelRegion, panelFocusTarget, usePanel } from '@/components/ui/panel-stack';
import type { PanelKind } from '@/lib/panels';

/**
 * The side panel a record opens in (a task, a section, a new task's
 * draft, the Ask chat): the panel sliding in from the right with its header,
 * a scrolling body and an optional footer. It joins the panel stack
 * (`@/components/ui/panel-stack`), which owns the backdrop, the scroll lock,
 * Escape, focus and what shows side by side: from 1024px a chat and a record
 * sit side by side; narrower, the top panel shows a back control naming the
 * one under it. An Escape a field inside already handled (closing an adder)
 * is marked defaultPrevented and left alone. `after` renders beside the
 * panel, for dialogs that belong to it.
 *
 * `kind`: 'record' (the default: a task, section or other record),
 * 'chat' (the Ask panel) or 'form'. `name` is what a back control on the
 * panel above calls this one ("Chat with Atlas"); left out, its heading.
 *
 * `mode="docked"` (AI > Chats' peek, rendered into `PanelDock`) renders in
 * place as a labelled complementary region: no backdrop, focus trap or
 * scroll lock, and not part of the stack.
 *
 * `sheet` (the Ask panel): under 640px it is a full-height sheet with a grab
 * handle; dragging the handle or header down past SHEET_CLOSE_PX closes it,
 * less springs back. It also follows the on-screen keyboard (visualViewport),
 * so what sits at its bottom (a message box) stays above the keyboard.
 */
const SHEET_CLOSE_PX = 120;

export function TaskPanelShell({ labelledBy, header, footer, after, onClose, sheet = false, kind = 'record', name, mode = 'overlay', dockClassName = 'w-(--panel-width) flex-shrink-0', children }: {
  labelledBy: string;
  header: ReactNode;
  footer?: ReactNode;
  after?: ReactNode;
  onClose: () => void;
  sheet?: boolean;
  kind?: PanelKind;
  name?: string;
  mode?: 'overlay' | 'docked';
  /** The docked region's width: the side panel width by default; the docked Ask panel fills its resizable frame. */
  dockClassName?: string;
  children: ReactNode;
}) {
  const panel = usePanel({ kind, labelledBy, name, onClose, enabled: mode === 'overlay' });
  const dialogRef = useRef<HTMLDivElement>(null);
  const [small, setSmall] = useState(false);
  const [viewport, setViewport] = useState<{ height: number; top: number; coveredBottom: number } | null>(null);
  const [drag, setDrag] = useState(0);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  useEffect(() => {
    if (!sheet) return;
    const media = window.matchMedia('(max-width: 639px)');
    const vv = window.visualViewport;
    const update = () => {
      setSmall(media.matches);
      setViewport(vv && (media.matches || vv.height < window.innerHeight) ? {
        height: vv.height,
        top: vv.offsetTop,
        coveredBottom: Math.max(0, window.innerHeight - vv.offsetTop - vv.height),
      } : null);
    };
    update();
    media.addEventListener('change', update);
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => {
      media.removeEventListener('change', update);
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, [sheet]);
  // A press on the handle or header becomes a drag once it moves; a drag never also clicks what it started on.
  const [dragged, setDragged] = useState(false);
  const grab = sheet && small ? {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      if ((e.target as HTMLElement).closest('input, textarea, [role="menu"]')) return;
      setDragFrom(e.clientY);
      setDragged(false);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      if (dragFrom === null) return;
      const dy = Math.max(0, e.clientY - dragFrom);
      if (!dragged && dy < 8) return;
      if (!dragged) { setDragged(true); e.currentTarget.setPointerCapture(e.pointerId); }
      setDrag(dy);
    },
    onPointerUp: () => {
      if (dragFrom === null) return;
      setDragFrom(null);
      if (drag > SHEET_CLOSE_PX) onClose();
      else setDrag(0);
    },
    onPointerCancel: () => { setDragFrom(null); setDrag(0); setDragged(false); },
    onClickCapture: (e: React.MouseEvent) => { if (dragged) { e.preventDefault(); e.stopPropagation(); setDragged(false); } },
  } : null;

  // Opening takes focus: the panel's own autofocus if it has one, else the
  // panel's labelled region itself (never its title field), so a screen
  // reader announces the panel and Tab goes to its first control.
  const slot = panel.slot;
  useEffect(() => {
    if (!slot) return;
    const frame = requestAnimationFrame(() => {
      const target = panelFocusTarget(slot, document.activeElement);
      if (target) focusPanelRegion(target);
    });
    return () => cancelAnimationFrame(frame);
  }, [slot]);

  if (mode === 'docked') {
    return (
      <section role="complementary" aria-labelledby={labelledBy} className={`flex h-full ${dockClassName} flex-col overflow-hidden border-l border-white/[0.06] bg-surface-raised`}>
        {header}
        <div className="flex-1 overflow-y-auto">{children}</div>
        {footer}
        {after}
      </section>
    );
  }
  if (!slot) return null;

  const asSheet = sheet && small;
  const width = panel.paired && kind === 'chat' ? 'sm:w-[420px]' : 'sm:w-(--panel-width)';
  // Paint all the way behind the translucent keyboard toolbar. Padding keeps
  // the usable content inside the visual viewport even while iOS pans it.
  const sheetFrame = viewport ? {
    ...(asSheet ? {
      position: 'fixed' as const, left: 0, right: 0,
      top: `calc(${viewport.top + 8}px + env(safe-area-inset-top, 0px))`,
      height: `calc(${viewport.height + viewport.coveredBottom - 8}px - env(safe-area-inset-top, 0px))`,
    } : { top: viewport.top, height: viewport.height + viewport.coveredBottom }),
    paddingBottom: viewport.coveredBottom,
    '--sheet-covered-bottom': `${viewport.coveredBottom}px`,
  } : undefined;
  const back = panel.back ? (
    <button
      type="button"
      onClick={panel.back.onBack}
      aria-label={`Back to ${panel.back.label}`}
      className="flex min-w-0 max-w-full items-center gap-1.5 self-start px-5 pt-3 text-xs font-medium text-zinc-400 transition-colors hover:text-white focus:outline-none focus-visible:text-white focus-visible:underline"
    >
      <ArrowLeft size={14} aria-hidden="true" className="flex-shrink-0" />
      <span className="truncate">{panel.back.label}</span>
    </button>
  ) : null;

  return createPortal(
    <>
      <div
        ref={dialogRef}
        className={`relative flex w-full flex-col overflow-hidden bg-surface-raised shadow-2xl sm:border-l sm:border-white/[0.08] ${width} ${asSheet ? 'animate-sheetIn rounded-t-2xl' : 'h-full panel-in'} ${asSheet ? sheetFrame ? '' : 'mt-[calc(0.5rem+env(safe-area-inset-top,0px))]' : 'pt-[env(safe-area-inset-top,0px)]'} ${sheet ? '' : 'pb-[env(safe-area-inset-bottom,0px)]'} max-sm:pl-[env(safe-area-inset-left,0px)] pr-[env(safe-area-inset-right,0px)]`}
        style={{ ...sheetFrame, ...(drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : asSheet ? { transition: 'transform 0.2s ease-out' } : null) }}
      >
        {grab ? (
          <div {...grab} className="touch-none">
            <div className="flex justify-center pt-2" aria-hidden="true"><span className="h-1 w-9 rounded-full bg-white/[0.16]" /></div>
            {back}
            {header}
          </div>
        ) : <>{back}{header}</>}
        <div className="flex-1 overflow-y-auto">{children}</div>
        {footer}
      </div>

      {after}

      <style jsx>{`
        @keyframes sheetIn {
          from {
            transform: translateY(100%);
          }
          to {
            transform: translateY(0);
          }
        }
        .animate-sheetIn {
          animation: sheetIn 0.28s cubic-bezier(0.22, 1, 0.36, 1);
        }
        @media (prefers-reduced-motion: reduce) {
          .animate-sheetIn {
            animation: none;
          }
        }
      `}</style>
    </>,
    slot,
  );
}
