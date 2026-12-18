'use client';

import { useState, useEffect, useRef, type ReactNode } from 'react';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useApp } from '@/lib/store';
import { Header } from '@/components/layout/Header';
import { ProjectSettings } from '@/components/projects/ProjectForm';
import { ProjectContactsPanel } from '@/components/projects/ProjectContactsPanel';
import { ClientPortalTab } from '@/components/projects/ClientPortalTab';
import { CommunicationTab } from '@/components/projects/CommunicationTab';
import { TimeTrackingPanel } from '@/components/projects/TimeTrackingPanel';
import { CredentialsPanel } from '@/components/projects/CredentialsPanel';
import InvoicesPanel from '@/components/projects/InvoicesPanel';
import { ProjectOverview } from '@/components/projects/ProjectOverview';
import { projectTrashedLine } from '@/components/projects/trash-message';
import { useUndoTrash } from '@/components/projects/useUndoTrash';
import { ProjectTabs, projectPanelId, projectTabId, type ProjectTab } from '@/components/projects/ProjectTabs';
import { Bone, EmptyCard, Skeleton, SubNav, TabViewSwitchProvider } from '@/components/projects/TabLayout';
import { ProjectTaskViews } from '@/components/projects/ProjectTaskViews';
import { useBoardScope } from '@/components/projects/useBoardScope';
import { BOARD_SCOPE_PARAM } from '@/lib/board-default';
import { ProjectSectionsTab } from '@/components/project-sections/ProjectSectionsTab';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
import { useAskAboutProject } from '@/components/chat/useAskAi';
import { FileAttachments } from '@/components/ui/FileAttachments';
import { Button } from '@/components/ui/Button';
import { toast } from '@/components/ui/Toast';
import { useTaskUrlParam } from '@/lib/use-task-url';
import { Edit, Trash2, Clock } from 'lucide-react';
import { useTrashTask } from '@/components/tasks/useTrashTask';
import { useAuth } from '@/lib/auth-context';
import { useDemo } from '@/lib/demo-context';
import { useRead, warmRead, warmReads } from '@/lib/query-cache';
import {
  agentTemplatesRead, encryptionStatusRead, inboxLandingRead, projectAgentsRead, projectBillingRunsRead, projectBriefRead, projectForecastRead,
  projectSectionsRead, projectPaymentsRead, projectsModeRead, useBillingToday,
} from '@/lib/reads';
import { isRunning } from '@/lib/time-entry-utils';
import { hasPermission, canOpenInbox } from '@/lib/access-control';
import { ProjectAgentsTab } from '@/components/agent/ProjectAgentsTab';
import { HomeProjectPill } from '@/components/projects/HomeProjectPill';
import { HiddenByHomeOnly } from '@/components/projects/HiddenByHomeOnly';
import { BriefTab } from '@/components/projects/BriefTab';
import { useProjectViews } from '@/components/projects/use-project-views';
import { emptyExperience, projectDestination, resolveExperience, workspaceFor } from '@/lib/project-experience';
import { useProjectExperience } from '@/components/projects/useProjectExperience';
import { resolveProjectView, type ProjectView } from '@/lib/project-tabs';

export default function ProjectDetailPage() {
  const params = useParams();
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const projectId = params.id as string;
  const { isDemoMode } = useDemo();
  const billingToday = useBillingToday();
  const { access, teamMemberId } = useAuth();
  const canManageProject = hasPermission(access, 'projects.manage');
  const canReadContacts = hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all');
  const canReadPortal = hasPermission(access, 'portal.read') || hasPermission(access, 'portal.manage');
  const canReadCommunications = hasPermission(access, 'communications.read') || hasPermission(access, 'communications.manage');
  const canReadInbox = canOpenInbox(access);
  const canReadCredentials = hasPermission(access, 'credentials.reveal_shared') || hasPermission(access, 'credentials.manage');
  const canReadInvoices = hasPermission(access, 'invoices.read') || hasPermission(access, 'invoices.manage');
  const canReadTime = hasPermission(access, 'time.manage_own') || hasPermission(access, 'time.read_all') || hasPermission(access, 'time.manage_all');

  const {
    getProject,
    deleteProject,
    loading, timeEntries, getInvoicesByProject, updateProject, homeOnly,
  } = useApp();
  const [turningOnTime, setTurningOnTime] = useState(false);

  const [isContactsPanelOpen, setIsContactsPanelOpen] = useState(false);
  const undoTrash = useUndoTrash();
  const trashTask = useTrashTask();
  // Views mount on first visit and then stay mounted (hidden), so a half-typed
  // timer note, an open email thread or unsaved settings survive a trip to another tab.
  const [visitedViews, setVisitedViews] = useState<Set<ProjectView>>(() => new Set());

  const project = getProject(projectId);
  const askProject = useAskAboutProject(project);
  const askActions = askProject();
  const preferences = useProjectExperience(project ? projectId : null);
  const experience = preferences.data ?? emptyExperience();
  const created = project?.created_at ?? '';
  const start = resolveExperience(experience, created);
  const savedId = searchParams.get('saved');
  const saved = experience.personal.settings.views?.find(v => v.id === savedId)
    ?? experience.project.settings.views?.find(v => v.id === savedId);
  const requestedLayout = searchParams.get('layout');
  const linkedLayout = requestedLayout === 'list' || requestedLayout === 'board' || requestedLayout === 'calendar' || requestedLayout === 'timeline' ? requestedLayout : null;
  const linkAssignee = searchParams.get(BOARD_SCOPE_PARAM);
  const configured = workspaceFor(experience.workspace, created) || experience.personal.settings.start || experience.project.settings.start;
  const applied = useBoardScope(projectId, linkAssignee, configured ? start.scope : null, saved,
    !!project && (!!preferences.data || preferences.failed));
  const requestedTab = projectDestination(searchParams, start.landing);
  // A missing project may be the home project while Settings hides it
  // (Projects only). The setting names only the home project, so asking
  // tells nothing about any other project.
  const projectsModeState = useRead(!project && !loading ? projectsModeRead(isDemoMode) : null);
  const projectsMode = projectsModeState.data;
  const hiddenHome = projectsMode && !projectsMode.home_in_use && projectsMode.home_project?.id === projectId ? projectsMode.home_project : null;

  const timeTrackingOn = !!project && (project.time_tracking_enabled ?? project.hourly_tracking) && canReadTime;
  // Your own timer running here (not paused): the same rule as the sidebar's pulse.
  const clockedIn = !!teamMemberId && timeEntries.some(
    (entry) => entry.project_id === projectId && entry.member_id === teamMemberId && isRunning(entry),
  );

  // The tabs this viewer sees, with their names (the sidebar uses the same
  // answer while the workspace shows only the home project).
  const { layout, customTabs, viewLabel, tabLabel } = useProjectViews(project);

  // Warms what a view reads when the pointer rests on its tab or its switch.
  const viewWarm: Partial<Record<ProjectView, () => void>> = {
    initiatives: () => void warmRead(projectSectionsRead(projectId, isDemoMode)),
    agents: isDemoMode ? undefined : () => warmReads([projectAgentsRead(projectId), agentTemplatesRead(isDemoMode)]),
    brief: isDemoMode ? undefined : () => void warmRead(projectBriefRead(projectId)),
    communication: canReadInbox ? () => void warmRead(inboxLandingRead(projectId, isDemoMode)) : undefined,
    billing: canReadInvoices && !isDemoMode
      ? () => warmReads([
        projectForecastRead(projectId, billingToday),
        projectBillingRunsRead(projectId),
        // Only read when an API payment is shown, as the tab does.
        ...(getInvoicesByProject(projectId).some((invoice) => (invoice.payments ?? []).some((payment) => payment.recorded_via === 'api'))
          ? [projectPaymentsRead(projectId)] : []),
      ]) : undefined,
    credentials: canReadCredentials ? () => void warmRead(encryptionStatusRead) : undefined,
  };

  // A tab opens on its first view, so it warms what that view reads. Its
  // views give it a menu to jump straight to one (shown with two or more).
  const tabs: ProjectTab<ProjectView>[] = layout.map(({ key, views }) => ({
    key,
    label: tabLabel(key),
    warm: viewWarm[views[0]],
    views: (key === 'tasks' ? views.slice(0, 1) : views).map((view) => ({ key: view, label: viewLabel(view), warm: viewWarm[view] })),
    ...(key === 'time' && { live: clockedIn }),
  }));

  // The URL's ?tab= names the open view, so it can be linked to and survives
  // a reload; an old name (?tab=portal, ?tab=invoices) opens the view it meant,
  // and an unknown or hidden one falls back (lib/project-tabs).
  const { tab: activeTab, view: activeView } = resolveProjectView(requestedTab, layout, customTabs);

  // Native pushState, which Next syncs into useSearchParams: a tab switch is
  // instant and adds a history entry, with no server round trip for the page.
  const pushQuery = (next: URLSearchParams) => {
    const query = next.toString();
    window.history.pushState(null, '', query ? `${pathname}?${query}` : pathname);
  };
  // ?view= picks a view inside the open one (Communication's Inbox or Sent,
  // the portal's Activity); it only means something to the view it was set
  // for, so opening another view drops it.
  const openView = (key: ProjectView, inner?: string) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set('tab', key);
    if (inner) next.set('view', inner);
    else next.delete('view');
    pushQuery(next);
  };
  const openSaved = (id: string | null) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set('tab', 'tasks');
    next.delete('layout');
    next.delete(BOARD_SCOPE_PARAM);
    if (id) next.set('saved', id);
    else next.delete('saved');
    pushQuery(next);
  };
  // A tab opens on its first view.
  const openTab = (key: ProjectView) => openView(layout.find((tab) => tab.key === key)?.views[0] ?? key);
  const innerView = searchParams.get('view');
  const setInnerView = (view: string) => {
    const next = new URLSearchParams(searchParams.toString());
    next.set('view', view);
    pushQuery(next);
  };

  // Recorded during render (React's "adjust state on change" pattern), so a
  // view reached by the back button is remembered too, not only clicked ones.
  if (applied && !visitedViews.has(activeView)) setVisitedViews(new Set(visitedViews).add(activeView));

  // A task opens over the page (the shell's peek, on every page; the URL's
  // ?task= is a link to it, so old /projects/<id>?task=<id> links still open it).
  const { openTask: setViewingTaskId, closeTask: closeViewingTask } = useTaskUrlParam();

  // Each view of a tab has its own copy of the tab's view switch, so the one a
  // keyboard user pressed hides with the view it left. Focus follows to the
  // same option in the switch of the view that opened, never dropping to the page.
  const viewSwitchFocus = useRef(false);
  useEffect(() => {
    if (!viewSwitchFocus.current) return;
    viewSwitchFocus.current = false;
    const options = document.getElementById(projectPanelId(activeTab))?.querySelectorAll<HTMLElement>(
      activeView === 'tasks'
        ? '[role="tablist"][aria-label="Task view"] > [aria-selected="true"]'
        : ':is([data-tab-view-switch], [data-page-view-switch]) > [role="tablist"] > [aria-selected="true"]',
    ) ?? [];
    [...options].find((option) => option.checkVisibility())?.focus();
  }, [activeTab, activeView]);

  // <name> only: every other project is hidden, not deleted.
  if (project && homeOnly && project.id !== homeOnly.id) {
    return <HiddenByHomeOnly home={homeOnly} projectName={project.name} />;
  }

  if (!project && hiddenHome) {
    const isOwner = access?.role === 'owner';
    return (
      <div className="animate-fadeIn min-h-screen">
        <Header title={hiddenHome.name} />
        <div className="p-6 text-center">
          <p className="text-zinc-400 mb-4">
            {hiddenHome.name} is hidden, not deleted: the workspace is set to Projects only.{' '}
            {isOwner ? 'Show it again from Settings.' : 'An Owner can show it again from Settings.'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {isOwner && <Button href="/settings/workspace#projects-mode">Open Settings</Button>}
            <Button variant="secondary" href="/projects">Back to Projects</Button>
          </div>
        </div>
      </div>
    );
  }

  // Do not briefly show an incorrect tab or a missing project while the
  // workspace mode and the viewer's starting view are still resolving.
  if (project ? !applied && visitedViews.size === 0 : loading || (!projectsMode && !projectsModeState.failed)) {
    return (
      <div className="min-h-screen">
        {project && <Header title={project.name} />}
        <Skeleton label="Loading project" className="space-y-5 px-4 py-5 sm:px-6">
          <Bone className="h-8 w-2/3 max-w-lg" />
          <Bone className="h-10 w-full" />
          <Bone className="h-32 w-full" />
        </Skeleton>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="animate-fadeIn min-h-screen">
        <Header title="Project not found" />
        <div className="p-6 text-center">
          <p className="text-zinc-400 mb-4">This project doesn&apos;t exist</p>
          <Link href="/projects">
            <Button variant="secondary">Back to Projects</Button>
          </Link>
        </div>
      </div>
    );
  }

  // <name> only: the sidebar is this page's tab row.
  const sidebarTabs = !!homeOnly && project.id === homeOnly.id;

  // A task goes to Trash at once, with Undo (Rule 6).
  const handleDeleteTask = (id: string) => {
    closeViewingTask();
    void trashTask(id);
  };

  // Acts at once (DESIGN.md Rule 6): back to the list, and the toast's Undo
  // still works there, so the project comes back to the list it left.
  const trashProject = (id: string, name: string) => {
    router.push('/projects');
    void deleteProject(id).then((moved) => {
      if (moved) undoTrash('projects', id, { message: projectTrashedLine(name, access) });
    });
  };

  // What each view shows. Built only for views that are open or were opened.
  const viewContent = (view: ProjectView): ReactNode => {
    switch (view) {
      case 'overview':
        return (
          <ProjectOverview
            projectId={projectId}
            onOpenTask={setViewingTaskId}
            onOpenTab={openView}
            onOpenContacts={() => setIsContactsPanelOpen(true)}
            onEditProject={() => openView('settings')}
            can={{
              manageProject: canManageProject,
              time: timeTrackingOn,
              inbox: canReadInbox,
              invoices: canReadInvoices && !project?.is_home,
              portal: canReadPortal && !project?.is_home,
              contacts: canReadContacts,
            }}
          />
        );
      case 'tasks':
        return <ProjectTaskViews projectId={projectId} mineNote active={activeView === 'tasks' && applied}
          defaults={start} saved={saved} linkedLayout={linkedLayout} onOpenView={openSaved}
          onSections={() => { viewSwitchFocus.current = true; openView('initiatives'); }} onOpenTask={setViewingTaskId} onDeleteTask={handleDeleteTask} />;
      case 'initiatives':
        return <ProjectSectionsTab projectId={projectId} />;
      case 'time':
        return timeTrackingOn ? (
          <TimeTrackingPanel projectId={projectId} projectColor={project.color} />
        ) : (
          // The tab stays while the Time module is on, so "add hours from a
          // project's Time tab" is always true; here it says it is off.
          <EmptyCard
            icon={<Clock />}
            title="Time tracking is off for this project"
            description={canManageProject
              ? 'Turn it on to start timers and log hours here.'
              : 'Ask a project lead to turn it on to log hours here.'}
            action={canManageProject ? (
              <Button
                icon={<Clock size={16} aria-hidden="true" />}
                disabled={turningOnTime}
                onClick={async () => {
                  setTurningOnTime(true);
                  // The same pair the Settings tab saves from its one switch.
                  const saved = await updateProject(projectId, { time_tracking_enabled: true, hourly_tracking: true });
                  setTurningOnTime(false);
                  if (saved) toast('success', 'Time tracking on');
                }}
              >
                Turn on time tracking
              </Button>
            ) : undefined}
          />
        );
      case 'communication':
        return (
          <CommunicationTab
            projectId={projectId}
            view={activeView === 'communication' ? innerView : null}
            onViewChange={setInnerView}
            canReadInbox={canReadInbox}
            canReadSent={canReadCommunications}
            onOpenPortal={canReadPortal ? () => openView('portal') : undefined}
            emailLink={{ thread: searchParams.get('thread'), message: searchParams.get('message'), task: searchParams.get('email_task') }}
          />
        );
      case 'portal':
        return <ClientPortalTab projectId={projectId} view={activeView === 'portal' ? innerView : null} onViewChange={setInnerView} />;
      case 'agents':
        return <ProjectAgentsTab projectId={projectId} />;
      case 'brief':
        return <BriefTab projectId={projectId} />;
      case 'billing':
        return <InvoicesPanel projectId={projectId} projectColor={project.color} />;
      case 'files':
        return <FileAttachments entityType="project" entityId={projectId} layout="grid" />;
      case 'credentials':
        return <CredentialsPanel projectId={projectId} />;
      case 'settings':
        return <ProjectSettings project={project} />;
      default: {
        const Custom = customTabs.find((tab) => `x-${tab.key}` === view)?.component;
        return Custom ? <Custom project={project} /> : null;
      }
    }
  };

  return (
    <div className="animate-fadeIn min-h-screen">
      {/* Header: the name and the actions that apply on every tab. Status,
          dates, people and progress are on the Overview. */}
      <Header
        title={project.is_home ? (
          <>
            {project.name}{' '}
            {/* The Home pill beside the name, as on the Projects list. */}
            <HomeProjectPill project={project} className="ml-1 align-middle tracking-normal" />
          </>
        ) : project.name}
        // A long name wraps; the actions menu stays beside it instead of on a row of its own.
        wrapTitle
        actions={
          <>
            {(canManageProject || askActions.length > 0) && (
              <RowActionsMenu
                label="Project actions"
                triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300"
                // Edit project opens the Settings tab. Delete moves the project
                // to Trash with everything in it, restorable from Settings, Trash.
                actions={[
                  ...askActions,
                  ...(canManageProject ? [{ label: 'Edit project', icon: <Edit size={14} />, onClick: () => openView('settings') }] : []),
                  // The home project never goes to Trash (Settings > Workspace > Projects hides it).
                  ...(!canManageProject || project.is_home ? [] : [{ label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger' as const, divider: true, onClick: () => trashProject(project.id, project.name) }]),
                ]}
              />
            )}
          </>
        }
      />


      {/* <name> only: the sidebar lists this project's tabs, so the page
          drops its own row; a tab's views keep their switch below. */}
      {!sidebarTabs && (
        <div className="px-4 lg:px-6 pt-2 sm:pt-4">
          <ProjectTabs tabs={tabs} active={activeTab} onChange={openTab} activeView={activeView} onViewChange={(view) => openView(view as ProjectView)} />
        </div>
      )}

      {searchParams.has('tab') && requestedTab !== activeView && !['communications', 'invoices'].includes(requestedTab) && (
        <p role="status" className="mb-3 text-sm text-zinc-400">That view is unavailable. Showing {viewLabel(activeView)}.</p>
      )}
      {preferences.failed && (
        <p role="status" className="mb-3 text-sm text-zinc-400">
          Project preferences could not load. Using the standard view. <Button variant="ghost" size="sm" onClick={preferences.reload}>Retry</Button>
        </p>
      )}
      {activeView === 'tasks' && savedId && !saved && (
        <p role="status" className="mb-3 text-sm text-zinc-400">
          This saved view is unavailable. <Button variant="ghost" size="sm" onClick={() => openSaved(null)}>Reset view</Button>
        </p>
      )}

      {/* A tab's panel renders once one of its views has been opened, hidden while another tab is. */}
      {layout.map(({ key, views }) => (key === activeTab || views.some((view) => visitedViews.has(view))) && (
        <div
          key={key}
          id={projectPanelId(key)}
          {...(sidebarTabs ? { role: 'region', 'aria-label': tabLabel(key) } : { role: 'tabpanel', 'aria-labelledby': projectTabId(key) })}
          hidden={key !== activeTab}
          className="px-4 lg:px-6 pt-3 sm:pt-5 pb-4 lg:pb-6"
        >
          {views.map((view) => {
            if (view !== activeView && !visitedViews.has(view)) return null;
            // A tab holding more than one view switches between them. The
            // view's own toolbar puts the switch first on its row (beside the
            // view's own controls, never stacked over them); a view with no
            // toolbar shows it here, on its own (hidden by CSS once a toolbar took it).
            // On phones the tab already names the current view and its chevron
            // lists the alternatives. Keep the switch when that context is missing.
            const repeatsTab = !sidebarTabs && tabLabel(key) === viewLabel(view);
            // Tasks has its own layout switch and opens Sections from View options.
            // Sections uses the regular toolbar switch to get back to Tasks.
            const viewSwitch = view !== 'tasks' && views.length > 1 && (
              <SubNav
                label={`${tabLabel(key)} views`}
                items={views.map((v) => ({ key: v, label: viewLabel(v), warm: viewWarm[v] }))}
                active={view}
                onChange={(v) => {
                  viewSwitchFocus.current = !!document.activeElement?.closest('[role="tablist"]');
                  openView(v);
                }}
              />
            );
            return (
              <div key={view} hidden={view !== activeView} className={`group/view ${repeatsTab ? 'max-sm:[&_[data-tab-view-switch]]:hidden max-sm:[&>[data-page-view-switch]]:hidden' : ''}`}>
                {viewSwitch && (
                  <div data-page-view-switch="" className="mb-5 max-w-full overflow-x-auto scrollbar-none group-has-[[data-tab-view-switch]]/view:hidden">{viewSwitch}</div>
                )}
                <TabViewSwitchProvider value={viewSwitch || null}>{viewContent(view)}</TabViewSwitchProvider>
              </div>
            );
          })}
        </div>
      ))}

      {/* Contacts Panel Modal */}
      {canReadContacts && <ProjectContactsPanel
        isOpen={isContactsPanelOpen}
        onClose={() => setIsContactsPanelOpen(false)}
        projectId={projectId}
      />}



    </div>
  );
}
