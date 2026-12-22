import assert from 'node:assert/strict';
import type { Page, Route } from 'playwright-core';
import {
  DEMO_ASSISTANT_STATUS, DEMO_CHAT_CONNECTIONS, DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY, demoAiServerView,
} from '../../../src/lib/assistant-demo';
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
  let release = UPDATE_FIXTURES.ready;
  let updateState: 'failed' | 'linked' | undefined;
  const respond = async (route: Route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const resource = new URL(route.request().url()).pathname.slice('/api/workspace/'.length);
    reads.push(resource);
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    switch (resource) {
      case path: return ok(detail);
      case 'agents/' + DEMO_ATLAS: return ok(sample);
      case 'agent-profiles': return ok({ profiles: [] });
      case path + '/access': return ok({ ...demoAgentAccess(DEMO_ATLAS), agent_id: agent.id });
      case 'agents/' + DEMO_ATLAS + '/access': return ok(demoAgentAccess(DEMO_ATLAS));
      case 'agents/' + DEMO_ATLAS + '/powers': return ok(demoAgentPowers(DEMO_ATLAS));
      case path + '/autonomy': return ok(demoAgentAutonomy(agent.id));
      case 'assistant': return ok({ ...DEMO_MY_ASSISTANT, assistant: { ...agent, has_personal_inbox: true },
        capabilities: { ...DEMO_MY_ASSISTANT.capabilities, inboxSetup: true,
          configurable: ['read_work', 'create_tasks', 'read_team', 'assign_tasks', 'remember', 'remind_me',
            'sort_inbox', 'draft_replies', 'read_billing'] } });
      case 'assistant/access': return ok({ agent_id: agent.id, options: [] });
      case 'assistant/activity': return ok({ ...DEMO_MY_ASSISTANT_ACTIVITY,
        drafts: ['Meeting notes', 'Review proposal'].map((subject, i) => ({ id: String(i), thread_id: String(i), subject })) });
      case 'agents/tree': return ok(demoAgentTree());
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
  await page.goto(home + '&view=connections');
  await heading('Chat accounts').waitFor();
  await heading('Your keys').waitFor();
  await heading('Connect AI').waitFor();
  await page.getByText('My automation', { exact: true }).waitFor();
  assert(!reads.includes('api-keys/fixture-key/agents'), 'Server keys belong to workspace setup');
  assert(!reads.includes(path), 'Everyday connections should not load administration');
  assert.equal(await page.getByRole('button', { name: /^(Show|Hide) keys$/ }).count(), 0);
  await screenshot('unified-connections');
  const tabs = () => page.getByRole('tablist', { name: 'Assistant views' }).getByRole('tab').allTextContents();
  const names = await tabs();
  assert.equal(names.at(-1)?.trim(), 'Advanced');
  await tab('Advanced').click();
  await page.locator('#access-keys').waitFor();
  assert.equal(await heading('Your keys').count(), 0);
  assert.equal(await page.locator('h1:visible').count(), 1);
  assert.equal(reads.filter(item => item === path).length, 1);
  assert(!reads.includes(path + '/context'), 'Instructions read only on demand');
  await screenshot('unified-advanced');
  await page.goto('/ai/agents/' + agent.id + '?manager&tab=access');
  await page.locator('#access-keys').waitFor();
  assert.equal(new URL(page.url()).searchParams.get('tab'), 'assistant');
  assert.deepEqual(await tabs(), names);
  await tab('Connections').click();
  await heading('Your keys').waitFor();
  await page.goto(home + '&view=activity');
  await heading('Recent activity').waitFor();
  await heading('Reply drafts').waitFor();
  await screenshot('unified-activity');
  await page.goto(home + '&view=settings');
  await heading('Assistant settings').waitFor();
  await heading('Routines').waitFor();
  assert.equal(await page.getByText('Permissions and keys', { exact: true }).count(), 0);
  await screenshot('unified-settings');
  reads.length = 0;
  await page.goto('/ai?directory&member&tab=assistant&view=access');
  await tab('Overview').waitFor();
  assert.equal(await tab('Advanced').count(), 0);
  assert(!reads.includes(path), 'A member must not request agent keys');
  await page.goto('/ai/agents/' + DEMO_ATLAS + '?manager&tab=connections');
  await heading('Chat in PM').waitFor();
  assert.equal(await tab('Memory').count(), 0);
  assert.equal(await heading('Your keys').count(), 0);
  await screenshot('unified-company');
  await page.goto('/ai?directory&manager&mail&tab=setup');
  await heading('Workload').waitFor();
  await heading('Chat apps (optional)').waitFor();
  assert.equal(await page.getByText('What would you like to set up?', { exact: true }).count(), 0);
  await heading('Software updates').waitFor();
  await screenshot('unified-setup');
  const slack = page.getByText(/Request URL for Slack/);
  assert.equal(await slack.count(), 0, 'A working connection needs no setup instructions');
  await page.getByRole('button', { name: 'Slack settings' }).click();
  await slack.waitFor();
  await page.getByRole('button', { name: 'View capacity' }).click();
  await page.getByText(/Current capacity is 3 jobs/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Ask about my tasks' }).count(), 0);
  await page.getByRole('button', { name: 'More for the AI server' }).click();
  await page.getByText('Set up again', { exact: true }).click();
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Use this server').click();
  await page.getByLabel('Saved AI server key').fill('pk_live_3d9e7b' + 'a'.repeat(42));
  await button('Next').click();
  await button('Next').click();
  await heading('Update with PM').waitFor();
  await screenshot('unified-install');
  await button('Link updates').click();
  await page.getByRole('dialog').getByText(/ai-server-updates.py install/).waitFor();
  await page.keyboard.press('Escape');
  await button('I ran it').waitFor();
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
