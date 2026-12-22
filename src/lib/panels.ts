'use client';

import { useEffect, useSyncExternalStore } from 'react';

/**
 * The side-panel system's plain logic and its public record API.
 *
 * - `layoutPanels(stack, width)`: which panels of the stack show, and where.
 *   The single source of truth for side by side, back controls and sheets.
 * - `createScrollLock(style)`: one counted body scroll lock, so a panel or
 *   dialog closing never frees the page while another is still open.
 * - The floating Ask button's hit-test helpers (`fabProbePoints`,
 *   `INTERACTIVE_SELECTOR`).
 * - The record API every caller uses to open a task or initiative:
 *   `openRecord`, `closeRecord`, `openTask`, `closeTask`, `openLink`, and
 *   `useOpenRecord()` for the one host that renders it (RecordPeekHost).
 *   The host owns the URL and history rules; this file only carries the
 *   request. `PanelDock` (the Chats page's docked slot) comes from
 *   `@/components/ui/panel-stack`.
 */

export type PanelKind = 'chat' | 'record' | 'form';

export interface StackEntry {
  id: string;
  kind: PanelKind;
}

/** Side by side from this width (the overlay stack). */
export const PANEL_WIDE_PX = 1024;
/** Full-height sheets below this width. */
export const PANEL_PHONE_PX = 640;
/** The Chats page's docked peek starts at this width. */
export const PANEL_DOCK_PX = 1280;

/** The Ask panel docks beside the page from this width (no backdrop; the page makes room). */
export const ASK_DOCK_PX = 1280;
/** The docked Ask panel's width: its default, and the range the resize handle allows. */
export const ASK_DOCK_DEFAULT = 420;
export const ASK_DOCK_MIN = 360;
export const ASK_DOCK_MAX = 640;
/** One arrow press on the resize handle (Shift for a bigger step). */
export const ASK_DOCK_STEP = 16;

/** A docked width kept inside the allowed range, in whole pixels (anything unreadable is the default). */
export function clampAskDock(width: number): number {
  if (!Number.isFinite(width)) return ASK_DOCK_DEFAULT;
  return Math.round(Math.min(ASK_DOCK_MAX, Math.max(ASK_DOCK_MIN, width)));
}

export interface AskDockPrefs {
  /** The panel was open when last seen, so a reload on a wide screen reopens it docked. */
  open: boolean;
  width: number;
}

/** What this browser remembered about the docked panel; anything missing or broken falls back to closed at the default width. */
export function parseAskDock(raw: string | null): AskDockPrefs {
  try {
    const saved = raw ? JSON.parse(raw) as Partial<AskDockPrefs> : null;
    return {
      open: saved?.open === true,
      width: typeof saved?.width === 'number' ? clampAskDock(saved.width) : ASK_DOCK_DEFAULT,
    };
  } catch {
    return { open: false, width: ASK_DOCK_DEFAULT };
  }
}

/**
 * The width after a key on the resize handle. The handle is on the panel's
 * left edge, so Left makes it wider and Right narrower; Home and End jump to
 * the narrowest and widest (the handle's aria-valuemin and aria-valuemax).
 * Null for any other key.
 */
export function askDockKeyWidth(width: number, key: string, shift = false): number | null {
  const step = shift ? ASK_DOCK_STEP * 4 : ASK_DOCK_STEP;
  if (key === 'ArrowLeft') return clampAskDock(width + step);
  if (key === 'ArrowRight') return clampAskDock(width - step);
  if (key === 'Home') return ASK_DOCK_MIN;
  if (key === 'End') return ASK_DOCK_MAX;
  return null;
}

export interface PanelLayout {
  mode: 'wide' | 'narrow' | 'phone';
  /** The panels on screen, left to right. Every other panel stays mounted, hidden. */
  visible: string[];
  /** A chat and a record both showing: the record at the right edge, the chat left of it. */
  paired: boolean;
  /** The panel under the top one, when only the top shows: the top panel's back control returns to it. */
  backTo: string | null;
}

/**
 * Wide (>= 1024px): the top panel, plus the one under it when the top two are
 * a chat and a record (record at the right edge, chat to its left). Narrower:
 * only the top panel, with a back control to the one under it. Phones: the
 * same, as sheets.
 */
export function layoutPanels(stack: readonly StackEntry[], viewportWidth: number): PanelLayout {
  const mode = viewportWidth >= PANEL_WIDE_PX ? 'wide' : viewportWidth >= PANEL_PHONE_PX ? 'narrow' : 'phone';
  const top = stack[stack.length - 1];
  if (!top) return { mode, visible: [], paired: false, backTo: null };
  const under = stack[stack.length - 2];
  if (mode === 'wide' && under) {
    const chat = top.kind === 'chat' ? top : under.kind === 'chat' ? under : null;
    const record = top.kind === 'record' ? top : under.kind === 'record' ? under : null;
    if (chat && record) return { mode, visible: [chat.id, record.id], paired: true, backTo: null };
  }
  return { mode, visible: [top.id], paired: false, backTo: under?.id ?? null };
}

/**
 * A counted lock on the page's scroll: the first `lock()` hides overflow, the
 * last release restores what was there. Each release works once.
 */
export function createScrollLock(style: { overflow: string }) {
  let count = 0;
  let saved = '';
  return {
    lock() {
      if (count === 0) { saved = style.overflow; style.overflow = 'hidden'; }
      count++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        count--;
        if (count === 0) style.overflow = saved;
      };
    },
    get count() { return count; },
  };
}

let pageLock: ReturnType<typeof createScrollLock> | null = null;
/** Locks the page's scroll until the returned release is called (counted across panels and dialogs). */
export function lockPageScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  pageLock ??= createScrollLock(document.body.style);
  return pageLock.lock();
}

/** What counts as something a person could press under the Ask button. */
export const INTERACTIVE_SELECTOR = 'a[href], button, input, select, textarea, summary, [role="button"], [role="link"], [role="menuitem"], [role="checkbox"], [role="switch"], [tabindex]:not([tabindex="-1"]), [contenteditable]:not([contenteditable="false"])';

/** Where the Ask button probes what is under it: its centre and four corners, inset so a round button's empty corners don't count. */
export function fabProbePoints(rect: { left: number; top: number; width: number; height: number }, inset = 8): [number, number][] {
  const { left, top, width, height } = rect;
  const right = left + width;
  const bottom = top + height;
  return [
    [left + width / 2, top + height / 2],
    [left + inset, top + inset],
    [right - inset, top + inset],
    [left + inset, bottom - inset],
    [right - inset, bottom - inset],
  ];
}

type Box = { left: number; top: number; right: number; bottom: number };
/** Below this width the Ask button never fades: on a phone it is a plain sticky bubble. */
export const FAB_FADE_MIN_PX = 640;
/** The share of a control's own area the button must hide before it fades. */
export const FAB_HIDES_SHARE = 0.4;
/**
 * Whether the Ask button hides a control enough to step aside. The button is
 * an overlay that stays put (the owner: "a sticky bubble in the bottom
 * right"), so it fades only from 640px and only while it covers at least 40%
 * of the control's own area: a small button or icon under it, never a wide
 * row, card or list that merely ends beneath it.
 */
export function hidesControl(fab: Box, control: Box, viewportWidth: number): boolean {
  if (viewportWidth < FAB_FADE_MIN_PX) return false;
  const area = Math.max(0, control.right - control.left) * Math.max(0, control.bottom - control.top);
  if (area === 0) return false;
  const overlapX = Math.max(0, Math.min(fab.right, control.right) - Math.max(fab.left, control.left));
  const overlapY = Math.max(0, Math.min(fab.bottom, control.bottom) - Math.max(fab.top, control.top));
  return (overlapX * overlapY) / area >= FAB_HIDES_SHARE;
}

// ── Records: the request the peek host renders ─────────────────────────

export type RecordKind = 'task' | 'initiative';
export interface RecordRef { kind: RecordKind; id: string }

let current: RecordRef | null = null;
let hosts = 0;
const listeners = new Set<() => void>();
const emit = () => { for (const listener of listeners) listener(); };
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/**
 * While the Ask panel is open, a task never opens as a second side view: the
 * page goes to the task's own page (/tasks/<id>) and the chat stays beside it.
 * The Ask host registers how (`setAskTaskRoute`); `fromUrl` is a task that
 * came in the address (?task=, a reload or Back), which replaces that entry so
 * Back never lands on it again.
 */
type AskTaskRoute = (taskId: string, fromUrl: boolean) => void;
let askTaskRoute: AskTaskRoute | null = null;

/**
 * Sends task opens to the task's page while the Ask panel shows. With
 * `takeOpen`, a task already open in the peek moves to its page too (the chat
 * docked beside the page, so two side views never show). Returns the undo.
 */
export function setAskTaskRoute(route: AskTaskRoute, { takeOpen = false } = {}): () => void {
  askTaskRoute = route;
  if (takeOpen && current?.kind === 'task') {
    // Keep the peek stationary until the URL changes. Closing now would
    // race the replacement with the peek's own history.back().
    route(current.id, true);
  }
  return () => { if (askTaskRoute === route) askTaskRoute = null; };
}

export function useTaskPeekId() {
  return useSyncExternalStore(subscribe, () => current?.kind === 'task' ? current.id : null, () => null);
}

export type AskMode = 'docked' | 'overlay' | 'parked';

/** A dock must not claim any width until the task replaces the peek.
 * If navigation ended on the same peek, the overlay keeps Ask usable. */
export function askMode(showing: boolean, wide: boolean, peek: string | null, cancelled: string | null): AskMode {
  if (!showing) return 'parked';
  if (!wide) return 'overlay';
  if (!peek) return 'docked';
  return peek === cancelled ? 'overlay' : 'parked';
}

/** Opens a task or section in the record peek (replacing the one open); a task goes to its page while the Ask panel shows. */
export function openRecord(ref: RecordRef, { fromUrl = false }: { fromUrl?: boolean } = {}) {
  if (ref.kind === 'task' && askTaskRoute) {
    // The URL may just be catching up with a peek already being moved.
    if (fromUrl && current?.kind === 'task' && current.id === ref.id) return;
    // A different task supersedes the previous record without a history step.
    current = null;
    askTaskRoute(ref.id, fromUrl);
    return;
  }
  if (current && current.kind === ref.kind && current.id === ref.id) return;
  current = { ...ref };
  emit();
}
/** Closes the record peek. */
export function closeRecord() {
  if (!current) return;
  current = null;
  emit();
}
export const openTask = (id: string) => openRecord({ kind: 'task', id });
/** A task the address asked for (?task=): the peek, or with the Ask panel open, its page in place of that entry. */
export const openTaskFromUrl = (id: string) => openRecord({ kind: 'task', id }, { fromUrl: true });
export const closeTask = () => { if (current?.kind === 'task') closeRecord(); };

/** The record asked for, for the one host that renders it. Mounting this marks a host as present (openLink relies on it). */
export function useOpenRecord(): RecordRef | null {
  useEffect(() => { hosts++; return () => { hosts--; }; }, []);
  return useSyncExternalStore(subscribe, () => current, () => null);
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TASK_PATH = new RegExp(`^/(?:projects/[^/?#]+/)?tasks/(${UUID})/?(?:[?#]|$)`, 'i');
const TASK_PARAM = new RegExp(`^/projects/[^/?#]+/?\\?(?:.*&)?task=(${UUID})(?:[&#]|$)`, 'i');

/** The task id in a task-shaped app link (/tasks/<id>, /projects/<pid>/tasks/<id>, /projects/<pid>?task=<id>), else null. */
export function taskIdFromHref(href: string): string | null {
  let path = href;
  if (/^https?:\/\//i.test(href)) {
    if (typeof window === 'undefined') return null;
    try {
      const url = new URL(href);
      if (url.origin !== window.location.origin) return null;
      path = url.pathname + url.search + url.hash;
    } catch { return null; }
  }
  return path.match(TASK_PATH)?.[1] ?? path.match(TASK_PARAM)?.[1] ?? null;
}

let navigate: ((href: string) => void) | null = null;
/** The shell registers the router's push here, so `openLink` can navigate from anywhere. */
export function setPanelNavigator(push: ((href: string) => void) | null) { navigate = push; }

/**
 * The one way code opens an app link it holds as a string: a task-shaped
 * link opens the peek in place (when the peek host is mounted), anything
 * else navigates.
 */
export function openLink(href: string) {
  const taskId = taskIdFromHref(href);
  if (taskId && hosts > 0) { openTask(taskId); return; }
  if (navigate) navigate(href);
  else if (typeof window !== 'undefined') window.location.assign(href);
}
