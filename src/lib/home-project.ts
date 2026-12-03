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

/**
 * What can be chosen today. home_only (the sidebar shows only the home
 * project) comes with the sidebar mode in a later release: the database
 * accepts it, and until then it reads as projects_and_home.
 */
export const SELECTABLE_PROJECTS_MODES = ['projects_and_home', 'projects_only'] as const satisfies readonly ProjectsMode[];
export type SelectableProjectsMode = typeof SELECTABLE_PROJECTS_MODES[number];

export const DEFAULT_PROJECTS_MODE: ProjectsMode = 'projects_and_home';

export function parseProjectsMode(value: unknown): ProjectsMode {
  return (PROJECTS_MODES as readonly unknown[]).includes(value) ? value as ProjectsMode : DEFAULT_PROJECTS_MODE;
}

/** The setting uses the home project: everything but Projects only. */
export function homeProjectInUse(mode: ProjectsMode): boolean {
  return mode !== 'projects_only';
}

/** The choice as Settings words it, with the home project's name. */
export function projectsModeLabel(mode: ProjectsMode, homeName: string): string {
  if (mode === 'projects_only') return 'Projects only';
  if (mode === 'home_only') return `${homeName} only`;
  return `Projects + ${homeName}`;
}

/** What switching to a choice does, for the confirm step; null when it hides nothing. */
export function projectsModeConsequence(mode: ProjectsMode, homeName: string): string | null {
  if (mode === 'projects_only') return `${homeName} will be hidden, not deleted. Its tasks come back when you switch back.`;
  return null;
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

/** Projects with the home project first; the rest keep their order. */
export function homeProjectFirst<T extends { is_home?: boolean | null }>(projects: T[]): T[] {
  const home = projects.filter((project) => project.is_home === true);
  return home.length ? [...home, ...projects.filter((project) => project.is_home !== true)] : projects;
}
