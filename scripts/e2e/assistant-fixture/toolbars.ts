import assert from 'node:assert/strict';
import type { Locator, Page } from 'playwright-core';

export async function exerciseToolbars(page: Page, screen: (name: string) => Promise<void>) {
  const header = (name: string) => page.getByRole('heading', { level: 2 }).filter({ has: page.getByText(name, { exact: true }) }).locator('..');
  const filter = (row: Locator) => row.getByRole('button', { name: /^Filter/ });
  const text = (name: string) => page.getByText(name, { exact: true }).waitFor();
  const checkRow = async (...controls: Locator[]) => {
    for (const control of controls) {
      await control.waitFor();
      assert.equal((await control.boundingBox())!.height, 36, 'Card actions match the regular view switch at every width');
      if (await control.getAttribute('role') === 'tablist') {
        for (const tab of await control.getByRole('tab').all()) {
          assert.equal((await tab.boundingBox())!.height, 30, 'Keep an even inset around the selected view');
        }
      }
      assert(await control.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'The control fits its label');
      if ((await control.getAttribute('aria-label'))?.startsWith('Filter')) {
        assert(await control.getByText('Filter', { exact: true }).isVisible(), 'A filter beside words also uses words');
      }
    }
  };
  // Hold the first read until the card can be inspected, even on a fast machine.
  const loading = async (tab: string, request: string, label: string, row: Locator) => {
    let release!: () => void;
    const ready = new Promise<void>(resolve => { release = resolve; });
    await page.route('**/api/workspace/notifications' + request, async route => {
      await ready;
      await route.fallback();
    }, { times: 1 });
    try {
      await page.goto('/ai?directory&tab=' + tab);
      await page.getByRole('status', { name: label }).waitFor();
      await row.waitFor();
      await screen('directory-' + tab + '-loading');
    } finally {
      release();
    }
  };

  const suggestions = header('Suggestions');
  await loading('suggestions', '/snoozes', 'Loading suggestions', suggestions);
  await text('No pending suggestions');
  assert.equal(await suggestions.getByRole('tablist').count(), 0, 'Status belongs inside the filter');
  await checkRow(suggestions.getByRole('button', { name: 'Filter, 1 active' }));
  const before = (await filter(suggestions).boundingBox())!;
  await filter(suggestions).click();
  const option = (name: string) => page.getByRole('dialog', { name: 'Filters' }).getByRole('button', { name, exact: true });
  await option('Waiting').click();
  assert.equal(await filter(suggestions).getAttribute('aria-label'), 'Filter, 2 active');
  await option('Pending').click();
  await text('No requests waiting on agents');
  await option('All').click();
  await text('No suggestions yet');
  await option('Approved').click();
  await page.keyboard.press('Escape');
  await text('No matching suggestions');
  await checkRow(suggestions.getByRole('button', { name: 'Filter, 1 active' }));
  const after = (await filter(suggestions).boundingBox())!;
  assert(Math.abs(after.width - before.width) < 1 && Math.abs(after.y - before.y) < 1, 'An active filter must not resize the controls');
  await screen('directory-suggestions');

  const updates = header('Agent updates');
  await loading('activity', '?view=updates*', 'Loading agent updates', updates);
  await text('No agent updates');
  await page.goto('/ai?directory&demo&tab=activity');
  const markRead = updates.getByRole('button', { name: 'Mark all read' });
  await checkRow(markRead);
  assert.equal(await page.getByRole('tablist', { name: 'Activity views' }).count(), 0);
  const runs = header('Runs');
  await runs.getByText(/^\d+ runs?$/).waitFor();
  await checkRow(filter(runs));
  await text('No recent decisions');
  await screen('directory-updates');
  const first = (await updates.boundingBox())!.y;
  const position = (await runs.boundingBox())!.y;
  assert(first < position, 'The table follows the two activity summaries');
  await filter(runs).click();
  const pick = (label: string) => page.getByRole('dialog').getByRole('button', { name: label, exact: true });
  await pick('Running').click();
  await pick('Failed').click();
  await page.keyboard.press('Escape');
  assert.deepEqual(new URL(page.url()).searchParams.get('status')?.split(',').sort(), ['failed', 'running']);
  assert.equal(await filter(runs).getAttribute('aria-label'), 'Filter, 2 active');
  assert((await updates.boundingBox())!.y < (await runs.boundingBox())!.y, 'Filtering does not reorder the page');
  await page.goto('/ai?directory&demo&tab=activity&view=runs&status=failed,running');
  await checkRow(filter(runs));
  assert((await runs.boundingBox())!.y < (await updates.boundingBox())!.y, 'An analytics link opens at runs');
  await screen('directory-runs');

  await page.goto('/ai?directory&demo&tab=analytics');
  const report = header('Overview');
  await checkRow(filter(report), report.getByRole('combobox', { name: 'Date range' }));
  await screen('directory-analytics');
}
