/**
 * Setting up a personal assistant (/setup/assistant) in a real browser:
 * every step, every reason it has to wait, and coming back to it. The server
 * is this file: it answers from one small synthetic state, and stores setup
 * progress with the app's own rules (applySetupChange).
 *
 * Run with built or dev styles:
 *   npx tsx scripts/e2e/assistant-fixture/setup-wizard.ts --static=.next/static [--screenshots] [--only=<part of a name>]
 */
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import type { Browser, Page, Route } from 'playwright-core';
import type { AgentTrouble } from '../../../src/lib/agent-trouble';
import { profileDraftOf } from '../../../src/lib/agent-personalization';
import { DEFAULT_SWITCHES, type AssistantSwitch, type MyAssistantView } from '../../../src/lib/assistant';
import { DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY } from '../../../src/lib/assistant-demo';
import type { PersonalOptions } from '../../../src/lib/assistant-management';
import { applySetupChange, EMPTY_SETUP, type AssistantRequestView } from '../../../src/lib/assistant-setup';
import type { AppChatMessageView } from '../../../src/lib/chat/app-chat';
import { demoAgentAutonomy } from '../../../src/lib/demo-agent-profile';
import { findBrowser, launch, skippedLine } from '../browser';

const origin = 'http://fixture.test';
const arg = (name: string) => process.argv.find(each => each.startsWith(`--${name}=`))?.slice(name.length + 3);
const capture = process.argv.includes('--screenshots');
const agent = DEMO_MY_ASSISTANT.assistant!;
const ABILITIES: AssistantSwitch[] = ['read_work', 'create_tasks', 'remind_me', 'remember', 'track_time', 'read_clients', 'draft_invoices', 'sort_inbox', 'draft_replies'];

export async function script() {
  const providers = resolve(__dirname, 'providers.tsx');
  const alias = Object.fromEntries(['@/lib/auth-context', '@/lib/demo-context', '@/lib/store', '@/lib/brand/context',
    '@/components/layout/TimeZoneSync', 'next/navigation', 'next/link'].map(name => [name, providers]));
  // Hoisted Next components must use the same React instance as the fixture.
  for (const name of ['react', 'react-dom']) alias[name] = resolve(require.resolve(name + '/package.json'), '..');
  const js = await build({ entryPoints: [resolve(__dirname, 'page.tsx')], tsconfig: 'tsconfig.json', bundle: true, write: false, alias,
    loader: { '.css': 'empty' }, define: { 'process.env': JSON.stringify({ NODE_ENV: 'production' }) } });
  return js.outputFiles[0].text;
}

async function assets() {
  const dir = arg('static') || '.next/static';
  const files = (await readdir(dir, { recursive: true })).filter(path => path.endsWith('.css'));
  const css = (await Promise.all(files.map(file => readFile(resolve(dir, file), 'utf8')))).join('\n');
  assert(css.includes('.glass-card'), 'Build PM first, or point --static at a dev server\'s styles');
  return { dir, css, js: await script() };
}

/** Everything the page asks this workspace for. Tests change it between looks. */
export function workspace() {
  const state = {
    view: {
      ...DEMO_MY_ASSISTANT,
      assistant: { ...agent, state: 'working', setup: EMPTY_SETUP, has_personal_inbox: false,
        preferences: { ...agent.preferences, switches: { ...DEFAULT_SWITCHES } } },
      capabilities: { configurable: [...ABILITIES], enabled: ABILITIES.filter(key => DEFAULT_SWITCHES[key]), revocable: [], actions: ['tasks.read', 'tasks.create', 'reminders.create'], inboxSetup: true },
    } as MyAssistantView,
    options: [] as PersonalOptions['options'],
    request: { state: 'none', at: null, reason: null } as AssistantRequestView,
    messages: [] as AppChatMessageView[],
    relay: 'relay.test',
    inbox: null as null | Record<string, unknown>,
    shared: false,
    /** Answers to refuse, by "METHOD path". */
    refuse: new Set<string>(),
    /** How long every answer takes. */
    delay: 0,
    /** Why it can't answer, when the AI account is the reason. */
    trouble: null as AgentTrouble | null,
    writes: [] as { path: string; body: Record<string, unknown> }[],
    unknown: [] as string[],
  };
  const inboxes = () => (state.inbox ? [state.inbox] : []);
  const answer = (method: string, path: string, body: Record<string, unknown> | null): unknown => {
    if (body) state.writes.push({ path, body });
    const mine = state.view.assistant;
    switch (path) {
      case 'assistant':
        if (body && mine) {
          const { setup, switches, paused } = body as { setup?: Parameters<typeof applySetupChange>[1]; switches?: Partial<typeof DEFAULT_SWITCHES>; paused?: boolean };
          state.view = { ...state.view, assistant: { ...mine,
            ...(paused === undefined ? {} : { state: paused ? 'paused' as const : 'working' as const, reason: null }),
            ...(setup ? { setup: applySetupChange(mine.setup ?? EMPTY_SETUP, setup) } : {}),
            preferences: { ...mine.preferences, switches: { ...mine.preferences.switches, ...switches } } } };
        }
        if (state.inbox && state.view.assistant) {
          const { switches } = state.view.assistant.preferences;
          return { ...state.view, assistant: { ...state.view.assistant, inbox_sorting: { agent_id: agent.id, name: state.view.assistant.name, enabled: switches.sort_inbox,
            inboxes: [{ inbox_id: 'mail', state: 'configured', selected: state.shared }] } } };
        }
        return state.view;
      case 'agents/personal':
        state.view = workspace().state.view;
        return {};
      case 'assistant/request':
        if (method === 'POST') state.request = { state: 'pending', at: new Date().toISOString(), reason: null };
        return state.request;
      case 'assistant/access':
        if (body?.action === 'request') state.options = state.options.map(option => (option.setting === body.setting ? { ...option, action: 'pending', reason: 'request' } : option));
        if (body?.action === 'enable' && mine) {
          const setting = body.setting as AssistantSwitch;
          state.options = state.options.filter(option => option.setting !== setting);
          state.view = { ...state.view, capabilities: { ...state.view.capabilities!, configurable: [...state.view.capabilities!.configurable, setting] },
            assistant: { ...mine, preferences: { ...mine.preferences, switches: { ...mine.preferences.switches, [setting]: true } } } };
        }
        return { agent_id: agent.id, version: 'v' + state.options.length, adoption: false, adopted: false, options: state.options };
      case `agents/${agent.id}/profile`: {
        const draft = (body?.draft ?? profileDraftOf(mine!, null, true)) as { name: string; color: number };
        if (body && mine) state.view = { ...state.view, assistant: { ...mine, name: draft.name, avatar_tone: draft.color } };
        return { agent_id: agent.id, personal: true, revision: 'one', avatar_url: null, can_edit: true, can_edit_style: true, can_edit_timezone: false,
          draft, preview: { available: false, reason: null, delivery: '' } };
      }
      case `agents/${agent.id}/autonomy`: return demoAgentAutonomy(agent.id);
      case 'my-inbox':
        if (method === 'POST') {
          state.inbox = { id: 'mail', address: body!.address, enabled: true, routing_domain: 'relay.test', routing_address: 'work@relay.test',
            access_member_ids: [], handler_member_id: null, verified_at: null, last_received_at: null, message_count: 0 };
          state.view = { ...state.view, assistant: { ...mine!, has_personal_inbox: true } };
          return state.inbox;
        }
        return { inboxes: inboxes(), owners_read_personal: false, relay_domain: state.relay };
      case 'email-inboxes/setup-request': return { state: body ? 'pending' : 'available' };
      case 'assistant/inboxes':
        if (body) state.shared = (body.inbox_ids as string[]).includes('mail');
        return { agent_id: agent.id, version: 'mail', sorting: false, legacy: false, owners_read_personal: false, can_share: true,
          inboxes: inboxes().map(inbox => ({ id: 'mail', name: 'Work', address: inbox.address, enabled: true, shared: state.shared, received_at: inbox.last_received_at, state: inbox.last_received_at ? 'ready' : 'waiting' })) };
      case `app-chat/conversations/${agent.id}`:
        return { agent: { id: agent.id, name: mine?.name, state: 'working', state_words: null }, messages: state.messages, has_more: false,
          read_at: null, working_until: null, working_since: null, examples: [], ref_items: {},
          // Asked only for what changed: read the whole page again.
          has_gap: true };
      case 'app-chat/messages': {
        const message = say('me', String(body!.text), { client_id: String(body!.client_id), status: 'waiting' });
        state.messages = [...state.messages, message];
        return { message };
      }
      case `app-chat/conversations/${agent.id}/read`: return {};
      case 'ai-budgets/mine': return { budget: null };
      case 'agents/troubles': return { agents: state.trouble ? { [agent.id]: state.trouble } : {} };
      case 'assistant/activity': return DEMO_MY_ASSISTANT_ACTIVITY;
      case 'email-inboxes/mx': return { records: [] };
      default:
        state.unknown.push(`${method} ${path}`);
        return {};
    }
  };
  return { state, answer };
}

let nextId = 0;
export const say = (from: 'me' | 'agent' | 'app', text: string, more: Partial<AppChatMessageView> = {}): AppChatMessageView => ({
  id: `message-${++nextId}`, from, text, at: new Date().toISOString(), provider: 'app', status: null, hold: null, context: null, refs: [], quote_of: null,
  quotes: [], reply_to: null, client_id: null, attachments: [], ...more,
});

type State = ReturnType<typeof workspace>['state'];
export interface Look {
  page: Page;
  state: State;
  open: (query?: string) => Promise<void>;
  title: (text: string | RegExp) => Promise<void>;
  button: (name: string | RegExp) => ReturnType<Page['getByRole']>;
  text: (text: string | RegExp) => Promise<void>;
  shot: (name: string) => Promise<void>;
  reply: (text: string) => void;
}
const change = (state: State, patch: Partial<NonNullable<MyAssistantView['assistant']>>) => {
  state.view = { ...state.view, assistant: { ...state.view.assistant!, ...patch } };
};
/** Not collected yet: its server has said nothing about what it may do. */
const NOTHING_LOADED = { configurable: [], enabled: [], revocable: [], actions: [], inboxSetup: false };

export const scenarios: Record<string, (look: Look) => Promise<void>> = {
  async 'the whole way'({ page, state, open, title, button, text, shot, reply }) {
    await open('mail');
    await title('Name your assistant');
    await page.getByLabel('Name', { exact: true }).fill('Robin');
    await page.getByRole('button', { name: 'Blue', exact: true }).click();
    await shot('name');
    await button('Continue').click();
    await title('What should Robin help with?');
    await waitFor(() => state.view.assistant!.name === 'Robin');
    const remember = page.getByRole('switch', { name: 'Remember things for me' });
    await remember.waitFor();
    await waitFor(() => state.view.assistant!.setup?.steps.meet === 'done');
    // Refused: it goes back, and the row says so. Then it really saves.
    state.refuse.add('PATCH assistant');
    await remember.click();
    await text('The server said no');
    assert.equal(await remember.getAttribute('aria-checked'), 'false');
    await shot('help-refused');
    state.refuse.clear();
    await remember.click();
    await page.waitForFunction(() => !document.body.innerText.includes('The server said no'));
    await assert.doesNotReject(waitFor(() => state.view.assistant!.preferences.switches.remember));
    await page.getByRole('switch', { name: 'Help with my email' }).click();
    await waitFor(() => state.view.assistant!.setup?.email === true);
    await shot('help');
    await button('Continue').click();
    await title('Which address is yours?');
    await shot('email-address');
    // Their own address is offered, and clearing it leaves it clear.
    const address = page.getByLabel('Your address');
    assert.equal(await address.inputValue(), 'casey@example.test');
    await address.fill('');
    assert.equal(await address.inputValue(), '');
    await address.fill('me@example.test');
    await button('Connect').click();
    await title('Forward your mail here');
    await shot('email-forward');
    // A refresh here comes back to email, not to the start.
    await page.reload();
    await title(/Which inboxes may Robin read|Forward your mail here/);
    state.inbox = { ...state.inbox, last_received_at: new Date().toISOString(), message_count: 1 };
    await page.reload();
    await title('Which inboxes may Robin read?');
    await page.getByRole('switch', { name: /me@example\.test/ }).click();
    await waitFor(() => state.shared);
    // Sharing one is what sorting waits for: it can be turned on at once.
    await page.getByRole('switch', { name: 'Sort my inbox' }).click();
    await waitFor(() => state.view.assistant!.preferences.switches.sort_inbox);
    await shot('email-share');
    await button('Continue').click();
    await title('Say hello to Robin');
    await button('Remind me tomorrow at 9 to send the weekly update').waitFor();
    await shot('hello');
    await button('Send').click();
    await page.getByRole('img', { name: 'Robin is writing' }).waitFor();
    assert(await button('Finish').isDisabled(), 'Nothing finishes before a real reply');
    assert.equal(await page.getByText('It works', { exact: true }).count(), 0);
    await shot('hello-waiting');
    reply('You have **two tasks** today:\n\n1. Send the logo options\n2. Book the kickoff call');
    await text('It works');
    assert.equal(state.view.assistant!.setup!.finished_at, null);
    await shot('hello-replied');
    await button('Finish').click();
    await title('Robin is ready');
    await waitFor(() => state.view.assistant!.setup!.finished_at);
    await shot('finished');
    await page.reload();
    await title('Robin is set up');
    await shot('already');
    await button('Run setup again').click();
    await title('Name your assistant');
    assert(state.view.assistant!.setup!.finished_at, 'It stays set up, wherever they stop');
    assert(state.view.assistant!.preferences.switches.remember, 'Running it again keeps what they chose');
  },
  /** Every answer takes 1.5 seconds, and no step or save makes them wait for one. */
  async 'a slow server'({ page, state, open, title, button, text, reply }) {
    const waits: string[] = [];
    const instantly = async (name: string, act: () => Promise<unknown>, shown: () => Promise<unknown>) => {
      const from = Date.now();
      await act();
      await shown();
      const took = Date.now() - from;
      const bones = await page.locator('main [role="status"][aria-label], main [aria-busy="true"]').count();
      if (took >= state.delay || bones) waits.push(`${name}: ${took} ms, ${bones} still loading`);
    };
    state.inbox = { id: 'mail', address: 'me@example.test', enabled: true, routing_domain: 'relay.test', routing_address: 'work@relay.test',
      access_member_ids: [], handler_member_id: null, verified_at: null, last_received_at: new Date().toISOString(), message_count: 1 };
    change(state, { has_personal_inbox: true });
    state.delay = 1_500;
    await open('mail');
    await title('Name your assistant');
    await page.getByLabel('Name', { exact: true }).fill('Robin');
    // Reading the page takes longer than this.
    await page.waitForTimeout(3_500);
    await instantly('help', () => button('Continue').click(), () => title('What should Robin help with?'));
    await instantly('email choice', () => page.getByRole('switch', { name: 'Help with my email' }).click(),
      () => page.locator('[role="switch"][aria-label="Help with my email"][aria-checked="true"]').waitFor());
    await instantly('email', () => button('Continue').click(), () => page.getByRole('switch', { name: /me@example\.test/ }).waitFor());
    await instantly('forwarding', () => button('See forwarding steps').click(), () => title(/Forward your mail here/));
    await button('Back').click();
    await title('Which address is yours?');
    await button('Back').click();
    await title('Which inboxes may Robin read?');
    await instantly('hello', () => button('Continue').click(), () => page.getByLabel('Your message').waitFor());
    await button('Send').click();
    await waitFor(() => state.messages.length === 1, 15_000);
    reply('Nothing is due today.');
    await page.getByText('It works', { exact: true }).waitFor({ timeout: 15_000 });
    await instantly('finish', () => button('Finish').click(), () => title('Robin is ready'));
    await waitFor(() => state.view.assistant!.setup!.finished_at, 15_000);
    await page.reload();
    await title('Robin is set up');
    await instantly('again', () => button('Run setup again').click(), () => title('Name your assistant'));
    assert.deepEqual(waits, [], 'Nothing waits');
    // A name the server refuses goes back, and says so on whichever step they reached.
    state.delay = 0;
    state.refuse.add(`PATCH agents/${agent.id}/profile`);
    await page.getByLabel('Name', { exact: true }).fill('Casey');
    await button('Continue').click();
    await text('Its name and picture were not saved. The server said no');
    await title('What should Robin help with?');
    state.refuse.clear();
    await button('Try again').click();
    await title('What should Casey help with?');
    await waitFor(() => state.view.assistant!.name === 'Casey');
  },
  async 'without email'({ page, state, open, title, button }) {
    await open();
    await title('Name your assistant');
    await button('Continue').click();
    await title(/What should/);
    assert.equal(await page.getByText('Help with my email').count(), 0, 'No email help without the Inbox feature');
    await button('Continue').click();
    await title(/Say hello/);
    // Hello is optional: skipping it finishes setup and goes to its page.
    await button('Skip').click();
    await page.waitForURL('**/ai?tab=assistant**');
    await waitFor(() => state.view.assistant!.setup!.finished_at);
  },
  async 'pause from the menu, resume from the header'({ page, state, button }) {
    change(state, { state: 'working', setup: { ...EMPTY_SETUP, finished_at: new Date().toISOString() } });
    await page.goto('/ai?directory&member&tab=assistant');
    const more = page.getByRole('button', { name: /^More actions for/ });
    await more.waitFor();
    assert.equal(await button('Pause').count(), 0, 'Pause is only in the menu');
    await more.click();
    await page.getByRole('menuitem', { name: 'Pause' }).click();
    await waitFor(() => state.view.assistant!.state === 'paused');
    await button('Resume').click();
    await waitFor(() => state.view.assistant!.state === 'working');
    await button('Resume').waitFor({ state: 'detached' });
  },
  async 'an Owner allows it first'({ page, state, open, title, button, text, shot }) {
    state.view.capabilities = { ...state.view.capabilities!, configurable: ['read_work', 'remind_me'] };
    state.options = [
      { setting: 'create_tasks', actions: ['tasks.create'], includes: [], action: 'request', reason: 'request' },
      { setting: 'remember', actions: ['project_context.write'], includes: ['read_team'], action: 'enable', reason: 'choice' },
      { setting: 'track_time', actions: ['time.write'], includes: [], action: 'request', reason: 'declined' },
    ] as PersonalOptions['options'];
    change(state, { setup: { ...EMPTY_SETUP, steps: { meet: 'done' } } });
    await open();
    await title(/What should/);
    await button('Ask an Owner').waitFor();
    await shot('help-ask');
    await button('Ask an Owner').click();
    await text('Waiting for an Owner');
    await page.getByRole('switch', { name: 'Remember things for me' }).click();
    await waitFor(() => state.view.assistant!.preferences.switches.remember);
    await page.locator('[role="switch"][aria-label="Remember things for me"][aria-checked="true"]:not([disabled])').waitFor();
    await shot('help-asked');
  },
  async 'still starting'({ page, state, open, title, button, text, shot }) {
    state.view.capabilities = { ...NOTHING_LOADED };
    change(state, { state: 'getting_ready' });
    await open('mail');
    await button('Continue').click();
    await title(/What should/);
    await shot('starting-help');
    assert(await page.getByText('Help with my email').isVisible(), 'Email never vanishes while it starts');
    await button('Continue').click();
    await title(/Say hello/);
    await text(/is starting for the first time/);
    await shot('starting-hello');
    assert.equal(await button('Finish').count(), 0, 'It cannot be finished before it is ready');
    state.view.capabilities = { ...state.view.capabilities!, configurable: [...ABILITIES], inboxSetup: true };
    change(state, { state: 'working' });
    // Live: no refresh. The abilities they could not choose yet come first.
    await page.getByRole('switch', { name: 'Remember things for me' }).waitFor({ timeout: 15_000 });
    await title(/What should/);
  },
  async 'cannot answer'({ page, state, open, title, button, text, shot }) {
    const ready = { ...EMPTY_SETUP, steps: { meet: 'done', may_do: 'done' } as const };
    for (const [name, patch, words, action] of [
      ['offline', { state: 'broken', reason: null, host_down: true, fixer: 'admin' }, /not connected|offline|not running|server/i, 'Open AI setup'],
      ['budget', { state: 'on_hold', reason: 'budget_used_up' }, /budget is used up/, null],
      ['paused', { state: 'paused', reason: null }, /You paused/, 'Resume'],
    ] as const) {
      change(state, { ...{ host_down: false }, ...patch, setup: ready } as never);
      await open();
      await title(/Say hello/);
      await text(words);
      if (action) await page.locator('main').getByRole(action === 'Resume' ? 'button' : 'link', { name: action }).waitFor();
      await shot(name);
    }
    await button('Resume').click();
    await waitFor(() => state.view.assistant!.state === 'working');
    await button('Send').waitFor();
    change(state, { state: 'broken', reason: null, host_down: true, fixer: 'admin' });
    await open('member');
    await text(/not connected|offline|not running|server/i);
    assert.equal(await page.getByRole('link', { name: 'Open AI setup' }).count(), 0, 'Only an Owner gets the link');
    await shot('offline-member');
  },
  async 'an AI account that is out of usage'({ page, state, open, title, text, shot }) {
    change(state, { setup: { ...EMPTY_SETUP, steps: { meet: 'done', may_do: 'done' } as const } });
    state.trouble = { kind: 'usage_limit', since: new Date(Date.now() - 3_600_000).toISOString(),
      resets_at: new Date(Date.now() + 86_400_000).toISOString(), detail: null, provider: 'openai-codex' };
    await open();
    await title(/Say hello/);
    await text(/out of usage/i);
    assert.equal(await page.getByText('It works', { exact: true }).count(), 0);
    await shot('hello-usage-limit');
  },
  async 'replies that go wrong'({ page, state, open, title, button, text, shot, reply }) {
    const ready = { ...EMPTY_SETUP, steps: { meet: 'done', may_do: 'done' } as const };
    change(state, { setup: ready });
    const at = new Date(Date.now() - 60_000).toISOString();
    state.messages = [say('me', 'What is due today?', { status: 'waiting', at })];
    await open();
    await title(/Say hello/);
    await text(/Still working on it/);
    await shot('hello-slow');
    state.messages = [{ ...state.messages[0], status: 'unanswered' }];
    await text(/did not answer in time/);
    await shot('hello-unanswered');
    state.refuse.add('POST app-chat/messages');
    await button('Try again').click();
    await text('The server said no');
    await shot('hello-failed');
    assert.equal(await page.getByText('It works', { exact: true }).count(), 0);
    state.refuse.clear();
    await button('Try again').click();
    await page.getByRole('img', { name: /is writing/ }).waitFor();
    // It got the question and broke: a reply, but no proof that it works.
    reply("I couldn't finish that request. If you asked me to take an action, please check what changed before trying again.");
    await text(/couldn't finish that request/);
    await button('Change the question').waitFor();
    assert.equal(await page.getByText('It works', { exact: true }).count(), 0, 'A failed answer never says it works');
    await shot('hello-broke');
    await button('Try again').click();
    await page.getByRole('img', { name: /is writing/ }).waitFor();
    reply('Nothing is due today.');
    await text('It works');
    assert.equal(state.view.assistant!.setup!.finished_at, null);
    // Finishing that is refused comes back to this step with the reason.
    state.refuse.add('PATCH assistant');
    await button('Finish').click();
    await text('Could not finish setup. The server said no');
    await title(/Say hello/);
  },
  async 'nobody set up email'({ state, open, title, button, text, shot }) {
    state.relay = '';
    change(state, { setup: { ...EMPTY_SETUP, email: true, steps: { meet: 'done', may_do: 'done' } } });
    await open('mail');
    await title('Connect your email');
    await shot('email-off-owner');
    await open('mail&member');
    await title('Connect your email');
    await button('Request email setup').click();
    await text('Email setup requested');
    await shot('email-off-member');
    await button('Continue without email').click();
    await title(/Say hello/);
  },
  async 'no assistant yet'({ state, open, title, button, shot }) {
    const { assistant, ...none } = state.view;
    assert(assistant);
    state.view = { ...none, assistant: null } as unknown as MyAssistantView;
    await open('member');
    await title(/Get your own/);
    await shot('none-member');
    await button('Ask for one').click();
    await title('Waiting for an Owner');
    await shot('none-waiting');
    for (const [name, request, words] of [
      ['none-declined', { state: 'declined', at: new Date().toISOString(), reason: null }, 'An Owner said not now'],
      ['none-no-owner', { state: 'unavailable', at: null, reason: 'no_owner' }, 'No one can approve it yet'],
      ['none-unavailable', { state: 'unavailable', at: null, reason: 'assistants_off' }, 'You can’t ask for one right now'],
    ] as const) {
      state.request = request;
      await open('member');
      await title(words);
      await shot(name);
    }
    await open();
    await title(/Make your own/);
    await shot('none-owner');
    await button(/^Make my/).click();
    await title('Name your assistant');
  },
  async 'not for you'({ state, open, title, button, shot, page }) {
    await open('guest-assistant');
    await title('Assistants are for the team').catch(async () => { throw new Error(await page.locator('main').innerText()); });
    await shot('guest');
    await open('no-agents');
    await title('AI Agents are off');
    await shot('agents-off');
    state.view = { ...state.view, enabled: false };
    await open('member');
    await title('Personal assistants are off');
    await shot('assistants-off');
    state.refuse.add('GET assistant');
    await open();
    await button('Try again').waitFor();
    await shot('load-failed');
  },
  async 'demo'({ open, title, button, shot, state }) {
    await open('demo&mail');
    await title(/is set up/);
    await button('Look through setup').click();
    await title('Name your assistant');
    await shot('demo-name');
    await button('Continue').click();
    await shot('demo-help');
    assert.deepEqual(state.writes, [], 'The demo saves nothing');
  },
};

async function waitFor(check: () => unknown, ms = 5_000) {
  for (const end = Date.now() + ms; !check();) {
    assert(Date.now() < end, 'Not saved in time: ' + check);
    await new Promise(done => setTimeout(done, 25));
  }
}

async function run(browser: Browser, files: Awaited<ReturnType<typeof assets>>, name: string, width: number, theme: string) {
  const context = await browser.newContext({ baseURL: origin, viewport: { width, height: width < 640 ? 844 : 900 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const { state, answer } = workspace();
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return url.protocol === 'blob:' ? route.continue() : route.abort();
    if (url.pathname.endsWith('.woff2')) return route.fulfill({ path: resolve(files.dir, 'media', url.pathname.split('/').pop()!), contentType: 'font/woff2' }).catch(() => route.abort());
    if (url.pathname === '/style.css') return route.fulfill({ body: files.css, contentType: 'text/css' });
    if (url.pathname === '/app.js') return route.fulfill({ body: files.js, contentType: 'text/javascript; charset=utf-8' });
    if (request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html',
      body: `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head><body class="font-sans antialiased bg-surface"><main></main><script src="/app.js"></script></body></html>` });
    if (!url.pathname.startsWith('/api/workspace/')) return route.abort();
    const path = decodeURIComponent(url.pathname.slice('/api/workspace/'.length));
    if (state.delay) await new Promise(done => setTimeout(done, state.delay));
    if (state.refuse.has(`${request.method()} ${path}`)) return route.fulfill({ status: 400, json: { success: false, error: 'The server said no' } });
    return route.fulfill({ json: { success: true, data: answer(request.method(), path, request.postData() ? request.postDataJSON() : null) } });
  });
  const look: Look = {
    page, state,
    open: async query => { await page.goto('/setup/assistant' + (query ? '?' + query : '')); },
    title: async text => { await page.getByRole('heading', { name: text }).first().waitFor(); },
    button: name => page.getByRole('button', { name, exact: true }),
    text: async text => { await page.getByText(text).first().waitFor(); },
    reply: text => {
      const mine = state.messages.findLast(message => message.from === 'me')!;
      state.messages = [...state.messages.map(each => (each === mine ? { ...each, status: 'answered' as const } : each)), say('agent', text, { reply_to: mine.id })];
    },
    shot: async shotName => {
      await page.evaluate(async () => { await document.fonts.ready; });
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${shotName} overflows at ${width}`);
      if (!capture) return;
      await mkdir('.playwright/setup', { recursive: true });
      await page.screenshot({ path: `.playwright/setup/${shotName}-${width}-${theme}.png`, fullPage: true, animations: 'disabled' });
    },
  };
  try {
    await scenarios[name](look);
    assert.deepEqual(errors, []);
    assert.deepEqual([...new Set(state.unknown)], [], 'Every read has an answer');
    return null;
  } catch (error) {
    await mkdir('.playwright/setup', { recursive: true });
    await page.screenshot({ path: `.playwright/setup/FAILED-${name.replaceAll(' ', '-')}-${width}-${theme}.png`, fullPage: true }).catch(() => undefined);
    return `${name} (${width} ${theme}): ${error instanceof Error ? error.message : error}${errors.length ? '\n  page: ' + errors.join('\n  ') : ''}${state.unknown.length ? '\n  unanswered: ' + [...new Set(state.unknown)].join(', ') : ''}`;
  } finally {
    await context.close();
  }
}

async function main() {
  const found = findBrowser();
  if (found.path === null) { console.log(skippedLine(found)); return; }
  const files = await assets();
  const session = await launch(found.path, origin);
  const jobs = Object.keys(scenarios).filter(name => name.includes(arg('only') ?? ''))
    .flatMap(name => ([[1280, 'light'], [390, 'dark'], ...(capture ? [[1280, 'dark'], [390, 'light']] : [])] as [number, string][]).map(([width, theme]) => ({ name, width, theme })));
  const total = jobs.length;
  const failures: string[] = [];
  try {
    // A few at a time: each one is its own browser context.
    await Promise.all(Array.from({ length: 4 }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) {
        const failure = await run(session.browser, files, job.name, job.width, job.theme);
        if (failure) failures.push(failure);
      }
    }));
  } finally {
    await session.close();
  }
  console.log(`assistant setup in the browser: ${total - failures.length} passed, ${failures.length} failed`);
  for (const failure of failures) console.log('- ' + failure);
  process.exitCode = failures.length ? 1 : 0;
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1; });
