import assert from 'node:assert/strict';
import type { Page, Request, Route } from 'playwright-core';
import { demoAiServerView } from '../../../src/lib/assistant-demo';
import { widths } from './responsive';

/** Check both progress paths. The step numbers must never cover a neighbouring label. */
async function checkSetupWidths(page: Page) {
  const initial = page.viewportSize()!;
  if (initial.width !== 390) return;
  const failures: string[] = [];
  await page.evaluate(() => document.fonts.ready);
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 568 ? 320 : initial.height });
    const errors = await page.getByRole('navigation', { name: 'Agent setup steps' }).evaluate(async nav => {
      await new Promise(requestAnimationFrame);
      const issues: string[] = [];
      if (document.documentElement.scrollWidth > innerWidth + 1) issues.push('page overflows');
      const items = Array.from(nav.querySelectorAll('li')).map(item => item.firstElementChild!.getBoundingClientRect());
      if (items.some((item, i) => i > 0 && items[i - 1].right > item.left)) issues.push('progress steps overlap');
      return issues;
    });
    if (errors.length) failures.push(width + 'px ' + errors.join(', '));
  }
  await page.setViewportSize(initial);
  assert.deepEqual(failures, []);
}

/** Exercise direct entry as a member, then create a demo agent without a connection. */
export async function exerciseHire(page: Page, screen: (name: string) => Promise<void>) {
  const calls: string[] = [];
  const api = (request: Request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) calls.push(request.method());
  };
  const next = () => page.getByRole('button', { name: 'Next', exact: true }).click();
  page.on('request', api);
  try {
    await page.goto('/ai/agents/new?member');
    await page.getByRole('link', { name: 'Open AI Agents' }).waitFor();
    assert.match(await page.locator('body').innerText(), /You can't create agents yet/);
    await screen('hire-member');
    assert.deepEqual(calls, [], 'No setup reads before access');
    await page.goto('/ai/agents/new?demo');
    await page.getByText('Start blank', { exact: true }).click();
    assert.equal(await page.getByRole('heading', { level: 1 }).innerText(), 'New agent');
    await checkSetupWidths(page);
    await screen('new-agent');
    await next();
    await page.getByLabel(/^Name/).first().fill('Simulated helper');
    await next();
    await page.getByText('Who does it work for?', { exact: true }).waitFor();
    await next();
    await page.getByText('Who can use it?', { exact: true }).waitFor();
    await next();
    await page.getByText('Where does it work?', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
    const create = page.getByRole('switch', { name: /Give it access now/ });
    await create.waitFor();
    if (await create.getAttribute('aria-checked') === 'true') await create.click();
    await page.getByText(/No key or hosting/).waitFor();
    await page.getByRole('button', { name: 'Review', exact: true }).last().click();
    await page.getByRole('heading', { name: 'Create Simulated helper?', exact: true }).waitFor();
    const submit = page.getByRole('button', { name: 'Create agent', exact: true });
    await submit.waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(), /\b(hire[ds]?|hiring)\b/i);
    assert.equal(await page.getByText('Where does it run?').count(), 0);
    await checkSetupWidths(page);
    await screen('hire-no-connection');
    await submit.press('Enter');
    await page.getByText('No agent was saved.', { exact: true }).waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Demo complete', exact: true }).count(), 1);
    const progress = page.getByRole('navigation', { name: 'Agent setup steps' });
    assert.equal(await progress.locator('[aria-current="step"]').locator('span').last().textContent(), 'Done');
    assert.doesNotMatch(await progress.innerText(), /Connect/);
    await screen('new-agent-finished');
    await page.goto('/ai/agents/new?demo&mode=ai');
    await page.getByRole('button', { name: 'Let Claude set up agents for the next hour' }).click();
    const consent = page.getByRole('dialog', { name: 'Allow AI setup?' });
    await consent.getByText(/^Create agents and set their names/).waitFor();
    assert.doesNotMatch(await consent.innerText(), /\b(hire[ds]?|hiring)\b/i);
    await page.keyboard.press('Escape');
    await consent.waitFor({ state: 'hidden' });
    assert(!calls.some(method => method !== 'GET'), 'Demo steps stay local');
    await exerciseServerCheck(page, next, screen);
  } finally {
    page.off('request', api);
  }
}

/** Review can open before the server answers. A key without a heartbeat is not a connection. */
async function exerciseServerCheck(page: Page, next: () => Promise<void>, screen: (name: string) => Promise<void>) {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  let checks = 0;
  let releaseRefresh!: () => void;
  const refresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
  const api = '**/api/workspace/**';
  const createdId = 'df9de0b1-86cc-44ae-b940-ab18d960a5b4';
  let created = 0;
  const endpoint = async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const reply = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (request.method() === 'POST' && path === '/api/workspace/agents') {
      created++;
      return reply({ agent: { id: createdId, name: 'Fixture agent' }, assignments: [], runtime_hosted: true });
    }
    if (request.method() !== 'GET') return route.abort();
    switch (path.slice('/api/workspace/'.length)) {
      case 'agent-templates': return reply({ templates: [{
        key: 'helper', label: 'Helper', description: 'Review projects.', scopes: ['projects.read'], rules: {}, settings: [],
      }] });
      case 'agents/tree': return reply({ agents: [], max_levels: 4 });
      case 'agents/scopes': return reply({ scopes: ['projects.read'] });
      case 'agents/roles': return reply({ roles: [] });
      case 'groups': return reply({ groups: [] });
      case 'key-settings': return reply({ agent_key_lifetime_days: null });
      case 'ai-server':
        await pending;
        if (++checks === 1) return route.fulfill({ status: 400, json: { success: false, error: 'Offline' } });
        if (checks === 2) return reply({ ...demoAiServerView(), heartbeat: null });
        await refresh;
        if (checks === 3) return route.fulfill({ status: 400, json: { success: false, error: 'Offline' } });
        return reply(demoAiServerView());
      default: return route.fallback();
    }
  };
  await page.route(api, endpoint);
  try {
    await page.goto('/ai/agents/new');
    await page.getByRole('radio', { name: 'Helper', exact: true }).click();
    await next();
    await page.getByLabel(/^Name/).first().fill('Fixture agent');
    await next();
    await next();
    await next();
    await page.getByRole('button', { name: 'Skip for now', exact: true }).click();
    await page.getByRole('button', { name: 'Review', exact: true }).last().click();
    await page.getByLabel('Checking your AI server', { exact: true }).waitFor();
    assert.equal(await page.locator('nav[aria-label="Agent setup steps"] li[title="Connect"]').count(), 1);
    assert.equal(await page.getByText(/Set up your AI server in AI Agents/).count(), 0);
    const self = page.getByRole('radio', { name: /connect its host myself/ });
    await self.click();
    release();
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByText(/Check the server in AI Agents/).waitFor();
    assert.equal(await self.getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByText('Your AI server is connected').count(), 0);
    assert.equal(checks, 2);

    const revisit = async () => {
      await page.getByRole('button', { name: 'Back', exact: true }).click();
      await page.getByRole('button', { name: 'Review', exact: true }).last().click();
    };
    await revisit();
    await page.getByText(/Check the server in AI Agents/).waitFor();
    assert.equal(checks, 2, 'Returning right away reuses the check');
    // Age only this document's cache clock, leaving the server clock alone.
    await page.evaluate(() => {
      const now = Date.now;
      Date.now = () => now() + 4 * 60_000;
    });
    await revisit();
    await page.getByLabel('Checking your AI server', { exact: true }).waitFor({ timeout: 4000 });
    assert.equal(await page.getByText(/Check the server in AI Agents/).count(), 0);
    releaseRefresh();
    const retry = page.getByRole('button', { name: 'Try again', exact: true });
    await retry.waitFor();
    assert.equal(checks, 3, 'A long draft rechecks hosting once');
    assert.equal(await page.getByText(/Check the server in AI Agents/).count(), 0);
    await retry.click();
    await page.getByText('Your AI server is connected', { exact: true }).waitFor();
    assert.equal(await self.getAttribute('aria-checked'), 'true');
    assert.equal(checks, 4);
    await page.getByRole('radio', { name: /Run it on the AI server/ }).click();
    await page.getByRole('button', { name: 'Create agent', exact: true }).click();
    await page.getByRole('heading', { name: 'Fixture agent is set to run on your AI server' }).waitFor();
    await next();
    await page.getByRole('heading', { name: 'Agent created', exact: true }).waitFor();
    const finish = page.locator('#step-done').locator('..');
    assert.deepEqual(await finish.locator('button, a').allInnerTexts(), ['Create another', 'Open agent']);
    await screen('new-agent-created');
    await page.reload();
    const access = page.getByRole('link', { name: 'Open agent access' });
    await access.waitFor();
    assert.equal(await access.getAttribute('href'), '/ai/agents/' + createdId + '?tab=people');
    assert.equal(await page.getByRole('button', { name: 'Create agent', exact: true }).count(), 0);
    assert.equal(created, 1);
  } finally {
    release();
    releaseRefresh();
    await page.unroute(api, endpoint);
  }
}
