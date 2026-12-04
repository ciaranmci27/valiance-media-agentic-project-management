'use client';

import { useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission } from '@/lib/access-control';
import { useRead } from '@/lib/query-cache';
import { agentDetailRead } from '@/lib/reads';
import { agentProfileAccess, agentProfileIdFrom } from '@/lib/agents-ui';
import { ModulePage, NoAccessState } from '@/components/modules/ModuleGate';
import { Button } from '@/components/ui/Button';
import { AGENT_NO_MANAGE_TITLE, HIRE_HREF, aiHomeHref, personalHireRedirect } from '@/lib/ai-home';

/**
 * One gate for every agent page under AI (/ai/agents/...): hiring and
 * anything added here later. A layout is the one place a new leaf can't
 * forget: the AI agents module must be on and the person must manage agents.
 * One exception: an agent's page (/ai/agents/<id>) also opens for that
 * agent's owners, in person or through a group (agentProfileAccess).
 */
export default function AgentLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const profileId = agentProfileIdFrom(pathname);
  // Hire makes company agents only: an old link into the personal path goes to Your assistant, for anyone.
  const forward = pathname === HIRE_HREF && typeof window !== 'undefined' ? personalHireRedirect(new URLSearchParams(window.location.search)) : null;
  useEffect(() => { if (forward) router.replace(forward); }, [forward, router]);
  if (forward) return null;
  if (profileId) return <ModulePage module="agents"><ProfileGate agentId={profileId}>{children}</ProfileGate></ModulePage>;
  return (
    <ModulePage module="agents" anyOf={['agents.manage']}
      noAccess={{ title: "You can't open agent setup", body: 'Setting up agents needs permission to manage agents. Your own AI is in AI Agents.', action: <Button href={aiHomeHref('assistant')} variant="secondary" size="sm">Open Your AI</Button> }}>
      {children}
    </ModulePage>
  );
}

/** agents.manage opens it at once; anyone else waits on the profile read's is_owner. */
function ProfileGate({ agentId, children }: { agentId: string; children: React.ReactNode }) {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const manageAgents = hasPermission(access, 'agents.manage');
  // The same cached read the profile shows, so an owner's page loads once.
  const detail = useRead(manageAgents || isDemoMode ? null : agentDetailRead(agentId));
  if (manageAgents) return <>{children}</>;
  if (!isDemoMode && detail.loading) return null;
  if (agentProfileAccess({ manageAgents, isOwner: detail.data?.is_owner })) return <>{children}</>;
  // They reached the agent (a link, its name somewhere) but do not manage it: say who can, and where they can read about it.
  return (
    <NoAccessState module="agents" title={AGENT_NO_MANAGE_TITLE} body="You can still read about it on its Team profile, and ask it for help where it works."
      action={<Button href={`/team/${encodeURIComponent(agentId)}`} variant="secondary" size="sm">Open its Team profile</Button>} />
  );
}
