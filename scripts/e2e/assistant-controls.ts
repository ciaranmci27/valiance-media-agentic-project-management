/**
 * npm run test:assistant-controls after a build. No server, credentials or cookies.
 * Loop every request back to this fixture. The demo intentionally excludes these
 * controls. The route suites check the real server decisions separately.
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Page, Route } from 'playwright-core';
import { DEMO_ASSISTANT_SERVICE, DEMO_ASSISTANT_SETTINGS, DEMO_MY_ASSISTANT, demoAiServerView } from '../../src/lib/assistant-demo';
import { MODULE_IDS } from '../../src/lib/modules/registry';
import { findBrowser, launch } from './browser';

const origin = 'http://assistant.test';
const capture = process.argv.includes('--screenshots');
const agent_id = DEMO_MY_ASSISTANT.assistant!.id;
const modules = MODULE_IDS.filter(id => id !== 'inbox');

async function assets() {
  const dir = process.argv.find(arg => arg.startsWith('--static='))?.slice(9) || '.next/static';
  const styles = (await readdir(dir, { recursive: true })).filter(path => path.endsWith('.css'));
  const css = (await Promise.all(styles.map(f => readFile(resolve(dir, f), 'utf8')))).join('\n');
  assert(css.includes('.glass-card'), 'Build PM first to test the real stylesheet');
  const providers = resolve(__dirname, 'assistant-fixture/providers.tsx');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store', '@/lib/brand/context',
    '@/components/layout/TimeZoneSync', 'next/navigation', 'next/link'].map(name => [name, providers]));
  const js = await build({ entryPoints: [resolve(__dirname, 'assistant-fixture/page.tsx')], tsconfig: 'tsconfig.json',
    bundle: true, write: false, alias, minify: false, loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return { dir, css, js: js.outputFiles[0].text };
}

async function exercise(page: Page, files: Awaited<ReturnType<typeof assets>>, width: number, theme: string) {
  await page.setViewportSize({ width, height: width === 390 ? 844 : 1080 });
  const errors: string[] = [];
  const writes: unknown[] = [];
  const reads = new Set<string>();
  let connected = false;
  let stage = 'request';
  let shared = false;
  let enabled = true;
  let requested = false;
  const home = '/ai?tab=assistant';
  const link = home + '&view=settings&action=projects.read';
  const request = { id: 'review', agent: 'Sage', person: 'Alex', setting: 'read_work', includes: [] };
  const endpoints = (resource: string, body: Record<string, unknown> | null) => {
    if (body) writes.push(body);
    else reads.add(resource);
    switch (resource) {
      case 'brand': return {};
      case 'modules': return { modules, setupCompleted: !!body?.completeSetup };
      case 'setup-checks': return { emailConfigured: false, communications: 'ready', env: [] };
      case 'ai-server': return connected ? demoAiServerView() : { ...demoAiServerView(), keys: [], heartbeat: null, collected: 0 };
      case 'ai-server/handoff': return { state: 'none' };
      case 'assistants/service': return { ...DEMO_ASSISTANT_SERVICE, keys: [] };
      case 'assistants/settings': return DEMO_ASSISTANT_SETTINGS;
      case 'assistants/status': return { assistants: [] };
      case 'assistants/setups': return { setups: [] };
      case 'chat-connections': return { connections: [] };
      case 'assistant/pilot': return { state: connected ? 'available' : 'connecting', agent_id, message_id: null };
      case 'assistant/access': {
        if (body) stage = body.action === 'request' ? 'pending' : 'enabled';
        return { agent_id, version: stage, adoption: false, adopted: false, options: stage === 'enabled' ? [] : [
          { setting: 'read_work', actions: ['projects.read'], includes: [], action: stage, reason: stage === 'request' ? 'request' : 'choice' },
        ] };
      }
      case 'assistants/access':
        if (body?.decision === 'approve') stage = 'enable';
        return { defaults: [{ setting: 'read_work', mode: 'ask' }, { setting: 'read_billing', mode: 'ask' }],
          preview: { member: { read_work: 'request', read_billing: 'request' }, limited: { read_work: 'request' } },
          requests: ['pending', 'enable'].includes(stage) ? [{ ...request, state: stage === 'pending' ? 'pending' : 'approved' }] : [] };
      case 'assistant': return DEMO_MY_ASSISTANT;
      case 'my-inbox': return { inboxes: [], owners_read_personal: false, relay_domain: '' };
      case 'email-inboxes/setup-request':
        if (body) requested = true;
        return { state: requested ? 'pending' : 'available' };
      case 'assistant/inboxes':
        if (body) shared = Array.isArray(body.inbox_ids) && body.inbox_ids.includes('mail');
        return { agent_id, version: 'mail-view', sorting: false, legacy: false, owners_read_personal: false, can_share: true,
          inboxes: [{ id: 'mail', name: 'Work', address: 'work@example.test', enabled: true, shared, received_at: new Date().toISOString(), state: 'ready' }] };
      case 'assistant/routines':
        if (body) enabled = (body.setting as { enabled: boolean }).enabled;
        return { agent_id, version: 'schedule', manual: false, routines: [{
          id: 'open-asks', available: true, local: false, setting: { id: 'open-asks', enabled, time: '09:00', weekdays: [1], timezone: 'America/Phoenix' },
        }] };
      default: errors.push(resource);
    }
  };
  const route = async (intercept: Route) => {
    const req = intercept.request();
    const url = new URL(req.url());
    if (url.origin !== origin) return intercept.abort();
    if (url.pathname.startsWith('/media/') || url.pathname.startsWith('/_next/static/media/')) {
      const asset = url.pathname.split('/').pop()!;
      if (/^[\w.-]+\.woff2$/.test(asset)) return intercept.fulfill({ path: resolve(files.dir, 'media', asset), contentType: 'font/woff2' });
    }
    if (url.pathname === '/style.css') return intercept.fulfill({ body: files.css, contentType: 'text/css' });
    if (url.pathname === '/app.js') return intercept.fulfill({ body: files.js, contentType: 'text/javascript; charset=utf-8' });
    if (req.isNavigationRequest()) return intercept.fulfill({ contentType: 'text/html',
      body: `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head>
        <body class="font-sans antialiased bg-surface"><main class="space-y-6 p-4 lg:p-8"></main><script src="/app.js"></script></body></html>` });
    if (!url.pathname.startsWith('/api/workspace/')) return intercept.abort();
    const data = endpoints(url.pathname.slice('/api/workspace/'.length), req.postData() ? req.postDataJSON() : null);
    return intercept.fulfill({ json: { success: true, data } });
  };
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  page.setDefaultTimeout(10_000);
  await page.route('**/*', route);
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const screenshot = async (name: string) => {
    await page.evaluate(async () => { await document.fonts.ready; });
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), name + ' overflows');
    if (capture) {
      await mkdir('.playwright', { recursive: true });
      await page.screenshot({ path: `.playwright/assistant-${name}-${width}-${theme}.png`, fullPage: true, animations: 'disabled' });
    }
  };
  try {
    await page.goto('/welcome?step=email');
    await page.getByRole('heading', { name: 'Email', exact: true }).waitFor();
    assert(!/separate inbox|receiving mail/i.test(await page.locator('main').innerText()), 'Disabled Inbox in welcome');
    await page.goto('/welcome');
    await page.getByRole('heading', { name: 'What would you like to set up?' }).waitFor();
    await screenshot('welcome');
    await button('Skip for now').click();
    await button('Go to your Dashboard').click();
    await page.waitForURL('**/dashboard');
    assert.deepEqual(writes.splice(0), [{ modules, completeSetup: true }]);
    await page.goto('/ai?tab=setup');
    await page.getByRole('group', { name: 'What would you like to set up?' }).waitFor();
    await page.getByText('No requests waiting for review.').waitFor();
    assert.equal(await page.getByText('Incoming email (optional)').count(), 0);
    await page.getByText(/waiting for your AI server to confirm/).waitFor();
    assert.equal(await button('Ask about my tasks').count(), 0);
    await button('I have a server').click();
    await button('Use this server').waitFor();
    await screenshot('installation');
    await button('Use this server').click();
    await page.getByText('Connect to this workspace', { exact: true }).waitFor();
    connected = true;
    await page.goto(home);
    const combo = page.getByRole('combobox', { name: 'Choose a goal (optional)' });
    await combo.click();
    assert.equal(await page.getByText('Sort my inbox').count(), 0);
    await page.getByText('Look up projects', { exact: true }).click();
    const review = page.getByRole('link', { name: 'Review access request' });
    assert.equal(await review.getAttribute('href'), link);
    await screenshot('goal');
    await review.click();
    await button('Request access').waitFor();
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'assistant-action-projects.read');
    assert.deepEqual(writes, [], 'A goal and a deep link never grant access');
    await button('Request access').click();
    await button('Send request').click();
    await page.getByText('Waiting for an owner').waitFor();
    assert.deepEqual(writes.pop(), { agent_id, version: 'request', action: 'request', setting: 'read_work' });
    assert(!reads.has('assistant/inboxes'), 'No disabled inbox read');
    await page.goto('/ai?tab=setup');
    await button('Decline').waitFor();
    await button('Ask about my tasks').waitFor();
    await page.getByText('Review workspace defaults', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Preview for' }).click();
    await page.getByText('Task read access only', { exact: true }).click();
    await page.getByText('Unavailable in this example').waitFor();
    await screenshot('owner');
    await button('Approve').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
    await page.getByText(/Approved. The person still needs/).waitFor();
    assert.deepEqual(writes.pop(), { id: 'review', decision: 'approve' });
    await page.goto(link + '&mail');
    await button('Enable').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Enable' }).click();
    await button('Enable').waitFor({ state: 'hidden' });
    assert.deepEqual(writes.pop(), { agent_id, version: 'enable', action: 'enable', setting: 'read_work' });
    const inbox = page.getByRole('switch', { name: /work@example.test/ });
    await inbox.click();
    await page.getByRole('switch', { checked: true }).waitFor();
    assert.deepEqual(writes.pop(), { agent_id, version: 'mail-view', inbox_ids: ['mail'] });
    await button('Edit schedule').click();
    await button('Save schedule').waitFor();
    await screenshot('schedule');
    await page.keyboard.press('Escape');
    await button('Save schedule').waitFor({ state: 'hidden' });
    await button('Pause').click();
    await button('Resume').waitFor();
    assert.deepEqual(writes.pop(), { agent_id, version: 'schedule', setting: { id: 'open-asks', enabled: false } });
    await screenshot('choices');
    await page.goto(home + '&view=receive&mail=1');
    await button('Request email setup').click();
    await page.getByText('Email setup requested', { exact: true }).waitFor();
    assert.deepEqual(writes.pop(), { source: 'assistant' });
    await page.reload();
    await button('Check again').waitFor();
    assert.equal(await button('Request email setup').count(), 0);
    await screenshot('receiving');
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Passed personal and owner controls', width, theme);
  } catch (error) {
    console.error(errors.slice(0, 4), (await page.locator('main').innerText()).slice(0, 350));
    throw error;
  }
}

async function main() {
  const files = await assets();
  const { path } = findBrowser();
  assert(path);
  const session = await launch(path, origin);
  try {
    for (const width of [390, 1920]) for (const theme of ['light', 'dark']) {
      const page = await session.context.newPage();
      try { await exercise(page, files, width, theme); } finally { await page.close(); }
    }
  } finally { await session.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
