import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import {
  DEMO_ASSISTANT_STATUS, DEMO_CHAT_CONNECTIONS, DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY, demoAiServerView,
} from '../../../src/lib/assistant-demo';
import { ASSISTANT_SWITCHES } from '../../../src/lib/assistant';
import { UPDATE_FIXTURES } from '../../../src/components/settings/updates/fixtures';
import { demoAgentAutonomy, demoAgentDetail } from '../../../src/lib/demo-agent-profile';
import { demoAgentTree, DEMO_ATLAS } from '../../../src/lib/demo-agents-home';
import { demoAgentAccess, demoAgentPowers } from '../../../src/lib/demo-agent-access';

/** Follow the owner's actual bookmark through the layout, then repeat with less access. */
export async function exerciseUnifiedProfile(page: Page, screenshot: (name: string) => Promise<void>) {
  const agent = DEMO_MY_ASSISTANT.assistant!;
  const sample = demoAgentDetail(DEMO_ATLAS)!;
  const detail = {
    ...sample, agent: { ...sample.agent, id: agent.id, name: agent.name, delegate_of: 'owner', runtime_hosted: true },
    person: { id: 'owner', name: 'Casey', paused_at: null }, can_manage: true, is_owner: true,
  };
  const path = 'agents/' + agent.id;
  const reads: string[] = [];
  const failOnce = new Set(['me/connections', path + '/context']);
  let assigned = true;
  let drafts = true;
  let release = UPDATE_FIXTURES.ready;
  let updateState: 'failed' | 'linked' | undefined;
  let billing = { agent_id: agent.id, may_bill: true, billing_multiplier: 1, hourly_rate: null,
    projects: 'all', project_ids: [], agent_projects: [], updated_at: null };
  const changes: unknown[] = [];
  let autonomy: ReturnType<typeof demoAgentAutonomy> = { ...demoAgentAutonomy(agent.id), level: 'ask_risky' };
  const levels: string[] = [];
  let privateByDefault = false;
  let invoiceDrafts = false;
  const choices: unknown[] = [];
  let failBilling = true;
  let writing = false;
  let releaseWrite!: () => void;
  const held = new Promise<void>(resolve => { releaseWrite = resolve; });
  let finishToggle!: () => void;
  const switching = new Promise<void>(resolve => { finishToggle = resolve; });
  const respond = async (route: Route) => {
    if (route.request().method() === 'PUT' && route.request().url().endsWith('/' + path + '/autonomy')) {
      const { level } = route.request().postDataJSON();
      levels.push(level);
      autonomy = { ...autonomy, level };
      return route.fulfill({ json: { success: true, data: autonomy } });
    }
    if (route.request().method() === 'PUT' && route.request().url().endsWith('/' + path + '/billing')) {
      assert(!writing, 'Billing writes are serialized');
      const patch = route.request().postDataJSON();
      changes.push(patch);
      if (failBilling) {
        failBilling = false;
        return route.fulfill({ status: 503, json: { success: false, error: 'Billing unavailable' } });
      }
      writing = true;
      if (changes.length === 3) await held;
      if (changes.length === 6) await switching;
      billing = { ...billing, ...patch };
      writing = false;
      return route.fulfill({ json: { success: true, data: billing } });
    }
    const resource = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    if (resource === 'assistant/inboxes' && route.request().method() === 'PATCH') {
      choices.push(route.request().postDataJSON());
      privateByDefault = true;
    } else if (resource === 'assistant/access' && route.request().method() === 'POST') {
      choices.push(route.request().postDataJSON());
      invoiceDrafts = true;
    } else if (route.request().method() !== 'GET') return route.fallback();
    reads.push(resource);
    // A passing failure retries itself, so this one is an answer.
    if (failOnce.delete(resource)) return route.fulfill({ status: 400, json: { success: false, error: 'Unavailable' } });
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    switch (resource) {
      case 'connect-ai': return ok({ ready: true, enabled: true, api_enabled: true });
      case path: return ok(assigned ? detail : sample);
      case path + '/billing': return ok(billing);
      case path + '/context': return ok({ markdown: 'Example instructions for this assistant' });
      case 'agents/' + DEMO_ATLAS: return ok(sample);
      case 'agent-profiles': return ok({ profiles: [] });
      case path + '/access': return ok({ ...demoAgentAccess(DEMO_ATLAS), agent_id: agent.id });
      case 'agents/' + DEMO_ATLAS + '/access': return ok(demoAgentAccess(DEMO_ATLAS));
      case 'agents/' + DEMO_ATLAS + '/powers': return ok(demoAgentPowers(DEMO_ATLAS));
      case path + '/autonomy': return ok(autonomy);
      case 'assistant': return ok({ ...DEMO_MY_ASSISTANT, assistant: { ...agent, has_personal_inbox: true,
        inbox_sorting: { inboxes: [{ selected: true, state: 'configured' }] },
        preferences: { ...agent.preferences, switches: { ...agent.preferences.switches,
          sort_inbox: true, read_billing: true, draft_invoices: invoiceDrafts } } },
        capabilities: { ...DEMO_MY_ASSISTANT.capabilities, inboxSetup: true,
          configurable: ASSISTANT_SWITCHES.filter(key => key !== 'draft_invoices' || invoiceDrafts) } });
      case 'context/agent': return ok({ can_edit: true, sections: [] });
      case 'assistant/inboxes': return ok({ agent_id: agent.id, version: 'inboxes', legacy: !privateByDefault,
        can_share: true, sorting: true, owners_read_personal: true, inboxes: [
          { id: 'shared', address: 'work@example.test', enabled: true, shared: true, received_at: new Date().toISOString() },
          { id: 'other', address: 'private@example.test', enabled: true, shared: false, received_at: new Date().toISOString() },
        ] });
      case 'assistant/access': return ok({ agent_id: agent.id, version: 'features', options: invoiceDrafts ? [] : [
        { setting: 'draft_invoices', actions: ['invoices.draft'], action: 'enable', reason: 'choice', includes: ['read_billing'] },
      ] });
      case 'assistant/activity': return ok({ ...DEMO_MY_ASSISTANT_ACTIVITY,
        drafts: (drafts ? ['Meeting notes', 'Review proposal'] : []).map((subject, i) => ({ id: String(i), thread_id: String(i), subject })) });
      case 'agents/tree': return ok(demoAgentTree());
      case 'agents/troubles': return ok({ agents: {} });
      case 'api-keys/fixture-key/agents': return ok({ key_id: 'fixture-key', agent_ids: [], all_assistants: true, all_runtime_agents: true, agents: [] });
      case 'ai-server': {
        const server = demoAiServerView();
        const heartbeat = { ...server.heartbeat!, version: '1.4.0', update_state: updateState, capacity: {
          running: 0, queued: 0, target: 3, limit: 4, pressure: 'none', skipped_late: 0, interrupted: 0, oldest_wait_seconds: 0,
        } };
        return ok({ ...server, app_version: '1.4.0', heartbeat, keys: [{ ...server.keys[0], heartbeat }] });
      }
      case 'assistants/status': return ok({ assistants: DEMO_ASSISTANT_STATUS });
      case 'chat-connections': return ok({ connections: DEMO_CHAT_CONNECTIONS });
      case 'agents': return ok({ agents: [] });
      case 'agent-templates': return ok({ templates: [] });
      case 'me/identities': return ok({ identities: [] });
      case 'ai-budgets/mine': return ok(null);
      case 'agents-pause': return ok({ paused_at: null });
      case 'app-chat/conversations': return ok({ chats: [] });
      case 'secrets': return ok({ appKey: 'set', secrets: [] });
      case 'updates': return ok(release);
      default: return route.fallback();
    }
  };
  const tab = (name: string) => page.getByRole('tab', { name, exact: true });
  const heading = (name: string) => page.getByRole('heading', { name, exact: true });
  const home = '/ai?directory&manager&mail&tab=assistant';
  await page.route('**/api/workspace/**', respond);
  await page.goto(home + '&view=connections&many-keys');
  await heading('Chat accounts').waitFor();
  await heading('Your keys').waitFor();
  await heading('Connect AI').waitFor();
  await page.getByText('My automation', { exact: true }).waitFor();
  assert(!reads.includes('api-keys/fixture-key/agents'), 'Server keys belong to workspace setup');
  assert.equal(await page.getByRole('button', { name: /^(Show|Hide) keys$/ }).count(), 0);
  await page.getByText('Could not load AI tools', { exact: true }).waitFor();
  await page.locator('#connect-ai').getByRole('button', { name: 'Try again' }).click();
  await page.getByRole('button', { name: 'Connect a tool' }).waitFor();
  await screenshot('unified-connections');
  const viewport = page.viewportSize()!;
  const chat = (await page.locator('section[aria-labelledby="chat-accounts"]').boundingBox())!;
  const apps = (await page.locator('#connect-ai').boundingBox())!;
  const keys = (await page.locator('#my-keys').boundingBox())!;
  if (viewport.width >= 1440) {
    for (const card of [chat, apps, keys]) {
      assert(Math.abs(card.y + card.height - (chat.y + chat.height)) <= 1, 'Connection cards share one height');
    }
    const list = (await page.locator('#my-keys .card-scroll').boundingBox())!;
    assert(keys.y + keys.height - (list.y + list.height) <= 24, 'Personal keys use the full card body');
    const scrolls = await page.locator('#my-keys .card-scroll').evaluate(node => node.scrollHeight > node.clientHeight);
    assert(scrolls, 'A long personal key list scrolls inside its own card');
    const empty = (await page.getByText('No AI tools connected yet', { exact: true }).boundingBox())!;
    assert(Math.abs(empty.y - (apps.y + apps.height / 2)) < 80, 'The empty message sits near the center of Connect AI');
  } else if (viewport.width < 640) {
    assert(chat.y + chat.height <= apps.y && apps.y + apps.height <= keys.y, 'Connection cards stack on phones');
    assert(apps.height < viewport.height / 2, 'An empty card stays compact on phones');
  }
  // A phone keeps the tabs that fit in the row, the open one always, and lists the rest under More.
  const more = page.getByRole('tablist', { name: / sections$/ }).getByRole('button', { name: 'More', exact: true });
  const five = ['Overview', 'Abilities', 'Profile', 'Connections', 'Settings'];
  const tabs = async () => {
    const names = await page.getByRole('tablist', { name: / sections$/ }).getByRole('tab').allInnerTexts();
    if (await more.count()) {
      await more.click();
      await page.getByRole('menuitem').first().waitFor();
      names.push(...await page.getByRole('menuitem').allInnerTexts());
      await page.keyboard.press('Escape');
    }
    return names.map(name => name.trim()).sort((a, b) => five.indexOf(a) - five.indexOf(b));
  };
  const openTab = async (name: string) => {
    if (!await tab(name).count()) {
      await more.click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    } else await tab(name).click();
    await page.getByRole('tab', { name, exact: true, selected: true }).waitFor();
  };
  assert.deepEqual(await tabs(), five);
  await openTab('Settings');
  await page.locator('#access-keys').waitFor();
  assert.equal(await heading('Your keys').count(), 0);
  assert.equal(await page.locator('h1:visible').count(), 1);
  assert.equal(reads.filter(item => item === path).length, 1);
  assert(!reads.includes(path + '/context'), 'Instructions read only on demand');
  await screenshot('unified-advanced');
  await page.getByRole('button', { name: 'Show instructions' }).click();
  await page.getByText('Could not load what it reads', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Try again', exact: true }).click();
  await page.getByText('Example instructions for this assistant').waitFor();
  assert.equal(reads.filter(item => item === path + '/context').length, 2);
  await page.goto('/ai/agents/' + agent.id + '?manager&tab=access');
  await page.locator('#access-keys').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('tab'), 'assistant');
  assert.deepEqual(await tabs(), five);
  await openTab('Connections');
  await heading('Your keys').waitFor();
  await page.goto(home + '&view=activity');
  await heading('Recent activity').waitFor();
  await heading('Reply drafts').waitFor();
  assert.equal(await tab('Overview').getAttribute('aria-selected'), 'true', 'Old activity links open Overview');
  await heading('Workspace activity').waitFor();
  await page.getByRole('button', { name: 'Plan the pricing page fix' }).waitFor();
  assert.equal(await page.getByRole('tabpanel').count(), 1);
  await screenshot('unified-activity');
  if (page.viewportSize()!.width >= 1440) {
    const left = (await heading('Recent activity').boundingBox())!;
    const right = (await heading('Reply drafts').boundingBox())!;
    const belowLeft = (await heading('Workspace activity').boundingBox())!;
    const belowRight = (await page.locator('#profile-runs').boundingBox())!;
    assert(Math.abs(left.x - belowLeft.x) <= 1 && Math.abs(right.x - belowRight.x) <= 1, 'Both rows use the same columns');
  }
  drafts = false;
  await page.goto(home + '&view=agent-runs');
  await page.getByRole('button', { name: 'Plan the pricing page fix' }).waitFor();
  await heading('Recent activity').waitFor();
  assert.equal(await heading('Reply drafts').count(), 0);
  // A runs link opens Overview and brings its runs into view.
  await page.waitForFunction(() => {
    const box = document.getElementById('profile-runs')?.getBoundingClientRect();
    return !!box && box.top >= -1 && box.top < innerHeight / 2;
  }, null, { timeout: 4000 });
  assigned = false;
  const checking = page.waitForResponse(response => response.url().endsWith('/' + path));
  await page.goto(home + '&view=activity');
  await (await checking).finished();
  await page.getByText('Set a reminder: follow up with Monica on Friday').waitFor();
  await heading('Workspace activity').waitFor({ state: 'hidden' });
  assert.equal(await heading('Workspace activity').count(), 0);
  assert.equal(await page.locator('#profile-runs').count(), 0);
  assigned = true;
  await page.goto(home + '&view=billing');
  const bills = page.getByRole('switch', { name: 'Bills time' });
  const saved = () => page.waitForResponse(response => response.request().method() === 'PUT'
    && response.url().endsWith('/' + path + '/billing') && response.ok());
  await bills.waitFor();
  assert.deepEqual(changes, [], 'Loading a form never submits it');
  await bills.click();
  assert.equal(await page.getByRole('button', { name: 'Save', exact: true }).count(), 0, 'Billing autosaves');
  const retry = page.getByRole('button', { name: 'Try again' });
  await retry.waitFor();
  await screenshot('unified-save-error');
  const recheckHidden = async () => {
    const refreshed = page.waitForResponse(response => response.url().endsWith('/' + path));
    await page.evaluate(() => window.dispatchEvent(new Event('permissions-changed')));
    await (await refreshed).finished();
    await page.waitForTimeout(150);
    const canLeave = await page.evaluate(() => window.dispatchEvent(new Event('beforeunload', { cancelable: true })));
    assert.equal(canLeave, false, 'Rechecking access keeps the leave warning for a hidden edit');
  };
  await openTab('Connections');
  await bills.waitFor({ state: 'hidden' });
  await recheckHidden();
  await openTab('Overview');
  await heading('Workspace activity').waitFor();
  await openTab('Settings');
  await retry.waitFor();
  assert.equal(await bills.getAttribute('aria-checked'), 'false');
  assert.deepEqual(changes, [{ may_bill: false }], 'A failed write keeps the edit without resubmitting on mount');
  await Promise.all([saved(), retry.click()]);
  await retry.waitFor({ state: 'hidden' });
  assert.equal(billing.may_bill, false);
  await screenshot('unified-save');
  const started = page.waitForRequest(request => request.method() === 'PUT');
  await bills.click();
  await started;
  const multiplier = page.getByLabel('Billing multiplier', { exact: true });
  await multiplier.fill('');
  await multiplier.blur();
  const completed = saved();
  releaseWrite();
  await completed;
  await page.getByText('Between 0.1 and 10.', { exact: true }).waitFor();
  assert.equal(changes.length, 3, 'Invalid input stays local while an earlier write settles');
  await screenshot('unified-save-invalid');
  await multiplier.fill('1.2');
  await multiplier.fill('1.25');
  await Promise.all([saved(), multiplier.blur()]);
  assert.deepEqual(changes.slice(2), [{ may_bill: true }, { billing_multiplier: 1.25 }]);
  assert.equal(await bills.getAttribute('aria-checked'), 'true');
  await multiplier.fill('');
  await Promise.all([saved(), bills.click()]);
  assert.deepEqual(changes.slice(4), [{ may_bill: false }], 'A hidden invalid field cannot prevent switching billing off');
  // Return the switch to its old value while the first change is in flight.
  // Leaving for a personal tab must not strand the correction in a hidden form.
  const turningOn = page.waitForRequest(request => request.method() === 'PUT');
  await bills.click();
  await turningOn;
  await bills.click();
  await openTab('Connections');
  await bills.waitFor({ state: 'hidden' });
  await recheckHidden();
  const correction = page.waitForResponse(response => response.ok() && response.request().method() === 'PUT' &&
    response.url().endsWith('/' + path + '/billing') && response.request().postDataJSON().may_bill === false, { timeout: 5000 });
  finishToggle();
  await correction;
  assert.deepEqual(changes.slice(5), [{ may_bill: true }, { may_bill: false }]);
  await page.goto(home + '&view=settings');
  await heading('What it does for you').waitFor();
  await heading('Routines').waitFor();
  assert.equal(await tab('Abilities').getAttribute('aria-selected'), 'true', 'Old settings links open Abilities');
  assert.equal(await tab('Abilities').getAttribute('aria-haspopup'), null, 'Abilities is one tab');
  await heading('How it works').waitFor();
  // The first column of each card.
  const switchOffset = (card: string) => heading(card).locator('xpath=ancestor::section[1]').evaluate(section =>
    Math.min(...Array.from(section.querySelectorAll('[role="switch"]'), el => el.getBoundingClientRect().left)) - section.getBoundingClientRect().left);
  assert.equal(await switchOffset('How it works'), await switchOffset('What it does for you'),
    'Rule switches have the same inset as capability switches');
  assert.equal(await page.getByRole('combobox', { name: 'How much it asks' }).count(), 1);
  assert.equal(await page.getByText('Permissions and keys', { exact: true }).count(), 0);
  await page.getByRole('switch', { name: 'Sort my inbox', checked: true }).waitFor();
  await page.getByRole('switch', { name: /work@example.test/, checked: true }).waitFor();
  assert.equal(await page.getByText('Check sorting schedule').count(), 0);
  const headings = ['Projects and tasks', 'Personal assistance', 'Contacts', 'Sales', 'Time', 'Client updates', 'Client portal', 'Billing'];
  const positions = await Promise.all(headings.map(async title => (await heading(title).boundingBox())!));
  // In reading order. Groups with one switch may share a row on a wide screen.
  assert(positions.every((pos, i) => i === 0 || pos.y > positions[i - 1].y || (pos.y === positions[i - 1].y && pos.x > positions[i - 1].x)),
    'Order related settings together');
  const draft = page.getByRole('switch', { name: 'Prepare invoice drafts', exact: true });
  await draft.waitFor();
  assert.equal(await draft.getAttribute('aria-checked'), 'false');
  await page.getByText('Can pick up unassigned work', { exact: true }).waitFor();
  await screenshot('unified-settings');
  await draft.click();
  const enable = page.getByRole('dialog', { name: 'Prepare invoice drafts?' });
  await enable.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(choices, [], 'Cancellation leaves assistant permissions alone');
  await draft.click();
  await enable.getByRole('button', { name: 'Enable' }).click();
  await page.getByRole('switch', { name: 'Prepare invoice drafts', checked: true }).waitFor();
  assert.equal(await draft.count(), 1, 'The active switch replaces the permission choice');
  assert.deepEqual(choices.splice(0), [{ action: 'enable', agent_id: agent.id, version: 'features', setting: 'draft_invoices' }]);
  await page.getByRole('button', { name: 'Keep private', exact: true }).click();
  await page.getByText(/New inboxes stay private/).waitFor();
  assert.deepEqual(choices.splice(0), [{ agent_id: agent.id, version: 'inboxes', inbox_ids: ['shared'] }]);
  assert.equal(await page.getByRole('switch', { name: /private@example.test/ }).getAttribute('aria-checked'), 'false');
  await screenshot('unified-sharing');
  const approvals = page.getByRole('combobox', { name: 'How much it asks' });
  await approvals.click();
  const reduction = page.waitForResponse(r => r.request().method() === 'PUT' && r.url().endsWith('/autonomy'));
  await page.getByRole('option', { name: /Ask me first/ }).click();
  await reduction;
  await page.getByRole('button', { name: 'Undo', exact: true }).first().click();
  const allow = page.getByRole('dialog', { name: 'Allow more autonomy?' });
  await allow.waitFor();
  assert.deepEqual(levels, ['ask_all'], 'Undo cannot silently grant more autonomy');
  await allow.getByRole('button', { name: 'Cancel' }).click();
  await approvals.click();
  await page.getByRole('option', { name: /Fully autonomous/ }).click();
  await allow.waitFor();
  await screenshot('unified-autonomy');
  await allow.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(levels, ['ask_all']);
  await page.goto(home + '&view=rules');
  // The loading card has the same heading. Wait for the live controls before measuring.
  await page.getByText('Can pick up unassigned work', { exact: true }).waitFor();
  await heading('How it works').waitFor();
  await heading('What it does for you').waitFor();
  assert.equal(await tab('Abilities').getAttribute('aria-selected'), 'true');
  assert((await heading('How it works').boundingBox())!.y < (await heading('What it does for you').boundingBox())!.y);
  await screenshot('unified-rules');
  reads.length = 0;
  await page.goto('/ai?directory&member&mail&tab=assistant&view=settings');
  await heading('Routines').waitFor();
  assert.equal(await heading('How it works').count(), 0);
  assert.equal(await heading('Limits').count(), 0);
  assert(!reads.includes(path), 'Personal settings alone must not load management data');
  await page.goto('/ai?directory&member&mail&tab=assistant&view=connections');
  await heading('Your keys').waitFor();
  assert.equal(await heading('Project access').count(), 0);
  assert(!reads.includes(path), 'Everyday connections should not load administration');
  reads.length = 0;
  await page.goto('/ai?directory&member&tab=assistant&view=access');
  await tab('Overview').waitFor();
  assert.deepEqual(await tabs(), five.filter(name => name !== 'Settings'));
  assert(!reads.includes(path), 'A member must not request agent keys');
  await page.goto('/ai?directory&member&tab=assistant&view=activity');
  await heading('Recent activity').waitFor();
  assert(!reads.includes(path), 'Personal activity should not load management for a member');
  assert.equal(await heading('Workspace activity').count(), 0);
  assert.equal(await page.locator('#profile-runs').count(), 0);
  await page.goto('/ai/agents/' + DEMO_ATLAS + '?manager&tab=connections');
  await page.getByRole('heading', { name: /^Who can use it/ }).waitFor();
  assert.deepEqual(await tabs(), five, 'A company agent has the same tabs as an assistant');
  assert.equal(await heading('Your keys').count(), 0);
  await screenshot('unified-company');
  await page.goto('/ai?directory&manager&mail&tab=setup');
  await heading('AI server').waitFor();
  await heading('Chat apps (optional)').waitFor();
  assert.equal(await page.getByText('What would you like to set up?', { exact: true }).count(), 0);
  assert.equal(await heading('Workload').count(), 0, 'Advanced stays closed until asked for');
  await screenshot('unified-setup');
  const slack = page.getByText(/Request URL for Slack/);
  assert.equal(await slack.count(), 0, 'A working connection needs no setup instructions');
  await page.getByRole('button', { name: 'Slack settings' }).click();
  await slack.waitFor();
  await page.locator('#ai-server-options-toggle').click();
  await heading('Workload').waitFor();
  await page.getByRole('button', { name: 'View capacity' }).click();
  await page.getByText(/Current capacity is 3 jobs/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Ask about my tasks' }).count(), 0);
  // The full-screen setup opens on what is running, and offers linked updates from there.
  await page.getByRole('link', { name: 'Manage', exact: true }).click();
  await page.waitForURL('**/setup/ai');
  await heading('Your AI is running').waitFor();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await screenshot('unified-install');
  await button('Link updates').click();
  await page.getByRole('dialog').getByText(/ai-server-updates.py install/).waitFor();
  await page.keyboard.press('Escape');
  // Replacing the key would stop every agent, so it asks first.
  await button('Replace').click();
  await page.getByRole('dialog', { name: 'Replace the key?' }).getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/settings/updates');
  const servers = page.locator('#updates-ai-server');
  await servers.getByText('Manual', { exact: true }).waitFor();
  await button('Link updates').click();
  await page.getByRole('dialog').getByText(/ai-server-updates.py install/).waitFor();
  await screenshot('unified-guide');
  // A private HTTP preview can lack the clipboard API. Never confirm a failed copy.
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true }));
  await page.getByRole('dialog').getByRole('button', { name: 'Copy', exact: true }).click();
  assert.equal(await page.getByRole('dialog').getByText('Copied', { exact: true }).count(), 0);
  await page.keyboard.press('Escape');
  updateState = 'linked';
  await servers.getByRole('button', { name: 'Check again' }).click();
  await servers.getByText('Linked', { exact: true }).waitFor();
  await screenshot('unified-updates');
  const primaryLast = (label: string) => button(label).evaluate(primary => {
    const secondary = primary.previousElementSibling;
    const box = primary.getBoundingClientRect();
    return !!secondary && !primary.nextElementSibling && secondary.getBoundingClientRect().height === box.height
      && box.left >= 0 && box.right <= document.documentElement.clientWidth;
  });
  const applyLast = await primaryLast('Apply update');
  await button('Apply update').click();
  await page.getByRole('dialog').getByText(/Linked AI servers/).waitFor();
  await page.keyboard.press('Escape');
  updateState = 'failed';
  await servers.getByRole('button', { name: 'Check again' }).click();
  await button('Recovery steps').click();
  await page.getByRole('dialog').getByText(/ai-server-updates.py retry/).waitFor();
  reads.length = 0;
  await page.goto('/settings/updates?no-agents');
  await button('Apply update').waitFor();
  assert(!reads.includes('ai-server'), 'Disabled workspaces skip the server read');
  assert.equal(await servers.count(), 0);
  release = UPDATE_FIXTURES.available;
  await page.goto('/settings/updates');
  await button('Prepare update').waitFor();
  await screenshot('unified-available');
  assert.deepEqual([applyLast, await primaryLast('Prepare update')], [true, true],
    'Both update steps keep the primary action last, aligned with its secondary action and inside the page');
}
