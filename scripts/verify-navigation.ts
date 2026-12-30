/**
 * Navigation: the AI nudge until AI is set up, and a page's tab row keeping what fits with the open tab always
 * shown. Pure logic; nothing touches a database.
 *
 *   npm run -s test:navigation
 */
import { aiNudge, sidebarProjects, type AiNudgeInput } from '@/lib/nav';
import { STRIP_FADE, stripCenter, stripFade, stripGap } from '@/lib/tab-strip';
import { statCell } from '@/lib/stat-row';
import { stepMenu, tabViewMenu } from '@/lib/tab-views';
import { activeHomeNavTab, homeNavTabs, projectTabLayout, resolveProjectView, type ProjectCoreView } from '@/lib/project-tabs';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

// ── Active Projects in the sidebar ─────────────────────────────────────────
{
  const active = [...'abcdefgh'].map((id) => ({ id }));
  const listed = (...running: string[]) => sidebarProjects(active, new Set(running)).map((project) => project.id).join('');
  check('the first five are listed', listed() === 'abcde', listed());
  check('one with a running timer takes a place, in its order', listed('g') === 'abcdg', listed('g'));
  check('one already listed changes nothing', listed('b') === 'abcde', listed('b'));
  check('more than five running all show', listed('b', 'c', 'e', 'f', 'g', 'h') === 'bcefgh', listed('b', 'c', 'e', 'f', 'g', 'h'));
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

// ── Tab rows: too narrow for every tab, they scroll and show that they do ──
{
  const widths = [80, 60, 90, 70, 100, 110];
  const seen = (available: number, gap: number) => {
    let left = 16;
    for (const width of widths) {
      if (left + width > available) return { shown: available - left, cut: left + width - available };
      left += width + gap;
    }
    return null;
  };
  check('everything fits: the usual space between tabs', stripGap({ widths, available: 600, padding: 16, gap: 4 }) === 4);
  check('a tab already cut by the edge: the usual space', stripGap({ widths, available: 300, padding: 16, gap: 4 }) === 4 && seen(300, 4)!.shown === 42);
  const neat = stripGap({ widths, available: 262, padding: 16, gap: 4 });
  check('a row that would end neatly after a tab shifts until one is cut', seen(262, 4)!.shown < 30 && neat !== 4 && seen(262, neat)!.shown >= 30 && seen(262, neat)!.cut >= 13, neat);
  const hidden = Array.from({ length: 121 }, (_, i) => 310 + i).filter((available) => {
    const edge = seen(available, stripGap({ widths, available, padding: 16, gap: 4 }));
    return !edge || edge.shown < 30 || edge.cut < 13;
  });
  check('on every phone width a tab is cut by the edge', hidden.length === 0, hidden);
  check('no width to work with keeps the usual space', stripGap({ widths, available: 20, padding: 16, gap: 4 }) === 4 && stripGap({ widths: [], available: 0, padding: 16, gap: 4 }) === 4);

  const at = { available: 300, content: 560 };
  check('the open tab sits in the middle', stripCenter({ ...at, left: 250, width: 60 }) === 130);
  check('the first and last tabs stop at the row\'s ends', stripCenter({ ...at, left: 16, width: 80 }) === 0 && stripCenter({ ...at, left: 440, width: 104 }) === 260);
  check('a row with room never scrolls', stripCenter({ available: 700, content: 700, left: 440, width: 104 }) === 0);
  const fade = (scrolled: number) => { const f = stripFade({ ...at, scrolled }); return `${f.start},${f.end}`; };
  check('only an end with more tabs past it fades', fade(0) === `0,${STRIP_FADE}` && fade(260) === `${STRIP_FADE},0` && fade(130) === `${STRIP_FADE},${STRIP_FADE}`);
  check('a rounded pixel is not another tab', fade(259.5) === `${STRIP_FADE},0` && fade(0.5) === `0,${STRIP_FADE}`);
}

// ── A row of figures that scrolls (StatStrip layout="scroll") ───────────────
{
  const at = (available: number, count = 8) => statCell({ available, min: 140, count });
  check('figures that fit share the whole row', at(1200).cell === 150 && !at(1200).more && !at(1120).more && at(1119).more);
  const bad = Array.from({ length: 940 }, (_, i) => 180 + i).filter((width) => {
    const { cell, whole } = at(width);
    const cut = width / cell - whole;
    return cut < 0.19 || cut > 0.71 || (width > 224 && cell < 140);
  });
  check('else the last one in sight is always cut, and none is under its least width', bad.length === 0, bad.slice(0, 5));
  check('a very narrow place still shows one', at(100).whole === 1 && at(100).cell > 0);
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
    ['initiatives', 'tasks/tasks'],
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
  check('a view lights the tab it sits in (Portal lights Settings; an old Sections link, Tasks)', active('/projects/h1', 'portal') === 'settings' && active('/projects/h1', 'initiatives') === 'tasks');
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
