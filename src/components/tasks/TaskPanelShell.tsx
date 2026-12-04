'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * The side panel a task opens in (and a new task's draft, and editing a
 * project, so the app has one slide-out): a backdrop, the
 * panel sliding in from the right with its header, a scrolling body and an
 * optional footer. Escape or a click on the backdrop closes it, and the page
 * behind holds still while it is open. An Escape a field inside already
 * handled (closing an adder) is marked defaultPrevented: React listens on
 * the document too, so stopPropagation cannot keep it from here. A dialog
 * open over the panel (a confirm, a file preview) takes the Escape for
 * itself: it listens after the panel does, so the panel steps aside.
 * `after` renders beside the panel, for dialogs that belong to it.
 *
 * `sheet` (the Ask panel): under 640px it is a full-height sheet with a grab
 * handle; dragging the handle or header down past SHEET_CLOSE_PX closes it,
 * less springs back. It also follows the on-screen keyboard (visualViewport),
 * so what sits at its bottom (a message box) stays above the keyboard.
 */
const SHEET_CLOSE_PX = 120;

export function TaskPanelShell({ labelledBy, header, footer, after, onClose, sheet = false, children }: {
  labelledBy: string;
  header: ReactNode;
  footer?: ReactNode;
  after?: ReactNode;
  onClose: () => void;
  sheet?: boolean;
  children: ReactNode;
}) {
  const backdropRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const [small, setSmall] = useState(false);
  const [viewport, setViewport] = useState<{ height: number; top: number } | null>(null);
  const [drag, setDrag] = useState(0);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  useEffect(() => {
    if (!sheet) return;
    const media = window.matchMedia('(max-width: 639px)');
    const vv = window.visualViewport;
    const update = () => {
      setSmall(media.matches);
      setViewport(media.matches && vv ? { height: vv.height, top: vv.offsetTop } : null);
    };
    update();
    media.addEventListener('change', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);
    return () => { media.removeEventListener('change', update); vv?.removeEventListener('resize', update); vv?.removeEventListener('scroll', update); };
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

  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      const dialogOver = [...document.querySelectorAll('[aria-modal="true"]')].some((el) => el !== dialogRef.current);
      if (!dialogOver) onClose();
    };
    document.addEventListener('keydown', handleEscape);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', handleEscape);
      document.body.style.overflow = 'unset';
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 flex justify-end" style={viewport ? { top: viewport.top, height: viewport.height, bottom: 'auto' } : undefined}>
      <div
        ref={backdropRef}
        className="absolute inset-0 bg-black/40 animate-fadeIn"
        onClick={(e) => e.target === backdropRef.current && onClose()}
      />

      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
        className={`relative w-full sm:w-[480px] bg-surface-raised shadow-2xl flex flex-col overflow-hidden ${sheet && small ? 'animate-sheetIn rounded-t-2xl mt-2' : 'animate-slideIn'}`}
        style={drag ? { transform: `translateY(${drag}px)`, transition: 'none' } : sheet && small ? { transition: 'transform 0.2s ease-out' } : undefined}
      >
        {grab ? (
          <div {...grab} className="touch-none">
            <div className="flex justify-center pt-2" aria-hidden="true"><span className="h-1 w-9 rounded-full bg-white/[0.16]" /></div>
            {header}
          </div>
        ) : header}
        <div className="flex-1 overflow-y-auto">{children}</div>
        {footer}
      </div>

      {after}

      <style jsx>{`
        @keyframes fadeIn {
          from {
            opacity: 0;
          }
          to {
            opacity: 1;
          }
        }
        @keyframes slideIn {
          from {
            transform: translateX(100%);
          }
          to {
            transform: translateX(0);
          }
        }
        .animate-fadeIn {
          animation: fadeIn 0.2s ease-out;
        }
        .animate-slideIn {
          animation: slideIn 0.25s ease-out;
        }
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
          .animate-fadeIn,
          .animate-slideIn,
          .animate-sheetIn {
            animation: none;
          }
        }
      `}</style>
    </div>
  );
}
