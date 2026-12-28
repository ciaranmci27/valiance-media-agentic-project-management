/** tsx --tsconfig tsconfig.mcp-test.json scripts/e2e/template-editor.ts [--static=dir] [--screenshots] [--only=390-dark] [--scenario=steps]
 * A template's own page over a small in-memory server that checks and saves as the real one does: saving by itself
 * while someone types, two people at once, schedules a change would stop or leave unable to run, someone who may not change it, leaving with
 * edits, the steps by keyboard, drag and touch widths, and what is started from it and from its group (slow, failed,
 * empty, page by page, and for someone who may not change it). Needs the CSS of a build. No account, no database. */
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { build } from 'esbuild';
import type { Page, Route } from 'playwright-core';
import { findBrowser, launch } from './browser';
import { demoTaskTemplates } from '../../src/lib/demo-data';
import { countRuns, runMatches, type TemplateRunFilter, type TemplateRunRow } from '../../src/lib/template-run-list';
import { localRunPreview, localTemplateIssues } from '../../src/lib/template-ui';

const origin = 'http://template.test';
const built = process.argv.find((arg) => arg.startsWith('--static='))?.slice(9) || '.next/static';
const shots = process.argv.includes('--screenshots');
const LAUNCH = demoTaskTemplates.find((t) => t.name === 'Product launch')!;
let theme = 'light';
const GROUP = '97097097-0001-4000-8000-000000000009';
const REPORT = { runs: 3, late_runs: 1, lost: 5, won_back: 1, corrected: 0, later: 4, paused: 1, complete: true,
  by_reason: [{ kind: 'reason', id: 'r1', name: 'Waiting on a supplier', days: 3, delays: 1, runs: Array.from({ length: 5 }, (_, i) => ({ id: `w${i}`, name: `Work ${i}`, days: i ? 0 : 3 })) }, { kind: 'none', id: null, name: null, days: 2, delays: 1, runs: [{ id: 'w1', name: 'Work 1', days: 2 }] }],
  by_waiting: [{ kind: 'waiting', id: null, name: 'Kiln Co', days: 5, delays: 2, runs: [{ id: 'w0', name: 'Work 0', days: 5 }] }] };
/** Started work, the longest names first. */
const work = (n: number): TemplateRunRow[] => Array.from({ length: n }, (_, i) => ({
  id: `aaaaaaaa-0000-4000-8000-${String(i).padStart(12, '0')}`, name: i ? `Work ${i}` : 'A launch with a name that goes on far longer than anybody would like it to', template: { id: LAUNCH.id, name: LAUNCH.name, version: 3 },
  project_id: 'c3c3c3c3-0001-4000-8000-000000000001', project_name: 'Crest', section: null, owner: null, run_by: null, via: 'app', created_at: '2031-01-01', status: (['late', 'on_time', 'needs_date', 'paused'] as const)[i % 4],
  finish: { original: '2031-03-07', date: i % 4 ? '2031-03-07' : '2031-03-12', days_late: i % 4 ? 0 : 3, open: false }, next: i === 1 ? null : { task_id: `t${i}`, title: `Step ${i}`, due_date: '2031-02-01', overdue: i % 8 === 2, delayed: i % 8 === 6, ready: true, assignee_ids: [] },
  steps: { done: 1, total: 4 }, can_change_dates: i !== 1, can_change_people: i !== 1,
}));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a template as JSON, changed field by field
type Loose = any;
type Server = { template: Loose; saves: Loose[]; asked: number; /** Someone else's save, made just before ours lands. */ theirs: ((t: Loose) => Loose) | null; stops: Loose; atRisk: (doc: Loose) => Loose; refuse: Loose; down?: boolean; autosaved?: boolean; slow: number; checkSlow: number;
  runs: TemplateRunRow[]; report: Loose; groups: Loose[]; /** Paths that fail, and how long each answer takes. */ broken: RegExp | null; wait: number; groupSaves: string[] };
let server: Server;
const fresh = (more: Partial<Server> = {}): Server => ({
  template: { ...structuredClone(LAUNCH), can_edit: true, version: 3 }, saves: [], asked: 0, theirs: null, stops: null, atRisk: () => null, refuse: null, slow: 0, checkSlow: 0, runs: [], report: REPORT, groups: [{ id: GROUP, name: 'Launches', template_count: 1, in_use: 30, created_at: '', updated_at: '' }], broken: null, wait: 0, groupSaves: [], ...more,
});

async function api(route: Route, url: URL) {
  const method = route.request().method();
  const body = method === 'GET' ? null : route.request().postDataJSON();
  const ok = (data: unknown, status = 200) => route.fulfill({ status, json: { success: true, data } });
  const no = (status: number, message: string, details: unknown) => route.fulfill({ status, json: { success: false, error: { code: 'CONFLICT', message, details } } });
  const path = url.pathname.replace('/api/workspace', '');
  if (server.wait && method === 'GET') await new Promise((done) => setTimeout(done, server.wait));
  if (server.broken?.test(path)) return no(503, 'Try again', null);
  if (path === '/template-groups') return ok(server.groups);
  if (path === '/task-templates' && method === 'GET') return ok({ templates: [server.template], meta: { total: 1 } });
  if (path.endsWith('/group')) { server.groupSaves.push(JSON.stringify(body)); server.template.group = body.group_id && { id: GROUP, name: 'Launches' }; return ok({}); }
  if (path === '/task-templates/runs') {
    const status = url.searchParams.get('status') as TemplateRunFilter;
    const [page, limit] = ['page', 'limit'].map((key) => Number(url.searchParams.get(key)));
    const rows = server.runs.filter((row) => runMatches(row, status));
    return ok({ runs: rows.slice((page - 1) * limit, page * limit), counts: countRuns(server.runs, 0), complete: true, meta: { total: rows.length } });
  }
  if (path === '/delays/report') return ok(url.searchParams.get('status') === 'finished' ? { ...REPORT, runs: 0, late_runs: 0, lost: 0, won_back: 0, later: 0, by_reason: [], by_waiting: [] } : server.report);
  if (path === '/task-templates/validate') {
    server.asked += 1;
    if (server.checkSlow) await new Promise((done) => setTimeout(done, server.checkSlow));
    const errors = localTemplateIssues(body.template);
    return ok({ valid: !errors.length, errors, can_save: true, stops_schedules: body.template.project_id ? server.stops : null, schedules_at_risk: server.atRisk(body.template) });
  }
  if (path === `/task-templates/${LAUNCH.id}`) {
    if (method === 'GET') return ok(server.template);
    if (server.slow) await new Promise((done) => setTimeout(done, server.slow));
    if (server.down) return no(503, 'Try again in a moment', null);
    if (server.refuse) return no(422, server.refuse.message, { errors: server.refuse.errors });
    if (server.theirs) { server.template = { ...server.theirs(server.template), version: server.template.version + 1, updated_by_name: 'Maya Chen' }; server.theirs = null; }
    if (body.expected_version !== server.template.version) return no(409, 'It changed', { reason: 'template_changed', current: server.template });
    const { expected_version, autosave, ...doc } = body;
    server.autosaved = autosave;
    server.saves.push({ expected_version, ...doc });
    // The server gives a new subtask its key.
    let made = 0;
    server.template = { ...server.template, ...doc, items: doc.items.map((step: Loose) => ({ ...step, subtasks: (step.subtasks ?? []).map((sub: Loose) => ({ ...sub, key: sub.key ?? `sub-${++made}` })) })), version: server.template.version + 1 };
    return ok(server.template);
  }
  if (path === '/task-templates' && method === 'POST') { server.saves.push(body); return ok({ ...server.template, ...body, id: LAUNCH.id, version: 1 }, 201); }
  if (path.endsWith('/preview')) return ok(localRunPreview(server.template, body, { runnerId: null, today: '2031-01-06', projectName: 'Crest', nameOf: () => null }));
  if (path === '/working-days') return ok({ ready: true, calendar: null });
  if (/\/(runs|versions|schedules|drafts)$/.test(path)) return ok(path.endsWith('versions') ? { rows: [{ version: server.template.version, current: true, name: server.template.name, item_count: 6, task_count: 6, saved_by: null, saved_by_name: 'Maya Chen', saved_at: '2031-01-02T10:00:00Z' }, { version: 1, current: false, name: 'Launch', item_count: 4, task_count: 4, saved_by: null, saved_by_name: 'Maya Chen', saved_at: '2031-01-01T10:00:00Z' }], meta: { total: 2 } } : path.endsWith('runs') ? { runs: [], meta: { total: 0 } } : { schedules: [], drafts: [], meta: { total: 0 } });
  return ok([]);
}

async function assets() {
  const css = (await readdir(built, { recursive: true })).filter((path) => path.endsWith('.css'));
  const style = (await Promise.all(css.map((file) => readFile(resolve(built, file), 'utf8')))).join('\n');
  assert(style.includes('.glass-card'), 'Build PM first');
  const providers = resolve(__dirname, 'template-fixture/providers.ts');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store', '@/lib/supabase/client',
    '@/components/layout/TimeZoneSync', 'next/navigation'].map((name) => [name, providers]));
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ entryPoints: [resolve(__dirname, 'template-fixture/page.tsx')], tsconfig: 'tsconfig.json', bundle: true, write: false,
    alias, loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return { style, js: js.outputFiles[0].text };
}

const width = (page: Page) => page.viewportSize()!.width;
async function capture(page: Page, name: string, fullPage = false) {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await page.waitForTimeout(150);
  await page.screenshot({ path: `.playwright/template/${name}-${width(page)}-${theme}.png`, fullPage });
}
const fits = async (page: Page, what: string) => { const over = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth); assert(over <= 0, `${what} is ${over}px too wide`); };
const open = async (page: Page, tab: string, more: Partial<Server> = {}, query = '') => {
  server = fresh(more);
  await page.goto(`/templates/${LAUNCH.id}?tab=${tab}${query}`);
  await page.getByRole('heading', { name: server.template.name, exact: true }).waitFor();
};
/** Nothing to press, ever: no bar, no Save. */
const noBar = async (page: Page) => assert.equal(await page.getByRole('button', { name: /^(Save|Discard|Saving)/ }).count() + await page.getByRole('group', { name: 'Save' }).count(), 0, 'Nothing to press to save');
/** Longer than a save waits for typing to stop. */
const pause = (page: Page) => page.waitForTimeout(1000);
const last = () => server.saves.at(-1);
/** Waits until what was saved last is this: how many saves it took is up to how fast the typing was. */
const savedAs = async (of: (doc: Loose) => unknown, expected: unknown, what: string) => {
  for (let i = 0; i < 100 && !(last() && isDeepStrictEqual(of(last()), expected)); i++) await new Promise((done) => setTimeout(done, 50));
  assert.deepEqual(last() && of(last()), expected, what);
};
const stepTitles = (doc: Loose) => doc.items.map((step: Loose) => step.title);
const nameBox = (page: Page) => page.getByRole('textbox', { name: 'Name', exact: true });
const saved = async (n: number) => { for (let i = 0; i < 60 && server.saves.length < n; i++) await new Promise((done) => setTimeout(done, 50)); assert.equal(server.saves.length, n, 'saves'); };

async function saving(page: Page) {
  await open(page, 'settings');
  await pause(page);
  assert.equal(server.saves.length, 0, 'Looking at it saves nothing');
  const top = async () => Math.round((await nameBox(page).boundingBox())!.y);
  // A word at a time: one save when the typing stops, and nothing on screen moves for it.
  await nameBox(page).focus();
  await nameBox(page).press('ControlOrMeta+a');
  // Typed in the page, so a slow machine does not pause between two letters.
  await page.evaluate(async () => { for (const letter of 'Big launch ') { document.execCommand('insertText', false, letter); await new Promise((next) => setTimeout(next, 30)); } });
  const before = await top();
  await noBar(page);
  assert(await page.getByRole('button', { name: 'Use', exact: true }).isEnabled());
  await saved(1);
  await pause(page);
  await saved(1);
  assert.equal(last().expected_version, 3);
  assert.equal(last().name, 'Big launch');
  assert.equal(await nameBox(page).inputValue(), 'Big launch ', 'A save never takes away what is being typed');
  assert(await nameBox(page).evaluate((node) => node === document.activeElement), 'The cursor stays where it is');
  assert.equal(await top(), before, 'Nothing moves');
  await page.getByRole('heading', { name: 'Big launch', exact: true }).waitFor();
  await noBar(page);
  await capture(page, 'saved');

  // Typing goes on through a slow save, and what came after it is saved next, on top of it.
  await open(page, 'settings', { slow: 700 });
  await nameBox(page).fill('One');
  await page.waitForTimeout(900);
  await nameBox(page).fill('One two');
  await page.getByRole('combobox', { name: 'When a date lands on a day off' }).click();
  await page.getByRole('option').nth(1).click();
  await page.waitForTimeout(2500);
  assert.deepEqual(server.saves.map((save) => save.expected_version), server.saves.map((_, i) => 3 + i), 'Each on top of the one before, never two at once');
  assert.equal(server.saves[0].name, 'One');
  assert.deepEqual([last().name, last().day_off], ['One two', 'next']);
  assert.equal(await nameBox(page).inputValue(), 'One two');
  assert.equal(server.asked, 0, 'A plain edit is one request');

  // An empty name is not saved, and is said once the typing has stopped. The way back to it is offered from another tab.
  await open(page, 'settings');
  // Timed in the page, so a slow machine changes nothing.
  await page.evaluate(() => {
    let typed = 0;
    addEventListener('input', () => { typed = performance.now(); }, true);
    new MutationObserver((_, watching) => {
      if (!document.querySelector('[role="alert"]')) return;
      watching.disconnect();
      Object.assign(window, { quiet: performance.now() - typed });
    }).observe(document.body, { childList: true, subtree: true });
  });
  await nameBox(page).fill('');
  await page.getByRole('alert').first().waitFor();
  assert((await page.evaluate(() => (window as unknown as { quiet: number }).quiet)) > 1000, 'Quiet while it is being retyped');
  await capture(page, 'problem');
  assert.equal(server.saves.length, 0);
  await page.getByRole('tab', { name: /^Steps/ }).click();
  const note = page.getByRole('alert').filter({ hasText: 'Your last edits are not saved yet.' });
  await note.waitFor();
  await fits(page, 'A problem on another tab');
  await capture(page, 'problem-elsewhere');
  await note.getByRole('button', { name: 'Show it' }).click();
  await nameBox(page).fill('Named again');
  await saved(1);
  assert.equal(await page.getByRole('alert').count(), 0);

  // Use works from what is saved: the last edit goes in first, and one that cannot is said.
  const use = page.getByRole('button', { name: 'Use', exact: true });
  const panel = page.getByRole('dialog', { name: 'Use template' });
  server.slow = 600;
  await nameBox(page).fill('Named for its use');
  await use.click();
  await panel.waitFor();
  assert.equal(server.template.name, 'Named for its use', 'Saved before it opens');
  assert(/Named for its use/.test(await panel.innerText()));
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  // Going on typing instead: it does not open over that.
  await nameBox(page).fill('Named for');
  await use.click();
  await nameBox(page).press('End');
  await nameBox(page).pressSequentially(' its use');
  await page.waitForTimeout(2200);
  assert.equal(server.template.name, 'Named for its use');
  assert.equal(await panel.count(), 0, 'Typing on calls it off');
  server.slow = 0;
  await nameBox(page).fill('');
  await use.click();
  await panel.waitFor();
  await page.getByText('Your last edits are not saved, so this uses the template from before them.').waitFor();
  assert(/Named for its use/.test(await panel.innerText()));
  await page.keyboard.press('Escape');
  await panel.waitFor({ state: 'detached' });
  server.saves = [];
  await nameBox(page).fill('Named again');
  await saved(1);

  // A refusal only the server knows lands on its field, and the next edit is tried again.
  server.refuse = { message: 'Fix the name', errors: [{ path: 'name', code: 'invalid_value', message: 'That name is taken' }] };
  await nameBox(page).fill('Taken');
  await page.getByRole('alert').filter({ hasText: 'That name is taken' }).first().waitFor();
  server.refuse = null;
  await nameBox(page).fill('Free');
  await saved(2);

  // Offline: it is said, nothing is lost, and Try again saves it.
  server.down = true;
  await nameBox(page).fill('Typed offline');
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  await fits(page, 'A failed save');
  await capture(page, 'failed');
  assert.equal(await nameBox(page).inputValue(), 'Typed offline');
  server.down = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await saved(3);
  assert.equal(last().name, 'Typed offline');
  await page.getByRole('button', { name: 'Try again' }).waitFor({ state: 'detached' });
  server.down = true;
  await nameBox(page).fill('Given up');
  await page.getByRole('button', { name: 'Undo edits' }).click();
  assert.equal(await nameBox(page).inputValue(), 'Typed offline');
  // Far from the top of the page, it is said there, once, with the way to it.
  await open(page, 'steps', { down: true });
  await page.getByRole('button', { name: 'Add step' }).click();
  const step = page.getByRole('textbox', { name: 'Step', exact: true });
  await step.fill('Down here');
  await page.getByRole('button', { name: 'Add step' }).evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const told = page.getByText('Your last edits did not save. They are still here.');
  await told.waitFor();
  await step.fill('Down here still');
  await pause(page);
  assert.equal(await told.count(), 1, 'Told once');
  await page.getByRole('button', { name: 'Show', exact: true }).click();
  await page.waitForFunction(() => scrollY < 5);
  assert(await page.getByRole('button', { name: 'Try again' }).isVisible());
}

async function conflict(page: Page) {
  const theirs = (t: Loose) => ({ ...t, name: 'Launch, by Maya' });
  await open(page, 'settings', { theirs });
  await nameBox(page).fill('Launch, by me');
  const banner = page.getByRole('alert').filter({ hasText: 'Maya Chen changed this template while you were editing it' });
  await banner.waitFor();
  assert.equal(server.saves.length, 0, 'Nothing is written over theirs');
  await nameBox(page).fill('Launch, still by me');
  await pause(page);
  assert.equal(server.saves.length, 0, 'Not while it is being asked either');
  assert.equal(await nameBox(page).inputValue(), 'Launch, still by me', 'Mine is still here');
  await capture(page, 'conflict');
  await fits(page, 'The conflict');
  await banner.getByRole('button', { name: 'Use theirs' }).click();
  await page.getByRole('heading', { name: 'Launch, by Maya', exact: true }).waitFor();
  assert.equal(await nameBox(page).inputValue(), 'Launch, by Maya');
  await banner.waitFor({ state: 'detached' });

  await open(page, 'settings', { theirs });
  await nameBox(page).fill('Launch, by me');
  await banner.getByRole('button', { name: 'Keep mine' }).click();
  await saved(1);
  assert.equal(last().expected_version, 4, 'On top of theirs, not beside it');
  assert.equal(server.autosaved, false, 'A version of its own, so theirs is kept');
  await page.getByRole('heading', { name: 'Launch, by me', exact: true }).waitFor();
  await nameBox(page).fill('And on it goes');
  await saved(2);
  assert.equal(server.autosaved, true, 'Part of one sitting');
  assert.equal(last().expected_version, 5);
}

async function schedules(page: Page) {
  // A role every use needs, that a schedule does not have: saved, and said once.
  const atRisk = (doc: Loose) => (doc.roles?.some((role: Loose) => role.required && !role.default_member_id && /^Cook/.test(role.label))
    ? { total: 2, hidden: 1, schedules: [{ id: 's1', project_id: 'p1', project_name: 'Bloomwell', repeats_label: 'Every Monday', next_on: '2026-12-28', problems: ['Cook needs someone.'] }] } : null);
  await open(page, 'steps', { atRisk });
  await page.locator('#template-roles').locator('xpath=ancestor-or-self::*[contains(@class,"glass-card")]').first().getByRole('button', { name: 'Add', exact: true }).click();
  const role = page.getByRole('textbox', { name: 'Role 4 name' });
  assert(await role.evaluate((node) => node === document.activeElement), 'Ready to type its name');
  await pause(page);
  assert.equal(server.saves.length, 0, 'A role without a name yet is not saved');
  assert.equal(await page.getByRole('alert').count(), 0, 'nor complained about');
  await role.locator('xpath=ancestor::li').getByRole('checkbox', { name: 'Required' }).click({ force: true });
  await role.fill('Cook');
  await role.press('Tab');
  await saved(1);
  const said = page.getByText(/2 schedules cannot run until they are updated.*Bloomwell.*Cook needs someone/);
  await said.waitFor();
  await capture(page, 'at-risk');
  assert.equal(await page.getByRole('dialog').count(), 0, 'Nothing stops the typing');
  await role.fill('Cooks');
  await saved(2);
  assert.equal(await said.count(), 1, 'Said once');
  assert.equal(server.saves[1].roles.at(-1).key, 'cook', 'It keeps the key it was saved with');

  // One project only: its schedules elsewhere stop, so that is asked before anything is saved.
  const stops = { total: 1, hidden: 0, schedules: [{ id: 's1', project_id: 'p2', project_name: 'Summit', repeats_label: 'Every month', next_on: '2027-01-01' }] };
  const usedIn = page.getByRole('combobox', { name: 'Used in' });
  const pick = async () => { await usedIn.click(); await page.getByRole('option', { name: /^Only / }).first().click(); };
  const stop = page.getByRole('dialog', { name: 'Stop its schedule?' });
  await open(page, 'settings', { stops, checkSlow: 1200 });
  const was = await usedIn.innerText();
  await pick();
  await pause(page);
  assert.equal(server.saves.length, 0, 'Held until its schedules are looked up');
  await stop.waitFor();
  assert(/Summit/.test(await stop.innerText()));
  await capture(page, 'stops');
  await pause(page);
  assert.equal(server.saves.length, 0, 'and until it is answered');
  await stop.getByRole('button', { name: 'Cancel' }).click();
  await stop.waitFor({ state: 'detached' });
  await pause(page);
  assert.equal(server.saves.length, 0);
  assert.equal(await usedIn.innerText(), was, 'Cancel puts it back');
  await pick();
  await stop.getByRole('button', { name: 'Stop it' }).click();
  await saved(1);
  assert(last().project_id);
  // Two picks before the first is looked up: only the second counts, and Cancel goes back to before both.
  await open(page, 'settings', { stops, checkSlow: 2500 });
  await pick();
  await usedIn.click();
  await page.getByRole('option', { name: /^Only / }).nth(1).click();
  await stop.waitFor();
  assert.equal(server.saves.length, 0);
  await stop.getByRole('button', { name: 'Cancel' }).click();
  await pause(page);
  assert.equal(await usedIn.innerText(), was);
  assert.equal(server.saves.length, 0);
  // It cannot be looked up: it stays where it was, unsaved.
  await open(page, 'settings', { stops, broken: /validate$/ });
  await pick();
  await page.getByText('Could not check its schedules').waitFor();
  assert.equal(await usedIn.innerText(), was);
  await pause(page);
  assert.equal(server.saves.length, 0);
  // Kept over someone else's change: asked there too.
  await open(page, 'settings', { stops, theirs: (t: Loose) => ({ ...t, name: 'Launch, by Maya' }) });
  await pick();
  await stop.getByRole('button', { name: 'Stop it' }).click();
  await page.getByRole('button', { name: 'Keep mine' }).click();
  await stop.waitFor();
  assert.equal(server.saves.length, 0);
  await stop.getByRole('button', { name: 'Stop it' }).click();
  await saved(1);
}

async function reader(page: Page) {
  for (const tab of ['steps', 'settings']) {
    server = fresh();
    server.template.can_edit = false;
    await page.goto(`/templates/${LAUNCH.id}?tab=${tab}&reader`);
    await page.getByText('You can use this template but not change it.').waitFor();
    await noBar(page);
    assert.equal(await page.getByRole('button', { name: /^(Add|Add step|Remove|Move )/ }).count(), 0, 'Nothing that would change it');
    assert.equal(await page.locator('main input:not([disabled]):not([readonly]), main textarea:not([disabled])').evaluateAll((all) =>
      all.filter((node) => !(node.getAttribute('aria-label') ?? '').startsWith('Example')).length), 0, 'No box takes typing');
    assert(await page.getByRole('button', { name: 'Use', exact: true }).isEnabled());
    await fits(page, 'Read only ' + tab);
    await capture(page, 'reader-' + tab, true);
    if (tab === 'settings') continue;
    await page.getByRole('button', { name: /Design the/ }).first().click();
    await page.getByText('Hero image, social cards').waitFor();
  }
}

async function steps(page: Page) {
  await open(page, 'steps');
  const rows = page.locator('#template-steps').locator('xpath=ancestor-or-self::*[contains(@class,"glass-card")]').first().locator('li[data-row]');
  const titles = async () => (await rows.evaluateAll((all) => all.map((row) => row.querySelector('button[aria-expanded] span span')!.textContent!.replace(/^\d+\. /, ''))));
  const first = await titles();
  assert.equal(first.length, 6);
  await fits(page, 'Steps');
  await capture(page, 'steps', true);

  // By keyboard: the row moves, the focus goes with it and it is said.
  const handle = (n: number) => rows.nth(n).getByRole('button', { name: /^Move / });
  await handle(0).focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(80);
  assert.deepEqual((await titles()).slice(0, 2), [first[1], first[0]]);
  assert(await handle(1).evaluate((node) => node === document.activeElement), 'The focus stays on the row that moved');
  await page.getByText(/is now 2 of 6/).waitFor({ state: 'attached' });
  await page.keyboard.press('ArrowUp');
  await page.waitForTimeout(80);
  assert.deepEqual(await titles(), first);
  await pause(page);
  if (last()) assert.deepEqual(last().items.map((step: Loose) => step.title), first, 'Back where it was');
  await open(page, 'steps');

  // By pointer: dragged past two rows.
  await rows.nth(1).evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const from = (await handle(0).boundingBox())!;
  const to = (await rows.nth(2).boundingBox())!;
  await page.mouse.move(from.x + 8, from.y + 8);
  await page.mouse.down();
  await page.mouse.move(from.x + 8, from.y + 40, { steps: 4 });
  await page.mouse.move(from.x + 8, to.y + to.height - 6, { steps: 8 });
  await capture(page, 'dragging');
  await page.mouse.up();
  await page.waitForTimeout(80);
  assert.deepEqual((await titles()).slice(0, 3), [first[1], first[2], first[0]]);
  await savedAs((doc) => stepTitles(doc).slice(0, 3), [first[1], first[2], first[0]], 'Dropped is saved');
  assert.deepEqual((await titles()).slice(0, 3), [first[1], first[2], first[0]], 'The list stays as it was dropped');
  await open(page, 'steps');

  // Removing one others wait on, and taking it back.
  await rows.nth(2).getByRole('button', { name: /^Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  assert.equal((await titles()).length, 5);
  await savedAs((doc) => doc.items.length, 5, 'Removed is saved');
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await titles(), first);
  const links = (all: Loose[]) => all.map((step) => [step.key, step.depends_on ?? []]);
  await savedAs((doc) => links(doc.items), links(LAUNCH.items), 'Taken back after it was saved, with what waited on it');
  // What was typed in between stays.
  await rows.nth(2).getByRole('button', { name: /^Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Remove' }).click();
  await rows.nth(0).locator('button[aria-expanded]').first().click();
  await page.getByRole('textbox', { name: 'Step', exact: true }).fill('Typed since');
  await page.getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await titles(), ['Typed since', ...first.slice(1)]);
  await savedAs(stepTitles, ['Typed since', ...first.slice(1)], 'Both are saved');

  // A new step in the middle, not named yet, does not hold up a change to the one after it, and stays open.
  await open(page, 'steps');
  await rows.nth(0).getByRole('button', { name: /^Actions for/ }).click();
  await page.getByRole('menuitem', { name: 'Add a step after' }).click();
  const box = page.getByRole('textbox', { name: 'Step', exact: true });
  await rows.nth(2).getByRole('button', { name: /^Move / }).focus();
  await page.keyboard.press('ArrowDown');
  await savedAs(stepTitles, [first[0], first[2], first[1], ...first.slice(3)], 'The move is saved, the unnamed one is not sent');
  assert.equal((await titles()).length, 7, 'and still here');
  assert.equal(await page.getByRole('alert').count(), 0);
  await box.pressSequentially('Named at last', { delay: 20 });
  await page.waitForTimeout(80);
  await savedAs((doc) => [doc.items.length, doc.items[1].title], [7, 'Named at last'], 'Named, it is saved');
  assert(await box.evaluate((node) => node === document.activeElement), 'Saving leaves the cursor in it');
  // Its subtask gets its key from the server, so renaming it later is not another one.
  await page.getByRole('button', { name: 'Add subtask' }).click();
  await page.getByRole('textbox', { name: 'Subtask 1' }).fill('A part of it');
  await savedAs((doc) => doc.items[1].subtasks?.map((sub: Loose) => sub.title), ['A part of it'], 'Its subtask is saved');
  await pause(page);
  await page.getByRole('textbox', { name: 'Subtask 1' }).fill('A part of it, renamed');
  await savedAs((doc) => doc.items[1].subtasks.map((sub: Loose) => [sub.key, sub.title]), [['sub-1', 'A part of it, renamed']], 'Renamed, not made again');
  await open(page, 'steps');

  // A new one: ready to type, dated from another step by a lead time, and that is what is saved.
  const card = page.locator('#template-lead-times').locator('xpath=ancestor-or-self::*[contains(@class,"glass-card")]').first();
  await card.getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('textbox', { name: 'Lead time 1 name' }).fill('Printing');
  await page.getByRole('spinbutton', { name: 'Usual time for Printing' }).fill('3');
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.waitForTimeout(80);
  const title = page.getByRole('textbox', { name: 'Step', exact: true });
  assert(await title.evaluate((node) => node === document.activeElement), 'Ready to type its title');
  await title.fill('Collect the {colour} prints');
  await page.getByRole('combobox', { name: 'Step 7 due: before or after' }).click();
  await page.getByRole('option', { name: 'After', exact: true }).click();
  await page.getByRole('combobox', { name: 'Step 7 due: weeks or days' }).click();
  await page.getByRole('option', { name: 'Printing lead time' }).click();
  await page.getByRole('combobox', { name: 'Step 7 due: counted from' }).click();
  await page.getByRole('option', { name: /announcement \(/ }).click();
  await page.getByText('With the example dates:').first().waitFor();
  await fits(page, 'An open step');
  // Every choice reads in full, with a second amount too.
  await page.getByRole('button', { name: 'Add more time' }).click();
  await page.getByRole('combobox', { name: 'Step 7 due: weeks or days' }).nth(1).waitFor();
  const cut = async () => page.getByRole('combobox', { name: /^Step 7 due: (weeks|before|add)/ }).evaluateAll((all) => all.flatMap((box) => [box, ...box.querySelectorAll('*')]
    .filter((node) => node.scrollWidth > node.clientWidth + 1 && node.clientWidth > 0 && getComputedStyle(node).overflowX !== 'visible').map((node) => `${node.textContent}: ${node.scrollWidth} in ${node.clientWidth}`)));
  assert.deepEqual(await cut(), [], 'Two amounts');
  await capture(page, 'step-amounts', true);
  await page.getByRole('button', { name: 'Remove this amount' }).nth(1).click();
  await page.getByRole('combobox', { name: 'Step 7 due: before or after' }).click();
  await page.getByRole('option', { name: 'Same day as', exact: true }).click();
  assert.deepEqual(await cut(), [], 'Same day as');
  await page.getByRole('combobox', { name: 'Step 7 due: before or after' }).click();
  await page.getByRole('option', { name: 'After', exact: true }).click();
  await page.getByRole('combobox', { name: 'Step 7 due: weeks or days' }).click();
  await page.getByRole('option', { name: 'Printing lead time' }).click();
  await capture(page, 'step-open', true);

  // Every box in reach is the same height, and none is a small one.
  const heights = await page.locator('main input:not([type=checkbox]):visible, main [role=combobox]:visible').evaluateAll((all) => all.map((node) => {
    let box = node as HTMLElement;
    // The control's own frame: the nearest thing with its border.
    for (let up = box; up && up.tagName !== 'LI' && up.tagName !== 'SECTION'; up = up.parentElement!) if (getComputedStyle(up).borderTopWidth !== '0px') { box = up; break; }
    return { what: node.getAttribute('aria-label') ?? node.id, tall: Math.round(box.getBoundingClientRect().height), text: getComputedStyle(node).fontSize };
  }));
  assert(heights.length > 12);
  assert.deepEqual(heights.filter(({ tall, what }) => tall !== 36 && !/tag|choice|waits/i.test(what)), [], 'Every box is 36px tall');
  assert.deepEqual(heights.filter(({ text, what }) => !['14px', '16px'].includes(text) && !/^Example/.test(what)), [], 'And its text one size, outside a card header (13px, as every card toolbar)');

  await pause(page);
  await pause(page);
  const made = last().items.at(-1);
  const lead = last().inputs[0];
  assert(made.date_rule?.input?.key === lead.key && made.date_rule.input.sign === 1 && made.date_rule.from === 'copy', JSON.stringify(made));
  assert.equal(lead.default, 3);
  assert(last().fields.some((field: Loose) => field.key === 'colour'), 'A new {word} is asked for');
}

/** What a key date, lead time or role is saved under for good comes from its whole name, however slowly it is typed. */
async function naming(page: Page) {
  await open(page, 'steps');
  for (const [list, card, box, words, key] of [
    ['key_dates', 'key-dates', /^Key date \d+ name$/, ['L', 'aunch day'], 'launch_day'],
    ['inputs', 'lead-times', /^Lead time \d+ name$/, ['Pr', 'inting time'], 'printing_time'],
    ['roles', 'roles', /^Role \d+ name$/, ['De', 'corator'], 'decorator'],
  ] as const) {
    const before = server.saves.length;
    await page.locator(`#template-${card}`).locator('xpath=ancestor-or-self::*[contains(@class,"glass-card")]').first().getByRole('button', { name: 'Add', exact: true }).click();
    const name = page.getByRole('textbox', { name: box }).last();
    await name.pressSequentially(words[0]);
    // Another app for a moment: the window loses the focus, the box keeps the cursor.
    await name.evaluate((node) => node.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
    await pause(page);
    assert.equal(server.saves.length, before, `${list}: nothing is saved halfway through its name`);
    await name.pressSequentially(words[1]);
    await pause(page);
    await name.press('Tab');
    await savedAs((doc) => { const row = doc[list]?.at(-1); return [row?.key, row?.label]; }, [key, words.join('')], list);
    // Renamed later, it keeps what it is known by, and saves as it is typed.
    await name.press('End');
    await name.pressSequentially(' two');
    await savedAs((doc) => { const row = doc[list]?.at(-1); return [row?.key, row?.label]; }, [key, `${words.join('')} two`], `${list} renamed`);
  }
  // Another tab with the cursor still in a new name, by Back or by a tap that leaves the focus where it was: the box is gone, and it saves.
  for (const [how, name] of [['Back', 'Usher'], ['tap', 'Porter']] as const) {
    await page.getByRole('tab', { name: 'Settings' }).click();
    await page.getByRole('tab', { name: /^Steps/ }).click();
    await page.locator('#template-roles').locator('xpath=ancestor-or-self::*[contains(@class,"glass-card")]').first().getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByRole('textbox', { name: /^Role \d+ name$/ }).last().pressSequentially(name);
    if (how === 'Back') await page.evaluate(() => history.back());
    else await page.getByRole('tab', { name: 'Settings' }).evaluate((node) => (node as HTMLElement).click());
    await page.getByRole('tab', { name: 'Settings', selected: true }).waitFor();
    await savedAs((doc) => doc.roles.at(-1).key, name.toLowerCase(), how);
    await page.getByRole('tab', { name: /^Steps/ }).click();
  }
  // Back with the cursor still in a new name: it is saved whole, and nothing is asked.
  await page.evaluate((id) => { history.replaceState(null, '', '/templates'); history.pushState(null, '', `/templates/${id}?tab=steps`); }, LAUNCH.id);
  await page.locator('#template-roles').locator('xpath=ancestor-or-self::*[contains(@class,"glass-card")]').first().getByRole('button', { name: 'Add', exact: true }).click();
  await page.getByRole('textbox', { name: /^Role \d+ name$/ }).last().pressSequentially('Host');
  await page.evaluate(() => history.back());
  await savedAs((doc) => doc.roles.at(-1).key, 'host', 'Back to another page');
  await page.waitForFunction(() => location.pathname === '/templates');
  assert.equal(await page.getByRole('dialog').count(), 0);
}

/** What is made is what was read: a template changed in the meantime is shown again first. */
async function using(page: Page) {
  await open(page, 'steps', { template: { ...structuredClone(LAUNCH), can_edit: true, version: 3, project_id: 'c3c3c3c3-0001-4000-8000-000000000001', project_name: 'Crest',
    key_dates: undefined, roles: [], fields: [], inputs: [], items: [{ key: 'a', title: 'First step', due_in_days: 1 }] } });
  await page.getByRole('button', { name: 'Use', exact: true }).click();
  const panel = page.getByRole('dialog', { name: 'Use template' });
  await panel.getByRole('button', { name: 'Next' }).click();
  await panel.getByText('First step', { exact: true }).waitFor();
  const make = panel.getByRole('button', { name: /^Create / });
  server.template = { ...server.template, version: 4, items: [{ key: 'a', title: 'Changed step', due_in_days: 1 }] };
  await make.click();
  await panel.getByText('This template changed a moment ago. Check the steps again, then create them.').waitFor();
  await panel.getByText('Changed step', { exact: true }).waitFor();
  const made = () => page.evaluate(() => (window as unknown as { writes: { ran?: string }[] }).writes.filter((write) => write.ran).length);
  assert.equal(await made(), 0, 'Nothing is made from what was not shown');
  await fits(page, 'A preview that changed');
  await capture(page, 'preview-changed');
  await page.waitForFunction(() => { const button = [...document.querySelectorAll('button')].find((b) => /^Create /.test(b.textContent ?? '')); return !!button && !button.disabled; });
  await make.click();
  await panel.waitFor({ state: 'detached' });
  assert.equal(await made(), 1);
}

async function leaving(page: Page) {
  const went = () => page.evaluate(() => (window as unknown as { went: string[] }).went);
  const dialog = page.getByRole('dialog');
  // A link right after the last letter: the save lands, then it goes, with nothing asked.
  await open(page, 'settings', { slow: 1500 });
  await nameBox(page).fill('Just typed');
  await page.getByRole('link', { name: 'Templates' }).first().click();
  await saved(1);
  await page.waitForFunction(() => (window as unknown as { went: string[] }).went.includes('/templates'));
  assert.equal(await dialog.count(), 0);
  // What could not be saved is asked about.
  await open(page, 'settings', { down: true });
  await nameBox(page).fill('Half done');
  await page.getByRole('link', { name: 'Templates' }).first().click();
  await dialog.waitFor();
  await capture(page, 'leaving');
  assert(!(await went()).includes('/templates'));
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await nameBox(page).inputValue(), 'Half done');
  // Moving between its own tabs keeps the edits.
  await page.getByRole('tab', { name: /^Steps/ }).click();
  await page.getByRole('tab', { name: /^In use/ }).click();
  await page.getByRole('tab', { name: 'Settings' }).click();
  assert.equal(await nameBox(page).inputValue(), 'Half done');
  await fits(page, 'Settings');

  // The browser's Back: through its own tabs freely, then after the save, and asked when that fails.
  const at = () => page.evaluate(() => location.pathname + location.search);
  const followed = () => page.evaluate(() => (window as unknown as { followed: string[] }).followed);
  const arrive = async (more: Partial<Server>) => {
    await open(page, 'steps', more);
    await page.evaluate((id) => { history.replaceState(null, '', '/templates'); history.pushState(null, '', `/templates/${id}?tab=steps`); }, LAUNCH.id);
    await page.getByRole('tab', { name: 'Settings' }).click();
    await nameBox(page).fill('Half done');
    await page.evaluate(() => history.back());
    await page.getByRole('tab', { name: /^Steps/, selected: true }).waitFor();
    assert.equal(await dialog.count(), 0);
  };
  await arrive({ slow: 400 });
  await page.evaluate(() => history.back());
  await saved(1);
  await page.waitForFunction(() => location.pathname === '/templates');
  assert.equal(await dialog.count(), 0);
  assert((await followed()).includes('/templates'));
  await arrive({ down: true });
  for (const answer of ['Cancel', 'Cancel', 'Discard']) {
    await page.evaluate(() => history.back());
    await dialog.waitFor();
    await page.waitForTimeout(150);
    assert.equal(await at(), `/templates/${LAUNCH.id}?tab=steps`, 'The address is this page while it asks');
    assert(!(await followed()).includes('/templates'), 'The app never heard of it');
    await dialog.getByRole('button', { name: answer }).click();
    await dialog.waitFor({ state: 'detached' });
  }
  await page.waitForTimeout(150);
  assert((await followed()).includes('/templates'));
  assert.equal(await at(), '/templates', 'Discard goes where Back was going');

  // Two forms with edits, and somewhere to go forward to: one of them asks at a time, the one on top first.
  await open(page, 'settings', { down: true });
  await page.evaluate((id) => {
    history.replaceState(null, '', '/templates');
    history.pushState(null, '', `/templates/${id}?tab=settings`);
    history.pushState(null, '', '/projects');
    history.back();
  }, LAUNCH.id);
  await page.waitForFunction(() => location.pathname !== '/projects');
  await nameBox(page).fill('Half done');
  await page.getByRole('button', { name: 'Try again' }).waitFor();
  type Two = { asked: number[]; formOnTop: () => void; discardOnTop: () => void };
  await page.evaluate(() => (window as unknown as Two).formOnTop());
  for (const way of ['back', 'forward'] as const) {
    await page.evaluate((to) => history[to](), way);
    await page.waitForTimeout(400);
    assert.equal(await at(), `/templates/${LAUNCH.id}?tab=settings`);
    assert.equal(await dialog.count(), 0, 'Only the form on top asks');
  }
  assert.deepEqual(await page.evaluate(() => (window as unknown as Two).asked), [-1, 1]);
  await page.evaluate(() => history.back());
  await page.waitForTimeout(300);
  await page.evaluate(() => (window as unknown as Two).discardOnTop());
  await dialog.waitFor();
  assert.equal(await at(), `/templates/${LAUNCH.id}?tab=settings`, 'Then the one under it');
  // The one on top still counts as edited, as a form does until it closes: it is not asked again.
  await dialog.getByRole('button', { name: 'Discard' }).click();
  await dialog.waitFor({ state: 'detached' });
  await page.waitForFunction(() => location.pathname === '/templates');
  assert.equal(await page.evaluate(() => (window as unknown as Two).asked.length), 3, 'Each form asks once');

  // A form its address opens (?task=): Back that only takes that away asks too.
  await open(page, 'settings');
  await page.evaluate((id) => {
    history.replaceState(null, '', `/templates/${id}?tab=settings`);
    history.pushState(null, '', `/templates/${id}?tab=settings&task=1`);
    (window as unknown as { formOnTop: (address: boolean) => void }).formOnTop(true);
  }, LAUNCH.id);
  const asks = () => page.evaluate(() => (window as unknown as Two).asked.length);
  await page.evaluate(() => history.back());
  await page.waitForTimeout(300);
  assert.equal(await asks(), 1, 'Back out of the open form asks');
  assert.equal(await at(), `/templates/${LAUNCH.id}?tab=settings&task=1`, 'and it stays open while it does');
  await page.evaluate(() => (window as unknown as Two).discardOnTop());
  await page.waitForTimeout(300);
  assert.equal(await at(), `/templates/${LAUNCH.id}?tab=settings`);
}

async function creating(page: Page) {
  server = fresh();
  await page.goto('/templates/new');
  await page.getByRole('heading', { name: 'New template' }).waitFor();
  await pause(page);
  assert.equal(await page.getByRole('alert').count(), 0, 'Quiet until it is created');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await page.getByRole('alert').nth(1).waitFor();
  await capture(page, 'new-problems');
  assert.equal(server.saves.length, 0);
  await nameBox(page).fill('Open day');
  await page.getByRole('textbox', { name: 'Step', exact: true }).fill('Book the hall');
  await fits(page, 'New template');
  await capture(page, 'new');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  await saved(1);
  assert.equal(server.saves[0].name, 'Open day');
  await page.waitForFunction((id) => (window as unknown as { went: string[] }).went.some((url) => url.includes(id)), LAUNCH.id);
}

/** Picks a number above the list: a menu on phones. */
async function show(page: Page, label: string) {
  if (width(page) >= 640) return page.getByRole('list', { name: 'Work started' }).getByRole('button', { name: new RegExp(`^${label}`) }).click();
  await page.getByRole('combobox', { name: 'Show' }).click();
  await page.getByRole('option', { name: new RegExp(`^${label}`) }).click();
}
const lines = (page: Page) => page.getByRole('listitem').filter({ has: page.getByRole('button', { name: /^Actions for/ }) });

async function started(page: Page) {
  // Slow: the page and its tabs are there, the numbers and lines wait.
  await open(page, 'use', { runs: work(30), wait: 700 });
  await page.getByRole('status', { name: 'Loading the list' }).or(page.getByText('Loading the list')).first().waitFor({ state: 'attached' });
  assert.equal(await page.getByText('Not used yet').count(), 0, 'Loading is not empty');
  await capture(page, 'use-loading');
  await page.getByRole('link', { name: /^A launch with a name/ }).waitFor();
  assert.equal(await lines(page).count(), 24);
  await fits(page, 'What is in use');
  await capture(page, 'use', true);
  server.wait = 0;
  await page.getByRole('button', { name: /Show 6 more/ }).click();
  await page.getByRole('link', { name: 'Work 29', exact: true }).waitFor();
  assert.equal(await lines(page).count(), 30);
  // A number picks what the list shows, from its first page.
  await show(page, 'Late');
  await page.waitForFunction(() => document.querySelectorAll('button[aria-label^="Actions for"]').length === 8);
  assert.equal(await page.getByRole('button', { name: /^Show \d+ more/ }).count(), 0);
  await show(page, 'Finished');
  await page.getByText('Nothing finished yet').waitFor();
  await capture(page, 'use-none');
  await show(page, 'In progress');
  // Someone else's steps: no dates to change, and nothing to open.
  await page.getByText('Steps for other people').waitFor();
  await page.getByRole('button', { name: 'Actions for Work 1', exact: true }).click();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(), ['History']);
  await page.keyboard.press('Escape');

  // Failed, then fine.
  await open(page, 'use', { runs: work(2), broken: /runs$/ });
  await page.getByText('Could not load where it is used').waitFor();
  await capture(page, 'use-failed');
  server.broken = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  assert.equal(await lines(page).count().then((n) => n || lines(page).first().waitFor().then(() => lines(page).count())), 2);
  await open(page, 'use');
  await page.getByText('Not used yet').waitFor();
  await page.getByRole('button', { name: 'Use template' }).waitFor();
}

async function delays(page: Page) {
  await open(page, 'delays', { broken: /report$/ });
  await page.getByText('Could not load the delays').waitFor();
  server.broken = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByText('Waiting on a supplier').waitFor();
  await page.getByRole('button', { name: 'and 2 more' }).click();
  await page.getByText(/Work 4 \(0 days\)/).waitFor();
  await fits(page, 'Delays');
  await capture(page, 'delays', true);
  await page.getByRole('tab', { name: 'By who' }).click();
  await page.getByText('Kiln Co').waitFor();
  assert.equal(await page.getByText('Waiting on a supplier').count(), 0);
  await page.getByRole('combobox', { name: 'Work to count' }).click();
  await page.getByRole('option', { name: 'Finished' }).click();
  await page.getByText('Nothing finished yet').waitFor();
  // Someone without View delays is not offered it.
  await open(page, 'delays', {}, '&reader');
  assert.equal(await page.getByRole('tab', { name: 'Delays' }).count(), 0);
}

async function grouped(page: Page) {
  const template = { ...structuredClone(LAUNCH), can_edit: true, version: 3, group: { id: GROUP, name: 'Launches' } };
  const visit = async (more: Partial<Server> = {}, id = GROUP) => { server = fresh({ template: structuredClone(template), runs: work(5), ...more }); await page.goto(`/templates/groups/${id}`); };
  await visit({ broken: /template-groups$/ });
  await page.getByText('Could not open this group').waitFor();
  server.broken = null;
  await page.getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('heading', { name: 'Launches', exact: true }).waitFor();
  await page.getByText(LAUNCH.name + ' · Crest').first().waitFor();
  await fits(page, 'A group');
  await page.getByRole('tab', { name: /^Templates/ }).click();
  await page.getByRole('button', { name: `Actions for ${LAUNCH.name}` }).click();
  await page.getByRole('menuitem', { name: 'Take out of this group' }).click();
  await page.getByText('No templates in it yet').waitFor();
  await page.getByRole('button', { name: 'Undo' }).click();
  await page.getByRole('button', { name: `Actions for ${LAUNCH.name}` }).waitFor();
  assert.deepEqual(server.groupSaves, ['{"group_id":null}', `{"group_id":"${GROUP}"}`]);
  await visit({}, 'bbbbbbbb-0000-4000-8000-000000000000');
  await page.getByText('This group is not here').waitFor();
}

async function main() {
  const found = findBrowser();
  assert(found.path, 'No browser');
  const files = await assets();
  if (shots) mkdirSync('.playwright/template', { recursive: true });
  const session = await launch(found.path, origin);
  const { page } = session;
  const errors: string[] = [];
  page.setDefaultTimeout(8_000);
  page.on('pageerror', (error) => errors.push(error.stack ?? error.message));
  let doing = '';
  try {
    await page.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === '/style.css') return route.fulfill({ contentType: 'text/css', body: files.style });
      if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: files.js });
      const font = url.pathname.match(/media\/([\w.-]+\.woff2)$/)?.[1];
      if (font) return route.fulfill({ contentType: 'font/woff2', path: resolve(built, 'media', font) });
      if (url.pathname.startsWith('/api/')) return api(route, url);
      if (route.request().isNavigationRequest()) return route.fulfill({ contentType: 'text/html', body:
        `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head>
          <body class="font-sans antialiased bg-surface"><main></main><script src="/app.js"></script></body></html>` });
      return route.abort();
    });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const only = process.argv.find((arg) => arg.startsWith('--only='))?.slice(7);
    for (theme of ['light', 'dark']) for (const size of [1440, 834, 390, 320]) {
      if (only && only !== `${size}-${theme}`) continue;
      await page.setViewportSize({ width: size, height: 900 });
      const wanted = process.argv.find((arg) => arg.startsWith('--scenario='))?.slice(11);
      for (const [name, scenario] of Object.entries({ saving, conflict, schedules, reader, steps, naming, using, leaving, creating, started, delays, grouped })) {
        if (wanted && wanted !== name) continue;
        doing = `${name} ${size} ${theme}`;
        await scenario(page);
        assert.deepEqual(errors, []);
        console.log('ok', doing);
      }
    }
  } catch (error) {
    console.error('stopped at', doing);
    await page.screenshot({ path: '.playwright/stopped.png' }).catch(() => {});
    console.error(errors.join('\n').slice(0, 3000));
    throw error;
  } finally {
    await session.close();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
