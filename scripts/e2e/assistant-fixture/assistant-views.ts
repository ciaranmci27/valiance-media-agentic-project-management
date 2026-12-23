import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY } from '../../../src/lib/assistant-demo';
import { profileDraftOf } from '../../../src/lib/agent-personalization';
import { demoAgentAutonomy } from '../../../src/lib/demo-agent-profile';
import { NO_FORGOTTEN } from '../../../src/lib/assistant-setup';

const agent = DEMO_MY_ASSISTANT.assistant!;
const profile = 'agents/' + agent.id + '/profile';
const autonomy = 'agents/' + agent.id + '/autonomy';
const sections = [
  ['profile', 'Profile', profile, 'Loading profile', 'Identity'],
  ['activity', 'Activity', 'assistant/activity', 'Loading activity', 'Recent activity'],
  ['connections', 'Connections', 'me/identities', 'Loading chat accounts', 'Chat accounts'],
  ['memory', 'Memory', 'assistant/memory', 'Loading what it remembers', 'What Sage knows about you'],
  ['settings', 'Settings', autonomy, 'Loading assistant settings', 'Assistant settings'],
  ['overview', 'Overview', 'ai-budgets/mine', 'Loading overview', 'Sage'],
] as const;

function hold() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

/** Delay access and the individual read separately. A warm return does neither again. */
export async function exerciseAssistantViews(page: Page) {
  const api = '**/api/workspace/**';
  const counts = new Map<string, number>();
  let identity = hold();
  let content = hold();
  let delayed = '';
  let memory = true;
  let failApproval = true;
  const checkAnchor = async (hash: string, phase: string) => {
    if (hash) assert(await page.locator(hash).evaluateAll(nodes =>
      nodes.length === 1 && nodes[0].getClientRects().length > 0), hash + ' ' + phase);
  };
  const respond = async (route: Route) => {
    const path = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    counts.set(path, (counts.get(path) ?? 0) + 1);
    if (path === delayed) await content.ready;
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    switch (path) {
      case 'assistant':
        await identity.ready;
        return ok(memory ? DEMO_MY_ASSISTANT : { ...DEMO_MY_ASSISTANT, capabilities: undefined });
      case profile: return ok({ agent_id: agent.id, personal: true, revision: 'one', avatar_url: null,
        can_edit: true, can_edit_style: true, can_edit_timezone: false, draft: profileDraftOf(agent, null, true),
        preview: { available: false, reason: null, delivery: '' } });
      case 'assistant/memory': return ok({ remembering: true, groups: [], total: 0, forgotten: NO_FORGOTTEN });
      case 'assistant/activity': return ok(DEMO_MY_ASSISTANT_ACTIVITY);
      case autonomy:
        if (failApproval) {
          failApproval = false;
          return route.fulfill({ status: 400, json: { success: false, error: 'Unavailable' } });
        }
        return ok(demoAgentAutonomy(agent.id));
      case 'assistant/access': return ok({ agent_id: agent.id, options: [] });
      default: return route.fallback();
    }
  };
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const card = page.locator('main section.glass-card:visible').first();
  const top = () => card.evaluate(el => el.getBoundingClientRect().top + window.scrollY);
  await page.route(api, respond);
  try {
    for (const [view, label, resource, loading, heading] of sections) {
      counts.clear();
      identity = hold();
      content = hold();
      delayed = resource;
      const hash = view === 'memory' ? '#assistant-memory' : view === 'connections' ? '#linked-accounts' : '';
      await page.goto('/ai?directory&tab=assistant&view=' + view + hash);
      await card.waitFor();
      assert(!await page.getByText('Check your assistant access and setup options.').isVisible(), view);
      assert(await page.getByRole('status', { name: loading, exact: true }).isVisible(), 'Correct entry layout for ' + view);
      await checkAnchor(hash, 'before identity');
      const start = await top();
      assert(!counts.has(resource), 'Access before reading ' + view);
      const requested = page.waitForRequest('**/api/workspace/' + resource);
      identity.release();
      await requested;
      await tab(label).waitFor();
      assert.equal(await tab(label).getAttribute('aria-selected'), 'true');
      assert(Math.abs(await top() - start) < 2, view + ' moved after identity');
      const pause = page.getByLabel('Assistant settings', { exact: true }).getByRole('button', { name: 'Pause', exact: true });
      const before = view === 'settings' ? await pause.boundingBox() : null;
      await checkAnchor(hash, 'before content');
      const loaded = page.waitForResponse('**/api/workspace/' + resource);
      content.release();
      await loaded;
      await page.getByRole('heading', { name: heading, exact: true }).last().waitFor();
      await page.getByRole('status', { name: loading, exact: true }).waitFor({ state: 'hidden' });
      assert(Math.abs(await top() - start) < 2, view + ' moved after content');
      await checkAnchor(hash, 'loaded');
      if (before) {
        await page.getByRole('status', { name: 'Loading approval choices' }).waitFor({ state: 'hidden' });
        assert.deepEqual(await pause.boundingBox(), before);
        assert(await pause.isEnabled());
        const failure = page.getByRole('alert').filter({ hasText: 'Could not load approval choices' });
        await failure.waitFor();
        await failure.getByRole('button', { name: 'Try again' }).click();
        await page.getByText('How much it asks', { exact: true }).waitFor();
        assert(!await failure.isVisible());
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), view + ' overflow');
      assert.equal(counts.get(resource), view === 'settings' ? 2 : 1);
      for (const [, , other] of sections) if (other !== resource) assert(!counts.has(other), 'Unrequested ' + other);
    }
    for (const [, label, resource, loading] of sections.slice(0, -1)) {
      const warmed = page.waitForResponse('**/api/workspace/' + resource);
      await tab(label).focus();
      await warmed;
      await tab(label).click();
      await tab('Overview').click();
      await tab(label).click();
      assert.equal(await tab(label).getAttribute('aria-selected'), 'true');
      assert(!await page.getByRole('status', { name: loading }).isVisible());
      assert.equal(counts.get(resource), 1, 'Reused ' + label);
    }
    counts.clear();
    await page.goto('/ai?directory&tab=assistant&view=profile&guest-assistant');
    await tab('Overview').waitFor();
    assert.equal(await tab('Overview').getAttribute('aria-selected'), 'true');
    assert.equal(await tab('Profile').count(), 0);
    await tab('Settings').focus();
    await tab('Settings').click();
    await page.getByRole('heading', { name: 'Assistant settings' }).waitFor();
    assert(await page.getByRole('button', { name: 'Pause', exact: true }).isEnabled());
    assert(!await page.getByRole('heading', { name: 'Routines' }).count());
    for (const path of [profile, autonomy, 'assistant/routines', 'assistant/access']) {
      assert(!counts.has(path), 'Guest requested ' + path);
    }
    memory = false;
    counts.clear();
    await page.goto('/ai?directory&tab=assistant&view=memory');
    await tab('Overview').waitFor();
    assert.equal(await tab('Overview').getAttribute('aria-selected'), 'true');
    assert(!await tab('Memory').count() && !counts.has('assistant/memory'));
    console.log('Passed assistant views', page.viewportSize()?.width, await page.locator('html').getAttribute('data-theme'));
  } finally {
    identity.release();
    content.release();
    await page.unroute(api, respond);
  }
}
