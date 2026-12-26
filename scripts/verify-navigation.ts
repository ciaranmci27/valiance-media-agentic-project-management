/**
 * Navigation: the AI nudge until AI is set up, and a page's tab row keeping what fits with the open tab always
 * shown. Pure logic; nothing touches a database.
 *
 *   npm run -s test:navigation
 */
import { aiNudge, type AiNudgeInput } from '@/lib/nav';
import { fitTabs } from '@/lib/tab-overflow';
import { overflowEntries, stepMenu, tabViewMenu } from '@/lib/tab-views';
import { activeHomeNavTab, homeNavTabs, projectTabLayout, resolveProjectView, type ProjectCoreView } from '@/lib/project-tabs';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

// ── The AI nudge ───────────────────────────────────────────────────────────
{
  const base: AiNudgeInput = { role: 'owner', aiEntry: true, hasAgents: false, assistantsOn: false, hasAssistant: false, chatApps: 0, linkedChats: null };
  check('an Owner with no agent or assistant is nudged to set up AI', aiNudge(base) === 'owner');
  check('an Owner with any agent is not', aiNudge({ ...base, hasAgents: true }) === null);
  check('nobody is nudged while AI is off for them', aiNudge({ ...base, aiEntry: false }) === null);
  const person: AiNudgeInput = { role: 'member', aiEntry: true, hasAgents: true, assistantsOn: true, hasAssistant: true, chatApps: 1, linkedChats: 0 };
  check('a member whose assistant has no chat linked is nudged to connect', aiNudge(person) === 'member');
  check('not once a chat is linked', aiNudge({ ...person, linkedChats: 1 }) === null);
  check('not while the links are still loading', aiNudge({ ...person, linkedChats: null }) === null);
  check('not with assistants off', aiNudge({ ...person, assistantsOn: false }) === null);
  check('not without an assistant of their own (an Owner gives them one)', aiNudge({ ...person, hasAssistant: false }) === null);
  check('not when there is no chat app to link', aiNudge({ ...person, chatApps: 0 }) === null);
  check('a member is never nudged to set up AI for the company', aiNudge({ ...person, hasAgents: false, assistantsOn: false }) === null);
}

// ── Tab rows: what fits, the open tab always shown ─────────────────────────
{
  const widths = [80, 60, 90, 70, 100, 110];
  check('everything fits: every tab, no More', fitTabs({ widths, moreWidth: 60, available: 600, activeIndex: 0, gap: 4 }).join() === '0,1,2,3,4,5');
  const narrow = fitTabs({ widths, moreWidth: 60, available: 310, activeIndex: 1, gap: 4 });
  check('too narrow: tabs in order as far as fit beside More', narrow.join() === '0,1,2', narrow);
  const far = fitTabs({ widths, moreWidth: 60, available: 310, activeIndex: 5, gap: 4 });
  check('the open tab under More takes the row\'s last place', far.join() === '0,5', far);
  const used = (list: number[]) => list.reduce((s, i) => s + widths[i], 0) + 4 * (list.length - 1) + 4 + 60;
  check('the row with More never overflows', used(narrow) <= 310 && used(far) <= 310, { narrow: used(narrow), far: used(far) });
  const tiny = fitTabs({ widths, moreWidth: 60, available: 50, activeIndex: 3, gap: 4 });
  check('however narrow, the open tab shows', tiny.join() === '3', tiny);
  check('no tabs, nothing to show', fitTabs({ widths: [], moreWidth: 60, available: 50, activeIndex: -1 }).length === 0);
}

// ── A project's tabs: every old ?tab= link opens its view ──────────────────
{
  const custom = [{ key: 'fleet', group: 'settings' as const }, { key: 'scorecard' }];
  const everyone = projectTabLayout(() => true, custom);
  const open = (tab: string | null, layout = everyone) => {
    const at = resolveProjectView(tab, layout, custom);
    return `${at.tab}/${at.view}`;
  };
  check('eight core tabs by how often they are used, then an install\'s own',
    everyone.map((t) => t.key).join() === 'overview,tasks,communication,time,billing,files,credentials,settings,x-scorecard',
    everyone.map((t) => t.key));
  check('a grouped install tab is a view under its tab, after the core views',
    everyone.find((t) => t.key === 'settings')?.views.join() === 'settings,portal,brief,x-fleet');
  check('an install view still grouped under the old Agents tab moves to Settings',
    projectTabLayout(() => true, [{ key: 'old', group: 'agents' }]).find((t) => t.key === 'settings')?.views.at(-1) === 'x-old');
  const links: [string | null, string][] = [
    [null, 'overview/overview'],
    ['tasks', 'tasks/tasks'],
    ['initiatives', 'tasks/initiatives'],
    ['communication', 'communication/communication'],
    ['communications', 'communication/communication'],
    ['time', 'time/time'],
    ['files', 'files/files'],
    ['brief', 'settings/brief'],
    ['credentials', 'credentials/credentials'],
    ['agents', 'overview/overview'],
    ['x-fleet', 'settings/x-fleet'],
    ['billing', 'billing/billing'],
    ['invoices', 'billing/billing'],
    ['settings', 'settings/settings'],
    ['portal', 'settings/portal'],
    ['x-scorecard', 'x-scorecard/x-scorecard'],
    ['nonsense', 'overview/overview'],
    ['x-gone', 'overview/overview'],
  ];
  for (const [tab, expected] of links) check(`?tab=${tab} opens ${expected}`, open(tab) === expected, open(tab));

  // A viewer who may read the client portal but not edit the project.
  const portalOnly = projectTabLayout((view: ProjectCoreView) => !['settings', 'credentials', 'brief'].includes(view));
  check('Settings shows for a portal reader, holding only the portal',
    portalOnly.find((t) => t.key === 'settings')?.views.join() === 'portal');
  check('?tab=settings lands such a viewer on the portal', open('settings', portalOnly) === 'settings/portal', open('settings', portalOnly));
  check('a hidden view lands on the first open view of its tab', open('brief', portalOnly) === 'settings/portal', open('brief', portalOnly));
  check('?tab=credentials opens the Overview for someone without keys', open('credentials', portalOnly) === 'overview/overview', open('credentials', portalOnly));
  const fleetOnly = projectTabLayout((view) => !['settings', 'portal', 'brief'].includes(view), custom);
  check('a tab left with only an install view keeps it', open('x-fleet', fleetOnly) === 'settings/x-fleet' && open('settings', fleetOnly) === 'settings/x-fleet', open('x-fleet', fleetOnly));
  const noTime = projectTabLayout((view) => view !== 'time');
  check('a tab with nothing to open is left out, and its links open the Overview',
    !noTime.some((t) => t.key === 'time') && open('time', noTime) === 'overview/overview');
  check('an install tab with no group stays a tab of its own (today\'s behaviour)',
    projectTabLayout(() => true, [{ key: 'scorecard' }]).at(-1)?.views.join() === 'x-scorecard');
}

// ── <name> only: the home project's tabs are the sidebar ───────────────────
{
  const custom = [{ key: 'fleet', group: 'settings' as const }, { key: 'scorecard' }];
  // The home project as the page builds it: no Billing, no client portal.
  const home = projectTabLayout((view) => view !== 'billing' && view !== 'portal', custom);
  const nav = homeNavTabs('h1', home);
  const shown = nav.map((n) => `${n.tab}>${n.href}`).join('|');
  check('one entry per tab, in the page\'s order, the Overview with no ?tab=',
    shown === 'overview>/projects/h1|tasks>/projects/h1?tab=tasks|communication>/projects/h1?tab=communication|time>/projects/h1?tab=time|files>/projects/h1?tab=files|credentials>/projects/h1?tab=credentials|settings>/projects/h1?tab=settings|x-scorecard>/projects/h1?tab=x-scorecard', shown);
  check('Billing never shows, even when a layout carries it', !homeNavTabs('h1', projectTabLayout(() => true)).some((n) => n.tab === 'billing'));
  const noModules = projectTabLayout((view) => !['time', 'communication', 'billing', 'portal', 'brief'].includes(view));
  check('a tab whose module is off is not in the sidebar either',
    homeNavTabs('h1', noModules).map((n) => n.tab).join() === 'overview,tasks,files,credentials,settings', homeNavTabs('h1', noModules));
  const active = (path: string, tab: string | null) => activeHomeNavTab(path, tab, 'h1', home, custom);
  check('the open tab lights its entry', active('/projects/h1', 'time') === 'time');
  check('a view lights the tab it sits in (Sections lights Tasks)', active('/projects/h1', 'initiatives') === 'tasks');
  check('an install view under Settings lights Settings', active('/projects/h1', 'x-fleet') === 'settings');
  check('no ?tab= lights the Overview', active('/projects/h1', null) === 'overview');
  check('a view the home project lacks lights where the page lands', active('/projects/h1', 'portal') === 'settings' && active('/projects/h1', 'billing') === 'overview');
  check('nothing lights away from the home project', active('/projects/h2', 'tasks') === null && active('/dashboard', null) === null);
}

{
  // A tab's views menu: a chevron only with two views or more, the open view marked.
  const views = [{ key: 'tasks', label: 'Tasks' }, { key: 'initiatives', label: 'Sections' }];
  check('a tab with one view has no menu', tabViewMenu([views[0]], { tabOpen: true, activeView: 'tasks' }) === null);
  check('a tab with no views has no menu', tabViewMenu(undefined, { tabOpen: true }) === null);
  const open = tabViewMenu(views, { tabOpen: true, activeView: 'initiatives' });
  check('the open tab\'s menu marks the open view only', open?.map((v) => `${v.key}:${v.current}`).join() === 'tasks:false,initiatives:true', open);
  const closed = tabViewMenu(views, { tabOpen: false, activeView: 'initiatives' });
  check('another tab\'s menu marks nothing, even when a view key matches', closed?.every((v) => !v.current) === true, closed);

  const more = overflowEntries([
    { key: 'billing' },
    { key: 'settings', views: [{ key: 'settings', label: 'General' }, { key: 'portal', label: 'Client portal' }] },
    { key: 'agents', views: [{ key: 'agents', label: 'Agents' }] },
  ]);
  const shown = more.map((e) => (e.kind === 'tab' ? `${e.tab}${e.grouped ? ':' : ''}` : `  ${e.tab}/${e.view.key}`)).join('|');
  check('More lists each hidden tab with its views indented under it, the tab their heading', shown === 'billing|settings:|  settings/settings|  settings/portal|agents', shown);

  check('ArrowDown moves down and wraps', stepMenu(0, 'ArrowDown', 3) === 1 && stepMenu(2, 'ArrowDown', 3) === 0);
  check('ArrowUp moves up and wraps', stepMenu(1, 'ArrowUp', 3) === 0 && stepMenu(0, 'ArrowUp', 3) === 2);
  check('Home and End jump to the ends', stepMenu(1, 'Home', 3) === 0 && stepMenu(0, 'End', 3) === 2);
  check('from nowhere, ArrowDown takes the first and ArrowUp the last', stepMenu(-1, 'ArrowDown', 3) === 0 && stepMenu(-1, 'ArrowUp', 3) === 2);
  check('other keys and empty menus move nothing', stepMenu(0, 'Tab', 3) === -1 && stepMenu(0, 'ArrowDown', 0) === -1);
}

if (failures.length) {
  console.error(`navigation: ${failures.length} failed, ${passed} passed`);
  for (const failure of failures) console.error(`  x ${failure}`);
  process.exit(1);
}
console.log(`navigation: all ${passed} checks passed`);
