'use client';

import { useEffect } from 'react';
import { AgentPageActionsSkeleton, AgentPageTitleSkeleton } from '@/components/agent/AgentPage';
import { ProfileSession } from '@/components/agent/profile/ProfileSession';
import { useFormSnapshot } from '@/lib/use-form-snapshot';
import { EmptyState } from '@/components/ui/EmptyState';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Header } from '@/components/layout/Header';
import {
  OverviewSkeleton, PeopleSkeleton, RulesSkeleton, SettingsSkeleton, useProfileHash,
} from '@/components/agent/profile/ProfileLoading';
import { ProfileActivitySkeleton } from '@/components/agent/profile/ActivityLayout';
import { TAB_SUBTITLES, profileDestination, profileSubtitles } from '@/components/agent/profile/profile-state';
import { ProfileSkeleton } from '@/components/ai/profile/ProfileLayout';
import { profileSection, profileTabs } from '@/lib/agent-profile';
import { AGENT_TAB_LABELS, agentTabOf } from '@/lib/agent-sections';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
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
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const manageAgents = hasPermission(access, 'agents.manage');
  const detail = useRead(agentDetailRead(agentId, isDemoMode));
  const manageKeys = hasPermission(access, 'api_keys.manage_all');
  const identity = `${teamMemberId}/${access?.role}/${access?.status}/${manageAgents}/${manageKeys}/${isDemoMode}/${agentId}`;
  const last = useFormSnapshot(identity, detail.data);
  // A read without an answer can be a reconnect. Pause the whole editor
  // tree together, including notes and Access, until ownership is confirmed.
  // Null is a definitive refusal and removes the entire tree.
  const checking = detail.data === undefined && !!last;
  const current = checking ? { ...detail, data: last, loading: false, failed: false } : detail;
  const allowed = last !== null && agentProfileAccess({ manageAgents, isOwner: last?.is_owner });
  if (allowed || detail.data === undefined) return <>
    {allowed && (
      <ProfileSession key={identity} current={current} checking={checking}>{children}</ProfileSession>
    )}
    {(checking || !allowed) && detail.loading && (
      <CheckingProfile />
    )}
    {detail.failed && (checking || !allowed) && (
      <EmptyState framed variant="error" title="Could not check agent access"
        description="Check your connection and try again." onRetry={detail.reload} />
    )}
  </>;
  // They reached the agent (a link, its name somewhere) but do not manage it: say who can, and where they can read about it.
  return (
    <NoAccessState module="agents" title={AGENT_NO_MANAGE_TITLE} body="You can still read about it on its Team profile, and ask it for help where it works."
      action={<Button href={`/team/${encodeURIComponent(agentId)}`} variant="secondary" size="sm">Open its Team profile</Button>} />
  );
}

/** Keep the page shape without exposing names, grants or a previous editor during a check. */
function CheckingProfile() {
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const manager = hasPermission(access, 'agents.manage');
  const billing = isModuleEnabled(access, 'billing') && hasPermission(access, 'billing.manage');
  const tabs = profileTabs({ activity: false, limits: true });
  const { active } = profileDestination(useSearchParams().get('tab'), useProfileHash(), tabs);
  return (
    <Skeleton label="Checking access">
      <div aria-hidden="true" inert>
        <Header title={<AgentPageTitleSkeleton />} wrapTitle
          subtitle={TAB_SUBTITLES[active]} subtitleOptions={profileSubtitles(tabs)}
          back={manager && <Bone className="h-7 w-24" />} actions={<AgentPageActionsSkeleton more={false} />} />
        <div className="p-4 lg:p-6">
          <div className="border-b border-white/[0.08] px-3 pt-2 pb-2.5 text-sm font-medium text-zinc-400">
            {AGENT_TAB_LABELS[agentTabOf(profileSection(active))]}
          </div>
          <div className="pt-6">
            {active === 'profile' && <ProfileSkeleton isDemo={isDemoMode} />}
            {active === 'rules' && <RulesSkeleton />}
            {active === 'projects' && <PeopleSkeleton personal={false} canAdd={false} />}
            {active === 'limits' && <SettingsSkeleton billing={billing} />}
            {active === 'overview' && (
              <div className="space-y-6">
                <OverviewSkeleton />
                {manager && <ProfileActivitySkeleton personal={false} />}
              </div>
            )}
          </div>
        </div>
      </div>
    </Skeleton>
  );
}
