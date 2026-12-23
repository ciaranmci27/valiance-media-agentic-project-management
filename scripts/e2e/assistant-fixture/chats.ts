import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';

/** Even with a valid server default, a broken deep link must not open any thread. */
export async function exerciseChats(page: Page) {
  const api = '**/api/workspace/app-chat/**';
  const agent = { id: 'builder', name: 'Builder', kind: 'company', state: 'ready', avatar: null, role: 'Developer' };
  const message = { id: 'result', from: 'agent', text: 'Deployment checklist', at: new Date().toISOString(), provider: 'app' };
  const conversations: string[] = [];
  const queries: string[] = [];
  const respond = async (route: Route) => {
    const { pathname, searchParams } = new URL(route.request().url());
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    const path = pathname.split('/app-chat/')[1];
    if (path === 'settings') return ok({ away_forward: false, away_channel: null });
    if (path === 'conversations') return ok({
      chats: [{ agent, unread: 0, last_message: null, read_at: null }], open_agent_id: agent.id,
    });
    if (path === 'search') {
      const term = searchParams.get('q') ?? '';
      queries.push(term);
      if (queries.length === 1) return route.fulfill({ status: 400, json: { success: false } });
      return ok({ results: term === 'deploy' ? [{ agent, message }] : [] });
    }
    conversations.push(path);
    return route.fulfill({ status: 404, json: { success: false } });
  };
  await page.route(api, respond);
  try {
    await page.goto('/ai/chat?agent=removed');
    await page.getByText('This chat is unavailable', { exact: true }).waitFor();
    const chats = page.getByRole('region', { name: 'Chats', exact: true });
    const row = chats.getByRole('button', { name: /Builder/ });
    await row.waitFor();
    assert.equal(await row.getAttribute('aria-current'), null);
    const field = chats.getByLabel('Search your chats');
    await field.fill('deploy');
    await chats.getByText('Could not search your chats').waitFor();
    assert.equal(await field.inputValue(), 'deploy');
    assert.equal(await chats.getByText('Nothing matches').count(), 0);
    await chats.getByRole('button', { name: 'Try again' }).click();
    await chats.getByText(message.text, { exact: true }).waitFor();
    await field.fill('missing');
    await chats.getByRole('button', { name: 'Clear filters' }).click();
    await row.waitFor();
    assert.equal(await field.inputValue(), '');
    assert.deepEqual(queries, ['deploy', 'deploy', 'missing']);
    assert.deepEqual(conversations, [], 'No thread read or activity for an inaccessible chat');
  } finally {
    await page.unroute(api, respond);
  }
}
