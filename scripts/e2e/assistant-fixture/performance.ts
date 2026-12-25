import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_AI_BUDGETS, DEMO_AI_BUDGET_USAGE } from '../../../src/lib/ai-budgets-demo';

/** Exercise the real tab buttons, history and cache. Assert request counts,
 * not machine-dependent time budgets. Use a different reply on refresh. */
export async function exerciseTabReads(page: Page) {
  const path = /\/api\/workspace\/ai-budgets(\/usage\?.*)?$/;
  const counts = [0, 0];
  const respond = async (route: Route) => {
    const usage = route.request().url().includes('/usage');
    const nth = ++counts[Number(usage)];
    await new Promise(resolve => setTimeout(resolve, 200));
    const data = usage ? { rows: DEMO_AI_BUDGET_USAGE, migration_pending: false } :
      nth === 1 ? DEMO_AI_BUDGETS : { roles: [], people: [], agents: [], migration_pending: false };
    await route.fulfill({ json: { success: true, data } });
  };
  const budgets = page.getByRole('tab', { name: 'Budgets', exact: true });
  const agents = page.getByRole('tab', { name: 'Agents', exact: true });
  const roles = page.getByText('Role budgets', { exact: true });
  const subtitle = page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) }).locator('p');
  const headerOffsets = () => subtitle.evaluate(description => {
    const header = description.closest('header')!;
    const top = header.getBoundingClientRect().top;
    return {
      title: header.querySelector('h1')!.getBoundingClientRect().top - top,
      description: description.getBoundingClientRect().top - top,
    };
  });
  const frames = () => page.evaluate(() => new Promise<void>(resolve => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
  const ready = () => page.waitForFunction(() =>
    !window.dispatchEvent(new Event('budget-ready', { cancelable: true })), null, { timeout: 5000 });
  const budgetsStillCached = () => page.evaluate(() => {
    window.dispatchEvent(new Event('fill-read-cache'));
    return !window.dispatchEvent(new Event('budget-ready', { cancelable: true }));
  });
  await page.route(path, respond);
  try {
    assert.equal(await subtitle.count(), 1, 'The header has one description');
    assert(await subtitle.isVisible());
    assert.equal(await subtitle.locator('a, button').count(), 0);
    const directory = await subtitle.innerText();
    assert(!directory.includes('My Tasks') && directory.endsWith('.'));
    assert.deepEqual(counts, [0, 0]);
    await budgets.focus();
    await ready();
    assert.deepEqual(counts, [1, 1], 'Both reads start on intent');
    await page.evaluate(() => document.fonts.ready);
    const withAction = await headerOffsets();
    await budgets.click();
    await roles.waitFor();
    assert.notEqual(await subtitle.innerText(), directory, 'The description follows the selected tab');
    assert.deepEqual(await headerOffsets(), withAction, 'Hiding New keeps the title and description in place');
    await agents.click();
    await roles.waitFor({ state: 'hidden' });
    assert.equal(await subtitle.innerText(), directory);
    await page.goBack();
    await roles.waitFor();
    assert.deepEqual(counts, [1, 1], 'Back reuses the fresh view');
    await agents.click();
    await roles.waitFor({ state: 'hidden' });
    await frames();
    await page.evaluate(() => window.dispatchEvent(new Event('budget-changed')));
    await frames();
    assert.deepEqual(counts, [1, 1], 'An inactive tab does not refetch');
    await budgets.evaluate(el => (el as HTMLElement).click());
    await roles.waitFor();
    await page.getByText('No AI budgets yet', { exact: true }).waitFor();
    await ready();
    assert.deepEqual(counts, [2, 2], 'The old view stays visible through one refresh');
    assert(await budgetsStillCached(), 'Filling the cache preserves both reads on the visible tab');
    await page.evaluate(() => window.dispatchEvent(new Event('budget-changed')));
    await ready();
    assert.deepEqual(counts, [3, 3], 'Both mounted reads still refresh once after the cache fills');
    const setup = page.getByRole('tab', { name: 'Setup', exact: true });
    const status = /\/api\/workspace\/assistants\/status$/;
    let reads = 0;
    const roster = async (route: Route) => {
      reads++;
      await route.fulfill({ json: { success: true, data: { assistants: [] } } });
    };
    // The open server options also list the agents each server key runs.
    const served = /\/api\/workspace\/api-keys\/[^/]+\/agents$/;
    const servedAgents = (route: Route) => route.fulfill({ json: { success: true,
      data: { key_id: 'fixture-key', agent_ids: [], all_assistants: true, all_runtime_agents: true, agents: [] } } });
    await page.route(status, roster);
    await page.route(served, servedAgents);
    try {
      const first = page.waitForResponse(status);
      await setup.click();
      await first;
      await page.locator('#ai-server-options-toggle').click();
      const detail = page.getByRole('link', { name: 'Recovery guide', exact: true });
      await detail.waitFor();
      assert(!(await budgetsStillCached()), 'A hidden tab releases its reads for eviction');
      await agents.click();
      await detail.waitFor({ state: 'hidden' });
      await frames();
      await page.evaluate(() => window.dispatchEvent(new Event('health-changed')));
      await frames();
      assert.equal(reads, 1, 'A hidden setup screen does not reread the team');
      const refreshed = page.waitForResponse(status);
      await setup.click();
      await refreshed;
      await detail.waitFor();
      assert.equal(reads, 2, 'Returning preserves the open section and refreshes once');
    } finally {
      await page.unroute(status, roster);
      await page.unroute(served, servedAgents);
    }
  } finally {
    await page.unroute(path, respond);
  }
  await exerciseBudgetRecovery(page, path);
}

/** A missing usage report and a successful empty report have different meanings. */
async function exerciseBudgetRecovery(page: Page, path: RegExp) {
  let report: 'unavailable' | 'populated' | 'empty' = 'unavailable';
  const respond = async (route: Route) => {
    if (!route.request().url().includes('/usage')) {
      return route.fulfill({ json: { success: true, data: DEMO_AI_BUDGETS } });
    }
    if (report === 'unavailable') return route.fulfill({ status: 503, json: { success: false } });
    const rows = report === 'populated' ? DEMO_AI_BUDGET_USAGE : [];
    return route.fulfill({ json: { success: true, data: { rows, migration_pending: false } } });
  };
  await page.route(path, respond);
  try {
    await page.goto('/ai?directory&tab=budgets');
    const summary = page.getByRole('list', { name: 'AI budgets this month' });
    const failure = page.getByText('Could not load this month', { exact: true });
    await failure.waitFor();
    await page.getByText('Role budgets', { exact: true }).waitFor();
    assert.equal(await summary.getByText('Unavailable', { exact: true }).count(), 3);
    assert.equal(await summary.getByText(/^\$?0$/).count(), 0);
    report = 'populated';
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await summary.getByText('$191', { exact: true }).waitFor();
    await failure.waitFor({ state: 'hidden' });
    assert.equal(await summary.getByText('Unavailable', { exact: true }).count(), 0);
    report = 'empty';
    await page.evaluate(() => window.dispatchEvent(new Event('budget-changed')));
    await summary.getByText('$0', { exact: true }).waitFor();
    assert.equal(await summary.getByText('0', { exact: true }).count(), 2);
  } finally {
    await page.unroute(path, respond);
  }
  // The independently authorized usage summary must survive a late or failed settings list.
  report = 'populated';
  let releaseList!: () => void;
  const waitForList = new Promise<void>(resolve => { releaseList = resolve; });
  let queries = 0;
  const slowList = async (route: Route) => {
    if (route.request().url().includes('/usage') || ++queries > 1) return respond(route);
    await waitForList;
    await route.fulfill({ status: 400, json: { success: false } });
  };
  await page.route(path, slowList);
  const viewport = page.viewportSize()!;
  try {
    // Make the linked row start below the fold on desktop and phone.
    await page.setViewportSize({ ...viewport, height: 420 });
    const subject = DEMO_AI_BUDGET_USAGE[1].subject;
    await page.goto('/ai?directory&tab=budgets&subject=' + subject.id);
    const total = page.getByRole('list', { name: 'AI budgets this month' }).getByText('$191', { exact: true });
    await total.waitFor({ timeout: 4000 });
    await page.getByRole('status', { name: 'Loading role budgets' }).waitFor();
    releaseList();
    await page.getByText('Could not load AI budgets', { exact: true }).waitFor();
    assert(await total.isVisible());
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByText('Role budgets', { exact: true }).waitFor();
    assert.equal(queries, 2);
    assert(await total.isVisible());
    await page.waitForFunction(() => {
      const top = document.getElementById('ai-budget-usage')?.getBoundingClientRect().top;
      return top !== undefined && top >= -1 && top < innerHeight / 2;
    }, null, { timeout: 4000 });
  } finally {
    releaseList();
    await page.setViewportSize(viewport);
    await page.unroute(path, slowList);
  }
}
