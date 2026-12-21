'use client';

import { useState } from 'react';
import { Bell, CheckCheck } from 'lucide-react';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { CountBadge } from '@/components/ui/CountBadge';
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
 * leaves them out, so each notice lives in one place. Unread status
 * stays in the feed.
 */
export function AgentUpdatesCard({ paired }: { paired: boolean }) {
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

  const showMore = async () => {
    const next = shown + STEP;
    if (next > listed && updates.hasMore && !(await updates.loadMore())) return;
    setShown(next);
  };

  return (
    <Card toolbar scrollBody={paired} title="Agent updates" id="agent-updates" icon={<Bell />}
      className={paired ? undefined : 'mx-auto max-w-4xl'}
      bodyClassName={paired
        ? 'border-t border-white/[0.06] @3xl/history:max-h-[clamp(20rem,45dvh,36rem)] @3xl/history:overflow-y-auto'
        : 'border-t border-white/[0.06]'}
      afterTitle={<CountBadge count={updates.unread} label={`${updates.unread} unread`} />}
      action={updates.unread > 0 && (
        <Button variant="secondary" size="sm" onClick={() => void updates.markAllRead()}>
          <CheckCheck className="hidden sm:block" size={14} aria-hidden="true" />
          Mark all read
        </Button>
      )}
    >
      {updates.failed && listed > 0 && (
        <EmptyState compact variant="error" title="Could not refresh agent updates" description="Showing the last updates we received." onRetry={updates.reload} />
      )}
      {!listed && !updates.failed ? (updates.loading ? (
        <SkeletonRows label="Loading agent updates" leading="icon" rows={STEP} />
      ) : (
        <EmptyState icon={<Bell />} title="No agent updates" description="New drafts, suggestions and changes to your agents will appear here." />
      )) : updates.failed && listed === 0 ? (
        <EmptyState compact variant="error" title="Could not load agent updates" description="Check your connection, then try again." onRetry={updates.reload} className="pb-4" />
      ) : (
        <>
          <ul className="divide-y divide-white/[0.06]">
            {updates.items.slice(0, shown).map((n) => (
              <li key={n.id}>
                <UpdateRow notification={n} team={team} viewerId={teamMemberId ?? null} onOpen={open} onDone={(row) => void done(row)} />
              </li>
            ))}
          </ul>
          {updates.moreFailed ? (
            <EmptyState compact variant="error" title="Could not load more updates" onRetry={() => void showMore()} retrying={updates.loadingMore} />
          ) : (
            <ShowMore divider shown={Math.min(shown, listed)} total={total} step={STEP} busy={updates.loadingMore} onMore={() => void showMore()} noun="agent updates" />
          )}
        </>
      )}
    </Card>
  );
}
