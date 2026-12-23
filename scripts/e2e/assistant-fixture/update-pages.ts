import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_ATLAS } from '../../../src/lib/demo-agents-home';

export async function exerciseUpdateRetry(page: Page, screen: (name: string) => Promise<void>) {
  const path = '**/api/workspace/notifications?view=updates*';
  const seen: string[] = [];
  const reply = async (route: Route) => {
    const before = new URL(route.request().url()).searchParams.get('before');
    if (before) {
      seen.push(before);
      if (seen.length === 1) return route.fulfill({ status: 400, json: { success: false, error: 'offline' } });
    }
    const items = Array.from({ length: before ? 10 : 5 }, (_, index) => {
      const n = index + (before ? 6 : 1);
      return { id: 'note-' + n, title: 'Agent note ' + n, category: 'agent_message', is_read: true,
        created_at: '2026-10-10T01:02:03Z', message: 'New work' };
    });
    await route.fulfill({ json: { success: true, data: { items, total: 15, unread: 0, next_cursor: before ? null : 'next' } } });
  };
  const decisionsPath = '**/api/workspace/questions?view=decided';
  const history = (route: Route) => route.fulfill({ json: { data: Array.from({ length: 10 }, (_, index) => ({
    id: 'question-' + index, asked_by: DEMO_ATLAS, question: 'Review request ' + (index + 1),
    answered_by: 'owner', answered_at: new Date(Date.now() - index * 60000).toISOString(), answer_text: 'Ready',
  })) } });
  await page.route(decisionsPath, history);
  await page.route(path, reply);
  try {
    await page.goto('/ai?directory&with-runs&paged-activity&tab=activity');
    await page.getByText('Agent note 5', { exact: true }).waitFor();
    const footer = async (noun: string) => {
      const button = page.getByRole('button', { name: new RegExp('Show [0-9]+ more ' + noun) });
      await button.scrollIntoViewIfNeeded();
      return button.evaluate(el => {
        const style = getComputedStyle(el.parentElement!);
        return {
          width: style.borderTopWidth, line: style.borderTopStyle, color: style.borderTopColor,
          spacing: style.paddingBlock, align: style.justifyContent,
        };
      });
    };
    const runs = await footer('runs');
    const updates = await footer('agent updates');
    const decisions = await footer('decisions');
    await screen('directory-activity-footers');
    assert.equal(updates.width, '1px', 'Separate the Show more row from the final activity item');
    assert.equal(updates.line, 'solid');
    assert.notEqual(updates.color, 'rgba(0, 0, 0, 0)');
    assert.deepEqual(updates, decisions, 'Activity lists share the same footer divider, spacing and alignment');
    assert.deepEqual(updates, runs, 'Runs use the same footer as both lists');
    await page.getByRole('button', { name: /Show 5 more agent updates/ }).click();
    const failure = page.getByText('Could not load more updates', { exact: true });
    await failure.waitFor();
    assert.equal(await page.getByText(/^Agent note /).count(), 5);
    await page.getByRole('region', { name: 'Agent updates' }).getByRole('button', { name: 'Try again', exact: true }).click();
    await page.getByText('Agent note 10', { exact: true }).waitFor();
    assert.equal(await failure.count(), 0);
    assert.equal(await page.getByText(/^Agent note /).count(), 10, 'Retry advances only one step');
    assert.deepEqual(await footer('agent updates'), updates, 'The divider survives a retry and the next page');
    await page.getByRole('button', { name: /Show 5 more agent updates/ }).click();
    assert.equal(await page.getByText(/^Agent note /).count(), 15);
    assert.equal(await page.getByRole('button', { name: /more agent updates/ }).count(), 0);
    assert.deepEqual(seen, ['next', 'next']);
  } finally {
    await page.unroute(path, reply);
    await page.unroute(decisionsPath, history);
  }
}
