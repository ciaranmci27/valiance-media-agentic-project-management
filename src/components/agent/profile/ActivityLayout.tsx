import { Fragment, type ReactNode } from 'react';
import { History } from 'lucide-react';
import { Card, CardRow } from '@/components/ui/Card';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { PROFILE_FEED_BODY, RunsSkeleton } from './ProfileLoading';

/** Keep both feeds in the same panel. A Runs bookmark puts the table first,
 * including in the reading order on a phone. Preserve the filters when reordering. */
export function ActivityLayout({ personal, runsFirst, timeline, runs, anchor }: {
  personal: boolean; runsFirst: boolean; timeline: ReactNode; runs: ReactNode; anchor?: string;
}) {
  const changes = (
    <Card key="timeline" id={anchor} title={personal ? 'Workspace activity' : 'Recent activity'} toolbar icon={<History />}
      scrollBody bodyClassName={PROFILE_FEED_BODY}>
      {timeline}
    </Card>
  );
  const table = <Fragment key="runs">{runs}</Fragment>;
  return (
    <div className="@container">
      <CardRow className="@[68rem]:grid-cols-2">
        {runsFirst ? [table, changes] : [changes, table]}
      </CardRow>
    </div>
  );
}

export function ProfileActivitySkeleton({ personal, runsFirst }: { personal: boolean; runsFirst: boolean }) {
  return <ActivityLayout personal={personal} runsFirst={runsFirst}
    timeline={<ActivityTimeline agentEntries={[]} loading frame="profile" visible={10} />} runs={<RunsSkeleton />} />;
}
