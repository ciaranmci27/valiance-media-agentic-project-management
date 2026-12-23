import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import { DEMO_MY_ASSISTANT } from '../../../src/lib/assistant-demo';
import { assistantPolicy, actionRules } from '../../../src/lib/assistant-actions';
import { API_ENDPOINT_PERMISSIONS, type AccessContext } from '../../../src/lib/access-control';
import { DEFAULT_SWITCHES, type AssistantSwitch } from '../../../src/lib/assistant';
import type { FeatureOption } from '../../../src/lib/assistant-management';
import { demoAgentAutonomy } from '../../../src/lib/demo-agent-profile';
import { PRESETS } from '../../../src/lib/modules/registry';

/** A company without clients, whose assistant lacks part of two features. Every feature is one switch. */
export async function exerciseSwitches(page: Page, screenshot: (name: string) => Promise<void>) {
  const agent = DEMO_MY_ASSISTANT.assistant!;
  const switches = { ...DEFAULT_SWITCHES };
  const person: AccessContext = { member_id: 'owner', role: 'owner', status: 'active', project_ids: [],
    api_permissions: ['*'], app_permissions: ['*'], modules: [...PRESETS.team.modules] };
  const { configurable } = assistantPolicy({ person, agent: { ...person, role: 'agent', member_id: agent.id, principal_id: 'owner' },
    switches, hasInbox: true, running: true, readOnly: false, scopes: [...API_ENDPOINT_PERMISSIONS], supported: Object.keys(actionRules) });
  const partial: FeatureOption[] = [
    { setting: 'read_work', actions: ['files.read', 'goals.read'], includes: [], action: 'enable', reason: 'choice' },
    { setting: 'manage_schedules', actions: ['templates.edit'], includes: ['create_tasks', 'read_work', 'edit_work'], action: 'enable', reason: 'choice' },
    { setting: 'post_comments', actions: ['comments.create'], includes: [], action: 'request', reason: 'request' },
  ];
  const done = new Set<string>();
  const saved: unknown[] = [];
  // Held answers let two taps overlap, however fast the machine.
  let hold: Promise<void> | null = null;
  let refuse: AssistantSwitch | null = null;
  let outages = 0;
  const route = async (intercept: Route) => {
    const request = intercept.request();
    const resource = new URL(request.url()).pathname.slice('/api/workspace/'.length);
    const ok = (data: unknown) => intercept.fulfill({ json: { success: true, data } });
    const body = request.postData() ? request.postDataJSON() : null;
    if (resource === 'assistant') {
      if (body) {
        saved.push(body);
        await hold;
        if (refuse && refuse in body.switches) return intercept.fulfill({ status: 403, json: { success: false, error: { code: 'FORBIDDEN', message: 'Not allowed right now.' } } });
        Object.assign(switches, body.switches);
      }
      return ok({ ...DEMO_MY_ASSISTANT, assistant: { ...agent, has_personal_inbox: false, preferences: { ...agent.preferences, switches } },
        capabilities: { ...DEMO_MY_ASSISTANT.capabilities, configurable, inboxSetup: false } });
    }
    if (resource === `agents/${agent.id}/autonomy`) return ok(demoAgentAutonomy(agent.id));
    if (resource === 'assistant/access') {
      if (!body && outages > 0) {
        outages--;
        return outages % 2 ? intercept.abort('internetdisconnected') : intercept.fulfill({ status: 503, json: { success: false, error: { message: 'Busy' } } });
      }
      if (body) {
        saved.push(body);
        await hold;
        done.add(body.setting);
        switches[body.setting as AssistantSwitch] = true;
      }
      return ok({ agent_id: agent.id, version: 'v' + done.size, adoption: false, adopted: false, options: partial.filter(row => !done.has(row.setting)) });
    }
    return intercept.fallback();
  };
  const control = (name: string) => page.getByRole('switch', { name, exact: true });
  const shows = async (name: string, on: boolean) => assert.equal(await control(name).getAttribute('aria-checked'), String(on), name);

  const sent = async (count: number) => {
    for (let tries = 0; saved.length < count && tries < 100; tries++) await page.waitForTimeout(50);
    // Long enough for a write that should not follow to show itself, and for the refresh behind it.
    await page.waitForTimeout(300);
    assert.equal(saved.length, count, JSON.stringify(saved));
  };

  /** Every tap shows at once and leaves its neighbours alone, whatever the server is doing. */
  async function exerciseInstant() {
    await page.goto('/ai?directory&member&mail&tab=assistant&view=settings');
    await control('Create tasks for me').waitFor();
    await page.waitForLoadState('networkidle');
    saved.length = 0;
    let release!: () => void;
    hold = new Promise(resolve => { release = resolve; });
    const before = { create: switches.create_tasks, remind: switches.remind_me, comments: switches.post_comments };
    await control('Create tasks for me').click();
    await shows('Create tasks for me', !before.create);
    assert.equal(await page.locator('[role=switch]:disabled').count(), 0, 'A save locks no switch');
    // While the first is still saving: two more, one of them twice.
    await control('Remind me').click();
    await control('Post comments').click();
    await control('Post comments').click();
    await shows('Remind me', !before.remind);
    await shows('Post comments', before.comments);
    assert.equal(saved.length, 1, 'Later taps wait their turn');
    release();
    hold = null;
    await sent(2);
    assert.deepEqual(saved.splice(0), [{ switches: { create_tasks: !before.create } },
      { switches: { remind_me: !before.remind, post_comments: before.comments } }], 'Taps made during a save go together');
    await shows('Create tasks for me', !before.create);
    await shows('Remind me', !before.remind);

    // One refusal puts back its own switch only.
    hold = new Promise(resolve => { release = resolve; });
    refuse = 'remind_me';
    await control('Create tasks for me').click();
    await control('Remind me').click();
    await control('Post comments').click();
    release();
    hold = null;
    // The joined request is refused, then each goes on its own.
    await sent(4);
    await shows('Create tasks for me', before.create);
    await shows('Remind me', !before.remind);
    await shows('Post comments', !before.comments);
    refuse = null;
  }

  /** A dropped request or a busy server fixes itself. Only a lasting outage shows, and coming back clears it. */
  async function exerciseRecovery() {
    const failed = page.getByText('Couldn’t load additional features');
    outages = 2;
    await page.goto('/ai?directory&member&mail&tab=assistant&view=settings');
    await control('Create tasks for me').waitFor();
    await page.waitForFunction(() => !document.querySelector('[aria-label="Loading additional features"]'));
    assert.equal(outages, 0);
    assert.equal(await failed.count(), 0, 'A passing failure never shows');
    outages = 1000;
    await page.reload();
    await failed.waitFor();
    outages = 0;
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await failed.waitFor({ state: 'detached' });
  }

  await page.route('**/api/workspace/**', route);
  try {
    const home = '/ai?directory&member&mail&tab=assistant&view=settings';
    const dialog = page.getByRole('dialog');
    const settled = async () => {
      await control('Plan recurring work').waitFor();
      await page.getByText('Includes Organize projects.').waitFor();
    };
    await page.goto(home);
    await settled();
    for (const name of ['Enable', 'Request access', 'Refresh']) {
      assert.equal(await page.getByRole('button', { name, exact: true }).count(), 0, name + ' repeats a switch');
    }
    for (const name of ['Client updates', 'Client portal', 'Contacts', 'Sales', 'Billing']) {
      assert.equal(await page.getByRole('heading', { name, exact: true }).count(), 0, name + ' needs a feature this workspace has off');
    }
    assert.equal(await control('Read work').getAttribute('aria-checked'), 'true');
    assert.equal(await dialog.count(), 0);
    await screenshot('switches');

    // Turning a partial feature on asks once, then grants and switches it on together.
    await control('Plan recurring work').click();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    assert.deepEqual(saved, [], 'Cancelling changes nothing');
    assert.equal(await control('Plan recurring work').getAttribute('aria-checked'), 'false');
    await control('Plan recurring work').click();
    await dialog.getByRole('button', { name: 'Enable' }).click();
    await page.getByRole('switch', { name: 'Plan recurring work', checked: true }).waitFor();
    assert.deepEqual(saved.splice(0), [{ action: 'enable', agent_id: agent.id, version: 'v0', setting: 'manage_schedules' }]);

    // What already works without an owner saves straight away.
    await control('Post comments').click();
    await page.getByRole('switch', { name: 'Post comments', checked: true }).waitFor();
    assert.deepEqual(saved.splice(0), [{ switches: { post_comments: true } }]);
    await control('Read work').click();
    await page.getByRole('switch', { name: 'Read work', checked: false }).waitFor();
    assert.deepEqual(saved.splice(0), [{ switches: { read_work: false } }], 'Turning off never asks');
    switches.read_work = true;

    // The assistant links to a missing part. The switch is on, so the link asks, once.
    await page.goto(home + '&action=files.read');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await dialog.waitFor({ state: 'hidden' });
    assert.deepEqual(saved, [], 'A link never grants access');
    await page.waitForTimeout(200);
    assert.equal(await dialog.count(), 0, 'A dismissed question stays dismissed');
    await page.reload();
    await dialog.getByRole('button', { name: 'Enable' }).click();
    await page.waitForFunction(() => !document.querySelector('[role=dialog]'));
    await page.waitForResponse(response => response.url().endsWith('/assistant/access') && response.request().method() === 'POST').catch(() => undefined);
    assert.deepEqual(saved.splice(0), [{ action: 'enable', agent_id: agent.id, version: 'v1', setting: 'read_work' }]);

    await exerciseInstant();
    await exerciseRecovery();
  } finally {
    await page.unroute('**/api/workspace/**', route);
  }
}
