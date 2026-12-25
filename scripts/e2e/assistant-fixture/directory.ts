import { exerciseRosterLoading } from './roster-loading';
import { exerciseHeader } from './steady-header';
import assert from 'node:assert/strict';
import { exerciseUpdateRetry } from './update-pages';
import type { Page, Route } from 'playwright-core';
import { DEMO_MY_ASSISTANT, demoAiServerView } from '../../../src/lib/assistant-demo';
import { demoAgentTree } from '../../../src/lib/demo-agents-home';
import { exerciseHire } from './hire';
import { exerciseChats } from './chats';
import { exerciseSuggestionEdits } from './edits';
import { exerciseLanding, measureEntry } from './landing';
import { exerciseSetupRecovery } from './setup-recovery';
import { exerciseTabReads } from './performance';
import { exerciseResponsive } from './responsive';
import { exerciseToolbars } from './toolbars';
import { exerciseAnalytics } from './analytics';

/** Use the real directory, its guide routes and the shared notice slot. */
export async function exerciseDirectory(page: Page, screen: (name: string) => Promise<void>) {
  const tree = demoAgentTree();
  const extra = ['Sparrow', 'Oak', 'Birch', 'Reed', 'Lark', 'Piper', 'Ash', 'Dale'];
  let count = 9;
  let limited = false;
  let since: string | null = null;
  let watches = 0;
  let fullRosters = 0;
  let templates = 0;
  const warmed: string[] = [];
  const endpoint = async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    const respond = (data: unknown) => route.fulfill({ json: { success: true, data } });
    if (route.request().method() !== 'GET') return route.fallback();
    if (/^agents\/[^/]+(\/autonomy)?$/.test(path) && path !== 'agents/tree' && path !== 'agents/troubles') {
      warmed.push(path);
      return respond(null);
    }
    switch (path) {
      case 'agents/tree': return respond({ ...tree, agents: [
        ...tree.agents, ...extra.slice(0, count - 4).map(name => ({ ...tree.agents[3], name, id: name })),
        ...limited ? [] : [{ ...tree.agents[4], name: 'Former agent', id: 'former', retired_at: '2026-01-01' }],
      ] });
      case 'assistant': return limited ? respond({ ...DEMO_MY_ASSISTANT,
        assistant: { ...DEMO_MY_ASSISTANT.assistant, state: 'on_hold', reason: 'paused_by_admin' },
      }) : route.fallback();
      case 'agents': fullRosters++; return respond({ agents: [] });
      case 'agent-templates': templates++; return respond({ templates: [] });
      case 'ai-budgets/mine': return respond(null);
      case 'agents-pause': return respond({ paused_at: null });
      case 'questions': return respond([]);
      case 'notifications/snoozes': return respond([]);
      case 'notifications': {
        const query = new URL(route.request().url()).searchParams;
        assert.equal(query.get('scope'), 'agents', 'Activity previews only request agent updates');
        return respond({ items: [], unread: 0, total: 0, next_cursor: null });
      }
      case 'context/workspace': return respond({ can_edit: false, sections: [] });
      case 'me/identities': return respond({ identities: [] });
      case 'app-chat/conversations': return respond({ chats: [] });
      case 'updates': return respond({ role: 'install', pending: [{ version: '3.0.0' }] });
      case 'ai-server': {
        watches++;
        const server = demoAiServerView();
        // A server that is down stopped reporting then, on the key it uses too.
        const heartbeat = { ...server.heartbeat!, down_since: since, ...since && { reported_at: since } };
        return respond({ ...server, heartbeat, keys: server.keys.map(key => ({ ...key, heartbeat })) });
      }
      default: return route.fallback();
    }
  };
  const api = '**/api/workspace/**';
  const home = '/ai?directory';
  const canvas = page.getByRole('region', { name: 'Agent org chart' });
  const company = page.getByRole('region', { name: /^Company agents/ });
  const guide = (who: 'your assistant' | 'company AI') =>
    page.getByRole('link', { name: 'Guide, How ' + who + ' works', exact: true });
  const view = (mode: 'Table' | 'Canvas') => company.getByRole('button', { name: 'Switch to ' + mode });
  const warning = page.getByRole('link', { name: 'Check setup' });
  const filter = company.getByRole('button', { name: /^Filter/ });
  const checkActions = async () => {
    const chat = page.getByRole('button', { name: 'Chat', exact: true });
    const rows = [[guide('your assistant'), page.getByRole('button', { name: 'Manage', exact: true })],
      [guide('company AI'), view('Canvas')]];
    if (limited) {
      assert.equal(await chat.count(), 0);
      assert.equal(await filter.count(), 0);
    } else {
      rows[0].push(chat);
      rows[1].push(filter);
      assert(await filter.getByText('Filter', { exact: true }).isVisible(), 'Filter has a visible label');
    }
    const card = (await company.boundingBox())!;
    const columns = rows[0].length;
    const cell = (card.width - 34 - (columns - 1) * 8) / columns;
    for (const row of rows) {
      const top = (await row[0].boundingBox())!.y;
      for (const [i, control] of row.entries()) {
        const box = (await control.boundingBox())!;
        assert.equal(box.y, top, 'Mobile controls stay on one row');
        assert.equal(box.height, 36, 'Mobile actions use the same tap height');
        assert(Math.abs(box.x - card.x - 17 - i * (cell + 8)) < 1 && Math.abs(box.width - cell) < 1,
          'Both cards use the full row with matching columns');
        assert(await control.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'The action label fits');
      }
    }
  };
  const update = page.getByRole('link', { name: "See what's new" });
  const heartbeat = async (down: string | null) => {
    since = down;
    const refreshed = page.waitForResponse('**/api/workspace/ai-server');
    await page.evaluate(() => window.dispatchEvent(new Event('refresh-server')));
    await refreshed;
  };
  const fits = async () => {
    await page.waitForFunction(() => {
      const card = document.querySelector('section[aria-labelledby="company-agents"]');
      if (!card) return false;
      const rect = card.getBoundingClientRect();
      return Math.abs(rect.height - Math.max(400, innerHeight - rect.top - 24)) <= 1;
    });
    assert(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
      'The directory should not add a second page scrollbar below a notice');
  };
  await page.route(api, endpoint);
  try {
    if (process.argv.includes('--stability')) {
      await exerciseHeader(page);
      return await exerciseRosterLoading(page);
    }
    if (process.argv.includes('--cache')) {
      await page.goto(home);
      await guide('your assistant').waitFor();
      return await exerciseTabReads(page);
    }
    if (process.argv.includes('--responsive')) {
      await page.goto(home);
      return await exerciseResponsive(page);
    }
    if (process.argv.includes('--hire')) return await exerciseHire(page, screen);
    if (process.argv.includes('--measure')) return await measureEntry(page);
    if (process.argv.includes('--entry')) return await exerciseLanding(page, screen);
    if (process.argv.includes('--toolbars')) return await exerciseToolbars(page, screen);
    if (process.argv.includes('--analytics')) return await exerciseAnalytics(page, screen);
    if (process.argv.includes('--paging')) return await exerciseUpdateRetry(page, screen);
    if (process.argv.includes('--recovery')) {
      await exerciseSetupRecovery(page);
      await exerciseChats(page);
      await exerciseSuggestionEdits(page);
      return;
    }
    const viewport = page.viewportSize()!;
    const phone = viewport.width < 640;
    await page.goto(home);
    await company.getByRole('button', { name: /Canvas|Table|List/ }).waitFor();
    assert.equal(await canvas.count(), phone ? 0 : 1, 'Nine agents start in Table on phones and Canvas elsewhere');
    await guide('your assistant').waitFor();
    await update.waitFor();
    await fits();
    assert.equal(fullRosters, 0, 'A connected directory needs no second roster with assignments and owner details');
    assert.equal(await company.locator(phone ? 'li' : '[data-chart-agent]').count(), 9);
    assert.equal(await page.getByText('AI server connected', { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('pm:agents-view:owner')), null);
    if (phone) await checkActions();
    await screen('directory');
    assert.equal(templates, 0, 'The directory does not need the creation templates');
    const create = page.getByRole('link', { name: 'New agent', exact: true });
    assert.equal(await create.getAttribute('href'), '/ai/agents/new');
    const loaded = page.waitForResponse('**/api/workspace/agent-templates');
    await create.focus();
    await loaded;
    assert.equal(templates, 1, 'Focusing New warms the templates once');
    const profile = company.locator('a[href^="/ai/agents/"]').first();
    const href = await profile.getAttribute('href');
    assert(href);
    assert.deepEqual(warmed, [], 'Opening the directory does not request individual profiles');
    await page.evaluate(() => window.addEventListener('route-prefetch', e => {
      document.body.dataset.route = (e as CustomEvent).detail;
    }, { once: true }));
    const path = href.slice('/ai/'.length);
    const detail = page.waitForResponse('**/api/workspace/' + path);
    const autonomy = page.waitForResponse('**/api/workspace/' + path + '/autonomy');
    await profile.focus();
    assert.equal(await page.locator('body').getAttribute('data-route'), href);
    await Promise.all([detail, autonomy]);
    assert.deepEqual(warmed.sort(), [path, path + '/autonomy'], 'Focus warms one public profile and leaves the private editor closed');
    if (phone) {
      await page.setViewportSize({ width: 320, height: 844 });
      await checkActions();
      await filter.click();
      const retired = page.getByRole('button', { name: /Show retired/ });
      await retired.click();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Filter, 1 active' }).waitFor();
      assert(await filter.evaluate(el => el === document.activeElement), 'Escape restores filter focus');
      await checkActions();
      await page.setViewportSize(viewport);
    }
    await page.getByRole('button', { name: 'Dismiss until the version after 3.0.0' }).click();
    await update.waitFor({ state: 'hidden' });
    await fits();
    await page.evaluate(() => localStorage.removeItem('pm-update-notice-dismissed'));
    await page.reload();
    await update.waitFor();
    await view(phone ? 'Canvas' : 'Table').waitFor();
    await page.setViewportSize({ width: 834, height: 1194 });
    await fits();
    await canvas.waitFor();
    assert((await canvas.boundingBox())!.height > 550);
    await page.setViewportSize(viewport);
    await fits();
    await view(phone ? 'Canvas' : 'Table').waitFor();
    await heartbeat('2026-01-01T00:00:00Z');
    await warning.waitFor();
    assert.equal(await update.count(), 0);
    await page.getByRole('button', { name: 'Dismiss this outage' }).click();
    await update.waitFor();
    await heartbeat(null);
    await heartbeat('2026-01-02T00:00:00Z');
    await warning.waitFor();
    assert.equal(await warning.getAttribute('href'), '/setup/ai');
    await screen('outage');
    await warning.click();
    await page.getByRole('heading', { name: 'Your AI server is offline', exact: true }).waitFor();
    assert.equal(await warning.count(), 0);
    since = null;
    await page.goto(home);
    await guide('your assistant').focus();
    await page.keyboard.press('Enter');
    await page.waitForURL('**/guides/your-assistant?from=agents');
    await page.getByRole('link', { name: 'AI Agents', exact: true }).click();
    await page.goto(home);
    await guide('company AI').click();
    await page.waitForURL('**/guides/company-ai');
    await page.getByRole('link', { name: 'Open Setup', exact: true }).first().waitFor();
    await page.getByRole('link', { name: 'AI Agents', exact: true }).click();

    count = 10;
    await page.goto(home);
    await view('Canvas').waitFor();
    assert.equal(await canvas.count(), 0);
    await fits();
    await screen('directory-list');
    const toggle = await view('Canvas').boundingBox();
    assert(toggle && (phone || toggle.width < 90));
    await view('Canvas').click();
    await canvas.waitFor();
    const table = await view('Table').boundingBox();
    assert(table && Math.abs(table.width - toggle.width) <= 1 && table.height === toggle.height);
    await page.reload();
    await canvas.waitFor();
    await view('Table').click();
    count = 9;
    await page.reload();
    await view('Canvas').waitFor();
    await page.evaluate(() => localStorage.removeItem('pm:agents-view:owner'));
    if (phone) {
      count = 12;
      await page.reload();
      const search = company.getByRole('searchbox', { name: 'Search agents' });
      await search.waitFor();
      await guide('your assistant').waitFor();
      await checkActions();
      assert((await search.boundingBox())!.y > (await filter.boundingBox())!.y + 36);
      await search.fill('Sparrow');
      await company.getByText('Sparrow', { exact: true }).waitFor();
      await checkActions();
      limited = true;
      count = 9;
      await page.reload();
      await view('Canvas').waitFor();
      await guide('your assistant').waitFor();
      await checkActions();
      limited = false;
    }
    await page.goto(home);
    await guide('your assistant').waitFor();
    await exerciseTabReads(page);
    await exerciseSetupRecovery(page);
    await exerciseChats(page);
    await exerciseSuggestionEdits(page);
    await exerciseLanding(page, screen);
    await exerciseUpdateRetry(page, screen);
    await exerciseToolbars(page, screen);
    await exerciseHire(page, screen);
    const ownerReads = watches;
    await page.goto(home + '&member');
    await page.getByText('No agent you can message yet').waitFor();
    await guide('company AI').waitFor();
    assert.equal(watches, ownerReads);
    assert.equal(await warning.count(), 0);
    assert.equal(await update.count(), 0);
  } finally {
    await page.unroute(api, endpoint);
  }
}
