import type { ManagementView } from '@/lib/agent-sections';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { AccessSkeleton, BillingSkeleton, ProjectsSkeleton, RulesSkeleton, RunsSkeleton } from './ProfileLoading';

export function ManagementSkeleton({ view }: { view: ManagementView }) {
  switch (view) {
    case 'access': return <AccessSkeleton personal own />;
    case 'billing': return <BillingSkeleton />;
    case 'projects': return <ProjectsSkeleton canAdd={false} />;
    case 'rules': return <RulesSkeleton notes={false} />;
    case 'agent-runs': return <RunsSkeleton />;
    case 'history': return <div className="glass-card rounded-xl p-4 lg:p-5"><ActivityTimeline agentEntries={[]} loading frame="none" /></div>;
  }
}
