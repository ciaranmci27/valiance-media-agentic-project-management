import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY } from '../../../src/lib/assistant-demo';
import { profileDraftOf } from '../../../src/lib/agent-personalization';
import { demoAgentAutonomy } from '../../../src/lib/demo-agent-profile';
import { NO_FORGOTTEN } from '../../../src/lib/assistant-setup';

const agent = DEMO_MY_ASSISTANT.assistant!;
const profile = 'agents/' + agent.id + '/profile';
const autonomy = 'agents/' + agent.id + '/autonomy';
/** Each link, the tab it opens, one read it needs, and what shows before and after that read. */
const sections = [
  ['profile', 'Profile', profile, 'Loading profile', 'Identity'],
  ['activity', 'Overview', 'assistant/activity', 'Loading activity', 'Recent activity'],
  ['connections', 'Connections', 'me/identities', 'Loading chat accounts', 'Chat accounts'],
  ['memory', 'Profile', 'assistant/memory', 'Loading what it remembers', 'What Sage knows about you'],
  ['settings', 'Abilities', autonomy, 'Loading abilities', 'What it does for you'],
  ['overview', 'Overview', 'ai-budgets/mine', 'Loading overview', /Sage Online$/],
] as const;

function hold() {
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  return { ready, release };
}

/**
 * Delay access and the individual read separately. A warm return does neither again.
 * Answers every view whose cards moved while loading, so one jump does not hide the other checks.
 */
export async function exerciseAssistantViews(page: Page): Promise<string[]> {
  const moved: string[] = [];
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
  // Pausing is rare, so it sits in the header's menu on every tab.
  const more = page.getByRole('button', { name: 'More actions for Sage', exact: true });
  const canPause = async () => {
    await more.click();
    const pause = page.getByRole('menuitem', { name: 'Pause', exact: true });
    await pause.waitFor();
    assert(await pause.isEnabled());
    await page.keyboard.press('Escape');
    await pause.waitFor({ state: 'hidden' });
  };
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
      const known = await top();
      if (Math.abs(known - start) >= 2) moved.push(`${view} moved ${known - start}px after identity`);
      const before = view === 'settings' ? await more.boundingBox() : null;
      await checkAnchor(hash, 'before content');
      const loaded = page.waitForResponse('**/api/workspace/' + resource);
      content.release();
      await loaded;
      await page.getByRole('heading', { name: heading, exact: true }).last().waitFor();
      await page.getByRole('status', { name: loading, exact: true }).waitFor({ state: 'hidden' });
      const ready = await top();
      if (Math.abs(ready - known) >= 2) moved.push(`${view} moved ${ready - known}px after content`);
      await checkAnchor(hash, 'loaded');
      if (before) {
        await page.getByRole('status', { name: 'Loading approval choices' }).waitFor({ state: 'hidden' });
        assert.deepEqual(await more.boundingBox(), before);
        await canPause();
        assert(await page.getByRole('switch', { name: 'Read work', exact: true }).isEnabled(), 'Other abilities stay usable');
        const failure = page.getByRole('alert').filter({ hasText: 'Could not load approval choices' });
        await failure.waitFor();
        await failure.getByRole('button', { name: 'Try again' }).click();
        await page.getByText('How much it asks', { exact: true }).waitFor();
        assert(!await failure.isVisible());
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), view + ' overflow');
      assert.equal(counts.get(resource), view === 'settings' ? 2 : 1);
      for (const [, tab, other] of sections) if (tab !== label) assert(!counts.has(other), 'Unrequested ' + other);
    }
    for (const [view, label, resource, loading] of sections) {
      // Two links share a tab, and Overview is already open.
      if (label === 'Overview' || view === 'memory') continue;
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
    // A guest's Profile holds only what it remembers, never the private profile editor.
    await page.getByRole('heading', { name: 'What Sage knows about you', exact: true }).waitFor();
    assert.equal(await tab('Profile').getAttribute('aria-selected'), 'true');
    assert.equal(await page.getByRole('heading', { name: 'Identity', exact: true }).count(), 0);
    await tab('Abilities').focus();
    await tab('Abilities').click();
    await page.getByRole('heading', { name: 'What it does for you' }).waitFor();
    await canPause();
    assert(!await page.getByRole('heading', { name: 'Routines' }).count());
    assert(!await page.getByRole('heading', { name: 'When it asks first' }).count());
    for (const path of [profile, autonomy, 'assistant/routines', 'assistant/access']) {
      assert(!counts.has(path), 'Guest requested ' + path);
    }
    memory = false;
    counts.clear();
    await page.goto('/ai?directory&tab=assistant&view=memory');
    await page.getByRole('heading', { name: 'Identity', exact: true }).waitFor();
    assert.equal(await tab('Profile').getAttribute('aria-selected'), 'true');
    assert(!await page.locator('#assistant-memory').count() && !counts.has('assistant/memory'), 'No memory without that ability');
    console.log('Checked assistant views', page.viewportSize()?.width, await page.locator('html').getAttribute('data-theme'));
    return moved;
  } finally {
    identity.release();
    content.release();
    await page.unroute(api, respond);
  }
}
