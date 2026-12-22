import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_MY_ASSISTANT } from '../../../src/lib/assistant-demo';
import { DEMO_ATLAS } from '../../../src/lib/demo-agents-home';
import { demoAgentDetail } from '../../../src/lib/demo-agent-profile';
import { original } from './profile-check';
import { exerciseZonePicker } from './zone-picker';

type Screen = (name: string) => Promise<void>;

/** Hold the real read open so a fast fixture cannot skip the first paint. */
export async function exerciseProfileLayout(page: Page, screen: Screen) {
  const path = '**/api/workspace/agents/test/profile';
  await page.addInitScript(() => {
    const list = Intl.supportedValuesOf;
    Intl.supportedValuesOf = key => {
      if (key === 'timeZone') {
        const counts = document.documentElement.dataset;
        counts.zoneLists = String(Number(counts.zoneLists ?? 0) + 1);
      }
      return list(key);
    };
  });
  const boxes = () => page.locator('main .card-row > section').evaluateAll(cards =>
    cards.map(card => {
      const { x, y, width, height } = card.getBoundingClientRect();
      return { title: card.querySelector('h2')?.textContent, x, y, width, height };
    }));
  const layouts = [
    { kind: 'company', personal: false, style: true },
    { kind: 'personal', personal: true, style: true },
    { kind: 'limited', personal: false, style: false },
    { kind: 'manager', personal: true, style: false },
  ];
  for (const { kind, personal, style } of layouts) {
    const data = { ...original, personal, can_edit: style || kind === 'manager', can_edit_style: style, can_edit_timezone: !personal && style };
    let release!: () => void;
    let pending = new Promise<void>(resolve => { release = resolve; });
    let reads = 0;
    const answer = async (route: Route) => {
      reads++;
      await pending;
      await route.fulfill({ json: { success: true, data } });
    };
    await page.route(path, answer);
    try {
      await page.goto('/ai?view=profile-check&kind=' + kind);
      const loading = page.getByRole('status', { name: 'Loading profile' });
      await loading.waitFor();
      await page.evaluate(() => document.fonts.ready);
      const before = await boxes();
      if (data.can_edit) assert.equal(await loading.getByText(/Only an editor/).count(), 0, 'Style access is separate from identity editing');
      if (style) await screen('editor-' + kind + '-loading');
      const name = page.getByRole('textbox', { name: 'Name', exact: true });
      assert.equal(await name.count(), 0, 'Do not offer edits before the first permission check');
      const at = await page.evaluate(() => performance.now());
      release();
      await name.waitFor();
      assert.equal(await name.isEditable(), data.can_edit);
      const elapsed = Math.round(await page.evaluate(start => performance.now() - start, at));
      const mounted = await boxes();
      if (style) await screen('editor-' + kind + '-ready');
      const lists = () => page.evaluate(() => Number(document.documentElement.dataset.zoneLists ?? 0));
      console.log('Profile', kind, 'ms', elapsed, 'zone lists on mount', await lists(), 'heights', before.map(c => c.height), mounted.map(c => c.height));
      assert.equal(mounted.length, style ? (personal ? 3 : 4) : 1);
      assert.deepEqual(before.map(c => c.title), mounted.map(c => c.title), 'Every visible card retains its own heading');
      for (const [i, card] of mounted.entries()) {
        const placeholder = before[i];
        assert.equal(placeholder.x, card.x);
        assert.equal(placeholder.width, card.width);
        assert(Math.abs(placeholder.y - card.y) <= 36, card.title + ' moved by more than one field');
        assert(Math.abs(placeholder.height - card.height) <= 40, card.title + ' changed by more than one field');
      }
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert.equal(await lists(), 0, 'A saved time zone needs no full directory');
      assert.equal(reads, 1);
      if (!data.can_edit_timezone) continue;
      await exerciseZonePicker(page);
      const zone = page.getByRole('combobox', { name: 'Time zone' });
      await zone.focus();
      await zone.press('Enter');
      await zone.fill('Chicago');
      await page.getByRole('option', { name: /Chicago/ }).click();
      assert.match(await zone.innerText(), /Chicago/);
      assert.equal(await lists(), 1, 'One list is enough for search and selection');
      await name.fill('Unsaved change');
      pending = new Promise<void>(resolve => { release = resolve; });
      await page.evaluate(() => window.dispatchEvent(new Event('check-profile')));
      await name.waitFor({ state: 'hidden' });
      assert.equal(await loading.count(), 1, 'An access recheck must not leave the profile blank');
      assert.equal(await page.getByText('Unsaved change').count(), 0);
      release();
      await name.waitFor();
      assert.equal(await name.inputValue(), 'Unsaved change');
      assert.match(await zone.innerText(), /Chicago/);
      assert.equal(reads, 2);
    } finally {
      release();
      await page.unroute(path, answer);
    }
  }
}

export async function exerciseProfileHistory(page: Page, screen: Screen) {
  const sample = demoAgentDetail(DEMO_ATLAS)!;
  const detail = { ...sample, agent: { ...sample.agent, id: 'test' }, is_owner: true, can_manage: true };
  const path = '**/api/workspace/**';
  const endpoint = (route: Route) => route.fulfill({ json: {
    success: true, data: route.request().url().endsWith('/agents/test') ? detail : [],
  } });
  await page.route(path, endpoint);
  try {
    for (const tab of ['activity', 'runs']) {
      await page.goto('/ai/agents/test?tab=' + tab + '&hold-history');
      const pending = page.getByRole('status', { name: 'Loading activity' });
      const runs = page.getByRole('status', { name: 'Loading runs' });
      const panel = page.getByRole('tabpanel');
      await page.getByRole('tab', { name: 'Activity', selected: true }).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Activity views' }).count(), 0, 'Activity is one tab without a submenu');
      await pending.waitFor();
      await runs.waitFor();
      await page.getByRole('status', { name: 'Loading actions' }).waitFor({ state: 'hidden' });
      const top = (await panel.boundingBox())!.y;
      if (tab === 'runs') {
        const headers = await panel.getByRole('columnheader').allTextContents();
        assert.equal(headers.length, page.viewportSize()!.width >= 768 ? 4 : 0);
      } else {
        const height = (await pending.boundingBox())!.height;
        assert(height >= 360, 'Reserve room for the first ten activity rows, got ' + height);
      }
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
      await screen('company-' + tab + '-loading');
      await page.evaluate(() => window.dispatchEvent(new Event('history-ready')));
      await pending.waitFor({ state: 'hidden' });
      await panel.getByText('Checked the account settings').first().waitFor();
      assert(await runs.isVisible(), 'The timeline is usable while runs are still loading');
      await page.evaluate(() => window.dispatchEvent(new Event('runs-ready')));
      await panel.getByRole('button', { name: 'Plan the pricing page fix' }).waitFor();
      const first = await panel.getByRole('heading').first().innerText();
      assert.match(first, tab === 'runs' ? /^Runs/ : /^Recent activity/);
      assert(Math.abs((await panel.boundingBox())!.y - top) < 2);
      await screen('company-' + tab + '-ready');
      const more = panel.getByRole('button', { name: /Show 3 more actions/ });
      await more.click();
      assert.equal(await panel.getByText('Checked the account settings').count(), 13);
      assert.equal(await more.count(), 0);
    }
  } finally {
    await page.unroute(path, endpoint);
  }
}

/** Go through the real section, including its parent permission read. */
export async function exerciseProfileRecheck(page: Page) {
  const api = '**/api/workspace/**';
  const agent = DEMO_MY_ASSISTANT.assistant!;
  let done = () => {};
  let wait = Promise.resolve();
  let assigned = true;
  let email = true;
  const respond = async (route: Route) => {
    const path = new URL(route.request().url()).pathname;
    assert.equal(route.request().method(), 'GET');
    if (path === '/api/workspace/assistant/request') {
      return route.fulfill({ json: { success: true, data: { state: 'none', at: null, reason: null } } });
    }
    if (path === '/api/workspace/assistant') {
      await wait;
      const view = { ...DEMO_MY_ASSISTANT,
        assistant: assigned ? agent : null,
        capabilities: { ...DEMO_MY_ASSISTANT.capabilities, configurable: email ? ['draft_replies'] : [] },
      };
      return route.fulfill({ json: { success: true, data: view } });
    }
    if (path.endsWith('/' + agent.id + '/profile')) {
      return route.fulfill({ json: { success: true, data: { ...original, agent_id: agent.id, personal: true, can_edit_timezone: false } } });
    }
    return route.fallback();
  };
  const name = page.getByRole('textbox', { name: 'Name', exact: true });
  const greeting = page.getByRole('textbox', { name: 'Greeting' });
  const signOff = page.getByRole('button', { name: 'Sign-off and writing sample' });
  const invalidate = async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('permissions-changed')));
  };
  await page.route(api, respond);
  try {
    await page.goto('/ai?directory&tab=assistant&view=profile');
    await name.fill('Keep this name');
    await signOff.click();
    await greeting.fill('Keep this greeting');
    for (const next of ['unchanged', 'mail removed', 'mail restored', 'unassigned']) {
      email = next !== 'mail removed';
      assigned = next !== 'unassigned';
      wait = new Promise<void>(resolve => { done = resolve; });
      await invalidate();
      await page.getByRole('status', { name: 'Loading profile' }).waitFor();
      assert.equal(await name.count(), 0);
      assert.equal(await greeting.count(), 0);
      done();
      if (!assigned) break;
      await name.waitFor();
      assert.equal(await name.inputValue(), 'Keep this name', next);
      if (next === 'unchanged') assert.equal(await greeting.inputValue(), 'Keep this greeting');
      if (!email) assert.equal(await signOff.count(), 0);
      if (next === 'mail restored') {
        await signOff.click();
        assert.equal(await greeting.inputValue(), '', 'Discard only confirmed withdrawn fields');
      }
    }
    await page.getByRole('status', { name: 'Loading profile' }).waitFor({ state: 'hidden' });
    assert.equal(await name.count(), 0);
    assigned = true;
    await invalidate();
    await name.waitFor();
    assert.equal(await name.inputValue(), original.draft.name, 'Unassignment discards the previous editor');
  } finally {
    done();
    await page.unroute(api, respond);
  }
}
