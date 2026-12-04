'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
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
 * The sidebar's Ask button: opens the Ask panel over the page (Cmd+J on
 * a Mac, Alt+J elsewhere, does too), or AI > Chats when that page is open. Shown to anyone
 * with someone to ask (their assistant, or a company agent they may reach).
 * A dot when an answer landed that they have not read while the panel was
 * closed; live, through the chat timeline pings.
 */
export function AskButton({ onOpen }: { onOpen?: () => void }) {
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
  if (!allowed || !data?.available) return null;
  const unread = !panelOpen && data.unread > 0;
  const onChatPage = pathname.startsWith('/ai/chat');
  const className = `group flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${
    panelOpen ? 'bg-brand-500/15 text-white glow-brand-soft' : 'bg-white/[0.04] text-zinc-200 ring-1 ring-inset ring-white/[0.07] hover:bg-white/[0.07] hover:text-white'
  }`;
  // Pointing at it warms the panel: the chats and the last conversation, so it opens with them.
  const warm = () => {
    void warmRead(appChatsRead(false));
    const last = readLast();
    if (last) void warmRead(appChatThreadRead(last));
  };
  const inner = (
    <>
      <span className="relative flex-shrink-0">
        <ICONS.ai size={18} aria-hidden="true" className="text-brand-300" />
        {unread && <span className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-brand-400 ring-2 ring-[var(--color-surface)]" aria-hidden="true" />}
      </span>
      <span className="flex-1 text-left font-medium">Ask</span>
      {unread && <span className="sr-only">New answers waiting</span>}
      <kbd className="hidden rounded border border-white/10 px-1.5 py-px font-sans text-[11px] text-zinc-500 lg:inline">{shortcut.label}</kbd>
    </>
  );
  if (onChatPage) return <Link href="/ai/chat" className={className} onClick={onOpen} aria-label={unread ? 'Ask, new answers waiting' : 'Ask'}>{inner}</Link>;
  return (
    <Tooltip content={`Ask your assistant or company AI (${shortcut.label})`} position="right" className="w-full">
      <button type="button" className={className} onPointerEnter={warm} onFocus={warm} onClick={() => { onOpen?.(); openAsk(); }} aria-label={unread ? 'Ask, new answers waiting' : 'Ask'} aria-keyshortcuts={shortcut.aria}>
        {inner}
      </button>
    </Tooltip>
  );
}
