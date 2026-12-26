/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/billing-setup.ts [--static=dir | --css=http://localhost:3011] [--screenshots] [--only=390-dark] [--part=time]
 * The project billing card and window with made-up data: every state, refused saves included. No account, no writes. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Locator, Page } from 'playwright-core';
import { findBrowser, launch } from './browser';

const origin = 'http://billing.test';
const app = process.argv.find((arg) => arg.startsWith('--css='))?.slice(6);
const built = process.argv.find((arg) => arg.startsWith('--static='))?.slice(9) || '.next/static';
const shots = process.argv.includes('--screenshots');

/** The app's own stylesheet: from a build, or from a running dev server. */
async function stylesheet() {
  if (app) {
    const html = await (await fetch(app + '/login')).text();
    const links = [...html.matchAll(/<link rel="stylesheet" href="([^"]+)"/g)].map((match) => new URL(match[1].replaceAll('&amp;', '&'), app));
    return (await Promise.all(links.map(async (link) => (await fetch(link)).text()))).join('\n');
  }
  const files = (await readdir(built, { recursive: true })).filter((path) => path.endsWith('.css'));
  return (await Promise.all(files.map((file) => readFile(resolve(built, file), 'utf8')))).join('\n');
}

async function assets() {
  const css = await stylesheet();
  assert(css.includes('.glass-card'), 'Build PM first, or pass --css with a running dev server');
  const providers = resolve(__dirname, 'billing-fixture/providers.ts');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store', '@/lib/supabase/client',
    '@/components/layout/TimeZoneSync', 'next/navigation'].map((name) => [name, providers]));
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ entryPoints: [resolve(__dirname, 'billing-fixture/page.tsx')], tsconfig: 'tsconfig.json', bundle: true, write: false,
    alias, loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return { css, js: js.outputFiles[0].text };
}

let theme = 'light';
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Project billing' });
const writes = (page: Page) => page.evaluate(() => (window as unknown as { writes: Array<{ what: string; body: unknown }> }).writes);

async function capture(page: Page, name: string) {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.screenshot({ path: `.playwright/billing/${name}-${page.viewportSize()!.width === 390 ? 'phone' : 'desktop'}-${theme}.png` });
}
async function open(page: Page, state: string) {
  await page.goto('/?' + state, { waitUntil: 'domcontentloaded' });
}
async function openWindow(page: Page, state: string, button = 'Edit how this project bills') {
  await open(page, state);
  await page.getByRole('button', { name: button, exact: true }).click();
  await dialog(page).waitFor();
}

async function cards(page: Page) {
  for (const [state, text] of [
    ['hours', '$150/hr, drafted on the 1st and 16th'], ['mix', '$12,000, $4,000 left to invoice'], ['fee', '$2,000 on the 1st'],
    ['new', 'Not billed. Time on it is internal.'], ['reader&mix', '$150/hr'], ['hours&warn', 'rate'], ['hours&run-failed', 'fail'], ['closed&hours', 'Hours'],
    ['mix&budget&foreign', '$12,000, $4,000 left to invoice'],
  ]) {
    await open(page, state);
    await page.getByText(text, { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: /^(Edit how|Set up billing)/ }).count(), state.startsWith('reader') ? 0 : 1, state);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), state + ' scrolls sideways');
    await capture(page, 'card-' + state.replace('&', '-'));
  }
  await open(page, 'home&hours');
  await page.waitForTimeout(300);
  assert.equal(await page.getByText('How this project bills').count(), 0, 'The home project shows no billing setup');
  assert.equal(await page.getByText('Invoiced, unpaid').count(), 1, 'Its totals stand alone');
  await open(page, 'loading&hours');
  await page.waitForTimeout(300);
  await capture(page, 'card-loading');
  await open(page, 'failed&hours');
  const retry = page.getByRole('button', { name: /try again|retry/i });
  await retry.waitFor();
  await capture(page, 'card-failed');
  await page.evaluate(() => performance.mark('recover'));
  await retry.click();
  await page.getByText('$150/hr').waitFor();
}

async function windows(page: Page) {
  await openWindow(page, 'mix');
  await dialog(page).getByText('What bills next').waitFor();
  await page.waitForTimeout(500);
  await capture(page, 'window-mix');
  await dialog(page).getByText('What bills next').scrollIntoViewIfNeeded();
  await capture(page, 'window-mix-end');
  await dialog(page).getByRole('button', { name: 'More options' }).click();
  await dialog(page).getByRole('button', { name: 'More options' }).scrollIntoViewIfNeeded();
  await capture(page, 'window-more-options');
  await openWindow(page, 'new', 'Set up billing');
  await capture(page, 'window-new');
  await dialog(page).getByRole('switch', { name: 'Bill a client for this project' }).click();
  await capture(page, 'window-new-on');
  await dialog(page).getByRole('switch', { name: 'Regular fee' }).click();
  await page.waitForTimeout(200);
  await capture(page, 'window-fee-editor');
  await openWindow(page, 'demo&mix');
  await capture(page, 'window-demo');
}

async function saves(page: Page) {
  const bills = dialog(page).getByRole('switch', { name: 'Bill a client for this project' });
  const save = dialog(page).getByRole('button', { name: 'Save billing' });
  // Billing off says what happens, saves that alone, and shows at once.
  await openWindow(page, 'hours');
  await bills.click();
  await dialog(page).getByText('Drafts stop. Rates and fees are kept.').waitFor();
  await capture(page, 'window-off');
  await save.click();
  await page.getByText('Not billed. Time on it is internal.').waitFor({ timeout: 250 });
  await page.waitForTimeout(500);
  assert.deepEqual(await writes(page), [{ what: 'project', body: { bills_client: false } }]);
  // Refused: the card is back as it was and the window returns with the edit and the reason.
  await openWindow(page, 'hours&refuse=project');
  await bills.click();
  await save.click();
  await dialog(page).getByRole('alert').waitFor();
  await page.getByText('$150/hr').first().waitFor();
  assert.equal(await bills.getAttribute('aria-checked'), 'false', 'The refused edit is kept');
  await capture(page, 'window-refused');
  // Partly refused: only what failed is sent again.
  await openWindow(page, 'hours&refuse=plan');
  await dialog(page).getByLabel('Bill to email').fill('new@example.test');
  await dialog(page).getByRole('combobox', { name: 'Payment terms' }).click();
  await page.getByRole('option').first().click();
  await save.click();
  await dialog(page).getByRole('alert').waitFor();
  await capture(page, 'window-partly-refused');
  const first = await writes(page);
  assert.deepEqual(first.map((write) => write.what).sort(), ['project', 'save_project_billing_plan']);
  await page.evaluate(() => performance.mark('allow'));
  await save.click();
  await dialog(page).waitFor({ state: 'hidden' });
  await page.waitForTimeout(500);
  assert.deepEqual((await writes(page)).slice(first.length).map((write) => write.what), ['save_project_billing_plan']);
  // Edits are not lost to a stray Escape.
  await openWindow(page, 'hours');
  await dialog(page).getByLabel('Bill to email').fill('new@example.test');
  await page.keyboard.press('Escape');
  await page.getByText(/discard/i).first().waitFor();
  await capture(page, 'window-discard');
}

async function firstProjects(page: Page) {
  await page.goto('/welcome', { waitUntil: 'domcontentloaded' });
  const names = page.getByRole('textbox');
  const next = page.getByRole('button', { name: 'Continue' });
  await names.first().waitFor();
  assert.equal(await page.getByRole('combobox', { name: 'Billing' }).count(), 0, 'Billing is asked once a project has a name');
  await names.first().fill('Harbor');
  await page.getByRole('combobox', { name: 'Billing' }).click();
  await page.getByRole('option', { name: 'A regular fee' }).click();
  await next.click();
  await page.waitForTimeout(200);
  assert.deepEqual(await writes(page), [], 'A fee without an amount creates nothing');
  await capture(page, 'first-projects');
  await page.getByLabel('Monthly fee').fill('2000');
  await next.click();
  await page.waitForFunction(() => document.title === 'next');
  const made = await writes(page) as Array<{ what: string; body: Record<string, never> }>;
  assert.deepEqual(made.map((write) => write.what), ['create', 'save_project_retainer']);
  assert.equal(made[0].body.bills_client, true);
}

async function time(page: Page) {
  const at = async (state: string) => {
    await page.goto('/time?' + state, { waitUntil: 'domcontentloaded' });
    await page.getByRole('region', { name: 'Sessions' }).or(page.getByText('No sessions yet')).first().waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), state + ' scrolls sideways');
  };
  const list = page.getByRole('region', { name: 'Sessions' });
  const row = (words: string) => list.getByRole('button', { name: words }).first();
  // A phone has the likely tasks in the menu, and Resume inside the session.
  const phone = page.viewportSize()!.width < 640;
  const linkFirst = async (within: Locator | Page, words: RegExp) => {
    if (!phone) return within.getByRole('button', { name: new RegExp('^Link ' + words.source) }).click();
    await within.getByRole('button', { name: 'Link a task' }).click();
    await page.getByRole('option', { name: words }).click();
    await page.keyboard.press('Escape');
  };
  const last = async () => (await writes(page)).at(-1);
  for (const state of ['hours', 'hours&people&running&invoiced', 'hours&plain', 'off&plain&no-tasks', 'hours&empty', 'hours&unsaved']) {
    await at(state);
    await capture(page, 'time-' + state.replaceAll('&', '-'));
  }
  await at('viewer&empty');
  assert.equal(await page.getByRole('button').count(), 0, 'Someone who only looks has nothing to press');
  // A session opens to its parts, its tasks and its money.
  await at('hours&invoiced');
  await row('Side by side answers').click();
  await list.getByText('10:28 AM to 12:26 PM').waitFor();
  await list.getByText(/^Not invoiced yet, \$1,20.* at \$150\/hr$/).waitFor();
  await capture(page, 'time-open');
  await list.getByRole('button', { name: /^Unlink Create a help chatbot/ }).click();
  assert.deepEqual(await last(), { what: 'time', body: { id: 't2', task_ids: [] } });
  // A task just finished is among the likely ones.
  await linkFirst(list, /Faster lookups/);
  assert.deepEqual(await last(), { what: 'time', body: { id: 't2', task_ids: ['done'] } });
  await list.getByRole('button', { name: 'Edit', exact: true }).click();
  await page.getByRole('button', { name: 'Save', exact: true }).waitFor();
  await capture(page, 'time-edit');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await row('Side by side answers').getAttribute('aria-expanded'), 'true', 'The row comes back open');
  await row('Side by side answers').click();
  // A task taken off by mistake is one tap away.
  await row('Faster lookups across all clients').click();
  await list.getByRole('button', { name: 'Unlink Faster lookups', exact: true }).click();
  assert.deepEqual(await last(), { what: 'time', body: { id: 't3', task_ids: ['chat'] } });
  await list.getByRole('button', { name: 'Link Faster lookups', exact: true }).click();
  assert.deepEqual(await last(), { what: 'time', body: { id: 't3', task_ids: ['chat', 'done'] } });
  await row('Faster lookups across all clients').click();
  // Time on an invoice keeps its times; its tasks can still change.
  await row('Webinars and contacts').click();
  await list.getByText('On invoice INV-101').waitFor();
  assert.equal(await list.getByRole('button', { name: 'Move to Trash' }).count(), 0, 'Invoiced time cannot be deleted');
  // Before the timer starts: a likely task in one tap, another by search, both sent with the start.
  await at('hours');
  await linkFirst(page, /Create a help chatbot/);
  await page.getByRole('button', { name: 'Link another' }).click();
  await page.getByRole('textbox', { name: 'Search tasks' }).or(page.getByRole('searchbox', { name: 'Search tasks' })).fill('original');
  await capture(page, 'time-link');
  await page.keyboard.press('Enter');
  await page.getByRole('option', { name: 'Faster lookups Done' }).waitFor();
  await capture(page, 'time-menu');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Unlink Collect the original date' }).waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Link another', 'Escape goes back to the button');
  const [tasksAt, startAt] = await Promise.all([page.getByRole('group', { name: 'Linked tasks' }).first().boundingBox(), page.getByRole('button', { name: 'Start timer' }).boundingBox()]);
  assert.equal(tasksAt!.y >= startAt!.y + startAt!.height, !phone, 'The tasks sit under Start, beside it on a phone');
  await page.getByRole('button', { name: 'Start timer' }).click();
  assert.deepEqual(await last(), { what: 'start', body: { description: undefined, taskIds: ['chat', 'dates'] } });
  await page.getByRole('button', { name: 'Pause' }).waitFor();
  await capture(page, 'time-started');
  await at('hours');
  if (phone) await row('No description').click();
  await page.getByRole('button', { name: 'Resume' }).click();
  assert.deepEqual(await last(), { what: 'resume-stopped', body: { id: 't1' } });
  await at('hours');
  await page.getByRole('button', { name: 'Add time' }).click();
  const window = page.getByRole('dialog', { name: 'Add time' });
  await window.getByRole('button', { name: phone ? 'Link a task' : 'Other task' }).click();
  await page.getByRole('option', { name: 'Tidy help article 1', exact: true }).click();
  await capture(page, 'time-add');
  await page.keyboard.press('Escape');
  await window.getByRole('button', { name: 'Unlink Tidy help article 1', exact: true }).waitFor();
}

async function main() {
  const found = findBrowser();
  assert(found.path, 'No browser');
  const files = await assets();
  if (shots) mkdirSync('.playwright/billing', { recursive: true });
  const session = await launch(found.path, origin);
  const { page } = session;
  const errors: string[] = [];
  page.setDefaultTimeout(20_000);
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  try {
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/style.css') return route.fulfill({ contentType: 'text/css', body: files.css });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: files.js });
      const font = url.pathname.match(/media\/([\w.-]+\.woff2)$/)?.[1];
      if (font && app) return route.fulfill({ response: await route.fetch({ url: `${app}/_next/static/media/${font}` }) });
      if (font) return route.fulfill({ contentType: 'font/woff2', path: resolve(built, 'media', font) });
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head>
          <body class="font-sans antialiased bg-surface"><main></main><script src="/app.js"></script></body></html>` });
      return route.abort();
    });
    await page.clock.setFixedTime(new Date('2026-12-25T18:00:00Z'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
    for (theme of ['light', 'dark']) for (const width of [1440, 390]) {
      if (only && only !== `${width}-${theme}`) continue;
      await page.setViewportSize({ width, height: 900 });
      const part = process.argv.find((arg) => arg.startsWith('--part='))?.slice(7);
      for (const [name, scenario] of Object.entries({ cards, windows, saves, firstProjects, time })) {
        if (part && part !== name) continue;
        await scenario(page);
        assert.deepEqual(errors, []);
        console.log('ok', name, width, theme);
      }
    }
  } catch (error) {
    await page.screenshot({ path: '.playwright/billing/stopped.png' }).catch(() => {});
    console.error(errors.join('\n'));
    throw error;
  } finally {
    await session.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
