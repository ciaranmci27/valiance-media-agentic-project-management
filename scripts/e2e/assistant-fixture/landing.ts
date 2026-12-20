import assert from 'node:assert/strict';
import type { Page, Route, Request } from 'playwright-core';

/** Hold the two directory answers independently of the store, even on a fast machine. */
export async function exerciseLanding(page: Page, screen: (name: string) => Promise<void>) {
  const api = /\/api\/workspace\/(assistant|agents\/tree)$/;
  const targets = ['assistant', 'agents/tree'];
  const counts = [0, 0];
  let resume!: () => void;
  const wait = new Promise<void>(done => { resume = done; });
  const block = async (route: Route) => {
    counts[Number(route.request().url().endsWith('/tree'))]++;
    await wait;
    await route.fallback();
  };
  const roster = page.getByRole('region', { name: /^Company agents/ });
  const manage = page.getByRole('button', { name: 'Manage', exact: true });
  const start = async (url = '') => {
    await page.goto('/ai?directory&boot' + url);
    await page.locator('[data-boot]').waitFor({ state: 'attached' });
  };
  const reveal = () => page.evaluate(() => {
    performance.mark('workspace-ready');
    window.dispatchEvent(new Event('workspace-ready'));
  });
  const ready = async () => {
    await manage.waitFor();
    await roster.getByRole('button', { name: /Switch to/ }).waitFor();
  };
  const paint = async (name: string) => {
    const result = await page.evaluate(() => ({
      ms: Math.round(performance.now() - performance.getEntriesByName('workspace-ready').at(-1)!.startTime),
      loaders: document.body.dataset.loaders ?? '',
    }));
    console.log(name, page.viewportSize()!.width, result, [...counts]);
    return result;
  };
  const updates: string[] = [];
  const noteUpdate = (request: Request) => {
    const url = new URL(request.url());
    if (url.pathname === '/api/workspace/notifications' && url.searchParams.get('scope') === 'agents') updates.push(url.pathname);
  };
  page.on('request', noteUpdate);
  await page.route(api, block);
  try {
    await start();
    const responses = targets.map(path => page.waitForResponse('**/api/workspace/' + path));
    await reveal();
    await roster.waitFor();
    // The slowest path should still show two recognisable cards.
    const loading = page.locator('section.glass-card').first();
    const prev = await roster.boundingBox();
    await screen('directory-pending');
    const cards = await page.locator('section.glass-card').count();
    const hasTitle = await loading.getByText('Your assistant', { exact: true }).count();
    resume();
    await Promise.all(responses);
    await ready();
    await paint('cold');
    const final = await roster.boundingBox();
    assert.equal(cards, 2, 'Keep both directory cards mounted during the first load');
    assert(hasTitle, 'Identify the personal card while it loads');
    assert(prev && final && Math.abs(prev.y - final.y) <= 8, 'The company card should stay in place');
    assert.deepEqual(counts, [1, 1]);
    assert.equal(updates.length, 0, 'Opening the directory must not start the agent updates feed');
    const back = page.getByRole('tab', { name: 'Agents', exact: true });
    await page.getByRole('tab', { name: 'Activity', exact: true }).click();
    await page.evaluate(() => { document.body.dataset.loaders = ''; performance.mark('workspace-ready'); });
    await back.click();
    assert(updates.length > 0, 'Activity should request its own feed');
    await ready();
    assert.equal((await paint('return')).loaders, '');
    assert.deepEqual(counts, [1, 1], 'Warm navigation uses existing answers');
    counts.fill(0);
    await start();
    await page.waitForFunction(() => document.body.dataset.prefetched === 'true', undefined, { timeout: 3500 });
    await reveal();
    await ready();
    assert.equal((await paint('overlap')).loaders, '', 'The directory should open on content when both reads beat the store');
    assert.deepEqual(counts, [1, 1]);
    counts.fill(0);
    await start('&tab=suggestions');
    await reveal();
    await page.getByRole('tab', { name: 'Suggestions', selected: true }).waitFor();
    assert.equal(counts[1], 0, 'Direct access to another tab must skip the roster');
  } finally {
    resume();
    page.off('request', noteUpdate);
    await page.unroute(api, block);
  }
}

/** Optional paired diagnostic. Report timings, never gate a build on elapsed time. */
export async function measureEntry(page: Page) {
  const api = /\/api\/workspace\/(assistant|agents\/tree)$/;
  const reads = [0, 0];
  const delay = async (route: Route) => {
    reads[Number(route.request().url().endsWith('/tree'))]++;
    await new Promise(done => setTimeout(done, 250));
    await route.fallback();
  };
  await page.route(api, delay);
  try {
    for (let i = 0; i < 3; i++) {
      for (const serial of [i % 2 === 0, i % 2 !== 0]) {
        reads.fill(0);
        await page.goto('/ai?directory&boot' + (serial ? '&serial' : ''));
        await page.locator('[data-boot]').waitFor({ state: 'attached' });
        // Hold only the fixture's workspace. Both variants use the same API and UI.
        await new Promise(done => setTimeout(done, 400));
        await page.evaluate(() => {
          performance.mark('workspace-ready');
          window.dispatchEvent(new Event('workspace-ready'));
        });
        const result = await page.waitForFunction(() => {
          const buttons = Array.from(document.querySelectorAll('section.glass-card button'))
            .filter(button => button.getBoundingClientRect().width > 0)
            .map(button => button.textContent?.trim());
          if (!buttons.includes('Manage') || !buttons.some(text => text?.startsWith('Switch to'))) return false;
          return {
            ms: Math.round(performance.now() - performance.getEntriesByName('workspace-ready')[0].startTime),
            loading: document.body.dataset.loaders === 'visible',
          };
        }, undefined, { timeout: 5000 });
        assert.deepEqual(reads, [1, 1]);
        console.log('measurement', JSON.stringify({ width: page.viewportSize()!.width, serial, result: await result.jsonValue() }));
        await result.dispose();
      }
    }
  } finally {
    await page.unroute(api, delay);
  }
}
