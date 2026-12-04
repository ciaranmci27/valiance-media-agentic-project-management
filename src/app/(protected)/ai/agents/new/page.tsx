'use client';

import { Suspense } from 'react';
import { HireFlow } from '@/components/agent/hire/HireFlow';
import { NoAccessState } from '@/components/modules/ModuleGate';
import { Button } from '@/components/ui/Button';
import { useAuth } from '@/lib/auth-context';
import { hasPermission } from '@/lib/access-control';
import { aiHomeHref } from '@/lib/ai-home';

/** Hire an agent: the guided setup (template, identity, projects, powers, connect). */
export default function HireAgentPage() {
  const { access } = useAuth();
  // Hiring is its own permission (Owners by default, grantable), on top of managing agents (the layout's gate).
  if (access && !(hasPermission(access, 'agents.hire') && hasPermission(access, 'team.manage'))) {
    return (
      <NoAccessState module="agents" title="You can't hire agents yet" body="Hiring an agent needs permission to hire agents. Ask an Owner to hire one, or to give you that permission."
        action={<Button href={aiHomeHref('company')} variant="secondary" size="sm">Open AI Agents</Button>} />
    );
  }
  // The flow reads ?project= (hiring from a project's Agents tab), which needs a Suspense boundary.
  return (
    <Suspense fallback={null}>
      <HireFlow />
    </Suspense>
  );
}
