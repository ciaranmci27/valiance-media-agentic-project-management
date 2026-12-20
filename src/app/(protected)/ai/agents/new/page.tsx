'use client';

import { Suspense } from 'react';
import { HireFlow } from '@/components/agent/hire/HireFlow';
import { companyHireAllowed } from '@/components/agent/hire/hire-access';
import { NoAccessState } from '@/components/modules/ModuleGate';
import { Button } from '@/components/ui/Button';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';
import { listOf } from '@/lib/agents-ui';

function HireLoading() {
  return (
    <Skeleton label="Loading agent setup" className="mx-auto max-w-5xl space-y-6 p-4 lg:p-8">
      <Bone className="h-8 w-2/3" />
      <Bone className="h-6 w-full" />
      <Bone className="h-5 w-1/3" />
      <Bone className="h-40 w-full rounded-xl" />
    </Skeleton>
  );
}

export default function HireAgentPage() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  if (!access) return <HireLoading />;
  // Authorized Owners can still try the existing simulation from a direct demo link.
  if (!companyHireAllowed(access, false) || (isDemoMode && access.role !== 'owner')) {
    const missing = listOf([
      !hasPermission(access, 'agents.manage') && 'manage agents',
      !hasPermission(access, 'agents.hire') && 'create agents',
      !hasPermission(access, 'team.manage') && 'manage the team',
    ].filter((permission): permission is string => !!permission));
    return (
      <NoAccessState module="agents" title="You can't create agents yet"
        body={missing ? `Ask an Owner for permission to ${missing}.` : 'Only a workspace Owner can try creating agents in the demo.'}
        action={<Button href={aiHomeHref('agents')} variant="secondary" size="sm">Open AI Agents</Button>} />
    );
  }
  return (
    <Suspense fallback={<HireLoading />}>
      <HireFlow key={`${access.member_id}/${access.role}/${isDemoMode}/${hasPermission(access, 'project_members.manage')}`} />
    </Suspense>
  );
}
