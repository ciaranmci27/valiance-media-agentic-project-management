/**
 * Every agent page has the same five tabs, company agents and personal
 * assistants alike, one question each:
 * - Overview: what is it doing, does it need me, and what has it done?
 * - Abilities: what may it do, and when does it ask first?
 * - Profile: who is it, and what does it remember?
 * - Connections: who and what is it connected to?
 * - Settings: how much may it run and spend, and how does it run?
 * Each tab is one page, with no second row of tabs. The pages keep the names
 * that links have always used (?tab=, ?view=), so old links still open.
 */
export const AGENT_TABS = ['overview', 'abilities', 'profile', 'connections', 'settings'] as const;
export type AgentTab = typeof AGENT_TABS[number];
export const AGENT_TAB_LABELS: Record<AgentTab, string> = {
  overview: 'Overview', abilities: 'Abilities', profile: 'Profile', connections: 'Connections', settings: 'Settings',
};

/** The pages by their link names, in tab order. `settings` is Abilities and `limits` is Settings: the links predate the tabs. */
export const AGENT_SECTIONS = ['overview', 'settings', 'profile', 'connections', 'limits'] as const;
export type AgentSection = typeof AGENT_SECTIONS[number];

const TAB_OF: Record<AgentSection, AgentTab> = {
  overview: 'overview', settings: 'abilities', profile: 'profile', connections: 'connections', limits: 'settings',
};

export function agentTabOf(section: AgentSection): AgentTab {
  return TAB_OF[section];
}

/** `access` is a link to the technical end of Settings. */
export const MANAGEMENT_VIEWS = ['history', 'agent-runs', 'projects', 'rules', 'limits', 'access'] as const;
export type ManagementView = typeof MANAGEMENT_VIEWS[number];
/** `memory` is a link to the end of Profile. */
export type AssistantSection = AgentSection | ManagementView | 'memory';

export function managementView(key: AssistantSection) {
  return MANAGEMENT_VIEWS.find(view => view === key);
}

/** Legacy bookmarks put the requested section first on the same page. Overview keeps its order. */
export function assistantPanel(key: AssistantSection): AgentSection {
  if (key === 'rules') return 'settings';
  if (key === 'memory') return 'profile';
  if (key === 'projects') return 'connections';
  if (key === 'access') return 'limits';
  return key === 'history' || key === 'agent-runs' ? 'overview' : key;
}

/** Use only after confirming this viewer can open agent management. */
export function pairedManagement(key: AssistantSection) {
  if (key === 'settings') return 'rules';
  if (key === 'overview') return 'history';
  if (key === 'connections') return 'projects';
  return managementView(key);
}

export function managementTab(view: ManagementView) {
  if (view === 'history') return 'activity';
  if (view === 'agent-runs') return 'runs';
  return view;
}

/** Where a company-page part lives on the assistant's own page. */
export function assistantSection(tab: Exclude<AssistantSection, 'settings'> | 'activity' | 'runs'): AssistantSection {
  if (tab === 'activity') return 'history';
  if (tab === 'runs') return 'agent-runs';
  return tab;
}
