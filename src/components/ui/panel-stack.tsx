'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import { layoutPanels, lockPageScroll, PANEL_DOCK_PX, type PanelKind, type PanelLayout } from '@/lib/panels';

/**
 * The panel stack: every right-side panel in the app, in one place.
 *
 * Contract (DESIGN.md, "Panels and layers"):
 * - `<PanelRoot />` is mounted once, in the app shell after `<main>`. It is
 *   the single `role="dialog" aria-modal="true"` container while any panel is
 *   open, labelled by the top panel's heading, with one backdrop, one counted
 *   scroll lock and one Escape handler. Nothing renders when the stack is
 *   empty.
 * - A panel joins with `usePanel({ kind, labelledBy, name, onClose })` and
 *   portals into the slot it gets back (`TaskPanelShell` does this; nothing
 *   else should). DOM order in the root is stack order: the newest is on top.
 *   Each slot is a labelled region (`role="region"`), never its own dialog.
 *   No panel sets a z-index of its own.
 * - Layout is `layoutPanels` (`src/lib/panels.ts`): from 1024px a chat and a
 *   record show side by side (record at the right edge, chat left of it);
 *   narrower, only the top panel shows and gets a back control naming the
 *   panel under it. Hidden panels stay mounted (draft, scroll intact).
 * - Escape: an Escape already handled inside (`defaultPrevented`: menus,
 *   search, popovers) is left alone; a dialog open over the stack (`Modal`,
 *   `ConfirmDialog`, a sheet) takes it first. Otherwise it closes the visible
 *   panel that holds focus, else the top panel. Never more than one.
 * - Focus: a panel takes focus when it opens (its own autofocus, else the
 *   panel's labelled region itself, never a field, so Tab goes on to its
 *   first control); Tab stays inside the visible panels; on close focus returns to
 *   the element that opened it, else to the panel now on top.
 * - `closeTopPanel()` closes the top panel from anywhere.
 * - The Ask panel docked beside the page (from 1280px, `[data-ask-dock]`,
 *   AskPanel.tsx) is not in the stack: the root starts left of it
 *   (`--ask-dock` on `<html>`), so a record opens beside it, Tab moves
 *   between the two, and Escape with focus in the dock is the dock's own.
 * - `<PanelDock />` is the docked peek slot (AI > Chats); `useDockSlot()`
 *   returns it while mounted and the viewport is at least 1280px, else null
 *   (render into the overlay stack instead).
 * - `useDialogOpen(open)` (Modal, ConfirmDialog) and `useLayers()` let the
 *   floating Ask button hide while anything covers the page.
 * - `useBottomInset(ref, active, gap)`: a bar pinned to the screen's bottom
 *   (SaveBar, SelectionBar) publishes its height as `--bottom-inset` on
 *   `<html>` (the largest wins), so the Ask button and toasts sit above it.
 *
 * The z scale lives in globals.css (`--z-sticky` to `--z-tooltip`); use it
 * as `z-(--z-panel)`. `npm run check:design` bans raw z-50 and up.
 */

interface PanelEntry {
  id: string;
  kind: PanelKind;
  labelledBy: string;
  /** What a back control calls this panel ("Chat with Atlas"); else its heading's text. */
  name?: string;
  onClose: () => void;
  opener: HTMLElement | null;
  slot: HTMLDivElement | null;
}

let entries: PanelEntry[] = [];
let dialogs = 0;
let dock: HTMLElement | null = null;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const getEntries = () => entries;

/** Patches one entry; the list keeps its identity when nothing changed (useSyncExternalStore compares it). */
function update(id: string, patch: Partial<PanelEntry>) {
  const index = entries.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  const entry = entries[index];
  const keys = Object.keys(patch) as (keyof PanelEntry)[];
  if (keys.every((key) => entry[key] === patch[key])) return;
  entries = entries.with(index, { ...entry, ...patch });
  emit();
}

/** Closes the panel on top of the stack. */
export function closeTopPanel() {
  entries[entries.length - 1]?.onClose();
}

function subscribeWidth(listener: () => void) {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}
/** The viewport's width, live (0 on the server). */
export function useViewportWidth(): number {
  return useSyncExternalStore(subscribeWidth, () => window.innerWidth, () => 0);
}

const isUsable = (el: HTMLElement | null): el is HTMLElement =>
  !!el && el !== document.body && el.isConnected && !el.closest('[inert]') && !el.matches(':disabled');

/** Focus a panel: its labelled region, never a field in it. */
function focusPanel(entry: PanelEntry | undefined) {
  if (entry?.slot) focusPanelRegion(entry.slot);
}

type Focusable = { contains(node: unknown): boolean };
/**
 * Where focus goes when a panel opens: nowhere when focus is already inside
 * it (its own autofocus field), else the panel itself (the labelled region),
 * never a field in it, so an editable title shows no input outline, a
 * screen reader announces the panel, and Tab goes to its first control.
 */
export function panelFocusTarget<T extends Focusable>(panel: T, active: unknown): T | null {
  return active && panel.contains(active) ? null : panel;
}

/** Focuses a panel's labelled region (made focusable with tabindex -1). */
export function focusPanelRegion(region: HTMLElement) {
  if (!region.hasAttribute('tabindex')) region.setAttribute('tabindex', '-1');
  region.focus({ preventScroll: true });
}

export interface PanelPlacement {
  /** The slot to portal into; null until the root has drawn it (or with no PanelRoot). */
  slot: HTMLDivElement | null;
  visible: boolean;
  /** A chat shown beside a record. */
  paired: boolean;
  mode: PanelLayout['mode'];
  /** Only the top panel shows and another is under it: its name and how to return to it. */
  back: { label: string; onBack: () => void } | null;
  /** This panel is the top of the stack. */
  top: boolean;
}

/**
 * Joins the panel stack while mounted (and `enabled`). Returns where to
 * render. The stack keeps the latest `onClose` and `name` without
 * re-registering.
 */
export function usePanel({ kind, labelledBy, name, onClose, enabled = true }: {
  kind: PanelKind;
  labelledBy: string;
  name?: string;
  onClose: () => void;
  enabled?: boolean;
}): PanelPlacement {
  const id = useId();
  const closeRef = useRef(onClose);
  useLayoutEffect(() => { closeRef.current = onClose; }, [onClose]);
  const close = useCallback(() => closeRef.current(), []);

  useLayoutEffect(() => {
    if (!enabled) return;
    const active = document.activeElement as HTMLElement | null;
    entries = [...entries, { id, kind, labelledBy, name, onClose: close, opener: isUsable(active) ? active : null, slot: null }];
    emit();
    return () => {
      const gone = entries.find((entry) => entry.id === id);
      entries = entries.filter((entry) => entry.id !== id);
      emit();
      // After the panel has left the page: if focus went with it, give it back.
      requestAnimationFrame(() => {
        const now = document.activeElement as HTMLElement | null;
        // Focus still somewhere real (and not behind the panels left open): leave it.
        if (now && now !== document.body && now.isConnected && (entries.length === 0 || now.closest('[data-panel-root]'))) return;
        // The opener, unless it sits behind panels still open (then the panel now on top).
        const opener = gone?.opener ?? null;
        const behind = entries.length > 0 && !!opener && !opener.closest('[data-panel-root]');
        if (isUsable(opener) && !behind) { opener.focus({ preventScroll: true }); return; }
        focusPanel(entries[entries.length - 1]);
      });
    };
    // kind and labelledBy are fixed for a panel's life; a change re-registers it.
  }, [enabled, id, kind, labelledBy, close]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => { if (enabled) update(id, { name }); }, [enabled, id, name]);

  const list = useSyncExternalStore(subscribe, getEntries, getEntries);
  const width = useViewportWidth();
  const self = list.find((entry) => entry.id === id);
  const layout = layoutPanels(list, width);
  const under = layout.backTo ? list.find((entry) => entry.id === layout.backTo) : undefined;
  const isTop = list[list.length - 1]?.id === id;
  const back = isTop && under ? {
    label: under.name ?? (typeof document !== 'undefined' ? document.getElementById(under.labelledBy)?.textContent?.trim() : '') ?? '',
    onBack: closeTopPanel,
  } : null;
  return {
    slot: self?.slot ?? null,
    visible: layout.visible.includes(id),
    paired: layout.paired && layout.visible.includes(id),
    mode: layout.mode,
    back: back ? { ...back, label: back.label || 'Back' } : null,
    top: isTop,
  };
}

const TABBABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"]), [contenteditable="true"]';

/**
 * Where Tab goes inside the open panels, or null to let the browser move it:
 * from the last control to the first, from the first (or from a panel's own
 * region, where opening puts focus) back to the last, and from anywhere
 * outside the panels into them.
 */
export function trapTarget<T>(items: readonly T[], active: T | null, shift: boolean, insidePanels: boolean): T | null {
  if (items.length === 0) return null;
  const first = items[0];
  const last = items[items.length - 1];
  if (!insidePanels) return shift ? last : first;
  const onItem = active !== null && items.includes(active);
  if (shift) return active === first || !onItem ? last : null;
  return active === last ? first : null;
}

/** The Ask panel docked beside the page (AskPanel.tsx): outside the stack, never inert, part of the Tab loop. */
const ASK_DOCK = '[data-ask-dock]';

/** The page's own chrome, made inert behind open panels: its main column and the sidebar. */
const PAGE_BEHIND = 'main, aside';

/** The one container every side panel renders into. Mounted once in the app shell. */
export function PanelRoot() {
  const list = useSyncExternalStore(subscribe, getEntries, getEntries);
  const width = useViewportWidth();
  const rootRef = useRef<HTMLDivElement>(null);
  const open = list.length > 0;

  // One scroll lock for the whole stack.
  useEffect(() => (open ? lockPageScroll() : undefined), [open]);

  // One Escape handler, on window so it runs after everything inside had its turn.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || entries.length === 0) return;
      const root = rootRef.current;
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((el) => el !== root)) return;
      const layout = layoutPanels(entries, window.innerWidth);
      const active = document.activeElement;
      // Focus in the docked Ask panel: its own Escape handler closes it.
      if (active?.closest(ASK_DOCK)) return;
      const focused = entries.find((entry) => layout.visible.includes(entry.id) && !!active && !!entry.slot?.contains(active));
      event.preventDefault();
      (focused ?? entries[entries.length - 1]).onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // Tab and Shift+Tab stay inside the visible panels. A native listener on
  // the document: panels are portaled from other React trees (the peek host,
  // the Ask host), so React's own bubbling never reaches this component.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      const root = rootRef.current;
      if (event.key !== 'Tab' || event.defaultPrevented || !root) return;
      // A dialog over the stack keeps its own trap.
      if ([...document.querySelectorAll('[aria-modal="true"]')].some((el) => el !== root)) return;
      // The docked Ask panel sits beside the open panels, so it is part of the loop (it comes first, on the left).
      const dockEl = document.querySelector<HTMLElement>(ASK_DOCK);
      const scopes = dockEl ? [dockEl, root] : [root];
      const items = scopes.flatMap((scope) => [...scope.querySelectorAll<HTMLElement>(TABBABLE)])
        .filter((el) => !el.closest('[inert]') && el.getClientRects().length > 0);
      const active = document.activeElement as HTMLElement | null;
      const inside = !!active && scopes.some((scope) => scope.contains(active));
      const target = trapTarget(items, active, event.shiftKey, inside);
      if (target) { event.preventDefault(); target.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  // The page behind is inert while the stack is open (it is modal): no
  // focus, clicks or screen reader browsing behind the panels. The docked
  // peek on AI > Chats is not in the stack, so it never makes the page inert.
  useEffect(() => {
    if (!open) return;
    const behind = [...document.querySelectorAll<HTMLElement>(PAGE_BEHIND)]
      .filter((el) => !el.closest('[data-panel-root]') && !el.inert);
    for (const el of behind) el.inert = true;
    return () => { for (const el of behind) el.inert = false; };
  }, [open]);

  const setSlot = useCallback((id: string) => (el: HTMLDivElement | null) => {
    if (el) update(id, { slot: el });
  }, []);

  if (!open) return null;
  const layout = layoutPanels(list, width || 1440);
  const top = list[list.length - 1];

  return (
    <div
      ref={rootRef}
      data-panel-root=""
      role="dialog"
      aria-modal="true"
      aria-labelledby={top.labelledBy}
      className="fixed inset-0 z-(--z-panel)"
      // Starts left of the docked Ask panel, so the chat stays visible and usable beside a record.
      style={{ right: 'var(--ask-dock, 0px)' }}
    >
      {/* A light dim, never a blur: the page stays readable behind a side panel. */}
      <div className="absolute inset-0 bg-black/25 animate-fadeIn" onClick={() => closeTopPanel()} />
      <div className="pointer-events-none absolute inset-0 flex justify-end">
        {list.map((entry) => {
          const shown = layout.visible.includes(entry.id);
          return (
            <div
              key={entry.id}
              ref={setSlot(entry.id)}
              data-panel-slot={entry.kind}
              tabIndex={-1}
              role="region"
              aria-labelledby={entry.labelledBy}
              inert={!shown}
              aria-hidden={shown ? undefined : true}
              style={shown ? { order: layout.visible.indexOf(entry.id) } : undefined}
              className={shown
                ? 'pointer-events-auto relative flex h-full max-sm:w-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500'
                : 'invisible absolute inset-y-0 right-0 flex max-sm:w-full'}
            />
          );
        })}
      </div>
    </div>
  );
}

// ── The docked peek slot (AI > Chats) ───────────────────────────────────

const subscribeDock = subscribe;
const getDock = () => dock;

/** Where a docked record peek renders on AI > Chats: a slot in the page, empty and space-free until something renders into it. */
export function PanelDock({ className = '' }: { className?: string }) {
  const ref = useCallback((el: HTMLDivElement | null) => {
    if (el) { dock = el; emit(); }
    else if (dock) { dock = null; emit(); }
  }, []);
  return <div ref={ref} data-panel-dock="" className={`empty:hidden ${className}`} />;
}

/** The dock to render a record peek into, while one is mounted and the viewport is at least 1280px; else null. */
export function useDockSlot(): HTMLElement | null {
  const el = useSyncExternalStore(subscribeDock, getDock, () => null);
  const width = useViewportWidth();
  return el && width >= PANEL_DOCK_PX ? el : null;
}

// ── What covers the page (for the floating Ask button) ──────────────────

const getDialogs = () => dialogs;
const getPanelCount = () => entries.length;

/** A centered dialog says it is open (Modal, ConfirmDialog). */
export function useDialogOpen(open: boolean) {
  useEffect(() => {
    if (!open) return;
    dialogs++;
    emit();
    return () => { dialogs--; emit(); };
  }, [open]);
}

/** How many panels and dialogs are open. */
export function useLayers(): { panels: number; dialogs: number } {
  const panels = useSyncExternalStore(subscribe, getPanelCount, () => 0);
  const open = useSyncExternalStore(subscribe, getDialogs, () => 0);
  return { panels, dialogs: open };
}

// ── Bars pinned to the bottom of the screen ─────────────────────────────

const insets = new Map<object, number>();
function publishInset() {
  const max = Math.max(0, ...insets.values());
  const root = document.documentElement.style;
  if (max > 0) root.setProperty('--bottom-inset', `${max}px`);
  else root.removeProperty('--bottom-inset');
}

/**
 * While `active`, the element's height plus `gap` (its distance from the
 * screen's bottom) is published as `--bottom-inset` on `<html>`; the
 * largest registered bar wins.
 */
export function useBottomInset(ref: RefObject<HTMLElement | null>, active: boolean, gap = 0) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!active || !el) return;
    const key = {};
    const measure = () => { insets.set(key, Math.ceil(el.offsetHeight + gap)); publishInset(); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => { observer.disconnect(); insets.delete(key); publishInset(); };
  }, [ref, active, gap]);
}
