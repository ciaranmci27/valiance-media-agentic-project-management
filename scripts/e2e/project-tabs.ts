/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/project-tabs.ts [--static=dir] [--screenshots] [--only=390-dark] [--part=places]
 * A project's tabs over the demo's data: their order, old Agents links, its agents on the Overview and
 * each one's setup on its own page, Context under Settings, and Keys. An install's agent settings sit under Settings. No account, no writes. */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Page } from 'playwright-core';
import { findBrowser, launch } from './browser';
import { DEMO_IDS } from '../../src/lib/demo-project-agents';
import { emptyExperience } from '../../src/lib/project-experience';

const origin = 'http://project.test';
const built = process.argv.find((arg) => arg.startsWith('--static='))?.slice(9) || '.next/static';
const shots = process.argv.includes('--screenshots');
const fleet = existsSync('src/custom/fleet');
const project = '/projects/' + DEMO_IDS.BLOOMWELL;
let theme = 'light';

async function assets() {
  const css = (await readdir(built, { recursive: true })).filter((path) => path.endsWith('.css'));
  const style = (await Promise.all(css.map((file) => readFile(resolve(built, file), 'utf8')))).join('\n');
  assert(style.includes('.glass-card'), 'Build PM first');
  const providers = resolve(__dirname, 'project-fixture/providers.ts');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store', '@/lib/supabase/client',
    '@/components/layout/TimeZoneSync', 'next/navigation'].map((name) => [name, providers]));
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ entryPoints: [resolve(__dirname, 'project-fixture/page.tsx')], tsconfig: 'tsconfig.json', bundle: true, write: false,
    alias, loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return { style, js: js.outputFiles[0].text };
}

async function capture(page: Page, name: string, fullPage = false) {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.screenshot({ path: `.playwright/project/${name}-${page.viewportSize()!.width}-${theme}.png`, fullPage });
}
const fits = async (page: Page, what: string) => assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), what + ' fits the width');
const writes = (page: Page) => page.evaluate(() => (window as unknown as { writes: unknown[] }).writes);

async function tabs(page: Page) {
  await page.goto(project + '?tab=overview');
  const row = page.getByRole('tablist', { name: 'Project sections' });
  await row.waitFor();
  if (page.viewportSize()!.width >= 1440) {
    assert.deepEqual((await row.getByRole('tab').allInnerTexts()).map((text) => text.trim()), ['Overview', 'Tasks', 'Inbox', 'Time', 'Billing', 'Files', 'Keys', 'Settings']);
  }
  const agents = page.getByRole('list', { name: 'Agents on this project' });
  const atlas = agents.getByRole('link', { name: /Atlas/ });
  assert.equal(await atlas.getAttribute('href'), `/ai/agents/${DEMO_IDS.ATLAS}?tab=projects&project=${DEMO_IDS.BLOOMWELL}`);
  await fits(page, 'Overview');
  await agents.scrollIntoViewIfNeeded();
  await capture(page, 'overview');
  // An old link to the Agents tab opens where its agents are now, without calling that a mistake.
  await page.goto(project + '?tab=agents');
  await agents.waitFor();
  assert.equal(await page.getByText('That view is unavailable').count(), 0);
  await page.goto(project + '?tab=overview&viewer');
  await agents.waitFor();
  assert.equal(await agents.getByRole('link').count(), 0, 'Someone who cannot open an agent still sees its name');
  await page.goto(project + '?tab=overview&agents-off');
  await row.waitFor();
  assert.equal(await agents.count(), 0);
}

/** Steps by the same name say which section they are in, whole at any width; a task in none says nothing more. */
async function places(page: Page) {
  const size = page.viewportSize()!;
  const long = 'Riverside rehabilitation and long-term physiotherapy clinic with Donaudampfschifffahrtsgesellschaftskapitaensmuetze ward';
  for (const width of size.width === 390 ? [390, 320] : [size.width]) {
    await page.setViewportSize({ width, height: size.height });
    await page.goto(project + '?tab=overview&repeats');
    const lines = (title: string) => page.getByRole('button', { name: new RegExp('^' + title) }).evaluateAll((rows) => rows.map((row) => [...row.querySelectorAll('.text-xs')].map((line) => line.textContent)));
    await page.getByText('North clinic').first().waitFor();
    assert.deepEqual((await lines('Collect the opening hours')).map(([line]) => line), [
      'North clinic · Overdue since Dec 1', 'South clinic · Overdue since Dec 2', `${long} · Overdue since Dec 3`, 'Overdue since Dec 4',
      'North clinic · Write the welcome page · Overdue since Dec 5',
    ]);
    assert.deepEqual((await lines('Write the welcome page')).map((all) => all.slice(0, 2).filter((line) => /clinic|Due/.test(line ?? ''))).sort(), [
      ['Due Jan 4'], ['North clinic', 'Due Jan 1'], [long, 'Due Jan 3'], ['South clinic', 'Due Jan 2'],
    ].sort());
    for (const place of await page.getByText(long).all()) assert(await place.evaluate((node) => node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight + 1), `A long name is whole at ${width}`);
    await fits(page, 'Overview at ' + width);
    await capture(page, 'places', true);
  }
  await page.setViewportSize(size);
}

/** Too narrow for every tab, the row reaches the screen's edges, always cuts one to show there are more, and brings the open one to the middle. */
async function swipe(page: Page) {
  const size = page.viewportSize()!;
  if (size.width >= 1440) return;
  const row = page.getByRole('tablist', { name: 'Project sections' });
  const tab = (name: string) => row.getByRole('tab', { name, exact: true });
  const look = () => row.evaluate((node) => {
    const edge = node.getBoundingClientRect();
    const screen = document.documentElement.clientWidth;
    const all = [...node.children].map((item) => { const box = item.getBoundingClientRect(); return { left: box.left, right: box.right, open: !!item.querySelector('[aria-selected="true"]') }; });
    return { left: edge.left, right: edge.right, screen, wide: node.scrollWidth, room: node.clientWidth, at: node.scrollLeft, faded: node.style.maskImage !== '',
      cut: all.find((item) => item.left < edge.right && item.right > edge.right), open: all.find((item) => item.open)!, tall: node.scrollHeight - node.clientHeight };
  });
  // Waits out the slide to the tab just opened.
  const settle = async () => { let last = -1; for (let i = 0; i < 40; i += 1) { const { at } = await look(); if (at === last) return; last = at; await page.waitForTimeout(60); } };
  for (const width of size.width === 390 ? [320, 344, 360, 375, 390, 393, 402, 412, 430, 440] : [size.width]) {
    await page.setViewportSize({ width, height: size.height });
    await page.goto(project + '?tab=overview');
    await row.waitFor();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await settle();
    const start = await look();
    assert.equal(await row.getByRole('tab').count(), 8, 'Every tab is in the row');
    assert.equal(await page.getByRole('button', { name: 'More', exact: true }).count(), 0);
    assert.equal(start.tall, 0, 'The row never scrolls up and down');
    await fits(page, 'Tabs at ' + width);
    if (start.wide <= start.room + 1) { assert(!start.faded, 'Nothing fades when every tab fits'); continue; }
    if (width < 640) assert(start.left === 0 && start.right === start.screen, `The row reaches both edges at ${width}`);
    assert(start.faded && start.at === 0);
    assert(start.cut && start.right - start.cut.left >= 29 && start.cut.right - start.right >= 12, `A tab is cut by the edge at ${width}: ${JSON.stringify(start.cut)}`);
    // Tapping tab after tab walks the whole row, each one landing in full view.
    for (const name of ['Inbox', 'Time', 'Billing', 'Files', 'Keys', 'Settings', 'Overview']) {
      if (width !== size.width && name !== 'Settings') continue;
      await tab(name).click();
      await settle();
      const { open, left, right, at, wide, room } = await look();
      assert(open.left >= left && open.right <= right, `${name} is in full view at ${width}`);
      const off = Math.abs((open.left + open.right) / 2 - (left + right) / 2);
      assert(off <= 2 || at <= 1 || at >= wide - room - 1, `${name} sits in the middle, or the row is at its end`);
    }
  }
  await page.setViewportSize(size);
  await page.goto(project + '?tab=files');
  await row.waitFor();
  await settle();
  await capture(page, 'tabs-middle');
  if ((await look()).wide <= size.width) return;
  // Arrow keys move along the row, and a views menu opens from a tab the row had to bring in.
  await tab('Files').focus();
  await page.keyboard.press('End');
  await page.getByRole('tab', { name: 'Settings', exact: true, selected: true }).waitFor();
  await settle();
  assert(await tab('Settings').evaluate((node) => node === document.activeElement));
  await page.keyboard.press('ArrowDown');
  await page.getByRole('menuitemradio', { name: 'Context' }).waitFor();
  await capture(page, 'tabs-settings');
  await page.getByRole('menuitemradio', { name: 'Context' }).click();
  await page.getByRole('searchbox', { name: 'Search context' }).waitFor();
  // A row someone swiped stays where they left it, even when a late count widens a tab.
  await row.dispatchEvent('pointerdown');
  await row.evaluate((node) => { node.scrollLeft = 0; });
  await tab('Tasks').evaluate((node) => { node.style.paddingRight = '40px'; });
  await page.waitForTimeout(200);
  assert.equal((await look()).at, 0, 'A swiped row is not pulled back');
  // Hidden and shown again, it is back on the open tab.
  const node = await row.elementHandle();
  await node!.evaluate((el) => { (el as HTMLElement).style.display = 'none'; });
  await page.waitForTimeout(100);
  await node!.evaluate((el) => { (el as HTMLElement).style.display = ''; });
  await page.waitForTimeout(200);
  const back = await look();
  assert(back.open.left >= back.left && back.open.right <= back.right, 'A row shown again shows the open tab');
}

async function setup(page: Page) {
  await page.goto(`/ai/agents/${DEMO_IDS.ATLAS}?tab=projects&project=${DEMO_IDS.BLOOMWELL}`);
  const card = page.getByRole('region', { name: 'Project access', exact: true });
  const open = card.getByRole('button', { name: 'Settings', expanded: true });
  await open.waitFor();
  assert.equal(await open.count(), 1, 'Only the project the link names starts open');
  assert(await open.evaluate((node) => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; }), 'It is in view');
  await card.getByText('Set up as').first().waitFor();
  await fits(page, 'Agent setup');
  await capture(page, 'agent-setup');
  await page.goto(`/ai/agents/${DEMO_IDS.ATLAS}?tab=projects`);
  await card.getByRole('button', { name: 'Settings' }).first().waitFor();
  assert.equal(await open.count(), 0);
}

async function context(page: Page) {
  await page.goto(project + '?tab=brief');
  await page.getByRole('searchbox', { name: 'Search context' }).waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Settings' }).first().getAttribute('aria-selected'), 'true');
  await fits(page, 'Context');
  await capture(page, 'context');
}

async function keys(page: Page) {
  const at = project + '?tab=credentials&keys';
  const panel = page.getByRole('dialog');
  const menu = async (name: string, action: string) => {
    await page.getByRole('button', { name: `Actions for ${name}` }).click();
    await page.getByRole('menuitem', { name: action }).click();
  };
  const openKey = (name: string) => page.getByRole('button', { name, exact: true }).click();
  await page.goto(at);
  await page.getByRole('button', { name: 'Website admin', exact: true }).waitFor();
  await fits(page, 'Keys');
  assert(await page.locator('table').evaluateAll((all) => all.every((table) => table.scrollWidth <= table.parentElement!.clientWidth)), 'A long name never pushes the row menu out of view');
  await capture(page, 'keys');
  await page.getByRole('searchbox').fill('ssh');
  await page.getByRole('button', { name: 'Web server', exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Website admin', exact: true }).count(), 0, 'A type is searchable too');
  await page.getByRole('searchbox').fill('nothing like this');
  await page.getByRole('button', { name: 'Clear filters' }).click();

  await openKey('Website admin');
  await panel.getByText('admin@bloomwell.example').waitFor();
  assert.equal(await panel.getByText('fixture-only').count(), 0, 'A secret starts hidden');
  await capture(page, 'key-open');
  await panel.getByRole('button', { name: 'Show password' }).click();
  await panel.getByText('fixture-only').waitFor();
  await panel.getByRole('button', { name: 'Edit', exact: true }).click();
  const save = panel.getByRole('button', { name: 'Save key' });
  assert.equal(await panel.getByLabel('Password', { exact: true }).inputValue(), '', 'A saved secret is never put back in its field');
  assert(await save.isDisabled(), 'Nothing to save yet');
  await capture(page, 'key-edit');
  await panel.getByLabel('Username').fill('owner@bloomwell.example');
  await save.click();
  await panel.getByText('owner@bloomwell.example').waitFor();
  assert.deepEqual(await writes(page), [{ update: { fields: { username: 'owner@bloomwell.example' } } }], 'Only what changed is sent');
  await panel.getByRole('button', { name: 'Close' }).click();

  await page.getByRole('button', { name: 'Add key' }).click();
  await panel.getByRole('button', { name: 'Save key' }).click();
  await panel.getByText('Give it a name.').waitFor();
  await capture(page, 'key-new');
  await panel.getByLabel('Name', { exact: true }).fill('Mail service');
  await panel.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Cancel' }).last().click();
  assert.equal(await panel.getByLabel('Name', { exact: true }).inputValue(), 'Mail service', 'Closing with edits asks first');
  await panel.getByRole('button', { name: 'Save key' }).click();
  await page.getByRole('button', { name: 'Mail service', exact: true }).waitFor();
  await panel.waitFor({ state: 'detached' });

  await menu('Mail service', 'Move to Trash');
  await page.getByRole('button', { name: 'Mail service', exact: true }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Undo' }).waitFor();
  await menu('Old mailbox', 'Edit');
  await panel.getByLabel('Type').waitFor();

  await page.goto(at + '&locked');
  await openKey('Website admin');
  await panel.getByText('Could not open this key').waitFor();
  await panel.getByRole('button', { name: 'Try again' }).click();
  await panel.getByText('admin@bloomwell.example').waitFor();
  await page.goto(project + '?tab=credentials&keys=shared');
  await openKey('Website admin');
  await panel.getByText('admin@bloomwell.example').waitFor();
  assert.equal(await page.getByRole('button', { name: /^(Edit|Add key|Actions for)/ }).count(), 0, 'Someone it is shared with only opens it');
  await page.goto(project + '?tab=credentials&keys=none');
  await page.getByText('No keys yet').waitFor();
  await capture(page, 'keys-empty');
}

async function installSettings(page: Page) {
  if (!fleet) return;
  await page.goto(project + '?tab=x-fleet');
  await page.getByRole('switch', { name: 'Autonomous agents' }).waitFor();
  assert.equal(await page.getByRole('tab', { name: 'Settings' }).first().getAttribute('aria-selected'), 'true');
  await page.getByText('Slow Screens').waitFor();
  await fits(page, 'Agent settings');
  await capture(page, 'agent-settings', true);
  await page.goto(project + '?tab=x-fleet&failed');
  await page.getByText('Could not load the audit questions').waitFor();
  assert.equal(await page.getByText(/None chosen yet/).count(), 0, 'A failed read is not an empty list');
  await page.getByRole('switch', { name: 'Auto-merge' }).click();
  assert.deepEqual(await writes(page), [{ auto_merge_enabled: true }]);
  await page.getByRole('switch', { name: 'Autonomous agents' }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  assert.deepEqual((await writes(page)).at(-1), { autonomous_enabled: false });
  const production = page.getByRole('textbox', { name: 'Production branch' });
  await production.fill('dev');
  await production.blur();
  assert.deepEqual((await writes(page)).at(-1), { production_branch: 'dev', auto_merge_enabled: false }, 'One branch turns auto-merge off');
  assert(await page.getByRole('switch', { name: 'Auto-merge' }).isDisabled());
}

async function main() {
  const found = findBrowser();
  assert(found.path, 'No browser');
  const files = await assets();
  if (shots) mkdirSync('.playwright/project', { recursive: true });
  const session = await launch(found.path, origin);
  const { page } = session;
  const errors: string[] = [];
  page.setDefaultTimeout(8_000);
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  try {
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/style.css') return route.fulfill({ contentType: 'text/css', body: files.style });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: files.js });
      const font = url.pathname.match(/media\/([\w.-]+\.woff2)$/)?.[1];
      if (url.pathname === '/api/encryption/status') return route.fulfill({ json: { configured: true } });
      if (url.pathname === '/api/workspace/project-experience') return route.fulfill({ json: { data: emptyExperience() } });
      if (font) return route.fulfill({ contentType: 'font/woff2', path: resolve(built, 'media', font) });
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head>
          <body class="font-sans antialiased bg-surface"><main></main><script src="/app.js"></script></body></html>` });
      return route.abort();
    });
    await page.clock.setFixedTime(new Date('2026-12-25T18:00:00Z'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
    const part = process.argv.find((arg) => arg.startsWith('--part='))?.slice(7);
    for (theme of ['light', 'dark']) for (const width of [1440, 834, 390]) {
      if (only && only !== `${width}-${theme}`) continue;
      await page.setViewportSize({ width, height: 900 });
      for (const [name, scenario] of Object.entries({ tabs, places, swipe, setup, context, keys, installSettings })) {
        if (part && part !== name) continue;
        await scenario(page);
        assert.deepEqual(errors, []);
        console.log('ok', name, width, theme);
      }
    }
  } catch (error) {
    await page.screenshot({ path: '.playwright/stopped.png' }).catch(() => {});
    console.error(errors.join('\n').slice(0, 3000));
    throw error;
  } finally {
    await session.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
