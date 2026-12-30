'use client';

import { useState } from 'react';
import { usePathname, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { agentSetupNotice, canWatchAiServer, chatBotNotice } from '@/lib/agent-setup-notice';
import { useRead } from '@/lib/query-cache';
import { aiServerRead } from '@/lib/reads';
import { useChatTroubles } from '@/lib/use-agent-troubles';
import { useUpdateNotice } from '@/components/settings/updates/UpdateNotice';
import { AnnouncementBar } from './AnnouncementBar';

/** Share the sidebar's cached watch. An outage takes the update's place without dismissing it: the AI server first, then a chat bot. */
export function WorkspaceNotices() {
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const pathname = usePathname();
  const tab = useSearchParams().get('tab');
  const update = useUpdateNotice();
  const watch = canWatchAiServer(access, teamMemberId, isDemoMode);
  const server = useRead(watch ? aiServerRead : null);
  const bots = useChatTroubles({ watch: true });
  const [dismissed, setDismissed] = useState<{ member: string; server?: string; chat?: string } | null>(null);
  const seen = dismissed && dismissed.member === teamMemberId ? dismissed : null;
  const outage = agentSetupNotice(server.data?.heartbeat, pathname, tab, seen?.server ?? null);
  const issue = outage ?? chatBotNotice(bots, access?.role === 'owner', pathname, tab, seen?.chat ?? null);

  if (!teamMemberId || !issue) return update;
  return (
    <AnnouncementBar tone="warning" href={issue.href} action={issue.action} external={issue.external} dismissLabel="Dismiss this outage"
      onDismiss={() => setDismissed({ ...seen, member: teamMemberId, [outage ? 'server' : 'chat']: issue.since })}>
      {issue.message}
    </AnnouncementBar>
  );
}
