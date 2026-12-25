import type { ManagementView } from '@/lib/agent-sections';
import { ProfileActivitySkeleton } from './ActivityLayout';
import { ProjectsSkeleton, RulesSkeleton, SettingsSkeleton } from './ProfileLoading';

export function ManagementSkeleton({ view }: { view: ManagementView }) {
  switch (view) {
    case 'access':
    case 'limits': return <SettingsSkeleton own billing={false} />;
    case 'projects': return <ProjectsSkeleton canAdd={false} />;
    case 'rules': return <RulesSkeleton managedOnly />;
    case 'agent-runs':
    case 'history': return <ProfileActivitySkeleton personal />;
  }
}
