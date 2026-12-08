'use client';

import { useEffect, useState, useCallback } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Modal from '@/components/ui/Modal';
import { useAuth } from '@/lib/auth-context';
import { isModuleEnabled } from '@/lib/access-control';
import type { ModuleId } from '@/lib/modules/registry';
import { isQuickSearchShortcut, quickSearchShortcutLabel } from '@/lib/quick-search';
import { isMacPlatform } from '@/components/chat/AskPanel';
import { OPEN_QUICK_SEARCH_EVENT, QuickSearch } from './QuickSearch';

// A shortcut to a module's page works, and is listed, only while the module is on.
const SHORTCUTS: { keys: string[]; description: string; module?: ModuleId }[] = [
  { keys: ['G', 'D'], description: 'Go to Dashboard' },
  { keys: ['G', 'P'], description: 'Go to Projects' },
  { keys: ['G', 'L'], description: 'Go to Leads', module: 'sales' },
  { keys: ['G', 'C'], description: 'Go to Contacts', module: 'contacts' },
  { keys: ['G', 'T'], description: 'Go to Team' },
  { keys: ['G', 'S'], description: 'Go to Settings' },
  { keys: ['Ctrl K'], description: 'Search everything' },
  { keys: ['/'], description: 'Focus search' },
  { keys: ['?'], description: 'Show keyboard shortcuts' },
  // The Inbox's own keys (InboxView): they work on the Inbox page.
  { keys: ['J'], description: 'Inbox: next thread', module: 'inbox' },
  { keys: ['K'], description: 'Inbox: previous thread', module: 'inbox' },
  { keys: ['Enter'], description: 'Inbox: open the thread', module: 'inbox' },
  { keys: ['E'], description: 'Inbox: mark handled, then open the next that waits', module: 'inbox' },
  { keys: ['X'], description: 'Inbox: select the thread', module: 'inbox' },
  { keys: ['Esc'], description: 'Inbox: clear the selection', module: 'inbox' },
];

const ROUTES: Record<string, { href: string; module?: ModuleId }> = {
  d: { href: '/dashboard' },
  p: { href: '/projects' },
  l: { href: '/leads', module: 'sales' },
  c: { href: '/contacts', module: 'contacts' },
  t: { href: '/team' },
  s: { href: '/settings/account' },
};

export function KeyboardShortcuts() {
  const router = useRouter();
  const pathname = usePathname();
  const { access } = useAuth();
  const [showHelp, setShowHelp] = useState(false);
  const [pendingG, setPendingG] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLabel] = useState(() => quickSearchShortcutLabel(isMacPlatform()));
  const closeSearch = useCallback(() => setSearchOpen(false), []);

  // Ctrl K / Cmd K opens quick search from anywhere, a text box included
  // (the one shortcut that works while typing); the sidebar's Search row
  // sends OPEN_QUICK_SEARCH_EVENT.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !isQuickSearchShortcut(e)) return;
      e.preventDefault();
      setShowHelp(false);
      setSearchOpen((open) => !open);
    };
    const onOpen = () => setSearchOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_QUICK_SEARCH_EVENT, onOpen);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_QUICK_SEARCH_EVENT, onOpen);
    };
  }, []);

  const isInputFocused = useCallback(() => {
    const active = document.activeElement;
    if (!active) return false;
    const tag = active.tagName.toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select' || (active as HTMLElement).isContentEditable;
  }, []);

  useEffect(() => {
    let gTimer: ReturnType<typeof setTimeout> | null = null;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (isInputFocused()) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (!e.key) return;

      const key = e.key.toLowerCase();

      // Show shortcuts help
      if (key === '?' || (e.shiftKey && key === '/')) {
        e.preventDefault();
        setShowHelp(prev => !prev);
        return;
      }

      // Focus search (/ key)
      if (key === '/' && !e.shiftKey) {
        e.preventDefault();
        const searchInput = document.querySelector<HTMLInputElement>(
          'input[placeholder*="Search"], input[placeholder*="search"]'
        );
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        }
        return;
      }

      // "G" prefix for navigation
      if (key === 'g' && !pendingG) {
        setPendingG(true);
        gTimer = setTimeout(() => setPendingG(false), 1000);
        return;
      }

      if (pendingG) {
        setPendingG(false);
        if (gTimer) clearTimeout(gTimer);

        const route = ROUTES[key];
        if (route && (!route.module || isModuleEnabled(access, route.module)) && pathname !== route.href) {
          e.preventDefault();
          router.push(route.href);
        }
        return;
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      if (gTimer) clearTimeout(gTimer);
    };
  }, [pendingG, isInputFocused, router, pathname, access]);

  return (
    <>
    <QuickSearch open={searchOpen} onClose={closeSearch} />
    <Modal
      isOpen={showHelp}
      onClose={() => setShowHelp(false)}
      title="Keyboard shortcuts"
      size="sm"
    >
      <div className="space-y-1">
        {SHORTCUTS.filter((shortcut) => !shortcut.module || isModuleEnabled(access, shortcut.module)).map((shortcut) => ({
          ...shortcut, keys: shortcut.keys.map((key) => (key === 'Ctrl K' ? searchLabel : key)),
        })).map((shortcut) => (
          <div
            key={shortcut.description}
            className="flex items-center justify-between py-2 px-1"
          >
            <span className="text-sm text-zinc-300">{shortcut.description}</span>
            <div className="flex items-center gap-1">
              {shortcut.keys.map((key, i) => (
                <span key={i}>
                  {i > 0 && <span className="text-xs text-zinc-500 mx-0.5">then</span>}
                  <kbd className="inline-flex items-center justify-center min-w-[24px] h-6 px-1.5 text-xs font-mono font-medium text-zinc-300 bg-white/[0.06] border border-white/[0.08] rounded">
                    {key}
                  </kbd>
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>
    </Modal>
    </>
  );
}
