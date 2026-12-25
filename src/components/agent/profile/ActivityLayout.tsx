import type { ReactNode } from 'react';
import { History } from 'lucide-react';
import { Card, CardRow } from '@/components/ui/Card';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { PROFILE_FEED_BODY, RunsSkeleton } from './ProfileLoading';

/** The end of Overview: what changed beside every run. */
export function ActivityLayout({ personal, timeline, runs, anchor }: {
  personal: boolean; timeline: ReactNode; runs: ReactNode; anchor?: string;
}) {
  return (
    <div className="@container">
      <CardRow className="@[68rem]:grid-cols-2">
        <Card id={anchor} title={personal ? 'Workspace activity' : 'Recent activity'} toolbar icon={<History />}
          scrollBody bodyClassName={PROFILE_FEED_BODY}>
          {timeline}
        </Card>
        {runs}
      </CardRow>
    </div>
  );
}

export function ProfileActivitySkeleton({ personal }: { personal: boolean }) {
  return <ActivityLayout personal={personal}
    timeline={<ActivityTimeline agentEntries={[]} loading frame="profile" visible={10} />} runs={<RunsSkeleton />} />;
}
