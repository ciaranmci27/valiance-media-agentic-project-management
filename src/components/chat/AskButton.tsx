'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead, warmRead } from '@/lib/query-cache';
import { appChatUnreadRead } from '@/lib/reads';
import { chatsRead, openAsk, useAnyEmailOnScreen } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { ASK_STATE_EVENT, isMacPlatform } from './AskPanel';
import { askShortcut } from '@/lib/chat/app-chat';
import { Tooltip } from '@/components/ui/Tooltip';
import { useLayers } from '@/components/ui/panel-stack';
import { fabProbePoints, hidesControl, INTERACTIVE_SELECTOR } from '@/lib/panels';

/**
 * Ask, as a round button floating bottom right on every page: opens the Ask
 * panel over the page (Cmd+J on a Mac, Alt+J elsewhere, does too). Shown to
 * anyone with someone to ask (their assistant, or a company agent they may
 * reach), never on AI > Chats or while the panel is open. A dot when an
 * answer landed they have not read; live, through the chat timeline pings.
 *
 * A pure overlay (--z-fab): it never changes the page's layout. It rises
 * above the pinned SelectionBar (--bottom-inset) and gets out of the way: on scroll end and resize it
 * hit-tests its own box (elementsFromPoint) and, from 640px, fades out,
 * unclickable, only while it hides at least 40% of a control (a small button
 * or icon under it; wide rows and cards never count). On phones it never
 * fades: a plain sticky bubble. It hides while a panel
 * or dialog is open, during a drag, on phones while the keyboard is up, and
 * while an email with its own Ask button is open (the shortcut still works).
 */
export function AskButton() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const pathname = usePathname();
  const allowed = !!teamMemberId && !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents');
  // The demo has agents to ask and nothing unread (lib/chat/demo-chat.ts).
  const { data } = useRead(allowed && !isDemoMode ? appChatUnreadRead(false) : null);
  const [panelOpen, setPanelOpen] = useState(false);
  // The shell renders only in the browser (after sign-in), so the platform is known at once.
  const [shortcut] = useState(() => askShortcut(isMacPlatform()));
  // Listen before the host announces a restored dock on the first paint.
  useLayoutEffect(() => {
    const onState = (event: Event) => setPanelOpen(!!(event as CustomEvent<{ open: boolean }>).detail?.open);
    window.addEventListener(ASK_STATE_EVENT, onState);
    return () => window.removeEventListener(ASK_STATE_EVENT, onState);
  }, []);
  const layers = useLayers();
  const [dragging, setDragging] = useState(false);
  const [keyboard, setKeyboard] = useState(false);
  const shown = allowed && (isDemoMode || !!data?.available) && !pathname.startsWith('/ai/chat');
  const emailOpen = useAnyEmailOnScreen();
  const visible = shown && !emailOpen && !panelOpen && layers.panels === 0 && layers.dialogs === 0 && !dragging && !keyboard;

  // Hidden while something is dragged (board cards, files).
  useEffect(() => {
    if (!shown) return;
    const start = () => setDragging(true);
    const end = () => setDragging(false);
    window.addEventListener('dragstart', start);
    window.addEventListener('dragend', end);
    window.addEventListener('drop', end);
    return () => { window.removeEventListener('dragstart', start); window.removeEventListener('dragend', end); window.removeEventListener('drop', end); };
  }, [shown]);
  // Hidden on phones while the on-screen keyboard takes the bottom of the screen.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!shown || !vv) return;
    const check = () => setKeyboard(window.innerWidth < 640 && vv.height < window.innerHeight * 0.75);
    check();
    vv.addEventListener('resize', check);
    return () => vv.removeEventListener('resize', check);
  }, [shown]);
  // Toasts stack above it while it shows.
  useEffect(() => {
    if (!visible) return;
    document.documentElement.style.setProperty('--fab-clear', 'calc(var(--fab-size) + 1.25rem)');
    return () => { document.documentElement.style.removeProperty('--fab-clear'); };
  }, [visible]);

  // Out of the way of controls under it: probe its own box on scroll end and resize.
  const wrapRef = useRef<HTMLDivElement>(null);
  const [covering, setCovering] = useState(false);
  useEffect(() => {
    if (!visible) return;
    let frame = 0;
    let settle = 0;
    const probe = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const wrap = wrapRef.current;
        const button = wrap?.querySelector('button');
        if (!wrap || !button) return;
        const box = button.getBoundingClientRect();
        const hit = fabProbePoints(box).some(([x, y]) => {
          const under = document.elementsFromPoint(x, y).find((el) => !wrap.contains(el));
          const control = under?.closest(INTERACTIVE_SELECTOR);
          return !!control && hidesControl(box, control.getBoundingClientRect(), window.innerWidth);
        });
        setCovering(hit);
      });
    };
    const onScroll = () => { window.clearTimeout(settle); settle = window.setTimeout(probe, 120); };
    probe();
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', probe);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', probe);
    };
  }, [visible, pathname]);
  // An agent working on one of yours shows as typing dots, until its lease or typing runs out.
  const workingUntil = data?.working_until ? Date.parse(data.working_until) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!(workingUntil > Date.now())) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(workingUntil - Date.now() + 50, 60_000));
    return () => window.clearTimeout(timer);
  }, [workingUntil, now]);
  if (!visible) return null;
  const unread = !!data && data.unread > 0;
  const typing = (data?.working?.length ?? 0) > 0 && workingUntil > now;
  // The list can alert admins about an unavailable assistant. Start only when Ask opens.
  const open = () => {
    void warmRead(chatsRead(isDemoMode));
    openAsk();
  };
  const Icon = ICONS.agent;
  const label = typing ? 'Chat with AI, an agent is replying' : unread ? 'Chat with AI, new answers waiting' : 'Chat with AI';
  return (
    <div ref={wrapRef} className="ask-fab fixed z-(--z-fab)" data-covered={covering ? '' : undefined} inert={covering}>
      <Tooltip content={<span className="inline-flex items-center gap-2">Chat with AI <kbd className="font-sans text-zinc-400">{shortcut.label}</kbd></span>} position="left">
        <button
          type="button"
          onClick={open}
          aria-label={label}
          aria-keyshortcuts={shortcut.aria}
          className="ask-fab-button animate-scaleIn relative flex h-12 w-12 items-center justify-center rounded-full bg-brand-500 text-white sm:h-[52px] sm:w-[52px] focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-300 focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--color-surface)]"
        >
          {typing ? (
            <span className="inline-flex items-center gap-[3px]" aria-hidden="true">
              <span className="chat-dot h-[5px] w-[5px] rounded-full bg-white" />
              <span className="chat-dot h-[5px] w-[5px] rounded-full bg-white" />
              <span className="chat-dot h-[5px] w-[5px] rounded-full bg-white" />
            </span>
          ) : (
            <Icon size={22} strokeWidth={2} aria-hidden="true" />
          )}
          {unread && <span className="absolute right-0.5 top-0.5 h-3 w-3 rounded-full bg-red-500 ring-2 ring-[var(--color-surface)]" aria-hidden="true" />}
        </button>
      </Tooltip>
    </div>
  );
}
