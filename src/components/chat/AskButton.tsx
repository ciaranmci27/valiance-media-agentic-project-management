'use client';

import { useEffect, useState } from 'react';
import { usePathname } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { isModuleEnabled } from '@/lib/access-control';
import { useRead, warmRead } from '@/lib/query-cache';
import { appChatThreadRead, appChatUnreadRead, appChatsRead } from '@/lib/reads';
import { openAsk } from '@/lib/chat/app-chat-client';
import { ICONS } from '@/lib/icons';
import { ASK_STATE_EVENT, isMacPlatform, readLast } from './AskPanel';
import { askShortcut } from '@/lib/chat/app-chat';
import { Tooltip } from '@/components/ui/Tooltip';

/**
 * Ask, as a round button floating bottom right on every page: opens the Ask
 * panel over the page (Cmd+J on a Mac, Alt+J elsewhere, does too). Shown to
 * anyone with someone to ask (their assistant, or a company agent they may
 * reach), never on AI > Chats or while the panel is open. A dot when an
 * answer landed they have not read; live, through the chat timeline pings.
 * It marks the page (data-ask-fab) so lists end above it, and rises above a
 * pinned save bar (data-save-bar, SaveBar) instead of covering Save.
 * Below modals, panels and toasts (z-40).
 */
export function AskButton() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const pathname = usePathname();
  const allowed = !!teamMemberId && !!access && access.role !== 'agent' && isModuleEnabled(access, 'agents') && !isDemoMode;
  const { data } = useRead(allowed ? appChatUnreadRead(false) : null);
  const [panelOpen, setPanelOpen] = useState(false);
  // The shell renders only in the browser (after sign-in), so the platform is known at once.
  const [shortcut] = useState(() => askShortcut(isMacPlatform()));
  useEffect(() => {
    const onState = (event: Event) => setPanelOpen(!!(event as CustomEvent<{ open: boolean }>).detail?.open);
    window.addEventListener(ASK_STATE_EVENT, onState);
    return () => window.removeEventListener(ASK_STATE_EVENT, onState);
  }, []);
  const shown = allowed && !!data?.available && !pathname.startsWith('/ai/chat');
  useEffect(() => {
    if (!shown) return;
    document.documentElement.dataset.askFab = '';
    return () => { delete document.documentElement.dataset.askFab; };
  }, [shown]);
  // An agent working on one of yours shows as typing dots, until its lease or typing runs out.
  const workingUntil = data?.working_until ? Date.parse(data.working_until) : 0;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!(workingUntil > Date.now())) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(workingUntil - Date.now() + 50, 60_000));
    return () => window.clearTimeout(timer);
  }, [workingUntil, now]);
  if (!shown || panelOpen) return null;
  const unread = data.unread > 0;
  const typing = (data.working?.length ?? 0) > 0 && workingUntil > now;
  // Pointing at it warms the panel: the chats and the last conversation, so it opens with them.
  const warm = () => {
    void warmRead(appChatsRead(false));
    const last = readLast();
    if (last) void warmRead(appChatThreadRead(last));
  };
  const Icon = ICONS.agent;
  const label = typing ? 'Chat with AI, an agent is replying' : unread ? 'Chat with AI, new answers waiting' : 'Chat with AI';
  return (
    <div className="ask-fab fixed z-40">
      <Tooltip content={<span className="inline-flex items-center gap-2">Chat with AI <kbd className="font-sans text-zinc-400">{shortcut.label}</kbd></span>} position="left">
        <button
          type="button"
          onPointerEnter={warm}
          onFocus={warm}
          onClick={() => openAsk()}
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
