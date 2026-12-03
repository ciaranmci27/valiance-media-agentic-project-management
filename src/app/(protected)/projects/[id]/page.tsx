'use client';

import { useState, useEffect, useRef, type ReactNode } from 'react';
import { useCardUnread } from '@/components/tasks/TaskUnread';
import { useParams, usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useApp, defaultFilters } from '@/lib/store';
import { Header } from '@/components/layout/Header';
import { TaskDetailPanel } from '@/components/tasks/TaskDetailPanel';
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
import { EmptyCard, SubNav, TabViewSwitchProvider } from '@/components/projects/TabLayout';
import { ProjectTaskViews } from '@/components/projects/ProjectTaskViews';
import { InitiativesTab } from '@/components/initiatives/InitiativesTab';
import { RowActionsMenu } from '@/components/ui/RowActionsMenu';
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
  projectInitiativesRead, projectPaymentsRead, projectsModeRead, useBillingToday,
} from '@/lib/reads';
import { INITIATIVE_LABEL } from '@/lib/initiatives';
import { isRunning } from '@/lib/time-entry-utils';
import { hasPermission, canOpenInbox, isModuleEnabled } from '@/lib/access-control';
import { ProjectAgentsTab } from '@/components/agent/ProjectAgentsTab';
import { HomeProjectPill } from '@/components/projects/HomeProjectPill';
import { BriefTab } from '@/components/projects/BriefTab';
import { useCustomProjectTabs } from '@/lib/extensions/hooks';
import { DEFAULT_PROJECT_VIEW, projectTabLayout, resolveProjectView, type ProjectCoreView, type ProjectView } from '@/lib/project-tabs';

/** What each core view is called in its tab's switch. */
const VIEW_LABELS: Record<ProjectCoreView, string> = {
  overview: 'Overview',
  tasks: 'Tasks',
  initiatives: INITIATIVE_LABEL.plural,
  communication: 'Communication',
  time: 'Time',
  files: 'Files',
  brief: 'Brief',
  credentials: 'Credentials',
  agents: 'Agents',
  billing: 'Billing',
  settings: 'General',
  portal: 'Client portal',
};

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
  // Membership has its own grant; either one opens the project's settings
  // (members only when that is all the viewer holds).
  const canManageMembers = hasPermission(access, 'project_members.manage');
  const canEditProject = canManageProject || canManageMembers;
  const canReadContacts = hasPermission(access, 'contacts.read') || hasPermission(access, 'contacts.read_all');
  const canReadFiles = hasPermission(access, 'files.read');
  const canReadPortal = hasPermission(access, 'portal.read') || hasPermission(access, 'portal.manage');
  const canReadCommunications = hasPermission(access, 'communications.read') || hasPermission(access, 'communications.manage');
  const canReadInbox = canOpenInbox(access);
  const canReadCredentials = hasPermission(access, 'credentials.reveal_shared') || hasPermission(access, 'credentials.manage');
  const canReadInvoices = hasPermission(access, 'invoices.read') || hasPermission(access, 'invoices.manage');
  const canReadTime = hasPermission(access, 'time.manage_own') || hasPermission(access, 'time.read_all') || hasPermission(access, 'time.manage_all');
  // Agents and the brief belong to the AI agents module; the brief opens with read or manage (the server takes either).
  const agentsOn = isModuleEnabled(access, 'agents');
  const canReadBrief = agentsOn && (hasPermission(access, 'project_context.read') || hasPermission(access, 'project_context.manage'));

  const {
    getProject, getTasksByProject,
    deleteProject, setFilters,
    tasks, loading, timeEntries, getInvoicesByProject, updateProject,
  } = useApp();
  const [turningOnTime, setTurningOnTime] = useState(false);
  const cardUnread = useCardUnread();
  const customTabs = useCustomProjectTabs();

  useEffect(() => { setFilters(defaultFilters); }, []);

  const [isContactsPanelOpen, setIsContactsPanelOpen] = useState(false);
  const undoTrash = useUndoTrash();
  const trashTask = useTrashTask();
  // Views mount on first visit and then stay mounted (hidden), so a half-typed
  // timer note, an open email thread or unsaved settings survive a trip to another tab.
  const [visitedViews, setVisitedViews] = useState<Set<ProjectView>>(() => new Set());

  const project = getProject(projectId);
  // A missing project may be the home project while Settings hides it
  // (Projects only). The setting names only the home project, so asking
  // tells nothing about any other project.
  const projectsModeState = useRead(!project && !loading ? projectsModeRead(isDemoMode) : null);
  const projectsMode = projectsModeState.data;
  const hiddenHome = projectsMode && !projectsMode.home_in_use && projectsMode.home_project?.id === projectId ? projectsMode.home_project : null;

  // The project's tasks with their subtasks, which open in the panel.
  const everyProjectTask = tasks.filter(t => t.project_id === projectId);

  const timeTrackingOn = !!project && (project.time_tracking_enabled ?? project.hourly_tracking) && canReadTime;
  // Your own timer running here (not paused): the same rule as the sidebar's pulse.
  const clockedIn = !!teamMemberId && timeEntries.some(
    (entry) => entry.project_id === projectId && entry.member_id === teamMemberId && isRunning(entry),
  );
  // The Tasks tab says how many of the project's tasks are new or changed for you.
  const unreadTaskCount = getTasksByProject(projectId).filter((task) => !!cardUnread(task)).length;

  // Who may open each view. A view with nothing they may read is left out,
  // rather than shown empty, and a tab with no view left goes with it.
  const canOpen: Record<ProjectCoreView, boolean> = {
    overview: true,
    tasks: true,
    // Shown to anyone who can open the project; empty, it says what one is.
    initiatives: true,
    communication: canReadInbox || canReadCommunications,
    // Shown whenever the viewer may use time, on or off for this project.
    time: !!project && canReadTime,
    files: canReadFiles,
    brief: canReadBrief,
    credentials: canReadCredentials,
    agents: agentsOn,
    // The home project is internal: no invoices and no client portal.
    billing: canReadInvoices && !project?.is_home,
    settings: canEditProject,
    portal: canReadPortal && !project?.is_home,
  };
  // The tabs by how often they are used, each with its views (lib/project-tabs);
  // the install's own tabs after them or, with a group, inside one.
  const layout = projectTabLayout((view) => canOpen[view], customTabs);
  const viewLabel = (view: ProjectView) => (view.startsWith('x-')
    ? customTabs.find((tab) => `x-${tab.key}` === view)?.label ?? view
    : VIEW_LABELS[view as ProjectCoreView]);
  // A tab is named for its first view, except Settings, whose first view is General.
  const tabLabel = (key: ProjectView) => (key === 'settings' ? 'Settings' : viewLabel(key));

  // Warms what a view reads when the pointer rests on its tab or its switch.
  const viewWarm: Partial<Record<ProjectView, () => void>> = {
    initiatives: () => void warmRead(projectInitiativesRead(projectId, isDemoMode)),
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
    views: views.map((view) => ({ key: view, label: viewLabel(view), warm: viewWarm[view] })),
    ...(key === 'tasks' && { badge: { count: unreadTaskCount, label: `${unreadTaskCount} unread task${unreadTaskCount === 1 ? '' : 's'}` } }),
    ...(key === 'time' && { live: clockedIn }),
  }));

  // The URL's ?tab= names the open view, so it can be linked to and survives
  // a reload; an old name (?tab=portal, ?tab=invoices) opens the view it meant,
  // and an unknown or hidden one falls back (lib/project-tabs).
  const { tab: activeTab, view: activeView } = resolveProjectView(searchParams.get('tab'), layout, customTabs);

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
    if (key === DEFAULT_PROJECT_VIEW) next.delete('tab');
    else next.set('tab', key);
    if (inner) next.set('view', inner);
    else next.delete('view');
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
  if (!visitedViews.has(activeView)) setVisitedViews(new Set(visitedViews).add(activeView));

  // The open task is the URL's ?task=, so every task link opens the panel,
  // here or from anywhere else, and the address bar can be copied as a link.
  const { taskId: viewingTaskId, openTask: setViewingTaskId, closeTask: closeViewingTask } = useTaskUrlParam();

  // Derive viewingTask from store so it stays in sync with subtask/comment changes
  const viewingTask = viewingTaskId
    ? everyProjectTask.find(t => t.id === viewingTaskId) || null
    : null;

  // Each view of a tab has its own copy of the tab's view switch, so the one a
  // keyboard user pressed hides with the view it left. Focus follows to the
  // same option in the switch of the view that opened, never dropping to the page.
  const viewSwitchFocus = useRef(false);
  useEffect(() => {
    if (!viewSwitchFocus.current) return;
    viewSwitchFocus.current = false;
    const options = document.getElementById(projectPanelId(activeTab))?.querySelectorAll<HTMLElement>(
      ':is([data-tab-view-switch], [data-page-view-switch]) > [role="tablist"] > [aria-selected="true"]',
    ) ?? [];
    [...options].find((option) => option.checkVisibility())?.focus();
  }, [activeTab, activeView]);

  useEffect(() => {
    if (!viewingTaskId || loading || everyProjectTask.some(t => t.id === viewingTaskId)) return;
    const elsewhere = tasks.find(t => t.id === viewingTaskId);
    if (elsewhere) {
      // A link with the wrong project still lands on the task.
      router.replace(`/projects/${elsewhere.project_id}?task=${elsewhere.id}`, { scroll: false });
      return;
    }
    toast('error', 'That task no longer exists, or you do not have access to it');
    closeViewingTask();
  }, [viewingTaskId, loading, everyProjectTask, tasks, router, closeViewingTask]);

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

  // Until that answer is in, say nothing rather than "doesn't exist" first.
  if (!project && !loading && !projectsMode && !projectsModeState.failed) {
    return <div className="min-h-screen" aria-busy="true" />;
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
        return <ProjectTaskViews projectId={projectId} onOpenTask={setViewingTaskId} onDeleteTask={handleDeleteTask} />;
      case 'initiatives':
        return <InitiativesTab projectId={projectId} />;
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
            {canManageProject && (
              <RowActionsMenu
                label="Project actions"
                triggerClassName="liquid-glass !p-0 w-9 h-9 flex items-center justify-center !text-zinc-300"
                // Edit project opens the Settings tab. Delete moves the project
                // to Trash with everything in it, restorable from Settings, Trash.
                actions={[
                  { label: 'Edit project', icon: <Edit size={14} />, onClick: () => openView('settings') },
                  // The home project never goes to Trash (Settings > Workspace > Projects hides it).
                  ...(project.is_home ? [] : [{ label: 'Move to Trash', icon: <Trash2 size={14} />, variant: 'danger' as const, divider: true, onClick: () => trashProject(project.id, project.name) }]),
                ]}
              />
            )}
          </>
        }
      />


      <div className="px-4 lg:px-6 pt-4">
        <ProjectTabs tabs={tabs} active={activeTab} onChange={openTab} activeView={activeView} onViewChange={(view) => openView(view as ProjectView)} />
      </div>

      {/* A tab's panel renders once one of its views has been opened, hidden while another tab is. */}
      {layout.map(({ key, views }) => (key === activeTab || views.some((view) => visitedViews.has(view))) && (
        <div
          key={key}
          role="tabpanel"
          id={projectPanelId(key)}
          aria-labelledby={projectTabId(key)}
          hidden={key !== activeTab}
          className="px-4 lg:px-6 pt-5 pb-4 lg:pb-6"
        >
          {views.map((view) => {
            if (view !== activeView && !visitedViews.has(view)) return null;
            // A tab holding more than one view switches between them. The
            // view's own toolbar puts the switch first on its row (beside the
            // view's own controls, never stacked over them); a view with no
            // toolbar shows it here, on its own (hidden by CSS once a toolbar took it).
            const viewSwitch = views.length > 1 && (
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
              <div key={view} hidden={view !== activeView} className="group/view">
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

      {/* Task Detail Panel */}
      <TaskDetailPanel
        task={viewingTask}
        onClose={closeViewingTask}
        onDelete={handleDeleteTask}
      />


    </div>
  );
}
