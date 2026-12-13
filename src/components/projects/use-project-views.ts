'use client';

import { useAuth } from '@/lib/auth-context';
import { canOpenInbox, hasPermission, isModuleEnabled } from '@/lib/access-control';
import { useCustomProjectTabs } from '@/lib/extensions/hooks';
import { PROJECT_SECTION_LABEL } from '@/lib/project-sections';
import { projectTabLayout, type ProjectCoreView, type ProjectTabLayoutTab, type ProjectView } from '@/lib/project-tabs';
import type { Project } from '@/lib/types';

/** What each core view is called in its tab's switch. */
export const PROJECT_VIEW_LABELS: Record<ProjectCoreView, string> = {
  overview: 'Overview',
  tasks: 'Tasks',
  initiatives: PROJECT_SECTION_LABEL.plural,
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

/**
 * A project's tabs as this viewer sees them, with their names: the project
 * page's tab row, and the sidebar while the workspace shows only the home
 * project. One answer for both, so a tab whose module or permission is off
 * is gone from each.
 */
export function useProjectViews(project: Project | undefined) {
  const { access } = useAuth();
  const customTabs = useCustomProjectTabs();
  const canManageProject = hasPermission(access, 'projects.manage');
  // Membership has its own grant; either one opens the project's settings
  // (members only when that is all the viewer holds).
  const canEditProject = canManageProject || hasPermission(access, 'project_members.manage');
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
  const layout: ProjectTabLayoutTab[] = projectTabLayout((view) => canOpen[view], customTabs);
  const viewLabel = (view: ProjectView) => (view.startsWith('x-')
    ? customTabs.find((tab) => `x-${tab.key}` === view)?.label ?? view
    : PROJECT_VIEW_LABELS[view as ProjectCoreView]);
  // A tab is named for its first view, except Settings, whose first view is General.
  const tabLabel = (key: ProjectView) => (key === 'settings' ? 'Settings' : viewLabel(key));

  return { layout, customTabs, viewLabel, tabLabel };
}
