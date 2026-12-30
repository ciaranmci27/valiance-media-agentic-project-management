/**
 * A project page's tabs and the views inside them. Pure, so the mapping from
 * a ?tab= value to what opens is checked on its own (scripts/verify-navigation.ts).
 *
 * The URL's ?tab= names a view, never just a tab: ?tab=portal opens the
 * Settings tab on its Portal view. Every view has its own key, so a link
 * built when a view sat elsewhere (Context as `brief` and Keys as
 * `credentials` under Files, an install's x-<key> tab) still opens the same
 * screen. A tab's own key is its first view's key.
 */

/** The core views, in the order they sit inside their tab. */
export type ProjectCoreView =
  | 'overview' | 'tasks' | 'communication' | 'time' | 'billing'
  | 'files' | 'credentials' | 'settings' | 'portal' | 'brief';

/** A core view, or an install's own tab (src/custom `projectTabs`), keyed x-<key>. */
export type ProjectView = ProjectCoreView | `x-${string}`;

/** The core tabs, by how often people use them, each with its views in order. */
export const PROJECT_TABS = [
  ['overview'],
  ['tasks'],
  ['communication'],
  ['time'],
  ['billing'],
  ['files'],
  ['credentials'],
  ['settings', 'portal', 'brief'],
] as const satisfies readonly (readonly ProjectCoreView[])[];

/**
 * A core tab an install's own tab may sit under as a view (`group` on a
 * `projectTabs` entry). Projects once had an Agents tab: 'agents' still
 * works, and puts the view under Settings.
 */
export const PROJECT_TAB_GROUPS = ['files', 'settings', 'agents'] as const;
export type ProjectTabGroup = (typeof PROJECT_TAB_GROUPS)[number];
const groupTab = (group: ProjectTabGroup): ProjectCoreView => (group === 'agents' ? 'settings' : group);

export const DEFAULT_PROJECT_VIEW: ProjectView = 'overview';

/**
 * Names links once used that were never a view's key: the billing
 * notifications the database writes (?tab=invoices) and client message
 * approval emails already sent (?tab=communications). The Agents tab's links
 * open the Overview, whose People card names the agents and opens each one's setup.
 * Sections once had a page of cards: its links open Tasks as a list by section.
 */
export const PROJECT_VIEW_ALIASES: Readonly<Record<string, ProjectCoreView>> = {
  invoices: 'billing',
  communications: 'communication',
  agents: 'overview',
  initiatives: 'tasks',
};

export interface ProjectTabLayoutTab {
  /** The tab's key: its first view's key, visible to this viewer or not. */
  key: ProjectView;
  /** The views this viewer may open, in order; never empty. */
  views: ProjectView[];
}

/**
 * The tabs this viewer sees, each with the views they may open. A tab with
 * no view they may open is left out. An install's tab sits under its
 * `group` tab, after the core views; without a group it is a tab of its own
 * after the core ones.
 */
export function projectTabLayout(
  canOpen: (view: ProjectCoreView) => boolean,
  custom: readonly { key: string; group?: ProjectTabGroup }[] = [],
): ProjectTabLayoutTab[] {
  const tabs: { key: ProjectView; all: ProjectView[] }[] = PROJECT_TABS.map((views) => ({ key: views[0], all: [...views] }));
  for (const tab of custom) {
    const view = `x-${tab.key}` as const;
    const home = tab.group ? tabs.find((t) => t.key === groupTab(tab.group!)) : undefined;
    if (home) home.all.push(view);
    else tabs.push({ key: view, all: [view] });
  }
  return tabs
    .map(({ key, all }) => ({ key, views: all.filter((view) => view.startsWith('x-') || canOpen(view as ProjectCoreView)) }))
    .filter((tab) => tab.views.length > 0);
}

/** Where a view lives in the full table (this viewer's access aside): its tab's key, or null for an unknown name. */
function homeTabOf(view: string, custom: readonly { key: string; group?: ProjectTabGroup }[]): ProjectView | null {
  const core = PROJECT_TABS.find((views) => (views as readonly string[]).includes(view));
  if (core) return core[0];
  const own = custom.find((tab) => `x-${tab.key}` === view);
  return own ? (own.group ? groupTab(own.group) : view as ProjectView) : null;
}

/**
 * What a ?tab= value opens for this viewer: the tab and the view inside it.
 * An old name opens the view it meant. A view this viewer may not open lands
 * on the first one they may in the same tab (a viewer who may read the client
 * portal but not edit the project opens ?tab=settings on the portal); an
 * unknown name, or a tab with nothing for them, opens the Overview.
 */
export function resolveProjectView(
  requested: string | null | undefined,
  layout: readonly ProjectTabLayoutTab[],
  custom: readonly { key: string; group?: ProjectTabGroup }[] = [],
): { tab: ProjectView; view: ProjectView } {
  const name = requested && Object.hasOwn(PROJECT_VIEW_ALIASES, requested) ? PROJECT_VIEW_ALIASES[requested] : requested ?? '';
  const exact = layout.find((tab) => tab.views.includes(name as ProjectView));
  if (exact) return { tab: exact.key, view: name as ProjectView };
  const home = homeTabOf(name, custom);
  const tab = home ? layout.find((t) => t.key === home) : undefined;
  if (tab) return { tab: tab.key, view: tab.views[0] };
  const first = layout.find((t) => t.key === DEFAULT_PROJECT_VIEW) ?? layout[0];
  return { tab: first?.key ?? DEFAULT_PROJECT_VIEW, view: first?.views[0] ?? DEFAULT_PROJECT_VIEW };
}

/** A sidebar entry for one of the home project's tabs (<name> only). */
export interface HomeNavTab {
  /** The tab's key, as in the layout. */
  tab: ProjectView;
  /** The home project's page, opened on the tab's first view. */
  href: string;
}

/**
 * With the workspace set to <name> only (Settings > Workspace > Projects),
 * the sidebar lists the home project's tabs in place of Projects: one entry
 * per tab this viewer sees, in the page's order, each opening the tab's first
 * view (the Overview without a ?tab=). Billing never shows: the home project
 * is never billed. A tab's other views stay one click away in its switch.
 */
export function homeNavTabs(homeId: string, layout: readonly ProjectTabLayoutTab[], explicitOverview = false): HomeNavTab[] {
  const base = `/projects/${homeId}`;
  return layout
    .filter((tab) => tab.key !== 'billing')
    .map(({ key, views }) => ({ tab: key, href: !explicitOverview && views[0] === DEFAULT_PROJECT_VIEW ? base : `${base}?tab=${encodeURIComponent(views[0])}` }));
}

/**
 * Which of those entries is open: the tab the page shows for this ?tab=
 * (the same answer as the page, so Portal lights Settings), or null away
 * from the home project's page.
 */
export function activeHomeNavTab(
  pathname: string,
  requested: string | null | undefined,
  homeId: string,
  layout: readonly ProjectTabLayoutTab[],
  custom: readonly { key: string; group?: ProjectTabGroup }[] = [],
): ProjectView | null {
  if (pathname !== `/projects/${homeId}`) return null;
  return resolveProjectView(requested, layout, custom).tab;
}
