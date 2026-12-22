'use client';

import { Suspense, useEffect } from 'react';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { viewAccess } from '@/lib/use-ai-hub';
import { myAssistantRead } from '@/lib/reads';
import { useRead } from '@/lib/query-cache';
import { EmptyState } from '@/components/ui/EmptyState';
import { ManagementSkeleton } from '@/components/agent/profile/ManagementSkeleton';
import { assistantSection, managementView } from '@/lib/agent-sections';
import { profileTabOf } from '@/lib/agent-profile';
import { useProfileRead } from '@/components/agent/profile/ProfileRead';
import { OverviewSkeleton, useProfileHash } from '@/components/agent/profile/ProfileLoading';
import { personalProfileHref } from '@/components/agent/profile/profile-state';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { AgentProfile } from '@/components/agent/profile/AgentProfile';

/** One agent's profile. Its tab is the URL's ?tab=, which needs a Suspense boundary. */
export default function AgentProfilePage() {
  const params = useParams();
  return (
    <Suspense fallback={null}>
      <ProfileRoute key={params.id as string} agentId={params.id as string} />
    </Suspense>
  );
}

// A bookmarked management URL for my own assistant belongs in my regular profile.
// Someone else's assistant always stays in the workspace's management view.
function ProfileRoute({ agentId }: { agentId: string }) {
  const { teamMemberId, access } = useAuth();
  const { isDemoMode } = useDemo();
  const detail = useProfileRead();
  const router = useRouter();
  const params = useSearchParams();
  const hash = useProfileHash();
  const mine = !isDemoMode && !!teamMemberId && detail.data?.agent.id === agentId
    && detail.data.agent.delegate_of === teamMemberId && viewAccess(access, true).companyAgents;
  const personal = useRead(mine ? myAssistantRead(false) : null);
  const destination = mine && personal.data?.agents_on && personal.data.enabled && personal.data.assistant?.id === agentId
    ? personalProfileHref(params.get('tab'), hash, params.get('task')) : null;
  useEffect(() => {
    if (destination) router.replace(destination);
  }, [destination, router]);
  if (mine && personal.failed && !personal.data) {
    return <EmptyState framed variant="error" title="Could not open your assistant" onRetry={personal.reload} />;
  }
  if (destination || (mine && personal.loading)) {
    const view = managementView(assistantSection(profileTabOf(params.get('tab'), hash).tab));
    return <div className="p-4 lg:p-6">{view ? <ManagementSkeleton view={view} /> : <OverviewSkeleton />}</div>;
  }
  return <AgentProfile agentId={agentId} />;
}
