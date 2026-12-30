import { compatibility, type ExperienceWrite, type WorkspaceDefaults, type WorkspaceExperience } from '@/lib/project-experience';

export type WorkspaceEdit = Extract<ExperienceWrite, { scope: 'workspace' }>;

export function sameDefaults(a: WorkspaceDefaults, b: WorkspaceDefaults) {
  return (Object.keys(a) as (keyof WorkspaceDefaults)[]).every(key => a[key] === b[key]);
}

// The audience controls the next edit. Changing it alone must never publish a version.
export function workspaceEdit(workspace: WorkspaceExperience, defaults: WorkspaceDefaults, apply: WorkspaceEdit['apply']): WorkspaceEdit | null {
  const saved = workspace.history.at(-1)?.defaults ?? compatibility;
  return sameDefaults(saved, defaults) ? null : { scope: 'workspace', revision: workspace.revision, defaults, apply };
}

// A starting point changes the opening view. Keep the owner's display
// preferences, assignment policy and personal pin policy across layouts.
export function changeLayout(current: WorkspaceDefaults, preset: WorkspaceDefaults): WorkspaceDefaults {
  const { landing, layout, scope } = preset;
  return { ...current, landing, layout, scope, group: layout === 'list' ? preset.group : current.group };
}

export function describeStart(value: WorkspaceDefaults) {
  const layout = value.layout === 'board' ? 'Board by status'
    : value.layout === 'calendar' ? 'Calendar' : value.layout === 'timeline' ? 'Timeline' : 'List by ' + value.group;
  return [
    value.landing === 'overview' ? 'Overview first' : 'Tasks first',
    layout,
    value.scope === 'mine' ? 'My tasks' : 'Everyone, including unassigned',
    value.pins ? 'Personal choices allowed' : 'Personal choices off',
  ].join(' · ');
}

export function optionChanges(saved: WorkspaceDefaults, next: WorkspaceDefaults) {
  const labels: Record<keyof WorkspaceDefaults, string> = {
    landing: next.landing === 'tasks' ? 'Tasks first' : 'Overview first',
    layout: { timeline: 'Timeline', list: 'List', calendar: 'Calendar', board: 'Board' }[next.layout],
    group: 'List by ' + next.group,
    scope: next.scope === 'mine' ? 'My tasks' : 'Everyone, including unassigned',
    priority: next.priority ? 'Priority column on' : 'Priority column off',
    updated: next.updated ? 'Updated column on' : 'Updated column off',
    showTags: next.showTags ? 'Card tags on' : 'Card tags off',
    showSection: next.showSection ? 'Card sections on' : 'Card sections off',
    foldDone: next.foldDone ? 'Fold completed tasks' : 'Show completed tasks',
    pins: next.pins ? 'Personal choices allowed' : 'Personal choices off',
    assignMe: next.assignMe ? 'Suggest creator' : 'No suggested assignee',
  };
  return (Object.keys(labels) as (keyof WorkspaceDefaults)[])
    .filter(key => saved[key] !== next[key]).map(key => labels[key]);
}

export function audienceBreakdown<T extends { id: string }>(projects: T[], overrideIds: string[]) {
  const overrides = new Set(overrideIds);
  const exceptions = projects.filter(project => overrides.has(project.id));
  return { inherited: projects.length - exceptions.length, exceptions, unavailable: overrides.size - exceptions.length };
}
