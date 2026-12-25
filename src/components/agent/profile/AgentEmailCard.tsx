'use client';

import { Mail } from 'lucide-react';
import { agentInboxesRead } from '@/components/agent/agent-inboxes';
import { EMAIL_PAGES } from '@/components/settings/settings-groups';
import { ActionRow, RowList, StatePill, inboxHref } from '@/components/settings/email/overview-rows';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { EmptyState } from '@/components/ui/EmptyState';
import { SkeletonRows } from '@/components/ui/Skeleton';
import { ICONS } from '@/lib/icons';
import { useRead } from '@/lib/query-cache';

/** Abilities > Email of a company agent: the team inboxes it sorts. Whether it asks first is beside its other rules. */
export function AgentEmailCard({ agentId, name, isDemo }: { agentId: string; name: string; isDemo: boolean }) {
  const read = useRead(agentInboxesRead(agentId, 'team', isDemo));
  const inboxes = read.data;
  return (
    <Card title="Email" icon={<Mail />} id="agent-email"
      action={<Button size="sm" variant="secondary" href={EMAIL_PAGES.handler}>Team inboxes</Button>}>
      {read.failed ? <EmptyState compact variant="error" title="Could not load its inboxes" onRetry={read.reload} />
        : !inboxes ? <SkeletonRows label="Loading its inboxes" rows={1} action className="-mx-4 lg:-mx-5" />
        : !inboxes.length ? <p className="text-sm text-zinc-400">{name} sorts no inbox. Choose it as the handler of a team inbox to have it read and file that mail.</p>
        : (
          <RowList label={`Inboxes ${name} sorts`}>
            {inboxes.map(inbox => (
              <ActionRow key={inbox.id} icon={<ICONS.inbox />} title={inbox.name} state={<StatePill inbox={inbox} />}
                meta={<span className="wrap-anywhere">{inbox.address}</span>}
                actions={<Button size="sm" variant="secondary" href={inboxHref(inbox.id)}>Open</Button>} />
            ))}
          </RowList>
        )}
    </Card>
  );
}
