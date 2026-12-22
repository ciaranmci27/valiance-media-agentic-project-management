/** Both profiles use one reading order. Existing links keep their original section names. */
export const AGENT_SECTIONS = [
  'overview', 'profile', 'activity', 'memory', 'projects', 'connections', 'settings', 'billing', 'access',
] as const;
export const AGENT_LABELS = {
  overview: 'Overview', profile: 'Profile', activity: 'Activity', memory: 'Memory', projects: 'Projects',
  connections: 'Connections', settings: 'Settings', billing: 'Billing', access: 'Advanced',
} as const;

export const MANAGEMENT_VIEWS = ['history', 'agent-runs', 'projects', 'rules', 'billing', 'access'] as const;
export type ManagementView = typeof MANAGEMENT_VIEWS[number];
export type AssistantSection = typeof AGENT_SECTIONS[number] | ManagementView;

export function managementView(key: AssistantSection) {
  return MANAGEMENT_VIEWS.find(view => view === key);
}

/** Legacy bookmarks put the requested section first on the same page. */
export function assistantPanel(key: AssistantSection) {
  if (key === 'rules') return 'settings';
  return key === 'history' || key === 'agent-runs' ? 'activity' : key;
}

/** Use only after confirming this viewer can open agent management. */
export function pairedManagement(key: AssistantSection) {
  if (key === 'settings') return 'rules';
  if (key === 'activity') return 'history';
  return managementView(key);
}

export function managementTab(view: ManagementView) {
  if (view === 'history') return 'activity';
  if (view === 'agent-runs') return 'runs';
  return view;
}

export function assistantSection(tab: Exclude<AssistantSection, 'settings' | 'memory'> | 'runs'): AssistantSection {
  if (tab === 'activity') return 'history';
  if (tab === 'runs') return 'agent-runs';
  return tab;
}
