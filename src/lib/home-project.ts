/**
 * The home project (Settings > Workspace > Projects): one project per
 * workspace, flagged is_home, for work that belongs to no client project yet
 * (internal tasks, a lead's follow-up, reminders). Named after the workspace
 * until an Owner renames it; internal only (no client, portal or invoices;
 * time on it is internal). The database keeps those rules
 * (20261204000000_home_project.sql); this file holds the words and the
 * choices, for the browser and the server alike.
 */

export const PROJECTS_MODES = ['projects_only', 'projects_and_home', 'home_only'] as const;
export type ProjectsMode = typeof PROJECTS_MODES[number];

/** The choices in the order Settings lists them: the default first. */
export const SELECTABLE_PROJECTS_MODES = ['projects_and_home', 'projects_only', 'home_only'] as const satisfies readonly ProjectsMode[];
export type SelectableProjectsMode = typeof SELECTABLE_PROJECTS_MODES[number];

export const DEFAULT_PROJECTS_MODE: ProjectsMode = 'projects_and_home';

export function parseProjectsMode(value: unknown): ProjectsMode {
  return (PROJECTS_MODES as readonly unknown[]).includes(value) ? value as ProjectsMode : DEFAULT_PROJECTS_MODE;
}

/** The setting uses the home project: everything but Projects only. */
export function homeProjectInUse(mode: ProjectsMode): boolean {
  return mode !== 'projects_only';
}

/**
 * The choice as Settings words it. The labels name the concept, the home
 * project, never the project itself: it is named after the workspace, so
 * "Projects + Acme" read like the company, not a project. The descriptions
 * and the confirm name it once.
 */
export function projectsModeLabel(mode: ProjectsMode): string {
  if (mode === 'projects_only') return 'Projects only';
  if (mode === 'home_only') return 'Home project only';
  return 'Projects + home project';
}

/**
 * What switching to a choice hides, for the confirm step; null when it hides
 * nothing (coming back from Home project only shows the projects again, so
 * it applies at once and the toast says what came back).
 */
export function projectsModeConsequence(mode: ProjectsMode, homeName: string): string | null {
  if (mode === 'projects_only') return `Your home project, ${homeName}, will be hidden, not deleted. It and its tasks come back when you switch back.`;
  if (mode === 'home_only') return `Only your home project, ${homeName}, will show. Your other projects are hidden, not deleted, and come back when you switch back.`;
  return null;
}

/** The confirm step's title and button for a choice that hides something. */
export function projectsModeConfirm(mode: ProjectsMode, homeName: string): { title: string; action: string } {
  if (mode === 'home_only') return { title: `Show only ${homeName}?`, action: `Show only ${homeName}` };
  return { title: `Hide ${homeName}?`, action: `Hide ${homeName}` };
}

/** The toast after a switch: what shows now, and what came back. */
export function projectsModeToast(from: ProjectsMode, to: ProjectsMode, homeName: string): string {
  if (to === 'home_only') return `Only your home project, ${homeName}, shows now`;
  const back = from === 'home_only' ? 'Your projects show again' : null;
  if (to === 'projects_only') return back ? `${back}. Your home project, ${homeName}, is hidden` : `Your home project, ${homeName}, is hidden`;
  return back ? `${back}, with your home project, ${homeName}, first` : `Your home project, ${homeName}, shows first in Projects`;
}

/** The answer of GET /api/workspace/projects-mode and /api/v1/workspace/projects-mode. */
export interface ProjectsModeView {
  /** The migration has run (the column is there). Before it, the default applies and there is no home project. */
  ready: boolean;
  mode: ProjectsMode;
  /** Whether the home project shows (lists, pickers, triage): every mode but projects_only. */
  home_in_use: boolean;
  /** The home project, whether shown or hidden; null before the migration. */
  home_project: { id: string; name: string } | null;
}

/**
 * The home project while the workspace shows only it (<name> only), else
 * null. Before the migration, or with no home project, nothing is hidden.
 */
export function homeOnlyProject(view: ProjectsModeView | null | undefined): { id: string; name: string } | null {
  return view?.ready && view.mode === 'home_only' && view.home_project ? view.home_project : null;
}

/**
 * What lists and pickers offer: with <name> only, the home project alone
 * (the others are hidden, not deleted); otherwise every project given.
 */
export function projectsInMode<T extends { id: string }>(projects: T[], homeOnlyId: string | null): T[] {
  return homeOnlyId ? projects.filter((project) => project.id === homeOnlyId) : projects;
}

/**
 * What the app holds under a projects mode. `projects` is always every
 * project: money, time and every name or rate lookup use it, so totals
 * reconcile whatever shows. `visibleProjects` is what lists, pickers and
 * navigation offer, and `tasks` the tasks of those (<name> only: the home
 * project's alone; the rest are hidden, not deleted).
 */
export function homeOnlyScope<P extends { id: string }, T extends { project_id: string }>(
  data: { projects: P[]; tasks: T[] },
  homeOnlyId: string | null,
): { projects: P[]; visibleProjects: P[]; tasks: T[] } {
  return {
    projects: data.projects,
    visibleProjects: projectsInMode(data.projects, homeOnlyId),
    tasks: homeOnlyId ? data.tasks.filter((task) => task.project_id === homeOnlyId) : data.tasks,
  };
}

/** Projects with the home project first; the rest keep their order. */
export function homeProjectFirst<T extends { is_home?: boolean | null }>(projects: T[]): T[] {
  const home = projects.filter((project) => project.is_home === true);
  return home.length ? [...home, ...projects.filter((project) => project.is_home !== true)] : projects;
}
