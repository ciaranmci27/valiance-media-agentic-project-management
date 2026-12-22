import type { ManagementView } from '@/lib/agent-sections';
import { ProfileActivitySkeleton } from './ActivityLayout';
import { AccessSkeleton, BillingSkeleton, ProjectsSkeleton, RulesSkeleton } from './ProfileLoading';

export function ManagementSkeleton({ view }: { view: ManagementView }) {
  switch (view) {
    case 'access': return <AccessSkeleton personal own />;
    case 'billing': return <BillingSkeleton />;
    case 'projects': return <ProjectsSkeleton canAdd={false} />;
    case 'rules': return <RulesSkeleton notes={false} showApproval={false} />;
    case 'agent-runs':
    case 'history': return <ProfileActivitySkeleton personal runsFirst={view === 'agent-runs'} />;
  }
}
