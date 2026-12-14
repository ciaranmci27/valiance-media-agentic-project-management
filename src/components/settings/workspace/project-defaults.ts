import type { WorkspaceDefaults } from '@/lib/project-experience';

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
    value.pins ? 'Pins allowed' : 'Pins off',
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
    pins: next.pins ? 'Pins allowed' : 'Pins off',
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
