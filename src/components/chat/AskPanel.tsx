'use client';

import { startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Maximize2 } from 'lucide-react';
import type { RowAction } from '@/components/ui/RowActionsMenu';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import type { AppChatContext } from '@/lib/chat/app-chat';
import { ChatQueueHost } from './ChatQueue';
import { askAbout, askAboutEmail, chatsRead, OPEN_ASK_EVENT, type OpenAskDetail } from '@/lib/chat/app-chat-client';
import { isAskShortcut, isMacPlatform } from '@/lib/chat/app-chat';
import {
  askMode, type AskMode, useTaskPeekId,
  ASK_DOCK_DEFAULT, ASK_DOCK_MAX, ASK_DOCK_MIN, ASK_DOCK_PX, askDockKeyWidth, clampAskDock, parseAskDock, setAskTaskRoute, taskIdFromHref,
} from '@/lib/panels';
import { taskPath } from '@/lib/task-path';
import { TaskPanelShell } from '@/components/tasks/TaskPanelShell';
import { closeTopPanel } from '@/components/ui/panel-stack';
import { PanelHeader } from '@/components/ui/PanelHeader';
import { IconButton } from '@/components/ui/IconButton';
import { EmptyState } from '@/components/ui/EmptyState';
import { PHONE_QUERY, useMedia } from '@/lib/use-media';
import { ICONS } from '@/lib/icons';
import { AgentChooser, AgentSwitcher, ChatHeaderMenu, ChatListSkeleton, useAwayAction, useConversationSearch } from './AgentChooser';
import { ChatThread } from './ChatThread';
import { useNewTopicAction } from './Topics';
import { canHover, type ChatPrefill } from './Composer';

/** The agent last talked to, per browser (AI > Chats opens it on a wide screen). */
const LAST_AGENT_KEY = 'pm.ask.agent';
export const readLast = () => { try { return window.localStorage.getItem(LAST_AGENT_KEY); } catch { return null; } };
/** The conversation open in the panel this session: Ask reopens it; a new session starts on the chooser. */
const SESSION_AGENT_KEY = 'pm.ask.session';
const readSession = () => { try { return window.sessionStorage.getItem(SESSION_AGENT_KEY); } catch { return null; } };
const writeLast = (id: string) => {
  try { window.localStorage.setItem(LAST_AGENT_KEY, id); window.sessionStorage.setItem(SESSION_AGENT_KEY, id); } catch { /* private mode */ }
};

export { isMacPlatform };

/** The page on screen, with its query (where Exit full screen comes back to). */
const currentPath = () => `${window.location.pathname}${window.location.search}`;

/** From 1280px, where the Ask panel docks beside the page. */
const DOCK_QUERY = `(min-width: ${ASK_DOCK_PX}px)`;

/** Whether the panel was open and how wide it is docked, per browser (a reload on a wide screen reopens it docked). */
const DOCK_KEY = 'pm.ask.dock';
const readDock = () => { try { return parseAskDock(window.localStorage.getItem(DOCK_KEY)); } catch { return parseAskDock(null); } };
const writeDock = (patch: { open?: boolean; width?: number }) => {
  try { window.localStorage.setItem(DOCK_KEY, JSON.stringify({ ...readDock(), ...patch })); } catch { /* private mode */ }
};

/** Whether the Ask panel is open, for the Ask button's unread dot. */
export const ASK_STATE_EVENT = 'pm:ask-state';

/**
 * The Ask panel: in-app chat beside whatever page is open. From 1280px it is
 * docked: the page gives up its width (no backdrop, the page stays usable),
 * resizable from 360 to 640px, and it stays open across pages and reloads.
 * Narrower it is the one side panel over the page (TaskPanelShell, full
 * screen under 640px). Opened by the sidebar's Ask
 * button, Cmd+J (Alt+J off a Mac), or a task's Ask AI (openAsk). With no
 * conversation this session, and from Ask AI, it opens on the agent chooser;
 * otherwise on the conversation, whose title is the agent's name as the
 * switcher (back to the chooser). Opened from a task or project it carries "About: <name>"
 * (removable) with the next message. The email open in the Inbox goes with it
 * the same way and follows it (setAskContext). The header holds two buttons: More
 * (Search, Open full screen: AI > Chats) and Close.
 * Mounted once in the app shell, so moving between pages never remounts it;
 * its page context follows the page. While it shows, a task opens as its own
 * page (/tasks/<id>) beside the chat, never as a second side panel; under
 * 1280px that also puts the chat away with its state kept (thread, scroll,
 * draft), so reopening is instant. Overlay, it is a 'chat' panel in the panel
 * stack. With it open, Cmd+J (Alt+J) moves focus to its message
 * box, and pressed again from there closes it.
 */
export function AskHost() {
  const { access, teamMemberId } = useAuth();
  const enabled = !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents');
  return enabled && teamMemberId ? <MemberAskHost key={teamMemberId} teamMemberId={teamMemberId} /> : null;
}

function MemberAskHost({ teamMemberId }: { teamMemberId: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { allTasks, getProject } = useApp();
  const wide = useMedia(DOCK_QUERY);
  const onChatsPage = pathname.startsWith('/ai/chat');
  // Restore the dock in the first frame, without changing its width or moving focus after paint.
  const [saved] = useState(readDock);
  const [open, setOpen] = useState(saved.open && wide && !onChatsPage);
  const [agentId, setAgentId] = useState(() => open ? readSession() : null);
  const [choosing, setChoosing] = useState(!agentId);
  const [context, setContext] = useState<AppChatContext | null>(null);
  const [skipContextFor, setSkipContextFor] = useState<string | null>(null);
  // Words to put in the box (openAsk's text): used once, by the conversation that opens next.
  const [prefill, setPrefill] = useState<ChatPrefill | null>(null);
  // Put away after a task opened from it on a small screen: still mounted, so it reopens exactly where it was.
  const [parked, setParked] = useState(false);
  // Reopened by a reload (docked): no slide in and no focus taken from the page.
  const [restored, setRestored] = useState(open);
  const [dockWidth, setDockWidth] = useState(saved.width);
  const router = useRouter();
  // What had focus when it was opened: closing gives focus back to it.
  const opener = useRef<HTMLElement | null>(null);
  const openedFrom = useCallback(() => opener.current, []);
  // The page the panel last took its context from: moving to another page updates it.
  const routeKey = `${pathname}?${searchParams.toString()}`;
  if (skipContextFor !== null && skipContextFor !== routeKey) setSkipContextFor(null);

  /** What the page on screen is about: the open task, else the project. */
  const pageContext = useMemo((): AppChatContext | null => {
    if (!open || skipContextFor === routeKey) return null;
    // The task peek on any page (?task=), else a task's own page (/tasks/<id>).
    const taskId = searchParams.get('task') ?? taskIdFromHref(pathname);
    if (taskId) {
      const task = allTasks.find((t) => t.id === taskId);
      if (task) return { kind: 'task', id: task.id, name: task.title, path: taskPath(task.id) };
    }
    const projectId = pathname.match(/^\/projects\/([0-9a-f-]{36})/i)?.[1] ?? null;
    const project = projectId ? getProject(projectId) : null;
    return project ? { kind: 'project', id: project.id, name: project.name, path: `/projects/${project.id}` } : null;
  }, [open, skipContextFor, routeKey, pathname, searchParams, allTasks, getProject]);

  const show = useCallback((detail: OpenAskDetail = {}) => {
    const from = document.activeElement;
    if (from instanceof HTMLElement && from !== document.body && !from.closest('[data-ask-dock], [data-panel-slot="chat"]')) opener.current = from;
    setRestored(false);
    setParked(false);
    writeDock({ open: true });
    // Opened from a task or project (Ask AI): it is already added. Otherwise the page on screen is offered.
    const given = detail.context?.kind === 'inbox' ? undefined : detail.context;
    if (detail.context?.kind === 'inbox') askAboutEmail(detail.context, detail.quote ? undefined : detail.ideas);
    const task = given?.kind === 'task' ? allTasks.find((t) => t.id === given.id) : null;
    setContext(given ? { ...given, path: given.kind === 'task' ? (task ? taskPath(task.id) : '') : `/projects/${given.id}` } : null);
    setSkipContextFor(given === null ? routeKey : null);
    setPrefill(detail.text?.trim() || detail.quote ? { text: detail.text?.trim() ?? '', quote: detail.quote, ideas: detail.ideas, n: Date.now() } : null);
    if (detail.choose) {
      setAgentId(detail.agentId ?? null);
      setChoosing(true);
    } else if (detail.agentId) {
      setAgentId(detail.agentId);
      setChoosing(false);
    } else {
      const session = readSession();
      setAgentId(session);
      setChoosing(!session);
    }
    setOpen(true);
  }, [allTasks, routeKey]);

  const close = useCallback(() => {
    setOpen(false);
    setParked(false);
    setPrefill(null);
    writeDock({ open: false });
  }, []);

  // While it shows, a task opens as its page beside the chat; on a small screen the chat steps aside, state kept.
  const showing = open && !onChatsPage;
  const peek = useTaskPeekId();
  const [settled, setSettled] = useState<string | null>(null);
  if (settled && (!showing || !wide || settled !== peek)) setSettled(null);
  useEffect(() => {
    if (!showing) return;
    return setAskTaskRoute((taskId, fromUrl) => {
      const href = `/tasks/${taskId}`;
      if (fromUrl) {
        // Commit this marker with the route, never ahead of it. On a
        // cancelled transition the same ?task= remains, so use the overlay.
        startTransition(() => {
          router.replace(href);
          setSettled(taskId);
        });
      } else router.push(href);
      if (!window.matchMedia(DOCK_QUERY).matches) { setOpen(false); setParked(true); }
    }, { takeOpen: wide });
  }, [showing, wide, router]);

  const resize = useCallback((width: number) => {
    const next = clampAskDock(width);
    setDockWidth(next);
    writeDock({ width: next });
  }, []);

  useEffect(() => {
    const onOpen = (event: Event) => show((event as CustomEvent<OpenAskDetail>).detail ?? {});
    const onKey = (event: KeyboardEvent) => {
      if (!isAskShortcut(event, isMacPlatform())) return;
      if (pathname.startsWith('/ai/chat')) return;
      event.preventDefault();
      if (!open) { show(); return; }
      // Open: focus the message box, unless focus is already in the chat.
      const slot = document.querySelector<HTMLElement>('[data-ask-dock], [data-panel-slot="chat"]');
      if (!slot || slot.contains(document.activeElement)) { close(); return; }
      if (slot.closest('[inert]') || slot.hasAttribute('inert')) closeTopPanel();
      requestAnimationFrame(() => slot.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus());
    };
    window.addEventListener(OPEN_ASK_EVENT, onOpen);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener(OPEN_ASK_EVENT, onOpen); window.removeEventListener('keydown', onKey); };
  }, [show, close, open, pathname]);

  useEffect(() => { window.dispatchEvent(new CustomEvent(ASK_STATE_EVENT, { detail: { open } })); }, [open]);

  // On AI > Chats the page is the chat: the panel stays put away there.
  const mode = askMode(showing, wide, peek, searchParams.get('task') === settled ? settled : null);
  return (
    <>
      <ChatQueueHost member={teamMemberId} />
      {(open || parked) && <AskPanel
        mode={mode}
        dockWidth={dockWidth}
        onResize={resize}
        restored={restored}
        openedFrom={openedFrom}
        agentId={agentId}
        choosing={choosing}
        onChoose={() => setChoosing(true)}
        onAgent={(id) => {
          if (agentId && id !== agentId) {
            setPrefill(null);
            setContext(null);
          }
          setAgentId(id);
          setChoosing(false);
        }}
        context={context}
        pageContext={pageContext}
        onClearContext={() => setContext(null)}
        prefill={prefill}
        onPrefillUsed={() => setPrefill(null)}
        onClose={close}
      />}
    </>
  );
}

function AskPanel({ mode, dockWidth, onResize, restored, openedFrom, agentId, choosing, onChoose, onAgent, context, pageContext, onClearContext, prefill, onPrefillUsed, onClose }: {
  agentId: string | null;
  choosing: boolean;
  onChoose: () => void;
  onAgent: (id: string) => void;
  context: AppChatContext | null;
  pageContext: AppChatContext | null;
  onClearContext: () => void;
  prefill: ChatPrefill | null;
  onPrefillUsed: () => void;
  onClose: () => void;
  mode: AskMode;
  dockWidth: number;
  onResize: (width: number) => void;
  restored: boolean;
  /** What to give focus back to on closing. */
  openedFrom: () => HTMLElement | null;
}) {
  const router = useRouter();
  const { isDemoMode } = useDemo();
  const { data: chats, loading, failed, reload } = useRead(chatsRead(isDemoMode));
  const list = useMemo(() => chats ?? [], [chats]);
  // A shortcut or a remembered conversation must still belong to this person.
  const hint = list.find((chat) => chat.agent.id === agentId)?.agent ?? null;
  const chosen = hint?.id ?? null;
  const missing = !!agentId && !!chats && !chosen && !choosing;
  useEffect(() => {
    if (chosen && !choosing) writeLast(chosen);
  }, [chosen, choosing]);
  const othersUnread = list.some((chat) => chat.agent.id !== chosen && chat.unread > 0);
  const headingId = 'ask-panel-title';
  const showChooser = choosing || !chosen;
  // Search belongs to one conversation: switching closes it.
  const search = useConversationSearch(showChooser ? null : chosen);
  // On phones the sheet fills the screen, so link to the conversation list.
  const phone = useMedia(PHONE_QUERY);
  const away = useAwayAction();
  // The header's More menu (at most two buttons: More and Close). Ctrl/Cmd+F still opens search from the conversation.
  const newTopic = useNewTopicAction(showChooser ? null : chosen, !!hint?.unavailable);
  // The demo has no saved history to search and no page of its own, so no menu.
  const moreActions: RowAction[] = chosen && !isDemoMode ? [
    ...(newTopic ? [newTopic] : []),
    search.action,
    phone ? {
      label: 'All chats',
      icon: <ICONS.chats size={14} aria-hidden="true" className="text-zinc-400" />,
      onClick: () => { onClose(); router.push('/ai/chat'); },
    } : {
      label: 'Open full screen',
      icon: <Maximize2 size={14} aria-hidden="true" className="text-zinc-400" />,
      // Exit full screen on AI > Chats brings it back here, over the page it was opened from.
      onClick: () => { onClose(); router.push(`/ai/chat?agent=${chosen}&from=${encodeURIComponent(currentPath())}`); },
    },
    ...(away ? [away] : []),
  ] : [];

  const header = (
    <div className="border-b border-white/[0.06]">
      <PanelHeader
        id={headingId}
        title={showChooser ? 'Who do you want to ask?' : <AgentSwitcher agent={hint} headingId={headingId} onSwitch={onChoose} othersUnread={othersUnread} />}
        actions={(
          <>
            {showChooser && chosen && (
              <IconButton icon={<ArrowLeft />} label={`Back to ${hint?.name ?? 'the conversation'}`} tooltipPosition="bottom" onClick={() => onAgent(chosen)} />
            )}
            {!showChooser && chosen && <ChatHeaderMenu actions={moreActions} />}
          </>
        )}
        onClose={onClose}
      />
    </div>
  );

  // The conversation renders into one element that moves between the docked
  // frame, the overlay and nowhere (put away), so switching never remounts it:
  // the thread, its scroll, the draft and quotes all stay.
  const [bodyEl] = useState(() => {
    const el = document.createElement('div');
    el.style.display = 'contents';
    return el;
  });
  const scrolls = useRef(new Map<Element, number>());
  useEffect(() => {
    const remember = (event: Event) => { if (event.target instanceof Element) scrolls.current.set(event.target, event.target.scrollTop); };
    bodyEl.addEventListener('scroll', remember, true);
    return () => bodyEl.removeEventListener('scroll', remember, true);
  }, [bodyEl]);
  // Shown in a frame again: the scroll where it was.
  const placeBody = useCallback((slot: HTMLDivElement | null) => {
    if (!slot) return;
    slot.appendChild(bodyEl);
    for (const [el, top] of scrolls.current) if (el.isConnected) el.scrollTo({ top, behavior: 'instant' });
  }, [bodyEl]);
  // Coming back from put away: the message box takes focus.
  const wasParked = useRef(mode === 'parked');
  useEffect(() => {
    const back = wasParked.current && mode !== 'parked';
    wasParked.current = mode === 'parked';
    if (!back || restored || (askAbout() && !canHover())) return;
    const frame = requestAnimationFrame(() => bodyEl.querySelector<HTMLElement>('textarea, [contenteditable="true"]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [mode, bodyEl, restored]);

  const content = (
    <>
    {!showChooser && chosen ? (
      <ChatThread
        key={chosen}
        agentId={chosen}
        agentHint={hint}
        context={context}
        pageContext={pageContext}
        onClearContext={onClearContext}
        prefill={prefill}
        onPrefillUsed={onPrefillUsed}
        searchOpen={search.searching}
        onSearchOpen={search.openSearch}
        onSearchClose={search.closeSearch}
        autoFocus={!restored}
        onScreen={mode !== 'parked'}
        onStepAside={onClose}
      />
    ) : loading && !chats ? (
      <ChatListSkeleton label="Loading chats" />
    ) : failed && !chats ? (
      <EmptyState variant="error" title="Your chats did not load" description="Check your connection and try again." onRetry={reload} className="m-5" />
    ) : list.length === 0 ? (
      <EmptyState
        icon={<ICONS.agent />}
        title={missing ? 'This chat is unavailable' : 'No AI to ask yet'}
        description="Once you have an assistant, or a company agent is shared with you, you can ask it here."
        className="m-5"
      />
    ) : (
      <>
        {missing && <p role="status" className="border-b border-white/[0.06] px-4 py-3 text-sm text-zinc-300 sm:px-5">This chat is unavailable. Choose another agent.</p>}
        <AgentChooser chats={list} selected={chosen} context={agentId ? null : context} onClearContext={onClearContext} onPick={onAgent} />
      </>
    )}
    </>
  );

  return (
    <>
      {createPortal(content, bodyEl)}
      {mode === 'docked' && (
        <AskDock width={dockWidth} onResize={onResize} onClose={onClose} animate={!restored} openedFrom={openedFrom}>
          <TaskPanelShell labelledBy={headingId} onClose={onClose} mode="docked" dockClassName="w-full" header={header}>
            <div ref={placeBody} className="contents" />
          </TaskPanelShell>
        </AskDock>
      )}
      {mode === 'overlay' && (
        <TaskPanelShell
          labelledBy={headingId}
          onClose={onClose}
          kind="chat"
          name={showChooser ? 'Who do you want to ask?' : `Chat with ${hint?.name ?? 'AI'}`}
          sheet
          header={header}
        >
          <div ref={placeBody} className="contents" />
        </TaskPanelShell>
      )}
    </>
  );
}

/**
 * The frame of the docked Ask panel (1280px and up): fixed to the right
 * edge, above the page's own bars and below panels and dialogs. While it is
 * mounted the page's main column gives up its width (`--ask-dock` on
 * <html>), easing over in step with the panel's slide. A thin
 * handle on its left edge resizes it (drag, or Left and Right on the focused
 * handle; double-click resets it); the page takes the new room when the drag
 * ends. Escape closes it
 * only while focus is inside; closing gives focus back to what opened it.
 */
function AskDock({ width, onResize, onClose, animate: animateIn, openedFrom, children }: {
  width: number;
  onResize: (width: number) => void;
  onClose: () => void;
  animate: boolean;
  /** What to give focus back to on closing. */
  openedFrom: () => HTMLElement | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // Decided as it opens: a later change never slides it in again.
  const [animate] = useState(animateIn);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const shown = dragWidth ?? width;
  // The latest width, so quick key presses each build on the one before.
  const widthRef = useRef(width);
  useLayoutEffect(() => { widthRef.current = width; }, [width]);
  // Where a press on the handle started: it becomes a drag only once it moves, so a click or double-click never resizes.
  const pressX = useRef<number | null>(null);

  useLayoutEffect(() => {
    const html = document.documentElement;
    html.style.setProperty('--ask-dock', `${width}px`);
    return () => { html.style.removeProperty('--ask-dock'); };
  }, [width]);

  // Escape closes it only while focus is inside; anything inside that handled Escape first (a menu, search) wins.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!ref.current?.contains(document.activeElement)) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  // Closing with focus inside hands it back to what opened the panel.
  useEffect(() => {
    const el = ref.current;
    let inside = false;
    const track = () => { inside = !!el?.contains(document.activeElement); };
    const left = () => requestAnimationFrame(track);
    el?.addEventListener('focusin', track);
    el?.addEventListener('focusout', left);
    return () => {
      el?.removeEventListener('focusin', track);
      el?.removeEventListener('focusout', left);
      if (!inside) return;
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now && now !== document.body && now.isConnected) return;
        const back = openedFrom();
        if (back?.isConnected && !back.closest('[inert]')) back.focus({ preventScroll: true });
      });
    };
  }, [openedFrom]);

  const widthAt = (clientX: number) => clampAskDock(document.documentElement.clientWidth - clientX);
  const handle = {
    onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      pressX.current = event.clientX;
    },
    onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
      if (pressX.current === null) return;
      if (dragWidth === null && Math.abs(event.clientX - pressX.current) < 3) return;
      setDragWidth(widthAt(event.clientX));
    },
    onPointerUp: () => {
      pressX.current = null;
      if (dragWidth === null) return;
      onResize(dragWidth);
      setDragWidth(null);
    },
    onPointerCancel: () => { pressX.current = null; setDragWidth(null); },
    onDoubleClick: () => onResize(ASK_DOCK_DEFAULT),
    onKeyDown: (event: React.KeyboardEvent<HTMLDivElement>) => {
      const next = askDockKeyWidth(widthRef.current, event.key, event.shiftKey);
      if (next === null) return;
      event.preventDefault();
      widthRef.current = next;
      onResize(next);
    },
  };

  return (
    <div
      ref={ref}
      data-ask-dock=""
      className={`fixed inset-y-0 right-0 z-(--z-dock) flex ${animate ? 'panel-in' : ''}`}
      style={{ width: shown }}
    >
      <PageScrollbar />
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize the chat"
        aria-valuenow={shown}
        aria-valuemin={ASK_DOCK_MIN}
        aria-valuemax={ASK_DOCK_MAX}
        aria-valuetext={`${shown} pixels wide`}
        tabIndex={0}
        {...handle}
        className="group absolute inset-y-0 left-0 z-[1] w-2 cursor-col-resize touch-none outline-none"
      >
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute inset-y-0 left-0 w-0.5 transition-colors group-hover:bg-brand-500/50 group-focus-visible:bg-brand-500 ${dragWidth !== null ? 'bg-brand-500' : ''}`}
        />
      </div>
      {children}
    </div>
  );
}

/**
 * The browser always scrolls the page. The dock moves just its scrollbar:
 * a native track beside the handle, with the same range as the viewport.
 * No wheel or keyboard handling, second page layout or history management.
 */
function PageScrollbar() {
  const track = useRef<HTMLDivElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const bar = track.current!;
    const fill = spacer.current!;
    const html = document.documentElement;
    // Use the track's native width. Keep a pixel of content beside the
    // scrollbar or Chromium discards the spacer's entire scroll range.
    html.style.setProperty('--page-gutter', `${bar.offsetWidth}px`);
    html.setAttribute('data-ask-docked', '');

    // Scroll events arrive later. Ignore our own writes in both directions
    // so a previous frame can't undo the next movement of a fast drag.
    let lastPage = 0;
    let lastBar = 0;
    const align = () => {
      lastPage = window.scrollY;
      bar.scrollTop = lastPage;
      lastBar = bar.scrollTop;
    };
    const fromPage = () => {
      if (window.scrollY !== lastPage) align();
    };
    const fromBar = () => {
      if (bar.hidden || bar.scrollTop === lastBar) return;
      lastBar = bar.scrollTop;
      window.scrollTo({ top: lastBar, behavior: 'instant' });
      lastPage = window.scrollY;
    };
    const measure = () => {
      bar.hidden = document.body.style.overflow === 'hidden' || html.scrollHeight <= html.clientHeight;
      fill.style.height = `${html.scrollHeight}px`;
      align();
    };
    const size = new ResizeObserver(measure);
    size.observe(document.body);
    const lock = new MutationObserver(measure);
    lock.observe(document.body, { attributes: true, attributeFilter: ['style'] });
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', fromPage, { passive: true });
    bar.addEventListener('scroll', fromBar, { passive: true });
    return () => {
      size.disconnect();
      lock.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', fromPage);
      bar.removeEventListener('scroll', fromBar);
      html.removeAttribute('data-ask-docked');
      html.style.removeProperty('--page-gutter');
    };
  }, []);

  return (
    <div ref={track} data-page-scrollbar="" aria-hidden="true" tabIndex={-1}
      className="absolute inset-y-0 right-full w-fit min-w-[5px] overflow-x-hidden overflow-y-scroll overscroll-contain">
      <div ref={spacer} className="w-px" />
    </div>
  );
}
