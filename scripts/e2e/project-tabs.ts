/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/project-tabs.ts [--static=dir] [--screenshots] [--only=390-dark]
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
    for (theme of ['light', 'dark']) for (const width of [1440, 834, 390]) {
      if (only && only !== `${width}-${theme}`) continue;
      await page.setViewportSize({ width, height: 900 });
      for (const [name, scenario] of Object.entries({ tabs, setup, context, keys, installSettings })) {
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
