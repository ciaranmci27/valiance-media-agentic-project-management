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
import { photoQuestion } from './assistant-fixture/photo';
import { exerciseProfileHistory, exerciseProfileLayout, exerciseProfileRecheck } from './assistant-fixture/profile-layout';
import { exerciseProjectTasks } from './assistant-fixture/project-task-controls';
import { exerciseSettingEdits } from './assistant-fixture/setting-edits';
import { exerciseSwitches } from './assistant-fixture/switches';
import { exerciseUnifiedProfile } from './assistant-fixture/unified-profile';
import { exerciseProfileCheck } from './assistant-fixture/profile-check';
import { exerciseChatOutage } from './assistant-fixture/chat-outage';
import { exerciseDirectory } from './assistant-fixture/directory';
import { findBrowser, launch } from './browser';

const origin = 'http://assistant.test';
const capture = process.argv.includes('--screenshots');
const agent_id = DEMO_MY_ASSISTANT.assistant!.id;
const modules = MODULE_IDS.filter(id => id !== 'inbox');

// The company AI setup is full screen. The shared outage notice stays mounted above it here,
// to prove it hides itself on the page that explains the outage. Every other screen is page.tsx.
const entry = `
  import { createRoot } from 'react-dom/client';
  if (location.pathname === '/setup/ai') {
    const { AiSetupWizard } = require('@/components/setup/ai/AiSetupWizard');
    const { WorkspaceNotices } = require('@/components/layout/WorkspaceNotices');
    const main = document.querySelector('main');
    main.className = 'app-main min-h-dvh';
    createRoot(main).render(<><WorkspaceNotices /><AiSetupWizard /></>);
  } else require('./assistant-fixture/page');
`;

async function assets() {
  const dir = process.argv.find(arg => arg.startsWith('--static='))?.slice(9) || '.next/static';
  const styles = (await readdir(dir, { recursive: true })).filter(path => path.endsWith('.css'));
  const css = (await Promise.all(styles.map(f => readFile(resolve(dir, f), 'utf8')))).join('\n');
  assert(css.includes('.glass-card'), 'Build PM first to test the real stylesheet');
  const providers = resolve(__dirname, 'assistant-fixture/providers.tsx');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store', '@/lib/brand/context',
    '@/components/layout/TimeZoneSync', 'next/navigation', 'next/link'].map(name => [name, providers]));
  // Hoisted Next components must use the same React instance as the fixture renderer.
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ stdin: { contents: entry, resolveDir: __dirname, loader: 'tsx' }, jsx: 'automatic', tsconfig: 'tsconfig.json',
    bundle: true, write: false, alias, minify: false, loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production',
      ...(process.argv.includes('--analytics') || process.argv.includes('--autosave') || process.argv.includes('--project-tasks') ? { NEXT_PUBLIC_SUPABASE_URL: origin, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fixture-only' } : {}),
    }) } });
  return { dir, css, js: js.outputFiles[0].text };
}

async function exercisePersonalInbox(page: Page) {
  const address = 'work@example.test';
  const waiting = { id: 'work', address, enabled: true, routing_domain: 'relay.test', routing_address: 'work@relay.test',
    access_member_ids: [], handler_member_id: null, verified_at: null, last_received_at: null, message_count: 0 };
  const receiving = { ...waiting, last_received_at: '2026-01-01T12:00:00Z', message_count: 1 };
  const other = { ...waiting, id: 'other', address: 'other@example.test', routing_address: 'other@relay.test' };
  // Without an assistant the inbox and its settings stay on this page.
  const mine = '**/api/workspace/assistant';
  const alone = (route: Route) => route.fulfill({ json: { success: true, data: { ...DEMO_MY_ASSISTANT, assistant: null } } });
  await page.route(mine, alone);
  for (const [inboxes, expected, retry] of [
    [[receiving], address, false],
    [[], 'How this works', false],
    [[waiting], 'Forward your mail here', false],
    [[waiting, other], other.address, true],
  ] as const) {
    const path = '**/api/workspace/my-inbox';
    let count = 0;
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    await page.route(path, async route => {
      assert.equal(route.request().method(), 'GET');
      count++;
      await pending;
      if (retry && count === 1) return route.fulfill({ status: 400, json: { error: 'Try again' } });
      return route.fulfill({ json: { data: { inboxes, owners_read_personal: false, relay_domain: 'relay.test' } } });
    });
    try {
      await page.goto('/settings/email/inbox?mail&member');
      await page.locator('[aria-label="Loading your inbox"]').waitFor();
      const premature = await page.getByRole('heading', { name: 'Connect your inbox' }).count();
      release();
      if (retry) await page.getByRole('button', { name: 'Try again' }).click();
      await page.getByRole('heading', { name: expected, exact: true }).waitFor();
      assert.equal(count, retry ? 2 : 1, 'Only retry may repeat the initial inbox read');
      assert.equal(premature, 0, 'Wait for the inbox before offering setup');
    } finally {
      release();
      await page.unroute(path);
    }
  }
  await page.unroute(mine, alone);
  // With one, a connected inbox lives on the assistant's Abilities.
  const path = '**/api/workspace/my-inbox';
  await page.route(path, route => route.fulfill({ json: { data: { inboxes: [receiving], owners_read_personal: false, relay_domain: 'relay.test' } } }));
  try {
    await page.goto('/settings/email/inbox?mail&member');
    await page.waitForURL(url => url.pathname + url.search + url.hash === '/ai?tab=assistant&view=settings#my-inbox');
  } finally {
    await page.unroute(path);
  }
}

async function exercise(page: Page, files: Awaited<ReturnType<typeof assets>>, width: number, theme: string) {
  const height = process.argv.includes('--profile-matrix') && width === 844 ? 390 : width < 640 ? 844 : 1080;
  await page.setViewportSize({ width, height });
  const errors: string[] = [];
  const writes: unknown[] = [];
  const reads = new Set<string>();
  let connected = false;
  let stage = 'request';
  let shared = false;
  let enabled = true;
  let requested = false;
  let drafts = false;
  let draftSetting: unknown = null;
  const imagePath = '/api/workspace/app-chat/messages/private-message/files/1';
  let photoBytes: Buffer | undefined;
  const images: string[] = [];
  let releaseImage!: () => void;
  const loading = new Promise<void>(resolve => { releaseImage = resolve; });
  let imageFails = false;
  const home = '/ai?tab=assistant';
  const link = home + '&view=settings&action=projects.read';
  const request = { id: 'review', agent: 'Sage', person: 'Alex', setting: 'read_work', includes: [] };
  const endpoints = (resource: string, body: Record<string, unknown> | null) => {
    if (body) writes.push(body);
    else reads.add(resource);
    switch (resource) {
      case 'brand': return {};
      case 'agents/troubles': return { agents: {} };
      case 'agents/chat-troubles': return { bots: [] };
      case 'updates': return { role: 'install', pending: [] };
      case 'groups': return { groups: [] };
      case 'me/connections': return { ready: true, enabled: true, api_enabled: true, mcp_url: origin + '/api/mcp',
        workspace_name: 'Example', scopes: ['projects.read'], connections: [] };
      case 'modules': return { modules, setupCompleted: !!body?.completeSetup };
      case 'setup-checks': return { emailConfigured: false, communications: 'ready', env: [] };
      case 'ai-server': return connected ? demoAiServerView() : { ...demoAiServerView(), keys: [], heartbeat: null, collected: 0 };
      case 'ai-server/key': return { key: { id: demoAiServerView().keys[0].id }, secret: demoAiServerView().keys[0].prefix + 'a'.repeat(42) };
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
          stage === 'team' ? { setting: 'read_team', actions: ['team.read'], includes: [], action: 'enable', reason: 'choice' } :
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
      case 'email-inboxes/mx': return { records: [] };
      case 'email-inboxes/setup-request':
        if (body) requested = true;
        return { state: requested ? 'pending' : 'available' };
      case 'assistant/inboxes':
        if (body) shared = Array.isArray(body.inbox_ids) && body.inbox_ids.includes('mail');
        return { agent_id, version: 'mail-view', sorting: false, legacy: false, owners_read_personal: false, can_share: true,
          inboxes: [{ id: 'mail', name: 'Work', address: 'work@example.test', enabled: true, shared, received_at: new Date().toISOString(), state: 'ready' }] };
      case 'questions/share/answer':
        return { ...photoQuestion, status: 'answered', answered_by: 'member', decision: 'rejected', can_answer: false };
      case 'assistant/routines':
        if (drafts) {
          if (body) draftSetting = body.setting;
          return { agent_id, version: 'drafts', manual: false, routines: [
            { id: 'triage', available: true, draftOnly: true, local: false, setting: draftSetting },
          ] };
        }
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
    if (req.resourceType() === 'image' && page.url().includes('view=photo')) images.push(req.url());
    if (url.href === origin + imagePath) {
      await loading;
      if (imageFails) return intercept.fulfill({ status: 404 });
      assert(photoBytes);
      return intercept.fulfill({ contentType: 'image/png', body: photoBytes });
    }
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
    if (capture && (!process.argv.includes('--directory') || name.startsWith('directory') || name === 'outage')) {
      await mkdir('.playwright', { recursive: true });
      await page.screenshot({ path: `.playwright/assistant-${process.argv.includes('--touch') ? 'touch-' : ''}${name}-${width}-${theme}.png`, fullPage: true, animations: 'disabled' });
    }
  };
  try {
    if (process.argv.includes('--project-tasks')) {
      await exerciseProjectTasks(page, screenshot, process.argv.includes('--handoff-only'));
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed project tasks', width, theme);
      return;
    }
    if (process.argv.includes('--autosave')) {
      await exerciseSettingEdits(page, screenshot);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed settings autosave', width, theme);
      return;
    }
    if (process.argv.includes('--switches')) {
      await exerciseSwitches(page, screenshot);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed one switch per feature', width, theme);
      return;
    }
    if (process.argv.includes('--chat-outage')) {
      await exerciseChatOutage(page, screenshot);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed chat bot outage', width, theme);
      return;
    }
    if (process.argv.includes('--unified')) {
      await exerciseUnifiedProfile(page, screenshot);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed unified profiles', width, theme);
      return;
    }
    const matrix = process.argv.includes('--profile-matrix');
    const recheck = process.argv.includes('--profile-recheck');
    const history = process.argv.includes('--profile-history');
    const layout = process.argv.includes('--profile-layout');
    if (recheck || history || layout || matrix) {
      if (recheck || matrix) await exerciseProfileRecheck(page);
      if (history || matrix) await exerciseProfileHistory(page, screenshot);
      if (layout || matrix) await exerciseProfileLayout(page, screenshot);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed profile views', width, height, theme);
      return;
    }
    if (process.argv.includes('--personal-inbox')) {
      await exercisePersonalInbox(page);
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      console.log('Passed personal inbox', width, theme);
      return;
    }
    const profileOnly = process.argv.includes('--profile-check');
    if (!profileOnly) await exerciseDirectory(page, screenshot);
    if (['--stability', '--hire', '--measure', '--entry', '--cache', '--recovery', '--paging', '--toolbars', '--responsive', '--analytics'].some(flag => process.argv.includes(flag))) {
      assert.deepEqual(errors, []);
      assert.deepEqual(writes, []);
      return;
    }
    await exerciseProfileCheck(page, screenshot);
    assert.deepEqual(errors, []);
    assert.deepEqual(writes, []);
    if (profileOnly) {
      console.log('Passed profile access checks', width, theme);
      return;
    }
    if (process.argv.includes('--directory')) {
      console.log('Passed agent directory', width, theme);
      return;
    }
    await exercisePersonalInbox(page);
    await page.goto('/welcome?step=email');
    await page.getByRole('heading', { name: 'Email', exact: true }).waitFor();
    assert(!/separate inbox|receiving mail/i.test(await page.locator('main').innerText()), 'Disabled Inbox in welcome');
    await page.goto('/welcome');
    await page.getByRole('heading', { name: 'Review setup' }).waitFor();
    assert.equal(await page.getByRole('group', { name: 'What would you like to set up?' }).count(), 0);
    await screenshot('welcome');
    await button('Finish and open AI setup').waitFor();
    await button('Finish setup').click();
    await page.waitForURL('**/dashboard');
    assert.deepEqual(writes.splice(0), [{ modules, completeSetup: true }]);
    reads.delete('assistants/service');
    await page.goto('/ai?tab=setup');
    await page.getByRole('heading', { name: 'AI server', exact: true }).waitFor();
    assert.equal(await page.getByRole('group', { name: 'What would you like to set up?' }).count(), 0);
    await page.getByText('No requests waiting for review.').waitFor();
    assert.equal(await page.getByText('Incoming email').count(), 0);
    await page.getByText('Not connected yet', { exact: true }).waitFor();
    assert(!reads.has('assistants/service'), 'A collapsed separate host needs no service read');
    const advanced = page.locator('#ai-server-options-toggle');
    await advanced.click();
    await page.getByText('Running 3 assistants.', { exact: true }).waitFor();
    assert(reads.has('assistants/service'), 'Opening the separate host checks the service');
    await advanced.click();
    await page.getByRole('link', { name: 'Set up your AI', exact: true }).click();
    const step = (name: string) => page.getByRole('heading', { name, level: 1, exact: true });
    await step('Pick your AI').waitFor();
    await button('Continue').click();
    await step('Connect the server').waitFor();
    assert.deepEqual(writes, [], 'Looking through setup makes no key');
    await button('Make the connection key').click();
    await button('Copy command').waitFor();
    assert.deepEqual(writes.splice(0), [{}], 'One key, asked for once');
    await screenshot('installation');
    const looked = page.waitForResponse('**/api/workspace/ai-server');
    await button('Check now').click();
    await (await looked).finished();
    assert.equal(await step('Connected').count(), 0, 'Only a report from the server connects it');
    assert.equal(await button('Ask it').count(), 0);
    connected = true;
    await button('Check now').click();
    await step('Connected').waitFor();
    await button('Continue').click();
    await step('See it work').waitFor();
    await button('Ask it').waitFor();
    // Only the switch says so now, and exerciseSwitches checks that.
    const enable = async () => {
      const granted = page.waitForResponse(response => response.url().endsWith('/assistant/access') && response.request().method() === 'POST');
      await page.getByRole('dialog').getByRole('button', { name: 'Enable' }).click();
      await granted;
    };
    await page.goto(link);
    await button('Request access').waitFor();
    assert.equal(await page.getByText('Sort my inbox').count(), 0);
    await screenshot('goal');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'assistant-action-projects.read');
    assert.deepEqual(writes, [], 'A deep link never grants access');
    await button('Request access').click();
    await button('Send request').click();
    await page.getByText('Waiting for an owner').waitFor();
    assert.deepEqual(writes.pop(), { agent_id, version: 'request', action: 'request', setting: 'read_work' });
    assert(!reads.has('assistant/inboxes'), 'No disabled inbox read');
    await page.goto('/ai?tab=setup');
    await button('Decline').waitFor();
    await page.getByRole('link', { name: 'Manage', exact: true }).waitFor();
    await page.getByText('View defaults', { exact: true }).click();
    await page.getByRole('combobox', { name: 'Preview for' }).click();
    await page.getByText('Task read access only', { exact: true }).click();
    await page.getByText('Unavailable in this example').waitFor();
    await screenshot('owner');
    await button('Approve').click();
    await page.getByRole('dialog').getByRole('button', { name: 'Approve', exact: true }).click();
    await page.getByText(/Approved. The person still needs/).waitFor();
    assert.deepEqual(writes.pop(), { id: 'review', decision: 'approve' });
    await page.goto(link + '&mail');
    await page.getByRole('switch', { name: 'Read work' }).click();
    assert.deepEqual(writes, [], 'Read access requires confirmation after approval');
    await enable();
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

    stage = 'team';
    await page.goto(home + '&view=settings&action=team.read&mail');
    await page.getByText('Look up teammates', { exact: true }).waitFor();
    await page.getByRole('switch', { name: 'Look up teammates' }).click();
    assert.deepEqual(writes, [], 'Team lookup requires confirmation');
    await enable();
    assert.deepEqual(writes.pop(), { agent_id, version: 'team', action: 'enable', setting: 'read_team' });

    drafts = true;
    await page.goto(home + '&view=drafts&mail');
    await page.getByText(/Other mail stays private/).waitFor();
    await screenshot('drafts');
    for (const [label, enabled, next] of [['Check drafts every 5 minutes', true, 'Pause'], ['Pause', false, 'Resume']] as const) {
      assert.doesNotMatch(await page.locator('main').innerText(), /sort/i);
      await button(label).click();
      await button(next).waitFor();
      assert.deepEqual(writes.pop(), { agent_id, version: 'drafts', setting: { id: 'triage', enabled } });
    }
    await page.getByText('Paused.').waitFor();
    assert.doesNotMatch(await page.locator('main').innerText(), /sort/i);

    // A real-size, synthetic screenshot exercises readability as well as loading.
    photoBytes = await page.screenshot({ animations: 'disabled' });
    const photo = home + '&view=photo';
    const hidden = async () => {
      assert.doesNotMatch(await page.locator('main').innerHTML(), /<img|private-message|Review packaging|Spring launch|Who can see it/);
      assert.deepEqual(images, []);
    };
    // Even a stale payload with can_answer still set must not expose a different recipient's photo.
    await page.goto(photo + '&other');
    await button('Review details').click();
    assert(await button('Approve').isDisabled());
    await hidden();
    await page.goto(photo);
    await button('Review details').waitFor();
    await hidden();
    assert.equal(await button('Approve').count(), 0);
    await button('Review details').click();
    const image = page.getByRole('img', { name: 'Private chat photo selected for sharing' });
    assert.equal(await image.evaluate(img => (img as HTMLImageElement).src), origin + imagePath);
    assert.match(await page.locator('main').textContent() ?? '', /Shared outside this chat.*Review packaging.*Spring launch.*Who can see it.*stays off the client portal/);
    assert(await button('Approve').isDisabled());
    releaseImage();
    await page.getByRole('button', { name: 'Approve', exact: true, disabled: false }).waitFor();
    const original = await image.evaluate(img => (img as HTMLImageElement).naturalWidth);
    assert(original >= width - 5);
    const thumbnail = await image.boundingBox();
    assert(thumbnail && thumbnail.width < original);
    await screenshot('photo');
    const readsBeforeZoom = images.length;
    assert.equal(await button('Actual size').count(), 1, 'A scaled approval needs a readable view');
    await button('Actual size').click();
    assert.equal((await image.boundingBox())?.width, original);
    await screenshot('actual');
    const viewport = image.locator('..');
    await viewport.focus();
    await page.keyboard.press('End');
    await page.waitForFunction(() => (document.activeElement?.scrollTop ?? 0) > 0);
    await button('Fit photo').click();
    assert.equal((await image.boundingBox())?.width, thumbnail.width);
    assert.equal(await viewport.evaluate(element => element.scrollTop), 0);
    assert.equal(images.length, readsBeforeZoom, 'Inspect the existing image without another private download');
    assert.deepEqual(writes, [], 'Viewing a photo must not approve it');

    imageFails = true;
    await page.reload();
    await button('Review details').click();
    await page.getByRole('alert').filter({ hasText: 'Photo unavailable. Refresh the page to try again, or decline.' }).waitFor();
    assert(await button('Approve').isDisabled());
    assert.equal(await button('Actual size').count(), 0);
    assert(images.length >= 2 && images.every(url => url === origin + imagePath));
    const declined = page.waitForResponse('**/api/workspace/questions/share/answer');
    await button('Decline').click();
    await declined;
    await page.getByText('You declined').waitFor();
    assert.deepEqual(writes.pop(), { choice: 'reject' });
    assert.equal(await image.count(), 0);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);
    console.log('Passed personal and owner controls', width, theme);
  } catch (error) {
    console.error(errors.slice(0, 4), (await page.locator('main').innerText({ timeout: 1000 }).catch(() => '')).slice(0, 350));
    throw error;
  }
}

async function main() {
  const files = await assets();
  const { path } = findBrowser();
  assert(path);
  const hasTouch = process.argv.includes('--touch');
  // One width or theme per process lets them run side by side.
  const option = (name: string) => process.argv.find(arg => arg.startsWith(`--${name}=`))?.split('=')[1];
  const only = Number(option('width')) || null;
  const themes = (['light', 'dark'] as const).filter(theme => (option('theme') ?? theme) === theme);
  const session = await launch(path, origin, { hasTouch });
  try {
    const widths = process.argv.includes('--profile-matrix')
      ? [320, 360, 390, 430, 639, 640, 767, 768, 844, 1023, 1024, 1280, 1440, 1920]
      : process.argv.includes('--project-tasks') ? (hasTouch ? [320, 390, 1024] : [320, 390, 768, 1024, 1280, 1440, 1920])
      : process.argv.includes('--analytics') || process.argv.includes('--unified') ? [320, 390, 768, 1024, 1440, 1920]
      : process.argv.includes('--responsive') || process.argv.includes('--stability') ? [390] : [390, 1920];
    for (const width of only ? [only] : widths) for (const theme of themes) {
      const page = await session.context.newPage();
      try {
        if (hasTouch) assert(await page.evaluate(() => matchMedia('(pointer: coarse)').matches));
        await exercise(page, files, width, theme);
      } finally { await page.close(); }
    }
  } finally { await session.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
