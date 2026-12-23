/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/inbox-my-tasks.ts after a build.
 * Real pages and CSS, synthetic store and HTTP only. No app server or account. */
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Locator, Page } from 'playwright-core';
import { findBrowser, launch } from './browser';

const origin = process.argv.includes('--portal') ? 'https://work.test' : 'http://work.test';

async function assets() {
  const dir = process.argv.find(arg => arg.startsWith('--static='))?.slice(9) || '.next/static';
  const styles = (await readdir(dir, { recursive: true })).filter(path => path.endsWith('.css'));
  const css = (await Promise.all(styles.map(f => readFile(resolve(dir, f), 'utf8')))).join('\n');
  assert(css.includes('.glass-card'), 'Build PM first to test the real stylesheet');
  const shell = resolve(__dirname, 'assistant-fixture/providers.tsx');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/brand/context',
    '@/components/layout/TimeZoneSync', 'next/navigation', 'next/link'].map(name => [name, shell]));
  alias['@/lib/store'] = alias['@/lib/use-needs-you'] = alias['@/lib/supabase/client'] = resolve(__dirname, 'work-fixture/providers.ts');
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ entryPoints: [resolve(__dirname, 'work-fixture/page.tsx')], tsconfig: 'tsconfig.json',
    bundle: true, write: false, alias, loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return { dir, css, js: js.outputFiles[0].text };
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  assert(bounds, 'Missing control ' + locator);
  return bounds;
}

async function capture(page: Page, name: string) {
  if (!process.argv.includes('--screenshots')) return;
  const theme = await page.locator('html').getAttribute('data-theme');
  const width = page.viewportSize()!.width;
  if ((width === 390 && theme === 'light') || (width === 1920 && theme === 'dark')) {
    const size = width === 390 ? 'mobile' : 'desktop';
    await page.screenshot({ path: `.playwright/screenshot-${name}-${theme}-${size}.png`, fullPage: true });
  }
}

async function inboxIntent(page: Page) {
  const reads: string[] = [];
  const record = (request: import('playwright-core').Request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/workspace/inbox/threads') return;
    reads.push(url.searchParams.get('status') + '/' + (url.searchParams.get('state') ?? ''));
  };
  page.on('request', record);
  try {
    await page.goto('/inbox?mail&state=needs_reply');
    await page.getByText('No email matches these filters').waitFor();
    await page.evaluate(() => new Promise<void>(resolve => window.requestIdleCallback(() => resolve(), { timeout: 2000 })));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.deepEqual(reads, ['all/needs_reply'], 'Do not fetch unrequested mail when the list settles');
    const updates = page.getByRole('tab', { name: 'Updates', exact: true });
    const intended = page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.pathname === '/api/workspace/inbox/threads' && url.searchParams.get('status') === 'updates';
    });
    await updates.focus();
    await intended;
    await updates.press('Enter');
    await page.getByText('No updates', { exact: true }).waitFor();
    assert.deepEqual(reads, ['all/needs_reply', 'updates/'], 'Only warm the chosen tab with the filters it will actually use');
    await page.goto('/inbox?mail&status=fyi');
    await page.getByRole('button', { name: 'Filter email, 1 active' }).waitFor();
    const views = page.getByRole('tablist', { name: 'Views' });
    assert.equal(await views.getByRole('tab', { selected: true }).count(), 0, 'FYI is a filter, not a visible tab');
    await page.getByRole('button', { name: 'Search all email' }).press('Shift+Tab');
    const focused = await views.getByRole('tab', { name: 'Inbox' }).evaluate(el => el === document.activeElement);
    assert(focused, 'Keyboard users can return to the main views from a filtered location');
    await page.keyboard.press('ArrowRight');
    await page.getByText('No updates', { exact: true }).waitFor();
  } finally {
    page.off('request', record);
  }
}

async function inbox(page: Page) {
  await page.goto('/inbox?mail');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const filter = button('Filter email');
  const active = button('Filter email, 1 active');
  const search = button('Search all email');
  const more = button('More inbox actions');
  const tabs = page.getByRole('tablist', { name: 'Views' });
  const panel = page.getByRole('dialog', { name: 'Filter email' });
  const first = panel.getByRole('button', { name: 'Needs reply' });
  await page.getByText('Nothing that needs reading').waitFor();
  await page.evaluate(async () => { await document.fonts.ready; });
  assert.deepEqual(await tabs.getByRole('tab').allTextContents(), ['Inbox', 'Updates', 'Filtered']);
  const toolbar = tabs.locator('xpath=ancestor::div[.//button[@aria-label="More inbox actions"]][1]');
  const measure = async (trigger: Locator) => {
    const row = await box(toolbar);
    const controls = await Promise.all([tabs, search, trigger, more].map(box));
    const [track] = controls;
    assert.equal(track.height, 36, 'Views keep their normal height next to icon actions');
    assert(controls.slice(1).every(button => button.height >= 32), 'Toolbar actions need room to tap');
    const available = await tabs.evaluate(el => el.parentElement!.clientWidth);
    assert(track.width <= available + 0.5, `Views need ${track.width}px but have ${available}px`);
    const tabBoxes = await Promise.all((await tabs.getByRole('tab').all()).map(box));
    assert(tabBoxes.every(tab => tab.y === tabBoxes[0].y), 'Views wrap');
    for (const [i, control] of controls.entries()) {
      assert(Math.abs(control.y + control.height / 2 - row.y - row.height / 2) <= 1, 'Off-center toolbar control ' + i);
      if (i) assert(controls[i - 1].x + controls[i - 1].width <= control.x, 'Overlapping toolbar controls');
    }
    assert(track.x >= row.x && controls[3].x + controls[3].width <= row.x + row.width, 'Toolbar overflow');
    if (page.viewportSize()!.width >= 1024) assert(row.width <= 380, 'Desktop Inbox must use the list pane');
    return { row, controls };
  };
  const base = await measure(filter);
  const focused = async (locator: Locator) => assert(await locator.evaluate(el => el === document.activeElement), 'Expected focus on ' + locator);
  await filter.press('Enter');
  await focused(first);
  await page.keyboard.press('Space');
  await active.waitFor();
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'hidden' });
  await focused(active);
  await page.getByText('No email matches these filters').waitFor();
  assert.deepEqual(await measure(active), base, 'Filter count shifted toolbar');
  await toolbar.getByText('1', { exact: true }).waitFor();
  await capture(page, 'inbox-active-filter');
  await page.keyboard.press('Enter');
  await focused(first);
  await page.keyboard.press('Shift+Tab');
  await focused(button('Clear all'));
  await page.keyboard.press('Enter');
  await panel.waitFor({ state: 'hidden' });
  await focused(filter);
  await page.getByText('Nothing that needs reading').waitFor();
  assert.deepEqual(await measure(filter), base);
}

async function myTasks(page: Page) {
  await page.goto('/my-tasks?mail');
  await page.getByRole('heading', { name: /^Reminders/ }).waitFor();
  await page.evaluate(async () => { await document.fonts.ready; });
  await capture(page, 'my-tasks-headings');
  const counts = { 'Needs you': 0, 'Ready for review': 1, 'In progress': 1, 'Assigned to you': 2, Reminders: 0 };
  const offsets = [];
  for (const [title, count] of Object.entries(counts)) {
    const heading = page.getByRole('heading', { name: new RegExp('^' + title) });
    const card = heading.locator('xpath=ancestor::section[1]');
    const icon = await box(heading.locator('svg'));
    const copy = await box(heading.getByText(title, { exact: true }));
    const badge = await box(heading.getByText(String(count), { exact: true }).locator('..'));
    const hint = await box(card.locator('p').first());
    const left = (await box(card)).x;
    assert.equal(icon.width, 16, title);
    assert.equal(badge.height, 16, title);
    assert.equal(icon.y + icon.height / 2, copy.y + copy.height / 2, title);
    assert.equal(badge.y, icon.y, title);
    offsets.push([icon.x - left, copy.x - left, hint.x - left, badge.x - copy.x - copy.width, hint.y - copy.y - copy.height]);
  }
  for (const offset of offsets) assert.deepEqual(offset, offsets[0], 'Inconsistent My Tasks heading spacing');
}

async function dashboardLists(page: Page) {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard?demo&busy');
  const upcoming = page.getByRole('heading', { name: /^Next 7 days/ }).locator('xpath=ancestor::section[1]');
  const activity = page.getByRole('heading', { name: 'Recent activity' }).locator('xpath=ancestor::section[1]');
  await upcoming.waitFor();
  assert.equal(await upcoming.getByRole('button', { name: /^Due / }).count(), 5);
  await upcoming.getByRole('button', { name: /more upcoming tasks/ }).click();
  assert.equal(await upcoming.getByRole('button', { name: /^Due / }).count(), 15);
  await activity.getByRole('button', { name: /more updates/ }).click();
  await activity.getByText('updated item 9', { exact: false }).waitFor();
  for (const card of [upcoming, activity]) {
    assert(await card.evaluate(el => !Array.from(el.querySelectorAll('div')).some(child =>
      getComputedStyle(child).overflowY === 'auto' && child.scrollHeight > child.clientHeight)));
  }
  await page.setViewportSize({ width: 1920, height: 1080 });
  await upcoming.getByText('Due 30', { exact: true }).waitFor();
  assert.equal(await upcoming.getByRole('button', { name: /more upcoming tasks/ }).count(), 0);
}

async function workTabs(page: Page) {
  const tabs = page.getByRole('tablist').first();
  const tabTop = async () => {
    await page.evaluate(() => document.fonts.ready);
    return (await box(tabs)).y;
  };
  await page.goto('/my-tasks?demo');
  const positions = new Map<number, number>();
  for (const width of [390, 834, 1920]) {
    await page.setViewportSize({ width, height: 900 });
    const mine = await tabTop();
    positions.set(width, mine);
    await page.getByRole('tab', { name: 'Team work' }).click();
    await page.getByRole('region', { name: 'Team work' }).waitFor();
    assert.equal(await tabTop(), mine);
    await page.getByRole('tab', { name: 'My work' }).click();
  }
  await page.goto('/finances?demo&pending');
  for (const [width, mine] of positions) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await tabTop(), mine, 'My Tasks and Finances use the same tab spacing');
    await page.getByRole('status', { name: 'Loading company totals' }).waitFor();
    for (const name of ['Totals', 'Daily earnings', 'Invoices']) {
      assert(await page.getByRole('heading', { name, exact: true }).isVisible(), name + ' keeps its heading during loading');
    }
    assert(await page.getByRole('link', { name: 'Upcoming invoices' }).isVisible());
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.equal(await page.getByText('$0', { exact: true }).count(), 0, 'Pending invoices must not read as zero');
    assert.equal(await page.getByText('No invoices in this range').count(), 0);
    await page.getByRole('tab', { name: 'Time', exact: true }).click();
    await page.getByRole('heading', { name: 'Your hours' }).waitFor();
    assert.equal(await tabTop(), mine, 'Time stays accessible during invoice loading');
    await page.getByRole('tab', { name: 'Overview' }).click();
    await page.getByRole('status', { name: 'Loading company totals' }).waitFor();
  }
  await page.goto('/finances?demo&offline');
  await page.getByText('Could not load company totals').waitFor();
  await page.goto('/finances?demo');
  await page.getByRole('heading', { name: 'Totals', exact: true }).waitFor();
  await page.goto('/my-tasks?member');
  await page.getByRole('heading', { name: 'My Tasks' }).waitFor();
  assert.equal(await tabs.count(), 0, 'Do not add team views for restricted members');
}

async function leadToolbar(page: Page, theme: string) {
  await page.goto('/leads?with-leads');
  const header = page.locator('header').first();
  const input = header.getByRole('searchbox', { name: 'Search leads' });
  const button = header.getByRole('button', { name: /^Filter/ });
  const primary = header.getByRole('button', { name: 'New lead' });
  await input.waitFor();
  await page.evaluate(() => document.fonts.ready);
  for (const width of [320, 360, 390, 640, 768, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    await button.click();
    const filters = page.getByRole('dialog', { name: 'Filters' });
    await filters.getByRole('button', { name: 'Contacted' }).click();
    await filters.getByRole('button', { name: 'Referral' }).click();
    await page.keyboard.press('Escape');
    await page.getByText('No leads match', { exact: true }).waitFor();
    for (const active of [true, false]) {
      const available = await input.evaluate(node => {
        const el = node as HTMLInputElement;
        const ctx = document.createElement('canvas').getContext('2d')!;
        ctx.font = getComputedStyle(el).font;
        return el.clientWidth - ctx.measureText(el.placeholder).width;
      });
      assert(available >= -1, `Search hint clipped by ${Math.ceil(-available)}px at ${width} ${theme}`);
      const [field, filter, create] = await Promise.all([box(input), box(button), box(primary)]);
      assert(field.x + field.width <= filter.x && filter.x + filter.width <= create.x && create.x + create.width <= width);
      assert(Math.abs(field.y + field.height / 2 - create.y - create.height / 2) <= 1);
      if (active) {
        await button.click();
        await filters.getByRole('button', { name: /Clear/ }).click();
        await page.keyboard.press('Escape');
        await button.getByText('Filter', { exact: true }).waitFor();
        assert.equal(await button.getAttribute('aria-label'), 'Filter');
      }
    }
    await input.fill('Taylor');
    await header.getByRole('button', { name: 'Clear search' }).click();
    assert.equal(await input.inputValue(), '');
  }
  console.log('Passed populated Leads toolbar with active and cleared filters', theme);
}

async function headers(page: Page, theme: string) {
  await page.setViewportSize({ width: 1024, height: 820 });
  const titleTop = async (url: string) => {
    await page.goto(url);
    await page.evaluate(() => document.fonts.ready);
    return (await box(page.getByRole('heading', { level: 1 }))).y;
  };
  assert.equal(await titleTop('/header'), await titleTop('/header-back'), 'Hidden Back must reserve no space');
  const cases = [
    ['/projects', 'Projects', 'New'],
    ['/leads', 'Leads', 'New'],
    ['/team', 'Team', 'Team actions', 'Invite'],
    ['/contacts', 'Contacts', 'New'],
    ['/team/groups?demo', 'Team', 'New'],
    ['/projects?member', 'Projects'],
    ['/my-tasks', 'My Tasks'],
    ['/header', 'Lead details', 'Edit', 'Convert'],
  ] as const;
  const header = page.locator('header').first();
  await page.goto('/dashboard?demo');
  await header.getByRole('heading', { level: 1, name: /^Good (morning|afternoon|evening), Casey/ }).waitFor();
  assert.equal(await header.locator('a,button:not([aria-label="Open menu"])').count(), 0, 'Dashboard is a summary');
  await page.getByText('0 new in the last 7 days', { exact: true }).waitFor();
  await page.goto('/dashboard?demo&offline');
  await page.getByText('Active leads', { exact: true }).first().waitFor();
  assert.equal(await page.getByText('0 new in the last 7 days', { exact: true }).count(), 0, 'A failed lead read is not zero');
  assert(await page.getByText('Unavailable', { exact: true }).count() >= 2, 'Failed project and lead counts are unavailable');
  for (const [url, title, ...actions] of cases) {
    await page.goto(url);
    await header.getByRole('heading', { name: title, level: 1, exact: true }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const width of [320, 360, 390, 430, 639, 640, 768, 834, 1023, 1024, 1280, 1920]) {
      await page.setViewportSize({ width, height: 844 });
      const inspected = await header.evaluate(async node => {
        if (!(node instanceof HTMLElement)) throw new Error('Missing page header');
        await new Promise(requestAnimationFrame);
        const title = node.querySelector('h1')!;
        const hint = node.querySelector('p')!;
        const range = document.createRange();
        range.selectNodeContents(hint);
        const controls = [...node.querySelectorAll<HTMLElement>('button:not([aria-label="Open menu"]), a, input')]
          .filter(c => c.offsetWidth);
        return {
          title: title.getBoundingClientRect().toJSON(), hint: range.getBoundingClientRect().toJSON(),
          content: node.innerText.replace(/\s+/g, ' ').trim(),
          left: node.getBoundingClientRect().left + parseFloat(getComputedStyle(node).paddingLeft),
          right: node.getBoundingClientRect().right - parseFloat(getComputedStyle(node).paddingRight),
          controls: controls.map(el => ({
            rect: (el instanceof HTMLInputElement ? el.parentElement! : el).getBoundingClientRect().toJSON(),
            label: el instanceof HTMLInputElement ? '' : el.innerText.trim() || el.getAttribute('aria-label'),
            clipped: el.scrollWidth > el.clientWidth + 1,
          })),
          overflow: node.scrollWidth > node.clientWidth + 1,
        };
      });
      const { title: heading, hint, controls } = inspected;
      const test = url + ' at ' + width;
      assert(!inspected.overflow, 'Header overflow on ' + test);
      const words = await header.locator('p').innerText();
      assert(inspected.content.startsWith(title + ' ' + words), 'Only the title and its description lead ' + test);
      assert(Math.abs(heading.x - hint.x) <= 1 && hint.y >= heading.bottom, 'Align the description on ' + test);
      assert.deepEqual(controls.map(c => c.label).filter(Boolean), actions, 'Order secondary actions before the primary on ' + test);
      const search = controls.find(c => !c.label);
      if (search) {
        assert.equal(controls[0], search, 'Search comes first on ' + test);
        assert(controls.every((c, i) => !i || c.rect.left >= controls[i - 1].rect.right),
          'Visual order matches keyboard order on ' + test);
        assert(controls.every(c => Math.abs(c.rect.y - search.rect.y) <= 1), 'Search shares a line with the actions on ' + test);
        assert(controls.every(c => !c.label || c.rect.width <= 112), 'Short, intrinsic actions on ' + test);
        assert(Math.abs(controls.at(-1)!.rect.right - inspected.right) <= 1, 'Fill through the right gutter on ' + test);
        if (search.rect.top >= hint.bottom) {
          assert(Math.abs(search.rect.left - inspected.left) <= 1, 'A wrapped toolbar uses the full row on ' + test);
        }
      }
      for (const { rect, clipped } of controls) {
        assert(!clipped && rect.height === 36, 'Use the regular controls on ' + test + JSON.stringify(controls));
        assert(rect.top >= hint.bottom || (width >= 640 && rect.x >= hint.right), 'Keep the title clear on ' + test);
      }
      if (process.argv.includes('--screenshots') && [320,390,768,1024,1920].includes(width)) {
        await header.screenshot({ path: '.playwright/head-' + url.slice(1).replace(/[^a-z-]/g, '-') + '-' + width + '-' + theme + '.png' });
      }
    }
    if (url === '/projects') {
      const link = header.getByRole('link', { name: 'New project' });
      assert.equal(await link.getAttribute('href'), '/projects/new');
    }
    if (url === '/team') {
      const menu = header.getByRole('button', { name: 'Team actions' });
      const invite = header.getByRole('button', { name: 'Invite' });
      for (const width of [1920, 320]) {
        await page.setViewportSize({ width, height: 844 });
        await header.getByRole('searchbox').press('Tab');
        assert(await menu.evaluate(node => node === document.activeElement));
        await page.keyboard.press('Enter');
        const roles = page.getByRole('menuitem', { name: 'Roles & permissions' });
        await roles.waitFor();
        await roles.press('Escape');
        assert(await menu.evaluate(node => node === document.activeElement));
        await page.keyboard.press('Tab');
        assert(await invite.evaluate(node => node === document.activeElement));
        await page.keyboard.press('Enter');
        const dialog = page.getByRole('dialog', { name: 'Invite a person' });
        await dialog.waitFor();
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        const filter = page.getByRole('button', { name: /^Filter/ }).first();
        await filter.click();
        await page.getByRole('dialog', { name: 'Filters' }).getByText('Owner', { exact: true }).click();
        await page.keyboard.press('Escape');
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'Roles fit beside team navigation');
        await filter.click();
        await page.getByRole('dialog', { name: 'Filters' }).getByText('Owner', { exact: true }).click();
        await page.keyboard.press('Escape');
      }
    }
    console.log('Passed page header', url, theme);
  }
}

async function accessRefresh(page: Page) {
  let admin = true;
  let enabled = true;
  let status = 200;
  let profileReads = 0;
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const me = origin + '/api/workspace/me';
  await page.route(me, route => route.fulfill({
    status, json: status === 200 ? { data: { access: {
      member_id: 'member', role: 'member', status: 'active', modules: enabled ? ['agents'] : [],
      app_permissions: admin ? ['agents.manage', 'api_keys.manage_all'] : ['agents.manage'],
      api_permissions: [], project_ids: [],
    } } } : { error: 'Unavailable' },
  }));
  await page.route(origin + '/api/workspace/agents/sample', async route => {
    if (++profileReads === 2) await delayed;
    await route.fulfill({ json: { success: true, data: { can_manage: admin } } });
  });
  const focus = async () => {
    const response = page.waitForResponse(origin + '/api/workspace/me');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (await response).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  const text = (label: string) => page.getByText(label, { exact: true });
  const signal = (name: string) => page.evaluate(event => window.dispatchEvent(new Event(event)), name);
  const paint = () => page.evaluate(() => new Promise<void>(resolve =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  const holdNextAccess = async () => {
    let resume!: () => void;
    const wait = new Promise<void>(resolve => { resume = resolve; });
    await page.route(me, async route => { await wait; await route.fallback(); }, { times: 1 });
    return resume;
  };
  try {
    const firstRead = page.waitForResponse(me);
    await page.goto('/access');
    await (await firstRead).finished();
    await paint();
    const resume = await holdNextAccess();
    const current = page.waitForRequest(me);
    await signal('sign-in');
    await current;
    await signal('confirm-user');
    await paint();
    const duringStartup = await text('Checking access').isVisible();
    resume();
    assert(duringStartup, 'Superseded startup left a signed-out flash');
    await text('Manage agent').waitFor();
    await focus();
    assert.equal(profileReads, 1, 'Same access keeps the profile');
    admin = false;
    await focus();
    await text('Checking profile').waitFor();
    assert.equal(await text('Manage agent').count(), 0);
    release();
    await text('View agent').waitFor();
    assert.equal(profileReads, 2);
    const unblock = await holdNextAccess();
    const pending = page.waitForRequest(me);
    await signal('focus');
    await pending;
    enabled = false;
    const update = page.waitForResponse(me, { timeout: 4000 });
    await signal('module-change');
    try { await update; } finally { unblock(); }
    await text('Agents disabled').waitFor();
    assert.equal(profileReads, 2, 'No refresh for a disabled module');
    enabled = true;
    await focus();
    await text('View agent').waitFor();
    assert.equal(profileReads, 3);
    status = 503;
    await focus();
    assert(await text('View agent').isVisible(), 'A temporary error keeps the confirmed view');
    status = 403;
    await focus();
    await text('Signed out of workspace').waitFor();
    assert.equal(profileReads, 3, 'Refused access does not reload the profile');
    console.log('Passed mounted profile, module and access refresh checks');
  } finally { release(); }
}

async function notifications(page: Page) {
  const reads: string[] = [];
  await page.route(/[/]api[/]workspace[/]notifications/, route => {
    const url = new URL(route.request().url());
    const key = url.pathname.endsWith('/groups') ? url.searchParams.get('from') ?? 'groups'
      : url.searchParams.has('count') ? 'count' : url.searchParams.get('view') ?? 'unexpected';
    reads.push(key);
    return route.fulfill({ json: { success: true, data: { items: [], groups: [], next_cursor: null, unread: 2, total: 0 } } });
  });
  for (const width of [320, 390, 768, 1024, 1920]) {
    reads.length = 0;
    await page.setViewportSize({ width, height: 830 });
    await page.goto('/notifications');
    await page.getByText('You are all caught up', { exact: true }).waitFor();
    const mark = page.getByRole('button', { name: 'Mark all read' });
    await mark.waitFor();
    await page.evaluate(() => document.fonts.ready);
    const filter = page.getByRole('button', { name: /^Filter/ });
    const done = page.getByText('Done', { exact: true });
    const nav = await box(done);
    assert.equal(await mark.innerText(), width < 640 ? '' : 'Mark all read', 'Both actions use the same label treatment');
    const actions = await box(filter);
    assert(Math.abs(nav.y + nav.height / 2 - actions.y - actions.height / 2) < 5, 'The filter stays beside the views at ' + width);
    const root = await box(page.locator('main'));
    const list = await box(page.locator('header'));
    assert(Math.abs(root.x + root.width / 2 - list.x - list.width / 2) < 1, 'Centered in available space');
    await capture(page, 'notifications');
    await filter.click();
    await page.getByText('Agents only', { exact: true }).click();
    await page.getByText('No updates match', { exact: true }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(await mark.count(), 0);
    assert.equal((await box(filter)).y, actions.y);
    assert.deepEqual(reads.slice().sort(), ['agents', 'count', 'groups']);
    await done.click();
    await page.getByText('Nothing marked done', { exact: true }).waitFor();
    assert.equal(reads.filter(x => x === 'done').length, 1);
    assert.equal(reads.filter(x => x === 'groups').length, 1);
    await page.getByText('Updates', { exact: true }).click();
    await page.getByText('No updates match', { exact: true }).waitFor();
    assert.deepEqual(reads.slice().sort(), ['agents', 'count', 'done', 'groups'], 'Revisiting a filtered view reuses its data');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.unroute(/[/]api[/]workspace[/]notifications/);
  console.log('Passed notification views, requests, filter and layout checks');
}

async function billingCalendar(page: Page) {
  await page.goto('/earnings');
  const preset = page.getByRole('combobox', { name: 'Earnings date range' });
  const refresh = page.getByRole('button', { name: 'Refresh payroll' });
  await preset.click();
  await page.getByRole('option', { name: 'Last 90 days' }).click();
  assert.match(await preset.innerText(), /90 days/);
  await refresh.click();
  await page.getByText('Loading payroll').waitFor();
  assert.equal(await preset.count(), 0);
  await refresh.click();
  assert.match(await preset.innerText(), /90 days/, 'A payroll refresh must keep the selected date range');
  // Hold the six-month result until after the three-month result.
  for (const width of [320, 390, 834, 1920]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/finances/billing');
    const range = page.getByRole('combobox', { name: 'Range' });
    const choose = async (n: number) => {
      await range.click();
      await page.getByRole('option', { name: 'Next ' + n + ' months' }).click();
    };
    await page.getByLabel('Loading upcoming invoices').waitFor();
    await choose(3);
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Orchard').waitFor();
    await page.evaluate(() => window.dispatchEvent(new Event('calendar-release')));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    assert.equal(await button('Harbor').count(), 0, 'A late forecast cannot replace the chosen range');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const totals = page.getByLabel('Billing totals');
    const summary = await totals.innerText();
    assert(summary.includes('$100.50') && summary.includes('€200.25') && summary.includes('€50.00'), summary);
    assert(!summary.includes('900') && !summary.includes('950'), 'Paused hours cannot raise the estimate');
    const month = await page.getByRole('heading', { level: 4 }).locator('..').innerText();
    assert(month.includes('$100.50') && month.includes('€200.25') && month.includes('€50.00'), month);
    assert(!month.includes('900') && !month.includes('950'), 'Paused hours cannot raise the monthly total');
    assert((await button('Hill').locator('xpath=ancestor::li[1]').innerText()).includes('€250.25'));
    assert((await button('Pond').locator('xpath=ancestor::li[1]').innerText()).includes('Paused'));
    await capture(page, 'calendar');
    await button('Filter').click();
    const popup = page.getByRole('dialog', { name: 'Filter invoices' });
    for (const label of ['Orchard', 'Hill']) await popup.getByText(label, { exact: true }).click();
    await page.keyboard.press('Escape');
    await button('Filter, 2 active').waitFor();
    assert.equal(await button('Pond').count(), 0);
    await choose(6);
    await page.getByText('No invoices match').waitFor();
    await button('Clear filters').click();
    await button('Harbor').waitFor();
    assert.equal(await totals.count(), 0, 'A paused-only month has no billable totals');
    assert.equal(await page.evaluate(() => performance.getEntriesByName('forecast').length), 2, 'Revisit uses the completed period');
    await choose(12);
    await page.getByText('Upcoming invoices could not load').waitFor();
    assert.equal(await button('Harbor').count(), 0);
    await button('Try again').click();
    await button('Summit').waitFor();
  }
  await page.goto('/finances/billing?member');
  await page.getByText('Invoice access required').waitFor();
  assert.equal(await page.evaluate(() => performance.getEntriesByName('forecast').length), 0);
  console.log('Passed calendar range, multi-filter, access, retry and reuse checks');
}

async function projectRecovery(page: Page) {
  let status = 503;
  await page.route('**/api/encryption/status', route => route.fulfill({ status, json: { configured: false } }));
  await page.route('**/api/projects/one/budget-history', route => route.fulfill({ status, json: { entries: [
    { id: 'first', created_at: '2026-05-01' }, { id: 'next', created_at: '2026-06-01' },
  ] } }));
  for (const width of [390, 1920]) {
    status = 503;
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
    await page.goto('/credentials');
    const setup = page.getByText('Set up credential encryption', { exact: true });
    await setup.or(page.getByText('Could not check credential setup')).waitFor();
    assert.equal(await setup.count(), 0, 'An unavailable configuration never offers setup');
    status = 200;
    await page.getByRole('button', { name: 'Try again' }).click();
    await setup.waitFor();
    await page.goto('/credentials?member');
    await page.getByText('Credentials unavailable').waitFor();
    assert.equal(await setup.count(), 0);
    status = 503;
    await page.goto('/project-settings');
    await page.getByText('Budget history unavailable').waitFor();
    const first = page.getByRole('textbox').first();
    await first.fill('Keep this project edit');
    status = 200;
    await page.getByRole('button', { name: 'Retry budget history' }).click();
    await page.getByRole('button', { name: 'View budget history' }).waitFor();
    assert.equal(await first.inputValue(), 'Keep this project edit');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  await page.unroute('**/api/encryption/status');
  await page.unroute('**/api/projects/one/budget-history');
  console.log('Passed settings recovery for project history and credentials');
}

async function projectAgents(page: Page) {
  const api = '**/api/workspace/**';
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let listCalls = 0;
  let fail = false;
  let available = false;
  await page.route(api, async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/workspace/projects/sample/agents') {
      await hold;
      return route.fulfill({ json: { data: { assignments: [] } } });
    }
    if (path === '/api/workspace/agents') {
      listCalls++;
      if (fail) return route.fulfill({ status: 503, json: {} });
      const agents = available ? [{ id: 'writer', status: 'active', name: 'Writer' }] : [];
      return route.fulfill({ json: { data: { agents } } });
    }
    if (path === '/api/workspace/agent-templates') return route.fulfill({ json: { data: { templates: [] } } });
    if (path === '/api/workspace/groups') return route.fulfill({ json: { data: { groups: [] } } });
    return route.fallback();
  });
  try {
    const member = '/project-agents?member&assign';
    const heading = page.getByRole('heading', { name: 'Agents on this project' });
    const add = page.getByRole('button', { name: 'Add agent to project' });
    const empty = page.getByText('No agents on this project', { exact: true });
    await page.goto(member);
    await page.getByRole('status', { name: 'Loading agents' }).waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    const before = await box(heading);
    assert.equal(await empty.count(), 0);
    release();
    await page.getByText('No agents are available to add right now.').waitFor();
    const after = await box(heading);
    assert.equal(before.x, after.x);
    assert.equal(before.y, after.y);
    assert.equal(await add.count(), 0);
    assert.equal(await page.getByText('Put an agent on this project').count(), 0);
    assert.equal(await page.getByText('New agent').count(), 0);
    fail = true;
    await page.goto(member);
    await page.getByText("Could not load this project's agents").waitFor();
    assert.equal(await empty.count(), 0);
    available = true;
    fail = false;
    await page.getByRole('button', { name: 'Try again' }).click();
    await add.waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    const calls = listCalls;
    await page.goto('/project-agents?guest-assistant');
    await empty.waitFor();
    assert.equal(listCalls, calls, 'Guest should not need the workspace roster');
    assert.equal(await add.count(), 0);
    available = false;
    await page.goto('/project-agents');
    await page.getByRole('link', { name: 'New agent' }).waitFor();
    assert.equal(await add.count(), 0);
    console.log('Passed project agent header, empty roster, failure, retry, guest and creator');
  } finally {
    release();
    await page.unroute(api);
  }
}

async function recordFailures(page: Page) {
  for (const [route, missing, title] of [
    ['projects', 'No projects yet', 'projects'],
    ['leads', 'No leads yet', 'leads'],
    ['contacts', 'No contacts yet', 'contacts'],
    ['contacts/missing', 'Contact not found', 'this contact'],
    ['leads/missing', 'Lead not found', 'this lead'],
  ]) {
    await page.goto('/' + route + '?read-error');
    await page.getByText('Could not load ' + title, { exact: true }).waitFor();
    const empty = page.getByText(missing, { exact: true });
    assert.equal(await empty.count(), 0, 'A failed request is not a confirmed empty list or missing record');
    const retry = page.getByRole('button', { name: 'Try again' });
    await retry.click();
    assert(await page.getByRole('button', { name: 'Trying again' }).isDisabled());
    const key = route.split('/')[0];
    assert.equal(await page.evaluate(k => performance.getEntriesByName('retry-' + k).length, key), 1);
    await page.evaluate(() => window.dispatchEvent(new Event('retry-done')));
    await empty.waitFor();
    assert.equal(await retry.count(), 0);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    console.log('Passed failed read and confirmed empty result', route);
  }
}

async function quickSearch(page: Page) {
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const api = '**/api/workspace/search?*';
  await page.route(api, async route => {
    const term = new URL(route.request().url()).searchParams.get('q');
    if (term === 'second') await held;
    await route.fulfill({ json: { data: { tasks: [{ id: term, title: term, href: '/tasks/' + term }] } } });
  });
  try {
    await page.goto('/search');
    const input = page.getByRole('combobox', { name: 'Search' });
    await input.fill('first');
    const old = page.getByRole('option', { name: 'first' });
    await old.waitFor();
    await input.fill('second');
    await input.press('Enter');
    assert.equal(await input.getAttribute('aria-activedescendant'), null, 'A pending result has no active option');
    assert.equal(await old.getAttribute('aria-disabled'), 'true');
    // A disabled option must also reject a click dispatched by an assistive device.
    await old.dispatchEvent('click');
    await input.press('ArrowDown');
    assert.equal(await input.getAttribute('aria-activedescendant'), null);
    assert.equal(new URL(page.url()).pathname, '/search');
    release();
    await page.getByRole('option', { name: 'second' }).waitFor();
    await input.press('Enter');
    await page.waitForURL('**/tasks/second');
    await page.goto('/search');
    await input.fill('third');
    await page.getByRole('option', { name: 'third' }).click();
    await page.waitForURL('**/tasks/third');
    console.log('Passed pending and current search results by keyboard and click');
  } finally {
    release();
    await page.unroute(api);
  }
}

async function invoicePanel(page: Page) {
  const open = async (rights: string) => {
    await page.goto('/invoices?member&' + rights);
    await page.getByRole('button', { name: 'Actions for INV-101' }).first().waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No page overflow');
  };
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const action = button('Actions for INV-101').first();
  const status = page.getByRole('combobox', { name: 'Status of INV-101' });
  const record = button('Record payment');
  const details = button('Show details for INV-101').first();

  await page.goto('/invoices?member&manage&overview');
  await page.getByText('Paid to date', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-forecast-warm]').getAttribute('data-forecast-warm'), 'false', 'Do not warm restricted schedules');
  assert.equal(await page.evaluate(() => performance.getEntriesByName('panel-forecast').length), 0);
  await page.goto('/invoices?member&read&overview&read-error&empty');
  await page.getByText('Could not load invoices', { exact: true }).waitFor();
  assert.equal(await page.getByText(/^(Paid to date|No follow-ups due\.)$/).count(), 0);
  await button('Try again').click();
  await page.evaluate(() => dispatchEvent(new Event('retry-done')));
  await page.getByText('Paid to date', { exact: true }).waitFor();
  await page.getByText('No follow-ups due.', { exact: true }).waitFor();
  await page.goto('/invoices?member&read&overview&failed-forecast');
  await page.getByText('Could not load upcoming drafts').waitFor();
  await button('Try again').click();
  await page.getByText('Could not load upcoming drafts').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => performance.getEntriesByName('panel-forecast').length === 2);

  await open('read');
  const reads = (key: string) => page.evaluate(name => performance.getEntriesByName(name).length, key);
  // Observe the full idle window that used to prefetch and sometimes retry over an open modal.
  await page.evaluate(() => new Promise<void>(resolve => setTimeout(resolve, 750)));
  assert.equal(await reads('modal-forecast'), 0, 'A person reading invoices may never open Billing settings');
  await button('Billing settings').focus();
  await page.waitForFunction(() => performance.getEntriesByName('modal-forecast').length === 1);
  await button('Billing settings').click();
  await page.getByText('No drafts scheduled in the next 12 months.').waitFor();
  assert.equal(await reads('modal-forecast'), 1, 'Reuse the prepared billing forecast');
  await page.keyboard.press('Escape');
  assert.equal(await button('New invoice').count(), 0);
  assert.equal(await status.count(), 0);
  await action.click();
  await page.getByText('Preview PDF', { exact: true }).waitFor();
  assert.equal(await page.getByText(/^(Edit|Duplicate|Move to Trash)$/).count(), 0);
  await page.keyboard.press('Escape');
  await details.click();
  assert.equal(await record.count(), 0);
  await open('read&record');
  await details.click();
  await record.waitFor();
  assert.equal(await button('New invoice').count(), 0);
  await open('manage');
  await button('New invoice').waitFor();
  await status.first().waitFor();
  assert.equal(await button('Billing settings').count(), 0);
  await button('Retainers').click();
  await page.getByRole('dialog', { name: 'Project retainers' }).waitFor();
  await button('New retainer').waitFor();
  assert.equal(await page.evaluate(() => ['read-project_billing_plans', 'read-project_billing_runs', 'modal-forecast']
    .reduce((total, name) => total + performance.getEntriesByName(name).length, 0)), 0);
  assert.equal(await page.evaluate(() => performance.getEntriesByName('panel-forecast').length), 0);
  await page.keyboard.press('Escape');
  await action.click();
  await page.getByText('Duplicate', { exact: true }).waitFor();

  await page.goto('/invoices?member&read&read-error&empty');
  await page.getByText('Could not load invoices', { exact: true }).waitFor();
  assert.equal(await page.getByText('No invoices yet').count(), 0);
  await button('Try again').click();
  await page.evaluate(() => {
    if (performance.getEntriesByName('retry-invoices').length !== 1) throw Error('Expected a single retry');
    dispatchEvent(new Event('retry-done'));
  });
  await page.getByText('No invoices yet').waitFor();
  assert.equal(await page.getByText(/Use New invoice/).count(), 0);

  await open('read&failed-forecast');
  await page.getByText('Could not load upcoming drafts').waitFor();
  assert.equal(await page.getByText(/No upcoming drafts/).count(), 0);
  await button('Try again').click();
  await page.getByText('No upcoming drafts in the next 62 days.').waitFor();
  await open('read&stale-forecast');
  await page.getByText('Service plan', { exact: true }).waitFor();
  await page.evaluate(() => dispatchEvent(new Event('forecast-changed')));
  await page.getByText('Could not refresh upcoming drafts').waitFor();
  await page.getByText('Service plan', { exact: true }).waitFor();
  await button('Try again').click();
  await page.getByText('No upcoming drafts in the next 62 days.').waitFor();
  assert.equal(await page.getByText('Service plan', { exact: true }).count(), 0);
  await open('read&failed-modal&failed-retainers');
  await button('Billing settings').click();
  const modal = page.getByRole('dialog', { name: 'Project billing' });
  await modal.getByText('Could not load the billing forecast').waitFor();
  await modal.getByRole('tab', { name: /Hours/ }).click();
  assert.equal(await modal.getByText('Could not load the billing forecast').count(), 0);
  assert.equal(await button('Save schedule').count(), 0);
  const previousReads = await reads('read-project_retainers');
  await modal.getByRole('tab', { name: 'Retainers' }).click();
  await modal.getByText('Could not load retainers').waitFor();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  assert.equal(await reads('read-project_retainers'), previousReads, 'A tab change should not restart the failed request');
  assert.equal(await modal.getByText('No retainers on this project').count(), 0);
  await page.evaluate(() => { performance.mark('recover'); });
  await modal.getByRole('button', { name: 'Try again' }).click();
  await modal.getByText('No retainers on this project').waitFor();
  assert.equal(await reads('read-project_retainers'), previousReads + 1, 'One retry reads retainers once');
  assert.equal(await button('New retainer').count(), 0);
  await modal.getByRole('tab', { name: 'Upcoming' }).click();
  const retry = modal.getByRole('button', { name: 'Try again' });
  if (await retry.isVisible()) await retry.click();
  await modal.getByText('No drafts scheduled in the next 12 months.').waitFor();
  assert.equal(await modal.getByText(/Add a retainer/i).count(), 0);
  await open('read&manage');
  await button('Billing settings').click();
  const hours = modal.getByRole('tab', { name: /Hours/ });
  const retainers = modal.getByRole('tab', { name: 'Retainers' });
  await hours.click();
  const terms = modal.getByRole('combobox', { name: 'Payment terms' });
  await terms.click();
  await page.getByRole('option', { name: 'Custom' }).click();
  const days = modal.getByLabel('Days until due');
  await days.fill('37');
  await retainers.click();
  await button('New retainer').click();
  const name = modal.getByRole('textbox', { name: 'Name', exact: true });
  await name.fill('Monthly support');
  await hours.click();
  assert.equal(await days.inputValue(), '37', 'Switching tabs must preserve unsaved terms');
  await retainers.click();
  assert.equal(await name.inputValue(), 'Monthly support', 'Switching tabs must preserve an unfinished retainer');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'No overflow with an editor open');
  console.log('Passed invoice access, retry and stale forecast', page.viewportSize()?.width);
}

async function chatSetupRecovery(page: Page, role: 'owner' | 'member') {
  const assistant = '**/api/workspace/assistant';
  const chat = page.getByRole('switch', { name: 'Chat notifications', exact: true });
  const missing = page.getByText(/Ask an owner which bot to message|Set up your chat bot/);
  const link = page.getByRole('link', { name: 'Link a chat account' });
  await page.route('**/api/workspace/notification-preferences', route => route.fulfill({
    json: { data: { in_app: {}, email: {}, chat: {}, chat_enabled: false, email_enabled: true, chat_available: false, email_available: true } },
  }), { times: 1 });
  await page.route(assistant, route => route.fulfill({ status: 400, json: { error: 'Unavailable' } }), { times: 1 });
  await page.goto('/preferences?' + role, { waitUntil: 'domcontentloaded' });
  await chat.waitFor();
  assert.equal(await missing.count(), 0, 'A failed chat check cannot establish that the bot is missing');
  assert.equal(await link.count(), 0);
  assert(await chat.isDisabled());
  assert(await page.getByRole('switch', { name: 'Email notifications', exact: true }).isEnabled());
  const error = page.getByText('Could not check chat setup.', { exact: true });
  await error.waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await capture(page, 'chat-failed-' + role);
  const ready = Promise.withResolvers<void>();
  await page.route(assistant, async route => {
    await ready.promise;
    await route.fulfill({ json: { data: { agents_on: true, enabled: true, assistant: { id: 'sample' }, connections: [{ enabled: true }] } } });
  }, { times: 1 });
  const retry = page.getByRole('button', { name: 'Try again', exact: true });
  try {
    await retry.click();
    await page.getByRole('status', { name: 'Checking chat setup' }).waitFor();
    assert.equal(await retry.count(), 0);
    assert.equal(await missing.count(), 0);
  } finally { ready.resolve(); }
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), '/ai?tab=assistant#chat-accounts');
  assert.equal(await error.count(), 0);
  assert.equal(await missing.count(), 0);
  assert(await chat.isDisabled(), 'Linking is still required before enabling chat notifications');
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  await capture(page, 'chat-recovered-' + role);
}

async function main() {
  const files = await assets();
  const { path } = findBrowser();
  assert(path);
  const session = await launch(path, origin);
  const { page } = session;
  let theme = 'dark';
  const errors: string[] = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  try {
    await page.route('**/*', route => {
      const req = route.request();
      const url = new URL(req.url());
      const name = url.pathname;
      if (url.origin !== origin || req.method() !== 'GET') return route.abort();
      if (name === '/style.css') return route.fulfill({ contentType: 'text/css', body: files.css });
      if (name === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: files.js });
      const font = name.match(/^\/(?:_next\/static\/)?media\/([\w.-]+\.woff2)$/);
      if (font) return route.fulfill({ contentType: 'font/woff2', path: resolve(files.dir, 'media', font[1]) });
      if (req.isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}">
          <head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head>
          <body class="font-sans antialiased bg-surface"><main class="app-main lg:ml-60"></main><script src="/app.js"></script></body></html>` });
      if (name === '/api/workspace/inbox/threads') return route.fulfill({ json: { success: true, data: {
        threads: [], total: 0, inboxes: [], waiting: 0, latest_code: null,
        counts: { all: 0, updates: 0, ignored: 0, fyi: 1, codes: 0, everything: 1 },
      } } });
      if (name === '/api/workspace/app-chat/unread') return route.fulfill({ json: { success: true, data: { agents: [], unread: 0, available: false } } });
      if (name === '/api/team-members/invites') return route.fulfill({ json: { data: { pending: [] } } });
      errors.push(name);
      return route.abort();
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    if (process.argv.includes('--preferences')) {
      for (theme of ['light', 'dark']) for (const width of [320, 390, 768, 1920]) for (const role of ['member', 'owner'] as const) {
        await page.setViewportSize({ width, height: 900 });
        await chatSetupRecovery(page, role);
        console.log('Passed chat setup failure and retry', width, theme, role);
      }
      for (theme of ['light', 'dark']) for (const width of [320, 390, 768, 1440]) for (const state of ['member', 'owner', 'connected']) {
        await page.setViewportSize({ width, height: 900 });
        const ready = Promise.withResolvers<void>();
        const connected = state === 'connected';
        await page.route('**/api/workspace/notification-preferences', async route => {
          await ready.promise;
          await route.fulfill({ json: { data: { in_app: {}, email: {}, chat: {},
            chat_enabled: connected, email_enabled: connected, chat_available: connected, email_available: connected } } });
        }, { times: 1 });
        await page.goto('/preferences?no-agents&' + state, { waitUntil: 'domcontentloaded' });
        const loading = page.getByRole('status', { name: 'Loading notification settings' });
        const headings = page.getByRole('heading', { level: 2 });
        const positions = () => headings.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
        await loading.waitFor();
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const waiting = await positions();
        try {
          assert.deepEqual(await headings.allInnerTexts(), ['How you hear', 'Questions, approvals and blockers', 'Updates']);
          assert.equal(await page.getByRole('switch').count(), 0, 'Never show guessed settings');
        } finally { ready.resolve(); }
        await loading.waitFor({ state: 'detached' });
        await page.getByRole('switch').first().waitFor();
        assert.deepEqual(await positions(), waiting, 'Settings headings should stay in place when channels load');
        for (const channel of ['Email', 'Chat']) {
          const control = page.getByRole('switch', { name: channel + ' notifications', exact: true });
          assert.equal(await control.isEnabled(), connected);
          assert.equal(await control.isChecked(), connected);
        }
        assert.equal(await page.locator('a[href$="#features"]').count(), state === 'owner' ? 1 : 0);
        assert.equal(await page.locator('a[href="/settings/email/sending"]').count(), state === 'owner' ? 1 : 0);
        assert.deepEqual(await headings.allInnerTexts(), ['How you hear', 'Questions, approvals and blockers', 'Updates']);
        assert.equal(await page.locator('a[href^="/ai"]').count(), 0);
        assert.equal(await page.getByText(/Agent alerts go to Activity/).count(), 0);
        assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Settings fit the viewport');
        console.log('Passed notification settings cold load, disabled Agents and ready', width, theme, state);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--lead-toolbar')) {
      for (theme of ['light', 'dark']) await leadToolbar(page, theme);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--invoice-panel')) {
      for (theme of ['light', 'dark']) {
        await page.setViewportSize({ width: theme === 'dark' ? 320 : 1440, height: 844 });
        await invoicePanel(page);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--project-agents')) {
      for (theme of ['light', 'dark']) {
        for (const width of [320, 768, 1440]) {
          await page.setViewportSize({ width, height: 844 });
          await projectAgents(page);
        }
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--records')) {
      for (theme of ['light', 'dark']) {
        await page.setViewportSize({ width: theme === 'dark' ? 320 : 1440, height: 844 });
        await recordFailures(page);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--search')) {
      for (theme of ['light', 'dark']) {
        await page.setViewportSize({ width: theme === 'dark' ? 390 : 1440, height: 844 });
        await quickSearch(page);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--work-tabs')) {
      for (theme of ['light', 'dark']) {
        await dashboardLists(page);
        await workTabs(page);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--intent')) {
      for (theme of ['light', 'dark']) await inboxIntent(page);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--projects')) {
      for (theme of ['light', 'dark']) await projectRecovery(page);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--drafts')) {
      const reply = page.getByRole('textbox', { name: 'Reply' });
      const press = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 3000 });
      for (theme of ['light', 'dark']) {
        await page.setViewportSize({ width: 1440, height: 860 });
        await page.goto('/draft-probe');
        await press('Open task');
        await reply.fill('Draft text');
        await page.setViewportSize({ width: 390, height: 844 });
        await page.evaluate(() => new Promise(requestAnimationFrame));
        assert.equal(await reply.inputValue(), 'Draft text');
        await page.goBack();
        await press('Open task');
        assert.equal(await reply.inputValue(), 'Draft text');
        await press('Close task');
        await press('Cancel');
        assert.equal(await reply.inputValue(), 'Draft text');
        await press('Close task');
        await press('Discard');
        await press('Open task');
        assert.equal(await reply.inputValue(), '');
        console.log('Passed comment draft remount, Back and confirmed discard', theme);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--portal')) {
      await page.addInitScript(`
        for (const key of ['localStorage', 'sessionStorage']) {
          Object.defineProperty(window, key, { get() { throw new DOMException('Storage disabled', 'SecurityError'); } });
        }
      `);
      await page.route('**/api/portal/demo-portal/track', route => route.fulfill({ json: {} }));
      let requests = 0;
      await page.route('**/api/portal/demo-portal', route => {
        const attempt = ++requests % 4;
        if (attempt === 1) return route.fulfill({ status: 503, json: {} });
        if (attempt) return route.fulfill({ status: 401, json: { pin_required: true } });
        return route.fulfill({ json: { files: [], updates: [], invoices: [], settings: {} } });
      });
      for (theme of ['light', 'dark']) {
        await page.goto('/portal-probe');
        for (const name of ['Reload portal', 'Check access', 'Try again']) {
          await page.getByRole('button', { name }).click({ timeout: 3500 });
        }
        await page.getByText('Portal loaded').waitFor({ timeout: 3500 });
        console.log('Passed portal recovery with browser storage disabled', theme);
      }
      assert.equal(requests, 8);

      let fileUrl = '';
      await page.route('**/api/portal/demo-portal/file/sample', route => route.fulfill({
        json: { name: 'Sample document', file_url: fileUrl, mime_type: fileUrl.endsWith('.html') ? 'text/html' : 'text/plain' },
      }));
      await page.route('**/sample.txt', route => route.fulfill({ contentType: 'text/plain', body: 'Plain text contents' }));
      await page.route('**/sample.html', route => route.fulfill({ contentType: 'text/html', body: '<p>Sample contents</p>' }));
      for (theme of ['light', 'dark']) {
        for (fileUrl of ['#', '', ' #sample ']) {
          await page.goto('/portal/demo-portal/page/sample');
          await page.locator('h1, iframe').first().waitFor();
          assert.equal(await page.locator('iframe').count(), 0, 'A missing source must never embed the portal inside itself');
          assert(await page.getByText('No preview is available for Sample document.').isVisible());
          assert.equal(await page.getByRole('link', { name: 'Back to portal' }).getAttribute('href'), '/portal/demo-portal');
        }
        fileUrl = '/sample.html';
        await page.goto('/portal/demo-portal/page/sample');
        const file = page.locator('iframe[title="Sample document"]');
        await file.contentFrame().getByText('Sample contents').waitFor();
        assert.equal(await file.getAttribute('sandbox'), 'allow-scripts');
        fileUrl = '/sample.txt';
        await page.goto('/portal/demo-portal/page/sample');
        await file.contentFrame().getByText('Plain text contents').waitFor();
        assert.equal(await file.getAttribute('src'), '/sample.txt');
        assert.equal(await file.getAttribute('sandbox'), 'allow-scripts');
        console.log('Passed missing, HTML and plain text portal previews', theme);
      }
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--calendar')) {
      for (theme of ['light', 'dark']) await billingCalendar(page);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--notifications')) {
      for (theme of ['light', 'dark']) await notifications(page);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--access')) {
      await accessRefresh(page);
      assert.deepEqual(errors, []);
      return;
    }
    if (process.argv.includes('--headers')) {
      for (theme of ['light', 'dark']) await headers(page, theme);
      assert.deepEqual(errors, []);
      return;
    }
    for (theme of ['dark', 'light']) await inboxIntent(page);
    for (const width of [320, 390, 834, 1920]) for (theme of ['dark', 'light']) {
      await page.setViewportSize({ width, height: width < 640 ? 844 : 1080 });
      await page.goto('/header');
      const title = await box(page.getByRole('heading', { level: 1 }));
      const subtitle = await page.locator('header p').evaluate(el => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return range.getBoundingClientRect().toJSON() as DOMRect;
      });
      const action = await box(page.getByRole('button', { name: 'Edit' }));
      assert(subtitle.y >= title.y + title.height && Math.abs(subtitle.x - title.x) <= 1,
        'Keep the description under the title ' + JSON.stringify({ title, subtitle, action }));
      assert(action.y >= subtitle.y + subtitle.height || action.x >= subtitle.x + subtitle.width,
        'Wrapped actions stay below the description');
      await inbox(page);
      await myTasks(page);
      assert.deepEqual(errors, []);
      console.log('Passed Inbox and My Tasks', width, theme);
    }
  } catch (error) {
    console.error(page.viewportSize(), theme, errors.slice(0, 4), (await page.locator('main').innerText({ timeout: 900 }).catch(() => '')).slice(0, 250));
    throw error;
  } finally { await session.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
