import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';

/** The user's choice survives the cold read, including canvas on a phone. */
export async function exerciseRosterLoading(page: Page) {
  for (const [width, view] of [[390, 'canvas'], [1920, 'list']] as const) {
    await page.setViewportSize({ width, height: 900 });
    await page.evaluate(mode => localStorage.setItem('pm:agents-view:owner', JSON.stringify(mode)), view);
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const hold = async (route: Route) => { await pending; await route.fallback(); };
    const api = '**/api/workspace/agents/tree*';
    await page.route(api, hold);
    try {
      await page.goto('/ai?directory');
      const card = page.getByRole('region', { name: /^Company agents/ });
      const placeholder = card.getByRole('status', { name: /^Loading agent/ });
      await placeholder.waitFor();
      assert.equal(await placeholder.getAttribute('aria-label'), view === 'canvas' ? 'Loading agent org chart' : 'Loading agents');
      release();
      await card.getByRole('button', { name: view === 'canvas' ? 'Switch to Table' : 'Switch to Canvas' }).waitFor();
      assert.equal(await placeholder.count(), 0);
    } finally {
      release();
      await page.unroute(api, hold);
      await page.evaluate(() => localStorage.removeItem('pm:agents-view:owner'));
    }
  }
}
