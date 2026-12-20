'use client';

import { useState } from 'react';
import { usePathname } from 'next/navigation';
import { AnnouncementBar } from '@/components/layout/AnnouncementBar';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead } from '@/lib/query-cache';
import { updatesRead } from './updates-data';
import { activeRun, newestPending } from './update-phase';

const DISMISSED_KEY = 'pm-update-notice-dismissed';

function readDismissed(): string | null {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
}

function writeDismissed(version: string) {
  try {
    window.localStorage.setItem(DISMISSED_KEY, version);
  } catch {
    // Private windows and blocked storage: the notice just comes back next session.
  }
}

/**
 * One quiet line across the top of the app when a new version is out, for
 * Owners only. It reads the updates state once a session (the same read
 * Settings > Updates uses, so a visit there refreshes it), never polls, and
 * stays dismissed until the next version.
 */
export function useUpdateNotice() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const pathname = usePathname();
  const isOwner = access?.role === 'owner';
  const { data } = useRead(isOwner && !isDemoMode ? updatesRead : null);
  const [dismissed, setDismissed] = useState<string | null>(() => (typeof window === 'undefined' ? null : readDismissed()));

  if (!isOwner || isDemoMode || !data || data.role !== 'install') return null;
  const newest = newestPending(data);
  if (!newest || dismissed === newest.version) return null;
  // The page itself says it all; an update under way (or stopped) shows beside Settings in the sidebar instead.
  if (pathname.startsWith('/settings/updates')) return null;
  if (activeRun(data)) return null;

  const dismiss = () => {
    writeDismissed(newest.version);
    setDismissed(newest.version);
  };

  return (
    <AnnouncementBar tone="update" href="/settings/updates" action="See what's new"
      dismissLabel={`Dismiss until the version after ${newest.version}`} onDismiss={dismiss}>
      Version <span className="font-mono text-zinc-100">{newest.version}</span> is available.
    </AnnouncementBar>
  );
}
