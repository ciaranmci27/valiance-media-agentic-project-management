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
  await page.screenshot({ path: `.playwright/billing/${name}-${({ 320: 'phone', 390: 'phone', 834: 'tablet' } as Record<number, string>)[page.viewportSize()!.width] ?? 'desktop'}-${theme}.png` });
}
async function open(page: Page, state: string) {
  await page.goto('/?' + state, { waitUntil: 'domcontentloaded' });
}
async function openWindow(page: Page, state: string) {
  await open(page, state);
  await page.getByRole('button', { name: 'Edit how this project bills', exact: true }).click();
  await dialog(page).waitFor();
}

async function cards(page: Page) {
  for (const [state, text] of [
    ['hours', '$150/hr, drafted on the 1st and 16th'], ['mix', '$12,000, $4,000 left to invoice'], ['fee', '$2,000 on the 1st'],
    ['new', 'Not billed. Time tracking is off.'], ['reader&mix', '$150/hr'], ['hours&warn', 'rate'], ['hours&run-failed', 'fail'], ['closed&hours', 'Hours'],
    ['mix&budget&foreign', '$12,000, $4,000 left to invoice'],
  ]) {
    await open(page, state);
    await page.getByText(text, { exact: false }).first().waitFor();
    assert.equal(await page.getByRole('button', { name: /^Edit how/ }).count(), state.startsWith('reader') ? 0 : 1, state);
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
  // No card's contents reach past it.
  const wide = () => dialog(page).evaluate((box) => [...box.querySelectorAll('section')].filter((card) => card.scrollWidth > card.clientWidth).map((card) => card.ariaLabel));
  assert.deepEqual(await wide(), []);
  await capture(page, 'window-mix');
  await dialog(page).getByText('What bills next').scrollIntoViewIfNeeded();
  await capture(page, 'window-mix-end');
  await dialog(page).getByRole('button', { name: 'More options' }).click();
  assert.deepEqual(await wide(), []);
  await dialog(page).getByRole('button', { name: 'More options' }).scrollIntoViewIfNeeded();
  await capture(page, 'window-more-options');
  await dialog(page).getByRole('group', { name: 'Rate schedule' }).scrollIntoViewIfNeeded();
  await capture(page, 'window-rate-schedule');
  // The narrowest screen of each kind still holds every field, and the terms can be read.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width === 390 ? 320 : size.width === 1440 ? 1024 : size.width, height: size.height });
  assert.deepEqual(await wide(), []);
  assert(await dialog(page).getByRole('combobox', { name: 'Payment terms' }).evaluate((field) => [field, ...field.querySelectorAll('*')].every((part) => part.scrollWidth <= part.clientWidth + 1 || !part.clientWidth)), 'Payment terms are cut');
  await capture(page, 'window-narrow');
  // Nor is anything cut in the settings with the most beside each other, at either width.
  const choose = async (field: string, option: string) => {
    await dialog(page).getByRole('combobox', { name: field }).click();
    await page.getByRole('option', { name: option }).click();
  };
  const cut = () => dialog(page).evaluate((box) => [...box.querySelectorAll('input, button, button *')]
    .filter((part) => part.clientWidth && part.scrollWidth > part.clientWidth + 1 && getComputedStyle(part).overflowX !== 'visible')
    .map((part) => (part as HTMLInputElement).value || part.textContent));
  for (const width of [page.viewportSize()!.width, size.width]) {
    await page.setViewportSize({ width, height: size.height });
    await choose('When drafts are made', 'On set days');
    assert.deepEqual(await cut(), [], `set days at ${width}`);
    await choose('When drafts are made', 'Every few weeks');
    const first = dialog(page).getByRole('combobox', { name: 'First draft' });
    if (width !== size.width) {
      await first.click();
      await page.getByRole('dialog', { name: 'Date picker' }).getByRole('button', { name: 'Next month' }).click();
      await page.getByRole('dialog', { name: 'Date picker' }).getByRole('gridcell').or(page.getByRole('grid').getByRole('button')).filter({ hasText: /^28$/ }).last().click();
    }
    await first.scrollIntoViewIfNeeded();
    assert.deepEqual(await cut(), [], `every few weeks at ${width}`);
    await capture(page, `window-weeks-${width}`);
    await choose('When drafts are made', 'At a set amount');
    await choose('Each draft holds', 'Up to an hours limit');
    assert.deepEqual(await cut(), [], `hours limit at ${width}`);
    await capture(page, `window-limit-${width}`);
    await choose('Each draft holds', 'All unbilled hours');
  }
  await page.setViewportSize(size);
  // A fee's skipped month and the one due come first; older months wait.
  await openWindow(page, 'fee&history');
  const fee = dialog(page).getByRole('region', { name: 'Regular fee' });
  await fee.getByText('Due', { exact: true }).waitFor();
  assert.equal(await fee.getByRole('button', { name: 'Generate now' }).count(), 2);
  assert.match((await fee.locator('ul ul li').allInnerTexts()).join(), /^Nov 2026[\s\S]*Aug 2026[\s\S]*Oct 2026[\s\S]*Sep 2026/);
  await fee.getByRole('button', { name: /^Show 2 more months/ }).click();
  assert.equal(await fee.getByRole('button', { name: /^Show/ }).count(), 0);
  await capture(page, 'window-fee');
  await fee.getByRole('button', { name: 'Edit' }).click();
  await fee.getByRole('button', { name: 'Advanced' }).click();
  await capture(page, 'window-fee-edit');
  await openWindow(page, 'new');
  await capture(page, 'window-new');
  // A project nobody is billed for still tracks time and has a budget.
  await dialog(page).getByRole('switch', { name: 'Budget' }).click();
  await capture(page, 'window-new-budget');
  await dialog(page).getByRole('switch', { name: 'Budget' }).click();
  await dialog(page).getByRole('switch', { name: 'Bill a client for this project' }).click();
  await capture(page, 'window-new-on');
  await dialog(page).getByRole('switch', { name: 'Regular fee' }).click();
  await page.waitForTimeout(200);
  await capture(page, 'window-fee-editor');
  await dialog(page).getByRole('button', { name: 'Add a fee' }).click();
  await capture(page, 'window-fee-new');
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
  await page.getByText('Not billed. Time on it is non-billable.').waitFor({ timeout: 250 });
  await page.waitForTimeout(500);
  assert.deepEqual(await writes(page), [{ what: 'project', body: { bills_client: false } }]);
  // What new time starts as sits by the rate and saves alone.
  await openWindow(page, 'hours');
  const starts = dialog(page).getByRole('group', { name: 'New time starts as' });
  assert.equal(await starts.getByRole('button', { name: 'Billable', exact: true }).getAttribute('aria-pressed'), 'true');
  const [track, rate] = [await starts.boundingBox(), await dialog(page).getByRole('spinbutton', { name: 'Client rate per hour' }).locator('xpath=ancestor::div[contains(@class,"border")][1]').boundingBox()];
  assert.equal(Math.round(track!.height), Math.round(rate!.height), 'As tall as the rate');
  await starts.getByRole('button', { name: 'Non-billable' }).click();
  await capture(page, 'window-starts-as');
  await save.click();
  await page.waitForTimeout(300);
  assert.deepEqual(await writes(page), [{ what: 'project', body: { default_work_type: 'internal' } }]);
  // Time tracking and the budget need no client, and a budget asks for its number.
  await openWindow(page, 'new');
  await dialog(page).getByRole('switch', { name: 'Track time' }).click();
  await dialog(page).getByRole('switch', { name: 'Budget' }).click();
  await save.click();
  await dialog(page).getByText('Enter the budget.').waitFor();
  assert.deepEqual(await writes(page), []);
  await dialog(page).getByRole('combobox', { name: 'Counted in' }).click();
  await page.getByRole('option', { name: 'Hours' }).click();
  await dialog(page).getByLabel('Budget hours').fill('1200');
  await capture(page, 'window-budget');
  await save.click();
  await page.getByText('Not billed. Time on it is non-billable.').waitFor({ timeout: 250 });
  await page.waitForTimeout(500);
  assert.deepEqual(await writes(page), [{ what: 'project', body: { time_tracking_enabled: true, hourly_tracking: true, budget_type: 'hours', budget_value: 1200 } }]);
  // A saved budget shows with its past ones, and turning it off clears it.
  await openWindow(page, 'mix&budget');
  await dialog(page).getByRole('button', { name: 'View budget history' }).click();
  await dialog(page).getByText('$15,000').first().waitFor();
  await dialog(page).getByRole('button', { name: 'Hide budget history' }).scrollIntoViewIfNeeded();
  await capture(page, 'window-budget-history');
  await dialog(page).getByRole('switch', { name: 'Budget' }).click();
  await save.click();
  await page.waitForTimeout(500);
  assert.deepEqual(await writes(page), [{ what: 'project', body: { budget_type: null, budget_value: null } }]);
  // Hours that are billed are tracked, so there is no switch for it.
  await openWindow(page, 'hours');
  assert.equal(await dialog(page).getByRole('switch', { name: 'Track time' }).count(), 0);
  await dialog(page).getByRole('switch', { name: 'Tracked hours' }).click();
  await dialog(page).getByRole('switch', { name: 'Track time' }).waitFor();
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
  // Deleting time asks first and names what goes; the answer leaves focus where the person was.
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || '');
  const count = async () => (await writes(page)).length;
  const asks = page.getByRole('dialog', { name: 'Move this time entry to Trash?' });
  await at('hours&people');
  await row('Faster lookups across all clients').click();
  const before = await count();
  await list.getByRole('button', { name: 'Move to Trash' }).click();
  await asks.getByText('7h on Wed, Dec 23, 11:00 AM to 6:00 PM.').waitFor();
  await capture(page, 'time-trash');
  await asks.getByRole('button', { name: 'Cancel' }).click();
  await asks.waitFor({ state: 'detached' });
  assert.equal(await count(), before, 'Cancel deletes nothing');
  assert.equal(await focused(), 'Move to Trash', 'Cancel goes back to the button');
  await page.keyboard.press('Enter');
  await asks.getByRole('button', { name: 'Move to Trash' }).click();
  await row('Faster lookups across all clients').waitFor({ state: 'detached' });
  assert.deepEqual(await last(), { what: 'trash', body: { id: 't3' } });
  await page.getByRole('button', { name: 'Undo' }).waitFor();
  assert.match(await focused(), /Planning call for the new year/, 'Focus goes to the session after it');
  await row('Checked the staff list').click();
  await list.getByRole('button', { name: 'Move to Trash' }).click();
  await asks.getByText('1h on Thu, Dec 24, 9:00 AM to 10:00 AM, by Sam.').waitFor();
  // The only one the search found: with the list gone, focus goes to the control before it.
  await at('hours');
  await page.getByRole('searchbox', { name: 'Search sessions' }).fill('Faster lookups across');
  await row('Faster lookups across all clients').click();
  await list.getByRole('button', { name: 'Move to Trash' }).click();
  await asks.getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByText('No sessions match.').waitFor();
  assert.equal(await focused(), 'Add time');
  // Time that was never saved is nowhere else, so letting it go asks too, without a promise to restore it.
  await at('hours&unsaved');
  await list.getByRole('button', { name: 'Discard' }).click();
  const discards = page.getByRole('dialog', { name: 'Discard this time entry?' });
  await discards.getByText('1h 15m on Tue, Dec 22, 2:00 PM to 3:15 PM. It was never saved, so this cannot be undone.').waitFor();
  assert.equal(await discards.getByText(/Trash/).count(), 0);
  await capture(page, 'time-discard');
  assert.equal(await count(), 0);
  await discards.getByRole('button', { name: 'Discard' }).click();
  await row('Planning call for the new year').waitFor({ state: 'detached' });
  assert.deepEqual(await last(), { what: 'discard', body: { id: 't4' } });
  assert.match(await focused(), /Collect the original date/);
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
  if (phone) {
    // The clock leads with its two buttons on its row; when it started opens to its parts, and the kind of time is one menu.
    await at('hours&running');
    const [clock, stop] = await Promise.all([page.getByRole('timer').first().boundingBox(), page.getByRole('button', { name: 'Stop', exact: true }).boundingBox()]);
    assert(stop!.y < clock!.y + clock!.height && stop!.y + stop!.height > clock!.y, 'Stop sits beside the clock');
    assert.equal(await page.getByRole('list', { name: 'Worked' }).count(), 0);
    await page.getByRole('button', { name: /^Started .*, 2 parts$/ }).click();
    await page.getByRole('list', { name: 'Worked' }).waitFor();
    await capture(page, 'time-parts');
    // A part is a full-width line; tapping it opens its two times, inside the card.
    const worked = page.getByRole('list', { name: 'Worked' });
    await worked.getByRole('button', { name: /^Edit times, / }).first().click();
    await worked.getByRole('button', { name: 'Remove', exact: true }).waitFor();
    const [box, saveBox] = await Promise.all([worked.boundingBox(), worked.getByRole('button', { name: 'Save', exact: true }).boundingBox()]);
    assert(saveBox!.x + saveBox!.width <= box!.x + box!.width, 'The times and their buttons fit the card');
    await capture(page, 'time-part-edit');
    await worked.getByRole('button', { name: 'Cancel', exact: true }).click();
    // Save hands the parts over; taking the first off ends the edit, so the next one never opens in its place.
    const parts = async () => ((await last())!.body as unknown as { segments: Array<{ start: string; end: string | null }> }).segments;
    await worked.getByRole('button', { name: /^Edit times, / }).first().click();
    await worked.getByRole('button', { name: 'Save', exact: true }).click();
    await worked.getByRole('button', { name: 'Save', exact: true }).waitFor({ state: 'detached' });
    assert.equal((await parts()).length, 2);
    await worked.getByRole('button', { name: /^Edit times, / }).first().click();
    await worked.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('dialog', { name: 'Remove stretch?' }).getByRole('button', { name: 'Remove', exact: true }).click();
    await worked.getByRole('button', { name: /^Edit start, .* to now$/ }).waitFor();
    assert.deepEqual((await parts()).map((part) => part.end), [null]);
    const kind = page.getByRole('button', { name: 'Kind of time: Billable' });
    assert((await kind.boundingBox())!.y >= stop!.y + stop!.height + 4, 'The kind of time keeps clear of Stop');
    await kind.click();
    await page.getByRole('menuitemradio', { name: 'Non-billable' }).click();
    await page.getByRole('menu').waitFor({ state: 'detached' });
    assert.deepEqual(await last(), { what: 'time', body: { id: 'now', work_type: 'internal' } });
    await page.getByRole('button', { name: 'Kind of time: Non-billable' }).waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'The timer fits the width');
  }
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

/** On a phone, one line at the top has a timer with its controls and counts the others, which it opens. Each button acts on its own. */
async function timers(page: Page) {
  const phone = page.viewportSize()!.width < 1024;
  const at = async (state: string) => {
    await page.goto('/timers?' + state, { waitUntil: 'domcontentloaded' });
    return page.getByRole('region', { name: /^Your timers?$/ }).locator('visible=true');
  };
  const names = (region: Locator) => region.getByRole('link').evaluateAll((links) => links.map((link) => link.querySelector('.text-sm')!.textContent));
  const last = async () => (await writes(page)).at(-1);

  if (phone) {
    let region = await at('timers=4&rested&old');
    await region.waitFor();
    const order = ['Bakery ordering site', 'Museum tour app', 'Clinic intake forms and appointment reminders', 'Studio rebrand', 'Warehouse labels'];
    assert.deepEqual(await names(region), order.slice(0, 1), 'The newest that runs, not the newer paused one');
    await capture(page, 'timers');
    // Its own controls work without opening the rest, and pausing keeps it in the line.
    await region.getByRole('button', { name: 'Pause Bakery ordering site', exact: true }).click();
    assert.deepEqual(await last(), { what: 'pause', body: { id: 'open1' } });
    await region.getByRole('button', { name: 'Resume Bakery ordering site', exact: true }).click();
    assert.deepEqual(await names(region), order.slice(0, 1));
    await region.getByRole('button', { name: '3 other timers running, 1 paused', expanded: false }).click();
    assert.deepEqual(await names(region), order, 'Then newest first; a timer paused another day stays out');
    await capture(page, 'timers-all');
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'It fits the width');
    // Pausing one leaves the others running and every row where it was.
    const row = (name: string) => region.getByRole('listitem').filter({ hasText: name });
    await row('Clinic intake').getByRole('button', { name: 'Pause Clinic intake forms and appointment reminders', exact: true }).click();
    assert.deepEqual(await last(), { what: 'pause', body: { id: 'open2' } });
    await row('Clinic intake').getByRole('button', { name: /^Resume/ }).waitFor();
    assert.deepEqual(await names(region), order);
    assert.equal(await region.getByRole('button', { name: /^Pause/ }).count(), 3);
    await row('Museum').getByRole('button', { name: /^Resume/ }).click();
    assert.deepEqual(await last(), { what: 'resume', body: { id: 'rested' } });
    await row('Studio').getByRole('button', { name: /^Stop/ }).focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await last(), { what: 'stop', body: { id: 'open3' } });
    assert.deepEqual(await names(region), order.filter((name) => name !== 'Studio rebrand'));
    const focused = () => page.evaluate(() => document.activeElement?.textContent ?? '');
    await page.waitForFunction(() => document.activeElement !== document.body);
    assert.match(await focused(), /^Warehouse labels/, 'Focus goes to the row in its place');
    await region.getByRole('button', { name: '2 other timers running, 1 paused', expanded: true }).click();
    assert.deepEqual(await names(region), order.slice(0, 1));
    // Stopping the one in the line brings up the next that runs.
    await region.getByRole('button', { name: 'Stop Bakery ordering site', exact: true }).click();
    await region.getByRole('link', { name: /^Museum tour app/ }).waitFor();
    await region.getByRole('button', { name: '1 other timer running, 1 paused' }).waitFor();

    // Stop brings another timer to the same place: the second half of a double tap goes to nobody, by touch, mouse or keyboard.
    const middle = async (name: string) => {
      const box = (await region.getByRole('button', { name, exact: true }).boundingBox())!;
      return [box.x + box.width / 2, box.y + box.height / 2] as const;
    };
    const stops = async () => (await writes(page)).map((write) => `${write.what} ${(write.body as { id: string }).id}`);
    const touch = await page.context().newCDPSession(page);
    const twice = {
      touch: async (name: string) => {
        const [x, y] = await middle(name);
        for (let tap = 0; tap < 2; tap += 1) {
          await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
          await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        }
        await page.waitForTimeout(100);
      },
      mouse: async (name: string) => { const [x, y] = await middle(name); await page.mouse.dblclick(x, y, { delay: 40 }); },
      keyboard: async (name: string) => {
        await region.getByRole('button', { name, exact: true }).focus();
        await page.keyboard.press('Enter');
        await page.waitForFunction(() => document.activeElement?.tagName === 'A');
        await page.keyboard.press('Enter');
      },
    };
    for (const [how, press] of Object.entries(twice)) {
      region = await at('timers=4');
      await press('Stop Bakery ordering site');
      assert.deepEqual(await stops(), ['stop open1'], `${how}: only the timer in the line stops`);
      assert.equal(new URL(page.url()).pathname, '/timers', `${how}: and the next one does not open its project`);
      // A moment later the same place is the next timer's.
      await page.waitForTimeout(600);
      await region.getByRole('button', { name: /^Stop Clinic intake/ }).click();
      assert.deepEqual(await stops(), ['stop open1', 'stop open2'], how);

      region = await at('timers=4');
      await region.getByRole('button', { name: '3 other timers running' }).click();
      await press('Stop Clinic intake forms and appointment reminders');
      assert.deepEqual(await stops(), ['stop open2'], `${how}: in the opened list too`);
      // The rows above did not move, so they answer at once.
      await region.getByRole('button', { name: 'Pause Bakery ordering site', exact: true }).click();
      assert.deepEqual(await stops(), ['stop open2', 'pause open1'], how);
    }
    // Enter held down on Stop presses once, however long it is held.
    region = await at('timers=4');
    await region.getByRole('button', { name: 'Stop Bakery ordering site', exact: true }).focus();
    await page.keyboard.down('Enter');
    await page.waitForTimeout(600);
    await page.keyboard.down('Enter');
    await page.keyboard.up('Enter');
    await page.waitForTimeout(200);
    assert.equal(new URL(page.url()).pathname, '/timers', 'A held Enter does not open the next project');
    assert.deepEqual(await stops(), ['stop open1']);
    // Pausing moves nothing, so another timer can be paused right after.
    region = await at('timers=4');
    await region.getByRole('button', { name: '3 other timers running' }).click();
    for (const name of ['Bakery ordering site', 'Studio rebrand', 'Warehouse labels']) await region.getByRole('button', { name: `Pause ${name}`, exact: true }).click();
    assert.deepEqual(await stops(), ['pause open1', 'pause open3', 'pause open4']);
    // Held to one timer with two left running: pausing one brings the other to its place.
    region = await at('one-timer&timers=2');
    await twice.mouse('Pause Bakery ordering site');
    assert.deepEqual(await stops(), ['pause open1']);

    // The closed line says when one is likely forgotten.
    region = await at('timers=4&forgotten');
    await region.getByRole('button', { name: '4 other timers running, 1 over 8 hours' }).click();
    await capture(page, 'timers-forgotten');
    await region.getByRole('button', { name: 'Stop at a time, Museum tour app' }).click();
    const ending = page.getByRole('dialog', { name: 'Stop timer' });
    await ending.getByText('Set when you finished on Museum tour app.').waitFor();
    await capture(page, 'timers-stop-at');
    await ending.getByRole('combobox', { name: 'Finished at' }).click();
    await page.getByRole('dialog', { name: 'Time picker' }).getByRole('button', { name: '9:00 AM' }).click();
    await ending.getByRole('heading', { name: 'Stop timer' }).click();
    await ending.getByText('Saves 8h 30m').waitFor();
    await ending.getByRole('button', { name: 'Stop timer' }).click();
    assert.deepEqual(await last(), { what: 'stop-at', body: { id: 'forgotten' } });
    await page.waitForFunction(() => !!document.activeElement?.closest('[role=region]'));

    region = await at('old');
    assert.deepEqual(await names(region), ['Old archive'], 'With nothing else, the last one paused can still go on');
    region = await at('one-timer&timers=1&rested');
    assert.deepEqual(await names(region), ['Bakery ordering site'], 'Held to one timer: only that one');
    await capture(page, 'timers-one');
    assert.equal(await region.getByRole('button', { name: /other timer/ }).count(), 0);
    assert.equal(await (await at('')).count(), 0);

    // The line does not change on the Time tab of a project with a timer.
    await page.goto('/projects/p1?tab=time&timers=3', { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name: '2 other timers running' }).waitFor();
  }

  // On the Time tab, Start and Stop share a corner: a double click does one of them.
  for (const [state, name, wrote] of [['hours', 'Start timer', 'start'], ['hours&running', 'Stop', 'stop']]) {
    await page.goto('/time?' + state, { waitUntil: 'domcontentloaded' });
    await page.getByRole('button', { name, exact: true }).dblclick();
    assert.deepEqual((await writes(page)).map((write) => write.what), [wrote], `${name} twice`);
    await page.waitForTimeout(600);
    await page.getByRole('button', { name: wrote === 'start' ? 'Stop' : 'Start timer', exact: true }).click();
    assert.deepEqual((await writes(page)).map((write) => write.what), [wrote, wrote === 'start' ? 'stop' : 'start'], 'A moment later the other one works');
  }

  // The Time tab says that starting pauses the other one only when it will.
  const pauses = page.getByText('Your timer runs on Bakery ordering site. Starting here pauses it.');
  await page.goto('/time?hours&one-timer&timers=1', { waitUntil: 'domcontentloaded' });
  await pauses.waitFor();
  await page.goto('/time?hours&timers=1', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Start timer' }).waitFor();
  assert.equal(await pauses.count(), 0);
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
    for (theme of ['light', 'dark']) for (const width of [1440, 834, 390]) {
      if (only && only !== `${width}-${theme}`) continue;
      await page.setViewportSize({ width, height: 900 });
      const part = process.argv.find((arg) => arg.startsWith('--part='))?.slice(7);
      for (const [name, scenario] of Object.entries({ cards, windows, saves, firstProjects, time, timers })) {
        if (part && part !== name) continue;
        if (width === 834 && name !== 'windows') continue;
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
