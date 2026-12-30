import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import type { ChatTrouble } from '../../../src/lib/agent-trouble';
import { DEMO_CHAT_CONNECTIONS, DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY } from '../../../src/lib/assistant-demo';
import { demoAgentTree } from '../../../src/lib/demo-agents-home';

/** A chat bot that stopped receiving messages: the banner, the agent's page and the bot's own row say it, each once, and all go when it works again. */
export async function exerciseChatOutage(page: Page, screen: (name: string) => Promise<void>) {
  const bot = DEMO_CHAT_CONNECTIONS.find(one => one.provider === 'telegram')!;
  const agent = DEMO_MY_ASSISTANT.assistant!;
  const since = new Date(Date.now() - 40 * 60_000).toISOString();
  const trouble: ChatTrouble = { connection_id: bot.id, provider: 'telegram', provider_label: 'Telegram', display_name: bot.display_name,
    bot_handle: bot.bot_handle, problem: 'webhook_gone', since, agent_ids: [agent.id], mine: true };
  let bots: ChatTrouble[] = [trouble];
  const api = '**/api/workspace/**';
  const endpoint = (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    const respond = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (route.request().method() !== 'GET') return route.fallback();
    switch (path) {
      case 'agents/chat-troubles': return respond({ bots });
      case 'agents/tree': return respond(demoAgentTree());
      case 'assistant/activity': return respond(DEMO_MY_ASSISTANT_ACTIVITY);
      case 'agents': return respond({ agents: [] });
      case 'agent-templates': return respond({ templates: [] });
      case 'ai-budgets/mine': return respond(null);
      case 'agents-pause': return respond({ paused_at: null });
      case 'questions': case 'notifications/snoozes': return respond([]);
      case 'notifications': return respond({ items: [], unread: 0, total: 0, next_cursor: null });
      case 'context/workspace': return respond({ can_edit: false, sections: [] });
      case 'me/identities': return respond({ identities: [] });
      case 'app-chat/conversations': return respond({ chats: [] });
      case 'chat-connections': return respond({ connections: [{ ...bot, last_inbound_at: since, problem: bots.length ? { kind: 'webhook_gone', since } : null }] });
      default: return route.fallback();
    }
  };
  const says = 'Telegram bot @acme_assistant_bot isn’t receiving messages.';
  const count = (text: string) => page.getByText(text).locator('visible=true').count();
  await page.route(api, endpoint);
  try {
    // An Owner on another page: the banner, with the way to the fix.
    await page.goto('/ai?directory');
    await page.getByRole('link', { name: 'Fix it' }).waitFor();
    assert.equal(await count(says), 1);
    await screen('chat-outage-banner');
    // Its own page: the row says it, the banner does not repeat it.
    await page.goto('/ai?directory&tab=setup');
    await page.getByText('Choose Replace token in its menu and paste its token again').first().waitFor();
    assert.equal(await page.getByRole('link', { name: 'Fix it' }).count(), 0);
    assert.equal(await count('Not receiving'), 1);
    await screen('chat-outage-setup');
    // The person whose assistant it is: asked to find an Owner, never sent to a page they cannot open.
    await page.goto('/ai?directory&member');
    await page.getByRole('link', { name: 'See what to do' }).click();
    await page.goto('/ai?directory&tab=assistant');
    await page.getByText(says).first().waitFor();
    assert.equal(await count(says), 1);
    assert.equal(await count('Ask an Owner to fix it.'), 1);
    assert.equal(await page.getByRole('link', { name: 'Open chat apps' }).count(), 0);
    await screen('chat-outage-assistant');
    // Working again: nothing is left.
    bots = [];
    await page.reload();
    await page.getByRole('heading', { level: 1 }).first().waitFor();
    await page.waitForLoadState('networkidle');
    assert.equal(await count(says), 0);
  } finally { await page.unroute(api, endpoint); }
}
