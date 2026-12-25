'use client';

import { useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { agentSetupNotice, canWatchAiServer } from '@/lib/agent-setup-notice';
import { useRead } from '@/lib/query-cache';
import { aiServerRead } from '@/lib/reads';
import { useUpdateNotice } from '@/components/settings/updates/UpdateNotice';
import { AnnouncementBar } from './AnnouncementBar';

/** Share the sidebar's cached watch. An outage takes the update's place without dismissing it. */
export function WorkspaceNotices() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const pathname = usePathname();
  const tab = useSearchParams().get('tab');
  const update = useUpdateNotice();
  const watch = canWatchAiServer(access, teamMemberId, isDemoMode);
  const server = useRead(watch ? aiServerRead : null);
  const [dismissed, setDismissed] = useState<{ member: string; since: string } | null>(null);
  const issue = agentSetupNotice(server.data?.heartbeat, pathname, tab,
    dismissed && dismissed.member === teamMemberId ? dismissed.since : null);

  if (!teamMemberId || !issue) return update;
  return (
    <AnnouncementBar tone="warning" href={issue.href} action={issue.action} external={issue.external} dismissLabel="Dismiss this outage"
      onDismiss={() => setDismissed({ member: teamMemberId, since: issue.since })}>
      {issue.message}
    </AnnouncementBar>
  );
}
