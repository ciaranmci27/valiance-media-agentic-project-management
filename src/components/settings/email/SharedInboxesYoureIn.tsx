'use client';

import { useEffect, useMemo, useState } from 'react';
import { Inbox, Users } from 'lucide-react';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { Pill } from '@/components/ui/Pill';
import { relativeTime } from '@/components/settings/EmailConnectChecklist';
import { useDemo } from '@/lib/demo-context';
import { inboxSettingsClient } from '@/lib/communications/inbox-client';
import type { InboxMember, InboxMembershipList } from '@/lib/communications/inbox-types';

/**
 * Settings > Email, for everyone: the shared inboxes you are in, read only.
 * Each with its address, your role, who else is in it and who handles it, so
 * a person new to it knows where their mail comes from and who to ask.
 */

const names = (list: InboxMember[]) => {
  if (list.length === 0) return null;
  const shown = list.slice(0, 3).map((m) => m.name);
  return list.length > 3 ? `${shown.join(', ')} and ${list.length - 3} more` : shown.join(', ');
};

export function SharedInboxesYoureIn({ myId, canManage, isOwner = false }: { myId: string | null; canManage: boolean; isOwner?: boolean }) {
  const { isDemoMode } = useDemo();
  const client = useMemo(() => inboxSettingsClient(isDemoMode), [isDemoMode]);
  const [data, setData] = useState<InboxMembershipList | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    client.memberships().then((value) => { if (!cancelled) setData(value); }, () => { if (!cancelled) setData(null); });
    return () => { cancelled = true; };
  }, [client, attempt]);

  return (
    <Card fill title="Shared inboxes you're in" icon={<Users />} id="shared-youre-in"
      description="Team inboxes you read. Whoever manages shared inboxes chooses who is in each one.">
      {data === undefined ? (
        <div aria-busy="true" aria-label="Loading your shared inboxes" className="h-24 rounded-lg bg-white/[0.03] motion-safe:animate-pulse" />
      ) : data === null ? (
        <EmptyState variant="error" compact title="Couldn't load your shared inboxes" description="Check your connection and try again." onRetry={() => { setData(undefined); setAttempt((n) => n + 1); }} />
      ) : data.inboxes.length === 0 ? (
        <EmptyState compact icon={<Inbox />} title="You're not in a shared inbox yet"
          description={canManage && isOwner ? 'Add yourself or others from Shared inboxes below.'
            : canManage ? 'You choose who is in each inbox below; an Owner adds you to one.'
              : 'When someone adds you to one, like support@, it shows here and in your Inbox.'} />
      ) : (
        <div className="card-scroll"><ul className="divide-y divide-white/[0.06] rounded-lg border border-white/[0.08]">
          {data.inboxes.map((inbox) => {
            const others = inbox.members.filter((m) => !(m.kind === 'person' && m.id === myId));
            const handlers = inbox.members.filter((m) => m.role === 'handler');
            return (
              <li key={inbox.id} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <p className="min-w-0 text-sm font-medium text-white">{inbox.name}</p>
                  <Pill tone={inbox.role === 'handler' ? 'info' : 'neutral'}>{inbox.role === 'handler' ? 'You handle it' : 'Member'}</Pill>
                  {!inbox.enabled && <Pill tone="neutral" dot>Off</Pill>}
                </div>
                <p className="mt-0.5 break-all font-mono text-xs text-zinc-400">{inbox.address}</p>
                <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">
                  <div className="min-w-0"><dt className="inline text-zinc-400">With </dt><dd className="inline text-zinc-200">{names(others) ?? 'only you'}</dd></div>
                  <div className="min-w-0"><dt className="inline text-zinc-400">Handled by </dt><dd className="inline text-zinc-200">{names(handlers) ?? 'nobody yet'}</dd></div>
                  {inbox.last_received_at && <div className="min-w-0 text-zinc-400">Last email {relativeTime(inbox.last_received_at)}</div>}
                </dl>
              </li>
            );
          })}
        </ul></div>
      )}
    </Card>
  );
}
