'use client';

import { useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ShowMore } from '@/components/ui/ShowMore';
import { toast } from '@/components/ui/Toast';
import { UpdateRow } from '@/components/notifications/UpdateRow';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useUpdates } from '@/lib/use-updates';
import { safeNotificationLink, type NotificationView } from '@/lib/notifications';
import { openLink } from '@/lib/panels';

/** How many show at first, and how many each Show more adds. */
const STEP = 5;

/**
 * Agent updates: agents' own notices for this person (an agent went
 * offline, came back or spent its budget, its suggestions, goals and
 * messages, an assistant that stopped working, a question that expired, a
 * reply draft). The same Updates as Notifications, in scope agents
 * (isAgentCategory), with the same read and Done actions; Notifications
 * leaves them out, so each notice lives in one place. Their unread count
 * joins the AI entry's badge and this tab's (useAiHub), never the bell's.
 */
export function AgentUpdatesCard() {
  const { team } = useApp();
  const { teamMemberId } = useAuth();
  const updates = useUpdates('updates', 'agents');
  const [shown, setShown] = useState(STEP);
  const listed = updates.items.length;
  const total = Math.max(updates.total ?? listed, listed);

  const open = (n: NotificationView) => {
    void updates.markRead(n.id);
    const link = safeNotificationLink(n.link);
    if (link) openLink(link);
  };

  const done = async (n: NotificationView) => {
    if (!(await updates.setDone(n.id, true))) {
      toast('error', 'Could not mark it done');
      return;
    }
    toast('success', 'Marked done', { action: { label: 'Undo', onClick: () => void updates.setDone(n.id, false) } });
  };

  if (!listed && !updates.failed) {
    return (
      <div id="agent-updates">
        {updates.loading ? (
          <Skeleton label="Loading agent updates" className="space-y-3">
            <Bone className="h-5 w-36" />
            <Bone className="h-16 w-full" />
            <Bone className="h-16 w-full" />
          </Skeleton>
        ) : (
          <EmptyState framed icon={<Bell />} title="No agent updates" description="New drafts, suggestions and changes to your agents will appear here." />
        )}
      </div>
    );
  }

  const showMore = async () => {
    const next = shown + STEP;
    if (next > listed && updates.hasMore) await updates.loadMore();
    setShown(next);
  };

  return (
    <Card
      title="Agent updates"
      icon={<Bell />}
      id="agent-updates"
      afterTitle={updates.unread > 0 ? <span className="text-xs font-normal text-zinc-400">{updates.unread} unread</span> : undefined}
      action={updates.unread > 0 ? (
        <Button variant="ghost" size="sm" icon={<CheckCheck size={14} aria-hidden="true" />} onClick={() => void updates.markAllRead()}>
          Mark all read
        </Button>
      ) : undefined}
      bodyClassName=""
    >
      {updates.failed && listed === 0 ? (
        <EmptyState compact variant="error" title="Could not load agent updates" description="Check your connection, then try again." onRetry={updates.reload} className="pb-4" />
      ) : (
        <>
          <ul className="divide-y divide-white/[0.06] border-t border-white/[0.06]">
            {updates.items.slice(0, shown).map((n) => (
              <li key={n.id}>
                <UpdateRow notification={n} team={team} viewerId={teamMemberId ?? null} onOpen={open} onDone={(row) => void done(row)} />
              </li>
            ))}
          </ul>
          <ShowMore shown={Math.min(shown, listed)} total={total} step={STEP} busy={updates.loadingMore} onMore={() => void showMore()} noun="agent updates" className="border-t border-white/[0.06]" />
        </>
      )}
    </Card>
  );
}
