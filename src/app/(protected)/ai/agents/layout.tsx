'use client';

import { Activity, useEffect, useState } from 'react';
import { ProfileRead, type ProfileAnswer } from '@/components/agent/profile/ProfileRead';
import { useDiscardGuard } from '@/components/ui/useDiscardGuard';
import { useFormSnapshot } from '@/lib/use-form-snapshot';
import { EmptyState } from '@/components/ui/EmptyState';
import { OverlayScope } from '@/components/ui/OverlayScope';
import { Bone, Skeleton } from '@/components/ui/Skeleton';
import { Header } from '@/components/layout/Header';
import {
  AccessSkeleton, BillingSkeleton, OverviewSkeleton, ProjectsSkeleton, RulesSkeleton, RunsSkeleton, useProfileHash,
} from '@/components/agent/profile/ProfileLoading';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { TAB_LABELS, TAB_SUBTITLES, profileDestination, profileSubtitles } from '@/components/agent/profile/profile-state';
import { ProfileSkeleton } from '@/components/ai/profile/ProfileLayout';
import { profileTabs } from '@/lib/agent-profile';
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
  const tabs = profileTabs(manager, billing);
  const { active, view } = profileDestination(useSearchParams().get('tab'), useProfileHash(), tabs);
  return (
    <Skeleton label="Checking access">
      <div aria-hidden="true" inert>
        <Header title={<Bone className="h-8 w-40 max-w-full" />} wrapTitle
          subtitle={TAB_SUBTITLES[view]} subtitleOptions={profileSubtitles(tabs)}
          back={manager && <Bone className="h-7 w-24" />} actions={<Bone className="h-9 w-24 rounded-lg" />} />
        <div className="p-4 lg:p-6">
          <div className="border-b border-white/[0.08] px-3 pt-2 pb-2.5 text-sm font-medium text-zinc-400">
            {TAB_LABELS[active]}
          </div>
          <div className="pt-6">
            {view === 'profile' && <ProfileSkeleton isDemo={isDemoMode} />}
            {view === 'rules' && <RulesSkeleton notes={false} />}
            {view === 'projects' && <ProjectsSkeleton canAdd={false} />}
            {view === 'access' && <AccessSkeleton personal={false} />}
            {view === 'billing' && <BillingSkeleton />}
            {view === 'overview' && <OverviewSkeleton />}
            {view === 'runs' && <RunsSkeleton />}
            {view === 'activity' && <div className="glass-card rounded-xl p-4 lg:p-5">
              <ActivityTimeline agentEntries={[]} loading frame="none" />
            </div>}
          </div>
        </div>
      </div>
    </Skeleton>
  );
}

/** Pausing the editor disconnects its effects. Protect its last reported
 * edits even while it is hidden. Losing access unmounts this guard too. */
function ProfileSession({ current, checking, children }: {
  current: ProfileAnswer; checking: boolean; children: React.ReactNode;
}) {
  const [dirty, setDirty] = useState(false);
  const router = useRouter();
  const guard = useDiscardGuard(dirty, () => router.push('/ai?tab=agents'),
    'Leaving this agent discards your unsaved edits.', { links: true });
  return <>
    <Activity mode={checking ? 'hidden' : 'visible'}>
      <OverlayScope>
        <ProfileRead.Provider value={{ ...current, onDirtyChange: setDirty }}>{children}</ProfileRead.Provider>
      </OverlayScope>
    </Activity>
    {guard.dialog}
  </>;
}
