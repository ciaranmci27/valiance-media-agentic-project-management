'use client';

import { aiHomeHref, NO_AI_SERVER_LABEL, companyAgentHowTo, orgPresence, runsOnItsOwn } from '@/lib/ai-home';
import { AgentProfilePanel, ProfileSkeleton } from '@/components/ai/AgentProfilePanel';
import { CompanyConnections } from './CompanyConnections';
import { assistantSection, managementTab, type AssistantSection, type ManagementView } from '@/lib/agent-sections';
import { HowToUseMe } from '@/components/ai/HowToUseMe';
import { useCompanyServerConnected } from '@/lib/use-ai-hub';
import { Activity, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle, Archive, ArchiveRestore, FolderKanban, ListChecks, LogOut, PauseCircle, PlayCircle, Plus, RefreshCw, StickyNote, Trash2, UserCheck, Users, UserX,
} from 'lucide-react';
import { useApp } from '@/lib/store';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { hasPermission, isModuleEnabled } from '@/lib/access-control';
import { invalidateTables, optimistic, peekRead, setReadData, useRead, warmRead, type ReadState } from '@/lib/query-cache';
import { ShowMore } from '@/components/ui/ShowMore';
import { TAB_LABELS, TAB_SUBTITLES, profileSubtitles, ownerGroupState, profileChat, profileDestination, profileProjects } from './profile-state';
import { useProfileRead } from './ProfileRead';
import { agentChanges } from '@/lib/agent-optimistic';
import {
  agentActivityRead, agentAutonomyRead, agentContextRead, agentDetailRead, agentRunFeedRead, agentTemplatesRead, allGroupsRead,
  appChatsRead, myAssistantRead, scopedBriefRead, useIntent,
} from '@/lib/reads';
import { useAutonomyChange } from '@/components/agent/useAutonomyChange';
import { AUTONOMY_FIELD_LABEL, type AutonomyView, autonomyPill, mayChangeAutonomy, type AutonomyLevel } from '@/lib/autonomy-levels';
import { saveAgentAutonomy } from '@/components/agent/autonomy-api';
import { AutonomyRequest } from '@/components/agent/AutonomyRequest';
import { Pill } from '@/components/ui/Pill';
import { agentLimitsOf, budgetSpent } from '@/lib/agent-limits';
import { groupTargetLabel, type GroupView } from '@/lib/groups';
import { NO_RUN_FILTERS, backlogLine, runTitle, type RunFeedFilters } from '@/lib/agents-tab';
import {
  canAddAgentToProject, cleanSettings, presenceOf, projectsLine, roleLabel, settingsDefaults,
  validateSettings, windowOf,
} from '@/lib/agents-ui';
import {
  activeKeys, agentHolds, dropsViewer, escalateDefaultLabel, ownerPickerOptions,
  ownersEditorStart, ownersSaveBody, periodWords, agentSubtitle, instancesLine, profileTabs,
  demoProfileView, rulesDraftOf, rulesPatch, startRulesForm, syncRulesForm, type AgentHold, type ProfileTab,
} from '@/lib/agent-profile';
import { agentSampleOf, applyAgentSample, sampleAgentsPause } from '@/lib/demo-agent-profile';
import {
  WorkspaceApiError, fieldErrorsFrom, workspaceApi, type AgentDetail, type AgentTemplateView, type SettingsValues,
} from '@/lib/agent-workspace';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { Button } from '@/components/ui/Button';
import { Header, HeaderBack } from '@/components/layout/Header';
import { AutoSave } from '@/components/ui/AutoSave';
import { EmptyState } from '@/components/ui/EmptyState';
import { MultiSelect } from '@/components/ui/inputs/MultiSelect';
import { Select } from '@/components/ui/inputs/Select';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { UndoLine } from '@/components/ui/UndoLine';
import { Tabs, tabId, tabPanelId, type TabItem } from '@/components/ui/Tabs';
import { Bone, Skeleton } from '@/components/projects/TabLayout';
import { toast } from '@/components/ui/Toast';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { AgentAvatar, OwnerStack, PresencePill } from '@/components/agent/AgentAvatar';
import { useAgentRoster } from '@/components/agent/AgentRoster';
import { useAgentsPause } from '@/components/agent/AgentsPauseBanner';
import { AssignmentList, saveAssignment, useTakeOffProject } from '@/components/agent/AssignmentList';
import { RulesFields } from '@/components/agent/PowersFields';
import { SettingsForm } from '@/components/agent/SettingsForm';
import { DEMO_NOTICE, LimitsPanel, limitsBody, limitsDraftOf, sameLimits, useAgentPause } from '@/components/agent/profile/LimitsPanel';
import { Card, CardRow } from '@/components/ui/Card';
import { ConnectSnippets, downloadText } from '@/components/agent/ConnectPanel';
import { ActivityLayout } from './ActivityLayout';
import { ActivityTimeline } from '@/components/agent/ActivityTimeline';
import { RunFeed } from '@/components/agent/runs/RunFeed';
import { RunDetailModal, RunStarted, RunStatusPill, runLengthLabel } from '@/components/agent/runs/RunParts';
import { ContextBrief } from '@/components/projects/BriefTab';
import { useProfileHash, GuideSkeleton, AccessSkeleton, ProjectsSkeleton, RulesSkeleton, FieldPlaceholder } from './ProfileLoading';
import { AccessTab } from '@/components/agent/profile/AccessTab';
import { agentBillingRead, BillingTab } from '@/components/agent/profile/BillingTab';
import { formatAgo } from '@/lib/time-format';
import { agentAccessRead, agentPowersRead, agentTreeRead } from '@/lib/agent-access-reads';

/**
 * Each tab keeps its edits while hidden. Profile owns identity and writing
 * preferences. Rules owns how it works. Access includes technical setup.
 * Activity links to both the recent timeline and the complete run feed.
 *
 * The header holds Pause and, for who manages the team, Suspend (Team
 * lists people only, so an agent is suspended here). A workspace Owner also
 * finds Retire there (it stops for good, its history stays, Restore brings it
 * back without its keys) and, for an agent with no history at all, Delete
 * permanently; each asks first, saying what happens. It says everything holding it back (suspended, every agent
 * paused, its person's pause, its own pause, a spent budget), each with the
 * way out. Edit controls show only to who may manage this agent: its
 * owners, or whoever manages the team; keys follow the server's rules
 * (api_keys.manage_all to see and revoke, a workspace Owner to make and
 * rotate). A personal agent works for one person: its keys and escalation
 * are theirs, so those controls are left out. A suspended agent shows how to
 * reactivate it and nothing that would be refused. An owner without
 * agents.manage opens it too (the /agent layout lets them in): row security
 * keeps runs and activity to agents.manage, so that tab, recent runs, the
 * current run's detail and the way back to all agents are left out for them.
 *
 * In demo mode every tab reads demo data (demo-agent-profile.ts) and writes
 * say they are not saved.
 */

type Tab = ProfileTab;
/** In demo mode a write says it is not saved; answers whether it was stopped. */
function demoStops(isDemoMode: boolean): boolean {
  if (isDemoMode) toast('info', DEMO_NOTICE);
  return isDemoMode;
}

export function AgentProfile({ agentId, embedded }: {
  agentId: string;
  /** A manager viewing their own assistant already has a header, tabs and history. */
  embedded?: { view: ManagementView; onChange: (view: AssistantSection) => void };
}) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { team, updateTeamMember, projects } = useApp();
  const { access, teamMemberId } = useAuth();
  const { isDemoMode } = useDemo();
  const detail = useProfileRead();
  const { openTask } = useTaskUrlParam();
  const [profileDirty, setProfileDirty] = useState(false);
  const [rulesDirty, setRulesDirty] = useState(false);
  const [billingDirty, setBillingDirty] = useState(false);
  const { onDirtyChange } = detail;
  const [audienceDirty, setAudienceDirty] = useState(false);
  const [modelDirty, setModelDirty] = useState(false);

  // A development demo server shows the states demo data does not reach (?sample=paused, suspended, ...).
  const sample = isDemoMode && process.env.NODE_ENV === 'development' ? agentSampleOf(searchParams.get('sample')) : null;
  const data = useMemo(() => (detail.data ? applyAgentSample(detail.data, sample) : null), [detail.data, sample]);
  const sampleWorkspacePause = useMemo(() => sampleAgentsPause(sample), [sample]);

  const manageAgents = hasPermission(access, 'agents.manage');
  const manageMembers = hasPermission(access, 'project_members.manage');
  const isWorkspaceOwner = access?.role === 'owner';
  const member = team.find((m) => m.id === agentId && m.role === 'agent');
  const owners = data?.owners ?? [];
  const ownerGroups = data?.owner_groups ?? [];
  // Runs and the timeline are row-secured to agents.manage. Billing has its own permission.
  const manageBilling = isModuleEnabled(access, 'billing') && hasPermission(access, 'billing.manage');
  const requested = embedded ? managementTab(embedded.view) : searchParams.get('tab');
  const hash = useProfileHash();
  const personal = !!(data ? data.agent.delegate_of : member?.delegate_of);
  const permitted = profileTabs(manageAgents, manageBilling, personal);
  const destination = profileDestination(requested, hash, permitted);
  // A legacy answer without ownership flags still needs membership to decide access.
  const needGroups = ['overview', 'access', 'rules'].includes(destination.active)
    || (ownerGroups.length > 0 && (data?.can_manage === undefined || data?.is_owner === undefined));
  const allGroups = useRead(!isDemoMode && needGroups ? allGroupsRead(false) : null);
  const myGroups = useMemo(() => new Set((allGroups.data ?? []).filter((g) => g.is_member).map((g) => g.id)), [allGroups.data]);
  const isOwnerOfIt = !!teamMemberId && (owners.some((o) => o.id === teamMemberId) || ownerGroups.some((g) => myGroups.has(g.id)));
  const canManage = isDemoMode ? !!data : (data?.can_manage ?? (isOwnerOfIt || hasPermission(access, 'team.manage')));
  const suspended = (data?.agent.status ?? member?.status) === 'suspended';
  const retiredAt = data?.agent.retired_at ?? null;
  const projectAccess = useMemo(() => profileProjects(agentId, data?.project_access, data ? projects : []),
    [agentId, data, projects]);
  // How to use it (company agents): what it does, where to reach it, things to ask. Chat opens only when this person may message it.
  const howTo = useMemo(() => (data && !data.agent.delegate_of ? companyAgentHowTo({
    title: data.agent.title,
    description: data.agent.description,
    projects: projectAccess.visible.map(p => p.name),
    rules: data.rules,
  }) : null), [data, projectAccess]);
  const ownAssistant = !!teamMemberId && data?.agent.delegate_of === teamMemberId;
  const canOpenProfile = isDemoMode || (access?.status === 'active' && access.role !== 'guest' && access.role !== 'agent'
    && (manageAgents || canManage || ownAssistant));
  const canReadContext = isDemoMode || canManage || hasPermission(access, 'team.read') || hasPermission(access, 'team.manage');
  const demoProfile = useMemo(() => isDemoMode && data ? demoProfileView(data, teamMemberId, member?.timezone) : undefined,
    [data, isDemoMode, member?.timezone, teamMemberId]);
  const shownTabs = permitted.filter((key) => key !== 'profile' || canOpenProfile);
  const { active, view, anchor } = shownTabs.includes(destination.active) ? destination : profileDestination(requested, hash, shownTabs);
  // Keep each visited panel mounted so filters and unsaved edits survive a tab switch.
  const [visited, setVisited] = useState<Set<Tab>>(() => new Set([active]));
  if (!visited.has(active)) setVisited(new Set(visited).add(active));
  const personalRead = useRead(ownAssistant && visited.has('profile') ? myAssistantRead(isDemoMode) : null);
  const personalView = personalRead.data;
  const capabilities = personalView?.assistant?.id === agentId ? personalView.capabilities : undefined;
  const autonomy = useRead(!embedded && (active === 'overview' || visited.has('rules')) ? agentAutonomyRead(agentId, isDemoMode) : null);
  // Projects keeps a template-backed editor mounted across section switches.
  const templates = useRead((active === 'overview' && (!data || data.template_key)) || visited.has('projects') ? agentTemplatesRead(isDemoMode) : null);
  const chats = useRead((active === 'overview' || active === 'connections') && !personal && !retiredAt && !suspended && !isDemoMode ? appChatsRead(false) : null);
  const intent = useIntent();
  const warmActivity = manageAgents && !visited.has('activity') ? () => {
    void warmRead(agentActivityRead(agentId, isDemoMode));
    void warmRead(agentRunFeedRead({ ...NO_RUN_FILTERS, agentId }, null, isDemoMode));
  } : undefined;
  // Direct links and touch have no hover. Only the orchestrator picker needs the tree.
  const warmAccess = useCallback(() => {
    if (personal) return;
    void warmRead(agentAccessRead(agentId, isDemoMode));
    if (canManage) void warmRead(agentTreeRead(isDemoMode));
  }, [agentId, isDemoMode, canManage, personal]);
  useEffect(() => {
    if (active === 'access' && (manageAgents || canManage)) warmAccess();
  }, [active, canManage, manageAgents, warmAccess]);
  // Notes require management. An owner or team manager already has that grant on a direct link.
  useEffect(() => {
    if (active === 'rules' && canManage && !isDemoMode) {
      void warmRead(scopedBriefRead({ scope_type: 'agent', scope_id: agentId }));
    }
  }, [active, agentId, canManage, isDemoMode]);
  const ready = !!data;
  useEffect(() => {
    if (!anchor || !ready) return;
    const frame = window.requestAnimationFrame(() => document.getElementById(anchor)?.scrollIntoView({ block: 'start' }));
    return () => window.cancelAnimationFrame(frame);
  }, [active, ready, anchor]);
  const setTab = useCallback((tab: Tab | 'runs') => {
    if (embedded) return embedded.onChange(assistantSection(tab));
    const next = new URLSearchParams(searchParams.toString());
    if (tab === 'overview') next.delete('tab');
    else next.set('tab', tab);
    const q = next.toString();
    window.history.pushState(null, '', q ? `${pathname}?${q}` : pathname);
  }, [embedded, pathname, searchParams]);

  // Keys, by the server's rules: api_keys.manage_all sees and revokes them; a
  // workspace Owner with it makes and rotates them, never for a personal
  // agent (its person does) and never for a suspended one. Editing a key's
  // name and powers needs api_keys.manage_all (an Owner may also give a power
  // the agent's role lacks there), never for a suspended agent.
  const manageAllKeys = isDemoMode || hasPermission(access, 'api_keys.manage_all');
  const keyPowers = {
    mint: !personal && !suspended && (isDemoMode || (isWorkspaceOwner && manageAllKeys)),
    edit: !suspended && manageAllKeys,
    revoke: isDemoMode || isWorkspaceOwner || manageAllKeys,
    // Pause and Resume: whoever may manage every key (lib/api/key-manage.ts, mayManageKey).
    pause: manageAllKeys,
  };
  // Owners change only for a workspace Owner or an existing owner of this agent (the server's rule); a personal agent's stay as they are.
  const canEditOwners = !personal && (isDemoMode || isWorkspaceOwner || (data?.is_owner ?? isOwnerOfIt));
  const templateLabel = templates.data?.find(t => t.key === data?.template_key)?.label ?? null;
  const name = data?.agent.name ?? member?.name ?? 'Agent';
  const pausedAt = data?.agent.paused_at ?? member?.agent_paused_at ?? null;
  const pause = usePauseControl(agentId, name, pausedAt);

  // Suspend: who manages the team (the member update's rule), never in demo. Moved here from Team, which lists people only.
  // It stops the agent's current work, so it asks first, worded like a person's suspend on Team; then Undo rides on the toast and Reactivate stays in the header's holds.
  const canSuspend = !isDemoMode && hasPermission(access, 'team.manage');
  const [confirmSuspend, setConfirmSuspend] = useState(false);
  const suspend = async () => {
    if (await updateTeamMember(agentId, { status: 'suspended' })) {
      invalidateTables(['team_members']);
      toast('success', `${name} is suspended`, { action: { label: 'Undo', onClick: () => void reactivate() } });
    }
  };

  const reactivate = async () => {
    if (demoStops(isDemoMode)) return;
    if (await updateTeamMember(agentId, { status: 'active' })) {
      invalidateTables(['team_members']);
      toast('success', `${name} is active again`);
    }
  };

  // Retire, Restore and Delete permanently: a workspace Owner's, never in demo, never for a personal agent (it goes with its person's assistant).
  const ownerActs = !isDemoMode && isWorkspaceOwner && !!data && !data.agent.delegate_of;
  const canRetire = ownerActs && !retiredAt;
  // Offered only when the server found no history at all; it checks again on delete.
  const canDelete = ownerActs && Array.isArray(data?.history) && data.history.length === 0;
  const [confirming, setConfirming] = useState<'retire' | 'restore' | 'delete' | null>(null);
  const [lifecycleBusy, setLifecycleBusy] = useState(false);
  const lifecycle = async (action: 'retire' | 'restore' | 'delete') => {
    setConfirming(null);
    setLifecycleBusy(true);
    try {
      const base = `/api/workspace/agents/${encodeURIComponent(agentId)}`;
      if (action === 'delete') {
        await workspaceApi(base, { method: 'DELETE' });
        invalidateTables(['team_members', 'api_keys', 'agent_owners', 'project_agents']);
        toast('success', `${name} is deleted`);
        router.push('/ai?tab=agents');
        return;
      }
      // Retired or back on the profile, the org chart and the roster at once; a refusal puts it back.
      await optimistic(agentChanges(agentId, { retiredAt: action === 'retire' ? new Date().toISOString() : null }),
        () => workspaceApi(`${base}/${action}`, { method: 'POST' }));
      invalidateTables(['team_members', 'api_keys', 'agent_runs', 'tasks', 'project_time_entries', 'inboxes', 'inbox_handlers', 'questions']);
      detail.reload();
      toast('success', action === 'retire' ? `${name} is retired` : `${name} is back. Make it a new key on Advanced to connect it.`);
    } catch (error) {
      toast('error', error instanceof Error ? error.message : action === 'retire' ? 'Could not retire it' : action === 'restore' ? 'Could not restore it' : 'Could not delete it');
    } finally {
      setLifecycleBusy(false);
    }
  };

  // Owner changes live in Advanced. Overview only displays the saved owners.
  const ownerEditor = useOwnersRow({
    agentId, agentName: name, owners, ownerGroups, canManage: canEditOwners, ready: !!data,
    membershipConflict: ownerGroups.length > 0 && data?.is_owner !== undefined && data.is_owner !== isOwnerOfIt,
    reloadProfile: detail.reload, groups: allGroups, viewerId: teamMemberId ?? null, viewerGroups: myGroups, viewerKeepsAccess: isWorkspaceOwner || hasPermission(access, 'team.manage'),
  });
  // Activity disconnects effects during an access check, even on a hidden
  // tab. Keep its last report until the editor resumes or loses its tab.
  const dirty = (shownTabs.includes('profile') && profileDirty)
    || (shownTabs.includes('rules') && !!data && rulesDirty)
    || (shownTabs.includes('billing') && billingDirty)
    || (shownTabs.includes('access') && !!data && (audienceDirty || modelDirty || ownerEditor.dirty));
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  if (!member && !detail.loading && !data) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center px-6 text-center">
        <p className="text-lg font-semibold text-white">{detail.failed && !isDemoMode ? 'Could not load this agent' : 'No such agent'}</p>
        <p className="mt-1 text-sm text-zinc-400">{detail.failed && !isDemoMode ? 'Try again in a moment.' : 'It may have been removed, or you cannot see it.'}</p>
        <div className="mt-5 flex gap-2">
          {detail.failed && !isDemoMode && <Button variant="secondary" icon={<RefreshCw size={14} aria-hidden="true" />} onClick={detail.reload}>Try again</Button>}
          {manageAgents && <Button variant="ghost" href="/ai?tab=agents">All agents</Button>}
        </div>
      </div>
    );
  }

  // Every project it can open, those hidden from the viewer counted too.
  const projectTotal = projectAccess.total;
  const tabWarmers: Partial<Record<Tab, () => void>> = {
    activity: warmActivity,
    rules: () => { void warmRead(agentAutonomyRead(agentId, isDemoMode)); },
    projects: () => { void warmRead(agentTemplatesRead(isDemoMode)); },
    billing: () => { void warmRead(agentBillingRead(agentId, isDemoMode)); },
    access: () => {
      warmAccess();
      if (data?.keys !== undefined && !personal) void warmRead(agentPowersRead(agentId, isDemoMode));
    },
  };
  const tabs: TabItem<Tab>[] = shownTabs.map((key) => ({
    key,
    label: TAB_LABELS[key],
    ...(key === 'projects' && data ? { count: projectTotal } : {}),
    warm: tabWarmers[key],
  }));
  const panel = (key: Tab, children: ReactNode) => shownTabs.includes(key)
    && (key === active || visited.has(key)) && (
    <div {...(!embedded && { role: 'tabpanel', id: tabPanelId('project', key), 'aria-labelledby': tabId('project', key), className: 'pt-6' })} hidden={key !== active}>
      {key === 'overview' || key === 'activity'
        ? <Activity mode={key === active ? 'visible' : 'hidden'}>{children}</Activity>
        : children}
    </div>
  );
  const openProfile = () => {
    setTab('profile');
    window.requestAnimationFrame(() => {
      const tab = document.getElementById(tabId(embedded ? 'assistant' : 'project', 'profile'));
      tab?.focus({ preventScroll: true });
      tab?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  };
  const openLimits = () => {
    setTab('rules');
    window.setTimeout(() => document.getElementById('rp-limits')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 60);
  };

  const back = manageAgents ? (
    // The agents home is for agents.manage; an owner without it came from elsewhere.
    <HeaderBack href="/ai?tab=agents">All agents</HeaderBack>
  ) : undefined;
  // The loading row reserves room for the known actions without offering them early.
  const moreActions = [
    ...(canSuspend && !suspended && data ? [{ label: 'Suspend', icon: <UserX size={14} />, onClick: () => setConfirmSuspend(true), variant: 'danger' as const }] : []),
    ...(canRetire ? [{ label: 'Retire', icon: <Archive size={14} />, onClick: () => setConfirming('retire'), variant: 'danger' as const }] : []),
    ...(canDelete ? [{ label: 'Delete permanently', icon: <Trash2 size={14} />, onClick: () => setConfirming('delete'), variant: 'danger' as const }] : []),
  ];
  const more = moreActions.length > 0 && !lifecycleBusy ? (
    <RowActionsMenu
      label={`More actions for ${name}`}
      triggerClassName={`liquid-glass !p-0 ${embedded ? 'h-7 w-7' : 'h-9 w-9'} flex items-center justify-center !text-zinc-300`}
      actions={moreActions}
    />
  ) : null;
  const actions = suspended ? (more ?? undefined) : !data ? (detail.loading ? <ProfileActionsSkeleton more={canSuspend || isWorkspaceOwner} /> : undefined) : canManage || more ? (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {canManage && pause.notice && <UndoLine onUndo={() => void pause.undo()} busy={pause.busy}>Paused {pause.notice}.</UndoLine>}
      {more}
      {canManage && <PauseButton admin={!!embedded} paused={pause.paused} busy={pause.busy} onToggle={() => void pause.toggle()} />}
    </div>
  ) : undefined;

  const adminControls = embedded && (actions || suspended) ? (
    <Card title="Admin controls" icon={<Users />} id="access-person"
      action={suspended && canSuspend ? (
        <Button size="sm" variant="secondary" icon={<UserCheck size={14} />} onClick={() => void reactivate()}>Reactivate</Button>
      ) : actions}>
      <p className="text-sm text-zinc-300">
        {suspended ? 'This assistant is suspended. A team manager can reactivate it.'
          : pause.paused ? 'An administrator paused this assistant. Resume it here to lift that pause.'
          : 'An admin pause overrides personal settings. Only a manager can lift it.'}
      </p>
    </Card>
  ) : undefined;
  const status = (
    <OverviewStatus agentId={agentId} data={data} name={name} sampleWorkspacePause={sampleWorkspacePause}
      templateLabel={templateLabel} projectTotal={projectTotal} levelPill={autonomyPill(autonomy.data?.level)}
      ownersRow={<OwnerSummary owners={owners} ownerGroups={ownerGroups} />} canManage={canManage} canOpenProfile={canOpenProfile} openProfile={openProfile}
      canRestore={ownerActs} restoreBusy={lifecycleBusy} onRestore={() => setConfirming('restore')}
      onReactivate={() => void reactivate()} onAccess={() => setTab('access')} openLimits={openLimits} onOpenTask={openTask} />
  );
  return (
    <div className={embedded ? undefined : 'animate-fadeIn min-h-screen'}>
      {!embedded && <Header title={detail.loading && !member ? <Bone className="h-8 w-40 max-w-full" /> : name} wrapTitle subtitle={TAB_SUBTITLES[active]} back={back} actions={actions}
        subtitleOptions={profileSubtitles(shownTabs)} />}

      <div className={embedded ? undefined : 'p-4 lg:p-6'}>
        {!embedded && <Tabs<Tab> scrollable idPrefix="project" label={`${name} sections`} tabs={tabs} active={active} onChange={setTab} />}

        {panel('overview', (
          <div className="space-y-6">
            <div className="@container">
              <CardRow className={!personal && !retiredAt && !suspended ? '@[58rem]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]' : ''}>
                {status}
                {detail.loading && !personal && !suspended && <GuideSkeleton name={name} />}
                {howTo && data && !retiredAt && !suspended && (
                  <HowToUseMe agent={{ id: data.agent.id, name }} kind="agent" does={howTo.does} doesNot={howTo.doesNot} examples={howTo.examples}
                    chat={profileChat(isDemoMode, chats.failed, chats.data, agentId)}
                    onRetry={chats.reload} onRepair={() => setTab('access')} />
                )}
              </CardRow>
            </div>
            {manageAgents && <Card id="ov-runs" title="Recent runs" icon={<PlayCircle />} bodyClassName="pb-1"
              action={<Button size="sm" variant="secondary" {...(warmActivity && intent(warmActivity))} onClick={() => setTab('runs')}>All runs</Button>}>
              <RecentRuns agentId={agentId} agentName={name} onOpenTask={openTask} />
            </Card>}
          </div>
        ))}

        {panel('profile', (
          <div id="rp-identity" className="scroll-mt-6">
            {ownAssistant && personalRead.failed && <Failed what="email access" onRetry={personalRead.reload} />}
            {isDemoMode && !demoProfile ? (detail.loading ? <ProfileSkeleton personal={personal} isDemo /> : <Failed onRetry={detail.reload} what="its profile" />) : (
              <AgentProfilePanel
                agentId={agentId}
                personal={data || member ? personal : undefined}
                canEdit={data ? (ownAssistant || data.can_manage) : undefined}
                canEditStyle={data ? (personal ? ownAssistant : data.can_manage) : undefined}
                allowEmail={capabilities?.configurable.includes('draft_replies')}
                checking={ownAssistant && personalRead.failed}
                checkingEmail={ownAssistant && personalRead.loading}
                onDirtyChange={setProfileDirty}
                demo={demoProfile}
              />
            )}
          </div>
        ))}

        {panel('activity', (
          <ActivityLayout anchor="ov-activity" personal={!!embedded} runsFirst={view === 'runs'}
            timeline={<AgentActivity agentId={agentId} />}
            runs={<AgentRuns agentId={agentId} onOpenTask={openTask} />} />
        ))}

        {panel('projects', detail.loading ? (
          <ProjectsSkeleton canAdd={!suspended && (canManage || manageMembers)} />
        ) : !data ? <Failed onRetry={detail.reload} what="its projects" /> : (
          <AgentProjects
            detail={data}
            projectAccess={projectAccess}
            // Setting it up is for who manages it or assigns project members (the server's rule); nothing while suspended.
            canEdit={!suspended && (canManage || manageMembers)}
            suspended={suspended}
            templateLabel={templateLabel}
            templateLabels={new Map((templates.data ?? []).map((t) => [t.key, t.label]))}
            templates={templates}
          />
        ))}

        {panel('connections', (
          <Activity mode={active === 'connections' ? 'visible' : 'hidden'}>
            <CompanyConnections agentId={agentId} name={name} owner={isWorkspaceOwner}
              unavailable={!!retiredAt || suspended} loading={detail.loading} isDemo={isDemoMode}
              chat={profileChat(isDemoMode, chats.failed, chats.data, agentId)} retry={chats.reload}
              onRepair={() => setTab('access')} />
          </Activity>
        ))}

        {panel('rules', <>
          {data && <RulesAndPowers
            key={`${teamMemberId}/${agentId}/${canManage}/${isWorkspaceOwner}/${isDemoMode}`}
            detail={data}
            canManage={canManage}
            canEditLimits={isDemoMode || isWorkspaceOwner}
            showApproval={!embedded}
            onDirtyChange={setRulesDirty}
            autonomy={autonomy}
            notes={canManage && !isDemoMode}
          />}
          {detail.loading ? <RulesSkeleton notes={canManage && !isDemoMode} showApproval={!embedded} /> : !data && <Failed onRetry={detail.reload} what="its rules" />}
        </>)}

        {panel('billing', <BillingTab agentId={agentId} agentName={name} onDirtyChange={setBillingDirty} />)}

        {panel('access', detail.loading ? <AccessSkeleton personal={personal} /> : !data ? <Failed onRetry={detail.reload} what="who can use it" /> : (
          <AccessTab
              key={`${data.keys !== undefined}/${canManage}/${suspended}/${data.agent.delegate_of ?? ''}`}
              detail={data}
              connect={canReadContext && <ConnectHostCard detail={data} />}
              reads={canReadContext && <WhatItReadsCard agentId={data.agent.id} />}
              status={adminControls}
              technicalAnchor={anchor}
              keyPowers={keyPowers}
              suspended={suspended}
              onAudienceDirty={setAudienceDirty}
              onModelDirty={setModelDirty}
              managedBy={active === 'access' && ownerEditor.row}
            />
        ))}
      </div>

      <ConfirmDialog
        isOpen={confirmSuspend}
        onClose={() => setConfirmSuspend(false)}
        onConfirm={() => { setConfirmSuspend(false); void suspend(); }}
        title={`Suspend ${name}?`}
        message="Suspending stops its current work. It cannot act until someone who manages the team reactivates it. Its work stays as it is."
        confirmLabel="Suspend"
        variant="danger"
      />
      <ConfirmDialog
        isOpen={confirming === 'retire'}
        onClose={() => setConfirming(null)}
        onConfirm={() => void lifecycle('retire')}
        title={`Retire ${name}?`}
        message={`${name} stops now and leaves AI Agents and every picker. Its keys are revoked, it comes off AI servers, shared inboxes and the org chart, its running work stops and its timers end now. Its time, comments, runs and activity stay. An Owner can restore it later, but not its keys.`}
        confirmLabel="Retire"
        variant="danger"
      />
      <ConfirmDialog
        isOpen={confirming === 'restore'}
        onClose={() => setConfirming(null)}
        onConfirm={() => void lifecycle('restore')}
        title={`Restore ${name}?`}
        message={`${name} comes back to AI Agents and can be given work again. Its old keys stay revoked: make it a new key on Advanced to connect it. It is not put back on AI servers, inboxes or under an orchestrator.`}
        confirmLabel="Restore"
        variant="default"
      />
      <ConfirmDialog
        isOpen={confirming === 'delete'}
        onClose={() => setConfirming(null)}
        onConfirm={() => void lifecycle('delete')}
        title={`Delete ${name} permanently?`}
        message={`${name} has no history, so only the agent and its setup (keys, owners, limits, projects) go. This cannot be undone.`}
        confirmLabel="Delete permanently"
        variant="danger"
      />
    </div>
  );
}

/** Only Overview needs the roster’s health, ticking presence, current run and workspace pause. */
function OverviewStatus({ agentId, data, name, sampleWorkspacePause, templateLabel, projectTotal, levelPill, ownersRow,
  canManage, canOpenProfile, openProfile, canRestore, restoreBusy, onRestore, onReactivate, onAccess, openLimits, onOpenTask }: {
  agentId: string;
  data: AgentDetail | null;
  name: string;
  sampleWorkspacePause: ReturnType<typeof sampleAgentsPause>;
  templateLabel: string | null;
  projectTotal: number;
  levelPill: ReturnType<typeof autonomyPill>;
  ownersRow: ReactNode;
  canManage: boolean;
  canOpenProfile: boolean;
  openProfile: () => void;
  canRestore: boolean;
  restoreBusy: boolean;
  onRestore: () => void;
  onReactivate: () => void;
  onAccess: () => void;
  openLimits: () => void;
  onOpenTask: (id: string) => void;
}) {
  const detail = useProfileRead();
  const { team, allTasks, projects } = useApp();
  const { isDemoMode } = useDemo();
  const { access, teamMemberId } = useAuth();
  const member = team.find(m => m.id === agentId && m.role === 'agent');
  const canReactivate = isDemoMode || hasPermission(access, 'team.manage');
  const isWorkspaceOwner = access?.role === 'owner';
  const manageAgents = hasPermission(access, 'agents.manage');
  const person = data?.agent.delegate_of ? data.person ?? null : null;
  const suspended = (data?.agent.status ?? member?.status) === 'suspended';
  const retiredAt = data?.agent.retired_at ?? null;
  const pausedAt = data?.agent.paused_at ?? member?.agent_paused_at ?? null;
  const { entries } = useAgentRoster(agentId);
  const agentsPause = useAgentsPause();
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  const live = entries.find((e) => e.id === agentId) ?? null;
  // Whether any AI server runs company agents (null while unknown): a quiet company agent with none reads "Not running", as on the org chart.
  const companyServer = useCompanyServerConnected();
  const role = data ? data.agent.agent_role : live?.role;

  const limits = agentLimitsOf(data?.limits ?? null);
  const workspacePause = sampleWorkspacePause ?? agentsPause.state;
  const holds = agentHolds({
    retiredAt,
    suspended,
    workspacePausedAt: workspacePause?.paused_at ?? null,
    workspacePausedBy: workspacePause?.paused_by?.name ?? null,
    person: person ? { name: person.name, paused_at: person.paused_at } : null,
    pausedAt,
    budgetSpent: !!data?.usage && budgetSpent(limits, data.usage),
    budgetPeriod: limits.budget_period,
  });
  const held = holds.some((hold) => hold.kind !== 'budget');
  const currentRun = live?.currentRun ?? data?.current_run ?? null;
  const openRun = manageAgents && openRunId && currentRun?.id === openRunId ? { ...currentRun, agent_name: name } : null;
  const presence = suspended ? presenceOf(null, true) : held ? presenceOf(null, false, true) : live?.presence ?? null;
  const missingServer = data && live && !data.agent.delegate_of && presence && orgPresence(presence, 0, {
    agentServerConnected: companyServer,
    runsOnItsOwn: runsOnItsOwn({ lastSeenAt: live.lastSeenAt, hasHealth: live.hasHealth, ownKeyUsed: (data.keys ?? []).some((k) => !!k.last_used_at), external: data.template_key === 'external-agent' }),
  }).label === NO_AI_SERVER_LABEL;
  const sentence = retiredAt ? 'Retired: cannot act' : suspended ? 'Suspended: cannot act' : held ? 'Paused: reads and reports only' : missingServer
    ? 'Work waits until an owner connects the AI server.'
    : live?.sentence ?? 'Status unknown';
  const avatar = detail.loading && !member ? (
    <Bone className="h-[72px] w-[72px] shrink-0 rounded-full!" />
  ) : (
    <AgentAvatar id={agentId} name={name} src={data ? data.agent.avatar_url : member?.avatar} tone={data?.agent.avatar_tone} presence={presence} label={sentence} size="xl" />
  );
  const subtitle = agentSubtitle({ title: data ? data.agent.title : member?.title, templateLabel, role: role ? roleLabel(role) : null });
  const workers = suspended || held ? null : instancesLine(data?.live_instances);
  return (
    <>
      <section aria-label={`${name} now`} className="glass-card rounded-xl p-4 lg:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
          {canOpenProfile ? (
            <button type="button" aria-label={`Open ${name}’s profile`} onClick={openProfile}
              className="inline-flex flex-none self-start rounded-full transition-shadow hover:ring-2 hover:ring-brand-500 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">
              {avatar}
            </button>
          ) : avatar}
          <div className="min-w-0 flex-1 wrap-anywhere">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              {presence && (
                <PresencePill presence={presence}>
                  {retiredAt ? 'Retired' : missingServer ? NO_AI_SERVER_LABEL : undefined}
                </PresencePill>
              )}
              {levelPill && <Pill tone={levelPill.tone}>{levelPill.label}</Pill>}
              {detail.loading && !member ? <Bone className="h-5 w-36" /> : <p className="min-w-0 text-sm text-zinc-300">{subtitle}</p>}
            </div>
            {data ? (
              <p className="mt-1 text-xs text-zinc-500">
                {projectsLine(projectTotal, false, data.projects_total ?? data.projects.length)}
              </p>
            ) : detail.loading ? (
              <Skeleton label="Loading its projects" className="mt-1 flex h-4 items-center"><Bone className="h-3 w-40" /></Skeleton>
            ) : null}
            {person && (
              <p className="mt-1 text-xs text-zinc-400">
                Works for <span className="font-medium text-zinc-200">{person.name || 'one person'}</span>. {person.id === teamMemberId ? (
                  <Link href={aiHomeHref('assistant', { view: 'settings' })} className="font-medium text-brand-300 hover:text-brand-200">Manage your assistant</Link>
                ) : 'They control their assistant settings in AI.'}
              </p>
            )}
            <p className="mt-3 text-sm text-zinc-200">
              {detail.loading && !live ? <Bone className="h-5 w-2/3" /> : sentence}
              {workers && <span className="text-zinc-400"> · {workers}</span>}
            </p>
            {missingServer && isWorkspaceOwner && !isDemoMode && (
              <Button size="sm" variant="secondary" className="mt-2" href={aiHomeHref('setup', {}, 'ai-server')}>Connect AI server</Button>
            )}
            {presence === 'offline' && data && !data.agent.delegate_of && (
              <p className="mt-2 text-sm text-zinc-300">
                {canManage ? (
                  <>Check where this agent runs and whether its key is active.{' '}
                    <Button size="sm" variant="secondary" onClick={onAccess}>Review access</Button>
                  </>
                ) : 'Ask its manager to check the connection.'}
              </p>
            )}
            {live?.statusNote && !held && !suspended && <p className="mt-1 text-sm text-zinc-400"><span className="sr-only">Status note: </span>{live.statusNote}</p>}
            {holds.length > 0 && (
              <HoldsList
                holds={holds}
                name={name}
                canReactivate={canReactivate}
                onReactivate={onReactivate}
                canRestore={canRestore}
                onRestore={onRestore}
                restoreBusy={restoreBusy}
                canResumeAll={agentsPause.canSwitch && !sampleWorkspacePause}
                onResumeAll={agentsPause.resume}
                resumeBusy={agentsPause.busy}
                canEditLimits={isDemoMode || isWorkspaceOwner}
                onOpenLimits={openLimits}
              />
            )}
            {currentRun && !suspended && (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                <RunStatusPill status="running" />
                <span className="text-xs text-zinc-400">Started <RunStarted iso={currentRun.started_at} /></span>
                <span className="order-last min-w-0 basis-full text-sm text-zinc-200 sm:order-none sm:flex-1 sm:basis-40">{runTitle(currentRun)}</span>
                {manageAgents && (
                  <Button size="sm" variant="secondary" className="ml-auto" onClick={() => setOpenRunId(currentRun.id)}>Open run</Button>
                )}
              </div>
            )}
            {live?.backlog && !suspended && <p className="mt-2 text-sm text-amber-300">{backlogLine(live.backlog)}: ready work assigned to {name} is not picked up.</p>}
          </div>
        </div>
        <div className="mt-4 border-t border-white/[0.06] pt-4 empty:hidden">
          {data ? ownersRow : detail.loading ? (
            <Skeleton label="Loading agent owners" className="flex h-6 items-center gap-2">
              <Bone className="h-5 w-5 rounded-full" />
              <Bone className="h-3 w-32 max-w-full" />
            </Skeleton>
          ) : <Failed compact onRetry={detail.reload} what="agent details" />}
        </div>
      </section>
      <RunDetailModal
        run={openRun}
        onClose={() => setOpenRunId(null)}
        onOpenTask={(taskId) => { setOpenRunId(null); onOpenTask(taskId); }}
        taskTitle={openRun?.task_id ? allTasks.find((t) => t.id === openRun.task_id)?.title ?? null : null}
        projectName={openRun?.project_id ? projects.find((p) => p.id === openRun.project_id)?.name ?? null : null}
      />
      {agentsPause.confirm}
    </>
  );
}

/**
 * What holds the agent back, one soft line each with its way out:
 * Restore (an Owner, for a retired agent), Reactivate, Resume agents (an Owner), Open Limits. Its own pause is undone
 * by the Resume button beside the header.
 */
function HoldsList({ holds, name, canReactivate, onReactivate, canRestore, onRestore, restoreBusy, canResumeAll, onResumeAll, resumeBusy, canEditLimits, onOpenLimits }: {
  holds: AgentHold[];
  name: string;
  canReactivate: boolean;
  onReactivate: () => void;
  canRestore: boolean;
  onRestore: () => void;
  restoreBusy: boolean;
  canResumeAll: boolean;
  onResumeAll: () => void;
  resumeBusy: boolean;
  canEditLimits: boolean;
  onOpenLimits: () => void;
}) {
  const ago = (at: string | null) => (at ? `, ${formatAgo(at, { midSentence: true })}` : '');
  const line = (hold: AgentHold): { text: string; action?: ReactNode; tone: 'red' | 'amber'; icon: ReactNode } => {
    switch (hold.kind) {
      case 'retired':
        return {
          tone: 'red',
          icon: <Archive size={16} aria-hidden="true" />,
          text: `Retired${ago(hold.at)}: ${name} cannot act and its keys are revoked. Its history stays.${canRestore ? '' : ' A workspace Owner can restore it.'}`,
          action: canRestore ? <Button size="sm" variant="secondary" icon={<ArchiveRestore size={14} aria-hidden="true" />} onClick={onRestore} disabled={restoreBusy}>Restore</Button> : undefined,
        };
      case 'suspended':
        return {
          tone: 'red',
          icon: <UserX size={16} aria-hidden="true" />,
          text: canReactivate
            ? `${name} is suspended: it cannot act, and nothing can be set up or connected until it is back.`
            : `${name} is suspended: it cannot act. An Owner or Admin reactivates it in Team.`,
          action: canReactivate ? <Button size="sm" variant="secondary" icon={<UserCheck size={14} aria-hidden="true" />} onClick={onReactivate}>Reactivate</Button> : undefined,
        };
      case 'workspace_paused':
        return {
          tone: 'amber',
          icon: <PauseCircle size={16} aria-hidden="true" />,
          text: `Every agent is paused${hold.by ? ` by ${hold.by}` : ''}${ago(hold.at)}. ${name} reads and reports only until they are resumed.`,
          action: canResumeAll ? <Button size="sm" variant="secondary" icon={<PlayCircle size={14} aria-hidden="true" />} onClick={onResumeAll} disabled={resumeBusy}>Resume agents</Button> : undefined,
        };
      case 'person_paused':
        return {
          tone: 'amber',
          icon: <PauseCircle size={16} aria-hidden="true" />,
          text: `${hold.person || 'Its person'} paused ${name} in Your assistant${ago(hold.at)}. It reads and reports only until they resume it.`,
        };
      case 'paused':
        return {
          tone: 'amber',
          icon: <PauseCircle size={16} aria-hidden="true" />,
          text: `Paused${ago(hold.at)}: it reads and reports only until it is resumed.`,
        };
      case 'budget':
        return {
          tone: 'amber',
          icon: <AlertTriangle size={16} aria-hidden="true" />,
          text: `Budget spent for ${periodWords(hold.period)}: new runs are refused.${canEditLimits ? '' : ' A workspace Owner can change it in Settings.'}`,
          action: <Button size="sm" variant="secondary" onClick={onOpenLimits}>{canEditLimits ? 'Raise the budget' : 'See limits'}</Button>,
        };
    }
  };
  return (
    <div role="status" aria-label="What holds it back">
      <ul className="mt-3 space-y-2">
        {holds.map((hold) => {
          const { text, action, tone, icon } = line(hold);
          return (
            <li
              key={hold.kind}
              className={`flex flex-col gap-2.5 rounded-xl px-3.5 py-2.5 sm:flex-row sm:items-center ${tone === 'red' ? 'bg-red-500/[0.1] text-zinc-200' : 'bg-amber-500/[0.08] text-zinc-200'}`}
            >
              <p className="flex min-w-0 flex-1 items-start gap-2 text-sm">
                <span className={`mt-0.5 flex-shrink-0 ${tone === 'red' ? 'text-red-300' : 'text-amber-300'}`}>{icon}</span>
                <span>{text}</span>
              </p>
              {action && <div className="flex-shrink-0 self-start sm:self-auto">{action}</div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Failed({ onRetry, what, compact = false }: { onRetry: () => void; what: string; compact?: boolean }) {
  return <EmptyState variant="error" title={`Could not load ${what}`} onRetry={onRetry} compact={compact} framed={!compact} />;
}

async function patchAgent(agentId: string, body: Record<string, unknown>) {
  await workspaceApi(`/api/workspace/agents/${encodeURIComponent(agentId)}`, { method: 'PATCH', body });
  invalidateTables(['team_members']);
}

/**
 * Pause or Resume one agent from the header: one click, no confirmation.
 * It flips at once and holds that until the profile read catches up; a pause
 * leaves "Paused <name>. Undo" in the header (DESIGN.md Rule 6), and Undo or
 * Resume takes it away.
 */
function usePauseControl(agentId: string, agentName: string, pausedAt: string | null) {
  const { busy, setPaused } = useAgentPause(agentId, agentName);
  // What was set here, and the saved state it was set over: once the read changes, the read wins.
  const [flipped, setFlipped] = useState<{ paused: boolean; over: string | null } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const paused = flipped && flipped.over === pausedAt ? flipped.paused : !!pausedAt;
  const set = async (next: boolean, quiet: boolean) => {
    setFlipped({ paused: next, over: pausedAt });
    if (!(await setPaused(next, { quiet }))) {
      setFlipped(null);
      return false;
    }
    return true;
  };
  const toggle = async () => {
    const next = !paused;
    setNotice(null);
    if ((await set(next, next)) && next) setNotice(agentName);
  };
  const undo = async () => {
    if (await set(false, true)) setNotice(null);
  };
  return { paused, busy, toggle, undo, notice: paused ? notice : null };
}

function PauseButton({ admin, paused, busy, onToggle }: { admin: boolean; paused: boolean; busy: boolean; onToggle: () => void }) {
  const size = admin ? 'sm' : 'md';
  return paused ? (
    <Button size={size} variant="secondary" icon={<PlayCircle size={16} aria-hidden="true" />} onClick={onToggle} disabled={busy}>{admin ? 'Resume as admin' : 'Resume'}</Button>
  ) : (
    <Button size={size} variant="secondary" icon={<PauseCircle size={16} aria-hidden="true" />} onClick={onToggle} disabled={busy}>{admin ? 'Pause as admin' : 'Pause'}</Button>
  );
}

/** Only reserve actions the viewer is known to have while detail loads. */
function ProfileActionsSkeleton({ more }: { more: boolean }) {
  return (
    <Skeleton label="Loading actions" className="flex flex-wrap items-center justify-end gap-2">
      {more && <Bone className="h-9 w-9 rounded-lg" />}
      <Bone className="h-9 w-24 rounded-lg" />
    </Skeleton>
  );
}

/**
 * Its owners, and Change for a workspace Owner or one of them. Change always
 * opens on the saved owners (never an earlier draft), waits for the profile
 * read, keeps a suspended owner visible so it can be removed, and asks first
 * when the change takes you off its owners.
 */
function useOwnersRow({ agentId, agentName, owners, ownerGroups, canManage, ready, groups, membershipConflict, reloadProfile, viewerId, viewerGroups, viewerKeepsAccess }: {
  agentId: string;
  agentName: string;
  owners: AgentDetail['owners'];
  ownerGroups: NonNullable<AgentDetail['owner_groups']>;
  canManage: boolean;
  /** The profile read has loaded: until then the owners shown may be the roster's, without groups. */
  ready: boolean;
  viewerId: string | null;
  viewerGroups: ReadonlySet<string>;
  groups: ReadState<GroupView[]>;
  membershipConflict: boolean;
  reloadProfile: () => void;
  /** A workspace Owner or team.manage still manages it after leaving its owners. */
  viewerKeepsAccess: boolean;
}) {
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState<string | null>(null);
  const saved = ownersEditorStart(owners, ownerGroups);
  const groupState = ownerGroupState(ownerGroups, groups.revalidating ? undefined : groups.data, editing ? value : []);
  const waiting = groups.loading || groups.revalidating;
  const needsGroups = !isDemoMode && (!groupState.ready || membershipConflict);
  const eligible = ready && (!!viewerId || isDemoMode);
  const enabled = eligible && !needsGroups;
  // An unavailable draft addition is removable. Saved owners still need a verified answer.
  const repairable = eligible && needsGroups && !waiting && !membershipConflict && groupState.canEdit;
  const editable = !busy && (enabled || repairable);
  const groupNotice = needsGroups && canManage && (waiting
    ? <Skeleton label="Checking owner groups"><Bone className="h-4 w-24" /></Skeleton>
    : <EmptyState compact variant="error" title="Could not verify owner groups"
        description={repairable ? 'Remove the unavailable group or try again to keep it.' : undefined}
        onRetry={() => { groups.reload(); if (membershipConflict) reloadProfile(); }} />);
  const suspendedOwners = owners.filter((o) => team.find((m) => m.id === o.id)?.status === 'suspended');

  if (editing && !canManage) {
    setEditing(false);
    setValue([]);
  }
  const dirty = canManage && editing && (value.length !== saved.length || value.some(id => !saved.includes(id)));
  const choices = editing ? ownerPickerOptions(team, groupState.choices, owners).filter(option => option.label) : [];
  const known = new Set(choices.map(option => option.value));
  const missing = value.filter(id => !known.has(id));
  const canSave = enabled && dirty && !busy && !missing.length;
  // A confirmation is valid only for this exact change and membership.
  const removal = canSave && dropsViewer(saved, value, viewerId, viewerGroups)
    ? JSON.stringify([saved, value, viewerId, [...viewerGroups], viewerKeepsAccess]) : null;
  if (confirmLeave !== null && confirmLeave !== removal) setConfirmLeave(null);
  const save = async (confirmation: string | null = null) => {
    if (!canSave || confirmation !== removal || demoStops(isDemoMode)) return;
    setBusy(true);
    try {
      await patchAgent(agentId, ownersSaveBody(value, ownerGroups.length));
      invalidateTables(['agent_owners', 'agent_owner_groups']);
      setEditing(false);
      toast('success', 'Owners saved');
    } catch (error) { toast('error', error instanceof Error ? error.message : 'Could not save owners'); }
    setBusy(false);
  };
  const requestSave = () => {
    if (removal) setConfirmLeave(removal);
    else void save();
  };

  if (editing && canManage) {
    const options = [
      ...choices,
      ...missing.map(id => ({ value: id, label: 'Unavailable owner' })),
    ];
    return { dirty, row: (
      <div className="w-full max-w-full space-y-2 sm:w-72">
        {groupNotice}
        <MultiSelect label="Owners" disabled={!editable} value={value} onChange={editable ? setValue : undefined} options={options} searchable placeholder="Workspace Owners" size="sm" />
        {suspendedOwners.length > 0 && (
          <p className="text-xs text-zinc-500">Suspended owners stay until you remove them; they get nothing while suspended.</p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(false)}>Cancel</Button>
          <Button size="sm" disabled={!canSave} onClick={requestSave}>{busy ? 'Saving' : 'Save'}</Button>
        </div>
        <ConfirmDialog
          isOpen={!!confirmLeave && confirmLeave === removal}
          onClose={() => setConfirmLeave(null)}
          onConfirm={() => { setConfirmLeave(null); void save(confirmLeave); }}
          title="Remove yourself as an owner?"
          message={viewerKeepsAccess
            ? `You stop hearing from ${agentName} as its owner. You can still manage it as an Owner or Admin.`
            : `You can no longer manage ${agentName} or open this page once you save. Only an Owner or one of its owners can add you back.`}
          confirmLabel="Remove me"
          variant="danger"
        />
      </div>
    ) };
  }
  return { dirty, row: (
    <div className="flex flex-wrap items-center gap-2">
      <OwnerSummary owners={owners} ownerGroups={ownerGroups} />
      {canManage && (
        <Button variant="secondary" size="sm" disabled={!enabled} onClick={() => { setValue(saved); setEditing(true); }}>
          Change
        </Button>
      )}
      {groupNotice}
    </div>
  ) };
}

function OwnerSummary({ owners, ownerGroups }: {
  owners: AgentDetail['owners'];
  ownerGroups: NonNullable<AgentDetail['owner_groups']>;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-500 wrap-anywhere">
      <Users size={13} aria-hidden="true" />
      {owners.length ? <><OwnerStack owners={owners} /><span className="text-zinc-400">{owners.length === 1 ? owners[0].name : `${owners.length} owners`}</span></> : ownerGroups.length ? null : <span>Workspace Owners</span>}
      {ownerGroups.length > 0 && (
        <span className="min-w-0 truncate text-zinc-400">
          {owners.length ? 'and ' : ''}{ownerGroups.length === 1 ? groupTargetLabel(ownerGroups[0].name) : `${ownerGroups.length} groups`}
        </span>
      )}
    </div>
  );
}

function RecentRuns({ agentId, agentName, onOpenTask }: { agentId: string; agentName: string; onOpenTask: (id: string) => void }) {
  const { isDemoMode } = useDemo();
  const { allTasks, projects } = useApp();
  const recent = useRead(agentRunFeedRead({ ...NO_RUN_FILTERS, agentId }, null, isDemoMode, 8));
  const [openId, setOpenId] = useState<string | null>(null);
  const runs = (recent.data?.runs ?? []).map((r) => ({ ...r, agent_name: agentName }));
  const open = openId ? runs.find((r) => r.id === openId) ?? null : null;
  if (recent.loading) return (
    <Skeleton label="Loading recent runs" className="divide-y divide-white/[0.05]">
      {[0, 1, 2].map(i => (
        <div key={i} className="flex flex-wrap items-center gap-2 px-4 py-3 lg:px-5">
          <Bone className="h-5 w-20 rounded-full" />
          <Bone className="order-last h-5 basis-full sm:order-none sm:flex-1" />
          <Bone className="hidden h-3 w-12 sm:block" />
          <Bone className="ml-auto h-3 w-16" />
        </div>
      ))}
    </Skeleton>
  );
  if (recent.failed) return <Failed compact onRetry={recent.reload} what="runs" />;
  if (runs.length === 0) return <EmptyState compact icon={<PlayCircle />} title="No runs yet" description={`They show here as ${agentName} starts work.`} />;
  return (
    <>
      <ul className="divide-y divide-white/[0.05]">
        {runs.map((run) => (
          <li key={run.id}>
            <button type="button" onClick={() => setOpenId(run.id)} className="flex w-full flex-wrap items-center gap-2 px-4 py-3 text-left transition-colors lg:px-5 hover:bg-white/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-brand-500">
              <RunStatusPill run={run} />
              <span className="order-last min-w-0 basis-full wrap-anywhere text-sm text-zinc-200 sm:order-none sm:flex-1">{runTitle(run)}</span>
              <span className="hidden flex-shrink-0 text-xs tabular-nums text-zinc-500 sm:inline">{runLengthLabel(run)}</span>
              <span className="ml-auto text-xs text-zinc-500"><RunStarted iso={run.started_at} /></span>
            </button>
          </li>
        ))}
      </ul>
      <RunDetailModal
        run={open}
        onClose={() => setOpenId(null)}
        onOpenTask={(taskId) => { setOpenId(null); onOpenTask(taskId); }}
        taskTitle={open?.task_id ? allTasks.find((t) => t.id === open.task_id)?.title ?? null : null}
        projectName={open?.project_id ? projects.find((p) => p.id === open.project_id)?.name ?? null : null}
      />
    </>
  );
}

/** The run feed, held to this agent: status and project filters, server paged. */
function AgentRuns({ agentId, onOpenTask }: { agentId: string; onOpenTask: (id: string) => void }) {
  const [filters, setFilters] = useState<RunFeedFilters>({ ...NO_RUN_FILTERS, agentId });
  const onChange = useCallback((next: RunFeedFilters) => setFilters({ ...next, agentId }), [agentId]);
  return <RunFeed filters={filters} onChange={onChange} onOpenTask={onOpenTask} lockAgent />;
}

/** A setup the template's defaults cannot fill: its settings, opened in place to finish. */
interface PendingSetup { projectId: string; projectName: string; settings: SettingsValues; errors: Record<string, string>; done?: () => void }

function AgentProjects({ detail, projectAccess, canEdit, suspended, templateLabel, templateLabels, templates }: {
  projectAccess: ReturnType<typeof profileProjects>;
  detail: AgentDetail;
  canEdit: boolean;
  suspended: boolean;
  templateLabel: string | null;
  templateLabels: ReadonlyMap<string, string>;
  templates: ReadState<AgentTemplateView[]>;
}) {
  const { projects, visibleProjects } = useApp();
  const { access } = useAuth();
  const { isDemoMode } = useDemo();
  const takeOff = useTakeOffProject();
  const [adding, setAdding] = useState(false);
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [pages, setPages] = useState(1);
  const [pending, setPending] = useState<PendingSetup | null>(null);
  const agentId = detail.agent.id;
  const agentName = detail.agent.name;
  const assigned = new Set(detail.projects.map((p) => p.project_id));
  const { visible: onProjects, hiddenCount, total } = projectAccess;
  const onIds = new Set(onProjects.map((p) => p.id));
  const notSetUp = onProjects.filter((p) => !assigned.has(p.id));
  const { shown: notSetUpShown } = windowOf(notSetUp, pages, 20);
  const viewer = { isOwner: access?.role === 'owner', manageMembers: hasPermission(access, 'project_members.manage') };
  const elsewhere = visibleProjects.filter((p) => p.status !== 'archived' && !assigned.has(p.id) && !onIds.has(p.id));
  // Putting it on a new project gives it access, so only who may grant that sees them (the server's rule).
  const available = elsewhere.filter((p) => isDemoMode || canAddAgentToProject(viewer, p, agentId)).sort((a, b) => a.name.localeCompare(b.name));
  const withheld = elsewhere.length - available.length;
  const templateKey = detail.template_key;
  // A known template can have no fields. A missing one may belong to a disabled module.
  const template = templates.data?.find(t => t.key === templateKey);
  const schema = template?.settings ?? [];
  const needsTemplate = !!templateKey && (!template || templates.revalidating || templates.refreshFailed);
  const setupBlocked = !canEdit || !!busy || needsTemplate;
  const templateNotice = canEdit && needsTemplate && (adding || pending || notSetUp.length > 0) && (
    templates.loading || templates.revalidating ? (
      <Skeleton label="Loading project settings" className="flex h-5 items-center"><Bone className="h-3 w-40" /></Skeleton>
    ) : templates.failed || templates.refreshFailed ? (
      <Failed compact what="project settings" onRetry={templates.reload} />
    ) : (
      <EmptyState compact variant="error" title="Project template unavailable"
        description="Ask a workspace owner to check this agent’s template and its module, then try again." onRetry={templates.reload} />
    )
  );
  const projectNameOf = (id: string) => onProjects.find((p) => p.id === id)?.name ?? projects.find((p) => p.id === id)?.name ?? 'this project';

  // Set up with the template's defaults; when they leave a required setting empty, its settings open here to finish.
  const setUpOn = async (id: string, done?: () => void, values?: SettingsValues) => {
    if (setupBlocked || demoStops(isDemoMode)) return;
    const settings = values ?? settingsDefaults(schema);
    const missing = validateSettings(schema, settings);
    if (Object.keys(missing).length) {
      setPending({ projectId: id, projectName: projectNameOf(id), settings, errors: values ? missing : {}, done });
      return;
    }
    setBusy(id);
    try {
      await saveAssignment(id, agentId, { status: 'active', template_key: templateKey, settings: cleanSettings(settings), instructions: '' });
      setPending(null);
      done?.();
      toast('success', values ? 'Set up' : 'Set up. Open Settings on it to fill in the details.');
    } catch (error) {
      if (error instanceof WorkspaceApiError && (error.details as { reason?: string } | undefined)?.reason === 'invalid_settings') {
        setPending({ projectId: id, projectName: projectNameOf(id), settings, errors: fieldErrorsFrom(error), done });
      } else {
        toast('error', error instanceof Error ? error.message : 'Could not set it up');
      }
    } finally {
      setBusy(null);
    }
  };

  const pendingPanel = pending && (
    <section aria-labelledby="ap-pending" className="animate-slideDown rounded-2xl bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.08] sm:p-5">
      <h2 id="ap-pending" className="text-sm font-semibold text-white">Set up on {pending.projectName}</h2>
      <p className="mt-0.5 text-xs text-zinc-500">{templateLabel ?? 'Its template'} needs these filled in before it can start there.</p>
      {needsTemplate ? templateNotice : <div className="mt-4">
        <SettingsForm schema={schema} values={pending.settings} onChange={(settings) => setPending({ ...pending, settings })} errors={pending.errors} disabled={!!busy} idPrefix="pending-setup" />
      </div>}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" onClick={() => setPending(null)} disabled={!!busy}>Cancel</Button>
        <Button onClick={() => void setUpOn(pending.projectId, pending.done, pending.settings)} disabled={setupBlocked}>{busy ? 'Setting up' : 'Set up'}</Button>
      </div>
    </section>
  );

  if (onProjects.length === 0 && detail.projects.length === 0 && !adding && !pending) {
    return (
      <EmptyState
        framed
        icon={<FolderKanban />}
        title={hiddenCount > 0 ? `On ${hiddenCount} ${hiddenCount === 1 ? 'project' : 'projects'} you cannot open` : 'Not on any project yet'}
        description={suspended
          ? `${agentName} cannot join a project while suspended.`
          : hiddenCount > 0
            ? 'Only people on those projects see them here.'
            : canEdit && available.length === 0 && withheld > 0
              ? 'Adding it to a project takes an Owner or someone who assigns project members.'
              : "Project membership gives it access to that project’s brief, settings and instructions."}
        action={canEdit && available.length > 0 ? <Button size="sm" icon={<Plus size={13} aria-hidden="true" />} onClick={() => setAdding(true)}>Add to a project</Button> : undefined}
      />
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {suspended && <p className="rounded-xl bg-white/[0.03] px-4 py-3 text-sm text-zinc-400">Project setup is unavailable while {agentName} is suspended.</p>}

      {adding && !pending && (
        <div className="animate-slideDown grid gap-3 rounded-2xl bg-white/[0.03] p-4 ring-1 ring-inset ring-white/[0.08] sm:grid-cols-[minmax(0,1fr)_auto] sm:items-end">
          <div>
            <Select label="Project" value={projectId} onChange={setProjectId} searchable placeholder="Find a project" options={available.map((p) => ({ value: p.id, label: p.name }))} emptyText="No project you can add it to" />
            {withheld > 0 && <p className="mt-1.5 text-xs text-zinc-500">{withheld} more need an Owner or someone who assigns project members, since it is not on them yet.</p>}
          </div>
          <div className="flex gap-2">
            <Button variant="ghost" onClick={() => setAdding(false)} disabled={!!busy}>Cancel</Button>
            <Button onClick={() => void setUpOn(projectId, () => { setProjectId(''); setAdding(false); })} disabled={!projectId || setupBlocked}>{busy ? 'Adding' : 'Add'}</Button>
          </div>
          {templateNotice && <div className="sm:col-span-2">{templateNotice}</div>}
        </div>
      )}
      {pendingPanel}

      <section aria-labelledby="ap-setup">
        <div className="mb-3 flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            <h2 id="ap-setup" className="text-sm font-semibold text-white">Set up</h2>
            <p className="mt-0.5 text-xs text-zinc-500">
              {projectsLine(total, false, detail.projects_total ?? detail.projects.length)}.
              {hiddenCount > 0 && ` ${hiddenCount} of them ${hiddenCount === 1 ? 'is' : 'are'} hidden from you.`}
            </p>
          </div>
          {canEdit && !adding && available.length > 0 && (
            <Button size="sm" variant="secondary" icon={<Plus size={13} aria-hidden="true" />} onClick={() => setAdding(true)}>Add to another project</Button>
          )}
        </div>
        {(detail.projects_total ?? 0) > detail.projects.length && (
          <p className="mb-3 text-xs text-zinc-500">
            Showing {detail.projects.length} of {detail.projects_total}. Each project&apos;s Agents tab holds the rest.
          </p>
        )}
        <AssignmentList
          rows={detail.projects}
          mode="agent"
          canEdit={canEdit}
          templateLabels={templateLabels}
          empty={<EmptyState framed compact icon={<FolderKanban />} title="No project setup yet"
            description={canEdit && notSetUp.length > 0
              ? 'It can already work on the projects below. Choose Set up to add settings and instructions.'
              : 'Project access lets it work without separate settings and instructions.'} />}
        />
      </section>

      {notSetUp.length > 0 && (
        <section aria-labelledby="ap-access">
          <h2 id="ap-access" className="text-sm font-semibold text-white">On these projects, not set up</h2>
          {!adding && !pending && templateNotice}
          {detail.projects.length > 0 && <p className="mt-1 text-xs text-zinc-400">It can work here without separate settings and instructions.</p>}
          <ul className="mt-3 divide-y divide-white/[0.06] overflow-hidden rounded-2xl bg-white/[0.02] ring-1 ring-inset ring-white/[0.06]">
            {notSetUpShown.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center gap-2 px-4 py-3 sm:gap-3 lg:px-5">
                <Link href={`/projects/${p.id}?tab=agents`} className="min-w-0 flex-1 basis-32 wrap-anywhere rounded text-sm font-medium text-white hover:text-brand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500">{p.name}</Link>
                {p.status !== 'active' && <span className="hidden text-xs capitalize text-zinc-500 sm:inline">{p.status}</span>}
                {takeOff.canTakeOff(p.id) && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<LogOut size={13} aria-hidden="true" />}
                    onClick={() => takeOff.request({ projectId: p.id, projectName: p.name, agentId, agentName, hasSetup: false })}
                  >
                    Take off
                  </Button>
                )}
                {canEdit && (
                  <Button size="sm" variant="secondary" onClick={() => void setUpOn(p.id)} disabled={setupBlocked}>
                    {busy === p.id ? 'Setting up' : 'Set up'}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <ShowMore shown={notSetUpShown.length} total={notSetUp.length} step={20} noun="projects" onMore={() => setPages(pages + 1)} />
        </section>
      )}
      {takeOff.dialog}
    </div>
  );
}

/** Save rules and limits together. Autonomy has its own endpoint and retry. */
function RulesAndPowers({ detail, autonomy, showApproval, canManage, canEditLimits, onDirtyChange, notes }: {
  detail: AgentDetail;
  canManage: boolean;
  canEditLimits: boolean;
  autonomy: ReadState<AutonomyView | null>;
  showApproval: boolean;
  /** Told whether anything on this tab is unsaved, for the page's one leave guard. */
  onDirtyChange: (dirty: boolean) => void;
  /** Shows its agent notes (who manages it, outside the demo). */
  notes: boolean;
}) {
  const { team } = useApp();
  const { isDemoMode } = useDemo();
  const agent = detail.agent;
  const saved = useMemo(() => rulesDraftOf(detail.rules), [detail.rules]);
  const [form, setForm] = useState(() => startRulesForm(saved));
  const [busy, setBusy] = useState(false);
  // A live refresh can echo this request before it finishes. Rebase once it settles.
  const synced = busy ? form : syncRulesForm(form, saved);
  if (synced !== form) setForm(synced);
  const { draft } = synced;
  const groups = useRead(isDemoMode ? null : allGroupsRead(isDemoMode)).data ?? [];
  const [savingLevel, setSavingLevel] = useState(false);
  const [editingNumber, setEditingNumber] = useState(false);
  const showLimits = detail.usage !== undefined;
  const savedLimits = useMemo(() => limitsDraftOf(detail.limits), [detail.limits]);
  const [limits, setLimits] = useState(() => ({ draft: savedLimits, over: savedLimits }));
  const limitsChanged = !busy && !sameLimits(limits.over, savedLimits);
  const limitsConflict = limitsChanged && !sameLimits(limits.draft, limits.over) && !sameLimits(limits.draft, savedLimits);
  if (limitsChanged && !limitsConflict) setLimits({ draft: savedLimits, over: savedLimits });
  // Copies at once: for who manages it (people only; the screens are people's).
  const savedCopies = agent.max_copies ?? 1;
  const [copies, setCopies] = useState<{ draft: number | ''; over: number }>(() => ({ draft: savedCopies, over: savedCopies }));
  if (!busy && copies.over !== savedCopies) setCopies(copies.draft === copies.over ? { draft: savedCopies, over: savedCopies } : { draft: copies.draft, over: savedCopies });
  const copiesDirty = canManage && copies.draft !== '' && copies.draft !== savedCopies;
  // Stream replies: for whoever may manage it; on unless switched off.
  const savedStream = agent.stream_replies !== false;
  const [stream, setStream] = useState(() => ({ draft: savedStream, over: savedStream }));
  if (!busy && stream.over !== savedStream) setStream(stream.draft === stream.over ? { draft: savedStream, over: savedStream } : { draft: stream.draft, over: savedStream });
  const streamDirty = canManage && stream.draft !== savedStream;
  // How much it asks: its own route (GET and PUT .../autonomy). Absent while the server has no levels.
  const autonomyView = showApproval ? autonomy.data ?? null : null;
  const savedLevel = autonomyView?.level ?? null;
  const [level, setLevel] = useState<{ draft: AutonomyLevel | null; over: AutonomyLevel | null }>(() => ({ draft: savedLevel, over: savedLevel }));
  // A concurrent change can turn a pending reduction into a grant. Never
  // carry a choice over to a different baseline without a fresh decision.
  if (!savingLevel && level.over !== savedLevel) setLevel({ draft: savedLevel, over: savedLevel });
  const levelDirty = !!autonomyView && level.over === savedLevel && level.draft !== null
    && level.draft !== savedLevel && autonomyView.may_set.includes(level.draft);
  const approval = useAutonomyChange(agent.id, savedLevel, autonomyView, savingLevel || isDemoMode,
    next => setLevel({ draft: next, over: savedLevel }));
  const limitsDirty = showLimits && canEditLimits && !sameLimits(limits.draft, savedLimits);
  const patch = {
    ...(canManage ? rulesPatch(draft, saved) : {}),
    ...(limitsDirty ? { limits: limitsBody(limits.draft) } : {}),
    ...(copiesDirty ? { max_copies: copies.draft } : {}),
    ...(streamDirty ? { stream_replies: stream.draft } : {}),
  };
  const hasPatch = Object.keys(patch).length > 0;
  const conflict = (canManage && synced.conflict && 'rules' in patch) || (limitsDirty && limitsConflict);
  const dirty = hasPatch || levelDirty || busy || savingLevel;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);


  // Who it may escalate to: active people, and a suspended one already chosen (marked, since its owners answer instead).
  const chosen = draft.agent_escalate_to;
  const people = team
    .filter((m) => m.role !== 'agent' && (m.status !== 'suspended' || m.id === chosen))
    .map((m) => ({ id: m.id, name: m.status === 'suspended' ? `${m.name} (suspended: its owners answer)` : m.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const suspendedIds = new Set(team.filter((m) => m.status === 'suspended').map((m) => m.id));
  const defaultLabel = escalateDefaultLabel(detail.owners, detail.owner_groups ?? [], suspendedIds);
  const personal = detail.agent.delegate_of ? detail.person ?? { name: null } : null;

  const discard = () => {
    setForm(startRulesForm(saved));
    setLimits({ draft: savedLimits, over: savedLimits });
    setCopies({ draft: savedCopies, over: savedCopies });
    setStream({ draft: savedStream, over: savedStream });
  };
  const save = async () => {
    if (busy || !hasPatch || conflict || isDemoMode || editingNumber) return false;
    setBusy(true);
    try {
      const result = await workspaceApi<Pick<AgentDetail, 'rules' | 'limits'>>(
        `/api/workspace/agents/${encodeURIComponent(agent.id)}`, { method: 'PATCH', body: patch },
      );
      // Acknowledge only the submitted fields, preserving edits (including reversals)
      // made during the request. The next patch compares against the accepted values.
      if ('rules' in patch) {
        const base = rulesDraftOf(result.rules);
        setForm(current => ({ base, draft: current.draft === draft ? base : current.draft, conflict: false }));
      }
      if (limitsDirty) {
        const over = limitsDraftOf(result.limits);
        setLimits(current => ({ over, draft: current.draft === limits.draft ? over : current.draft }));
      }
      if (copiesDirty && copies.draft !== '') {
        const over = copies.draft;
        setCopies(current => ({ ...current, over }));
      }
      if (streamDirty) setStream(current => ({ ...current, over: stream.draft }));
      // Never replace an access check or a newer answer.
      const read = agentDetailRead(agent.id);
      if (peekRead(read) === detail) setReadData(read, current => current ? {
        ...current,
        ...('rules' in patch && { rules: result.rules }),
        ...(limitsDirty && { limits: result.limits }),
        agent: {
          ...current.agent,
          ...(copiesDirty && copies.draft !== '' && { max_copies: copies.draft }),
          ...(streamDirty && { stream_replies: stream.draft }),
        },
      } : null);
      invalidateTables(['team_members']);
    } finally {
      setBusy(false);
    }
  };
  const saveLevel = async () => {
    if (savingLevel || !levelDirty || !level.draft || isDemoMode) return false;
    setSavingLevel(true);
    try {
      const updated = await saveAgentAutonomy(agent.id, level.draft);
      setLevel(current => ({ ...current, over: updated.level }));
      const read = agentAutonomyRead(agent.id);
      if (peekRead(read) === autonomyView) setReadData(read, () => updated);
    } finally {
      setSavingLevel(false);
    }
  };

  return (
    <div className="space-y-6"
      onFocus={(event) => setEditingNumber(event.target.getAttribute('role') === 'spinbutton')}
      onBlur={() => setEditingNumber(false)}
    >
      <CardRow className={showLimits ? 'lg:grid-cols-2' : ''}>
        <Card
          fill
          title="How it works"
          icon={<ListChecks />}
          id="rp-rules"
          description={personal
            ? 'These rules apply within the permissions set for this assistant.'
            : 'Set how this agent takes on work and asks for help.'}
        >
          <RulesFields
            value={draft}
            onChange={(next) => setForm((current) => ({ ...current, draft: next }))}
            people={people}
            groups={groups}
            disabled={!canManage}
            escalateDefaultLabel={defaultLabel}
            escalation={personal ? `${personal.name || 'Its person'}. A personal agent always asks the person it works for.` : undefined}
            autonomyPlaceholder={!showApproval ? null : autonomy.loading ? (
              <Skeleton label="Loading autonomy"><FieldPlaceholder label={AUTONOMY_FIELD_LABEL} /></Skeleton>
            ) : autonomy.failed ? <Failed compact what="autonomy" onRetry={autonomy.reload} /> : null}
            autonomy={autonomyView && level.draft ? {
              value: level.draft,
              saved: autonomyView.level,
              maySet: autonomyView.may_set,
              onChange: approval.choose,
              disabled: savingLevel || isDemoMode || !mayChangeAutonomy(autonomyView),
              request: <AutonomyRequest agentId={agent.id} view={autonomyView} isDemo={isDemoMode} />,
            } : undefined}
            streamReplies={{ value: stream.draft, onChange: (on) => setStream((s) => ({ ...s, draft: on })), disabled: !canManage }}
          />
        </Card>
        {showLimits && (
          <LimitsPanel
            className={notes ? 'lg:row-span-2' : undefined}
            agentName={agent.name}
            limits={detail.limits}
            usage={detail.usage}
            pausedAt={agent.paused_at ?? null}
            canEditLimits={canEditLimits}
            copies={{ value: copies.draft, onChange: (value) => setCopies((c) => ({ ...c, draft: value })), canEdit: canManage, live: detail.copies ?? null }}
            draft={limits.draft}
            onDraft={(next) => setLimits((l) => ({ ...l, draft: next(l.draft) }))}
          />
        )}
        {notes && (
          <Card
            title="Agent notes"
            icon={<StickyNote />}
            id="rp-notes"
            className="scroll-mt-6"
            description={`What ${agent.name} should always keep in mind, beyond its projects. Its newest 5 pinned notes go into its context every time (the first 500 characters of each); it finds the rest by search and can add notes of its own.`}
          >
            <ContextBrief scope={{ scope_type: 'agent', scope_id: agent.id }} label="agent notes" emptyText={`Nothing here yet. Add what ${agent.name} should know about how you work.`} />
          </Card>
        )}
      </CardRow>
      {(canManage || canEditLimits) && (
        <AutoSave dirty={hasPatch} saving={busy} value={patch} onSave={save} onDiscard={discard}
          paused={editingNumber || savingLevel} disabled={conflict || isDemoMode}
          message={conflict ? 'Settings changed elsewhere. Discard to load the latest settings.' : isDemoMode ? DEMO_NOTICE : undefined} />
      )}
      {conflict && !busy && !isDemoMode && (
        <Button size="sm" onClick={() => {
          setForm({ ...synced, conflict: false });
          setLimits({ ...limits, over: savedLimits });
        }}>Keep my changes</Button>
      )}
      {approval.dialog}
      {autonomyView && (
        <AutoSave delay={0} dirty={levelDirty} saving={savingLevel} paused={busy} value={level.draft} onSave={saveLevel}
          onDiscard={() => setLevel({ draft: savedLevel, over: savedLevel })}
          disabled={isDemoMode} message={isDemoMode ? DEMO_NOTICE : undefined} />
      )}
    </div>
  );
}

/**
 * Connect, on Advanced under its keys: how its host reaches this workspace
 * (the snippets, with its AGENTS.md to download).
 */
function ConnectHostCard({ detail }: { detail: AgentDetail }) {
  const { isDemoMode } = useDemo();
  const context = useRead(agentContextRead(detail.agent.id, isDemoMode));
  const [now] = useState(() => Date.now());
  const name = detail.agent.name;
  const hasWorkingKey = activeKeys(detail.keys ?? [], now).length > 0;
  return (
    <div className="space-y-4">
      {!hasWorkingKey && detail.keys !== undefined && (
        <p className="rounded-xl bg-white/[0.03] px-4 py-3 text-sm text-zinc-300">{name} needs a key first. Check Agent keys, then paste a snippet below.</p>
      )}
      <ConnectSnippets agentName={name} onDownloadBrief={context.data ? () => downloadText('AGENTS.md', context.data!) : undefined} />
    </div>
  );
}

/** The instructions the agent receives when it connects. */
function WhatItReadsCard({ agentId }: { agentId: string }) {
  const { isDemoMode } = useDemo();
  const context = useRead(agentContextRead(agentId, isDemoMode));
  return context.loading ? (
    <Skeleton label="Loading instructions" className="space-y-3 p-4">
      <Bone className="h-3 w-1/3" />
      <Bone className="h-3 w-full" />
      <Bone className="h-3 w-2/3" />
    </Skeleton>
  ) : context.failed ? <Failed compact onRetry={context.reload} what="what it reads" /> : context.data ? (
    <pre className="max-h-[560px] overflow-auto whitespace-pre-wrap break-words rounded-xl bg-white/[0.03] p-4 font-mono text-xs leading-relaxed text-zinc-200 ring-1 ring-inset ring-white/[0.06]">{context.data}</pre>
  ) : (
    <EmptyState compact title="Nothing for it to read yet" description="It fills in as you set its rules and put it on projects." />
  );
}

/** What it did lately, beside the complete run feed on Activity. */
function AgentActivity({ agentId }: { agentId: string }) {
  const { isDemoMode } = useDemo();
  const activity = useRead(agentActivityRead(agentId, isDemoMode));
  return (
    <ActivityTimeline agentEntries={activity.data ?? []} loading={activity.loading} failed={activity.failed} onRetry={activity.reload} frame="profile" visible={10} />
  );
}
