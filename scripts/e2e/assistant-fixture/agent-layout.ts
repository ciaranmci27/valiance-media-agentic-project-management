/**
 * Every tab of your own assistant and of a company agent, as an Owner with
 * everything on: an inbox, routines, every ability, limits and keys. Then
 * Abilities again for people with less: few abilities, some to ask for, no
 * inbox. No card may cover another, stretch over empty space or run off the
 * screen, and Abilities, Connections and Settings fill both halves of a wide one in every case.
 *
 *   npx tsx scripts/e2e/assistant-fixture/agent-layout.ts --static=.next/static [--screenshots] [--only=<part of a name>]
 */
import assert from 'node:assert/strict';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { profileDraftOf } from '../../../src/lib/agent-personalization';
import { DEFAULT_SWITCHES, SWITCH_GROUPS, type AssistantSwitch, type MyAssistantView } from '../../../src/lib/assistant';
import { DEMO_MY_ASSISTANT, DEMO_MY_ASSISTANT_ACTIVITY, demoAiServerView } from '../../../src/lib/assistant-demo';
import type { PersonalOptions } from '../../../src/lib/assistant-management';
import { NO_FORGOTTEN } from '../../../src/lib/assistant-setup';
import { demoAgentAccess, demoAgentPowers } from '../../../src/lib/demo-agent-access';
import { demoAgentAutonomy, demoAgentDetail } from '../../../src/lib/demo-agent-profile';
import { DEMO_ATLAS, demoAgentTree } from '../../../src/lib/demo-agents-home';
import { findBrowser, launch, skippedLine } from '../browser';
import { script, workspace } from './setup-wizard';

const origin = 'http://fixture.test';
const arg = (name: string) => process.argv.find(each => each.startsWith(`--${name}=`))?.slice(name.length + 3);
const capture = process.argv.includes('--screenshots');
const { id } = DEMO_MY_ASSISTANT.assistant!;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const pages = Object.entries({
  ...Object.fromEntries(['overview', 'agent-runs', 'settings', 'profile', 'memory', 'connections', 'limits', 'access']
    .map(view => ['assistant ' + view, `/ai?directory&manager&mail&tab=assistant&view=${view}`])),
  'assistant settings few': '/ai?directory&member&tab=assistant&view=settings',
  'assistant settings one': '/ai?directory&member&tab=assistant&view=settings',
  'assistant settings asks': '/ai?directory&member&mail&tab=assistant&view=settings',
  'assistant settings connect': '/ai?directory&manager&mail&tab=assistant&view=settings',
  'assistant overview few': '/ai?directory&member&tab=assistant',
  ...Object.fromEntries(['overview', 'runs', 'rules', 'profile', 'notes', 'projects', 'limits', 'access']
    .map(tab => ['agent ' + tab, `/ai/agents/${DEMO_ATLAS}?manager&mail&tab=${tab}`])),
  // The AI account is used up, then an agent whose jobs keep failing: every screen says the same.
  'assistant overview trouble': '/ai?directory&manager&mail&tab=assistant&view=overview',
  'agent overview trouble': `/ai/agents/${DEMO_ATLAS}?manager&mail&tab=overview`,
  'agent overview failing': `/ai/agents/${DEMO_ATLAS}?manager&mail&tab=overview`,
  'agents list trouble': '/ai?directory&tab=agents',
  'agents setup trouble': '/ai?directory&tab=setup',
}).filter(([name]) => name.includes(arg('only') ?? ''));

const SOME: Record<string, AssistantSwitch[]> = {
  few: ['read_work', 'create_tasks', 'edit_tasks', 'remind_me', 'read_attachments', 'read_time'],
  one: ['read_work', 'remind_me', 'read_clients', 'read_time', 'read_billing'],
  asks: ['read_work', 'create_tasks', 'edit_tasks', 'remind_me', 'sort_inbox', 'draft_replies', 'read_clients'],
};
const ASKS = [
  { setting: 'remember', actions: ['project_context.write'], includes: ['read_team'], action: 'enable', reason: 'choice' },
  { setting: 'track_time', actions: ['time.write'], includes: [], action: 'request', reason: 'declined' },
  { setting: 'read_billing', actions: ['invoices.read'], includes: [], action: 'pending', reason: 'request' },
] as unknown as PersonalOptions['options'];

function answers(mix = '') {
  const { state, answer } = workspace();
  const switches = SOME[mix] ?? SWITCH_GROUPS.flatMap(group => group.switches);
  const inboxed = ['', 'asks', 'trouble', 'failing'].includes(mix);
  const account = mix === 'trouble' ? { kind: 'usage_limit' as const, since: ago(3000), resets_at: ago(-1500), detail: null, provider: 'codex' } : null;
  state.options = mix === 'asks' ? ASKS : [];
  const on = Object.fromEntries(switches.map((key, i) => [key, i % 4 !== 3])) as typeof DEFAULT_SWITCHES;
  const mine = state.view.assistant!;
  state.view = { ...state.view,
    assistant: { ...mine, has_personal_inbox: inboxed, preferences: { ...mine.preferences, switches: { ...DEFAULT_SWITCHES, ...on } } },
    capabilities: { configurable: switches, enabled: switches.filter(key => on[key]), revocable: [], inboxSetup: true,
      actions: ['tasks.read', 'inbox.read', 'inbox.drafts', 'memory.write', 'reminders.create'] } } as MyAssistantView;
  const inbox = { id: 'mail', name: 'Work', address: 'casey@example.test', enabled: true, auto_apply: false, owner_member_id: 'owner',
    routing_domain: 'relay.test', routing_local_part: 'casey', routing_address: 'casey-k2j4h5@relay.test', verification_code: '',
    access_member_ids: [id], handler_member_id: id, handlers: [{ member_id: id, group_id: null, primary: true }], aliases: [], agent_readable_types: [],
    verified_at: ago(9000), last_received_at: ago(60), last_error: null, last_error_at: null, message_count: 412, address_count: 1, retention_days: 90, triage_mode: 'plans' };
  state.inbox = inboxed ? inbox : null;
  state.shared = inboxed;
  const sample = demoAgentDetail(DEMO_ATLAS)!;
  const billing = { may_bill: true, billing_multiplier: 1, hourly_rate: null, projects: 'all', project_ids: [], agent_projects: [], updated_at: null };
  const data: Record<string, unknown> = {
    'my-inbox': { inboxes: inboxed ? [inbox] : [], owners_read_personal: true, relay_domain: 'relay.test',
      inbox_sorting: { agent_id: id, name: mine.name, enabled: true, inboxes: [{ inbox_id: 'mail', state: 'configured', selected: true }] } },
    'email-inboxes': { inboxes: [{ ...inbox, owner_member_id: null, handler_member_id: DEMO_ATLAS }], relay_domain: 'relay.test' },
    [`agents/${id}`]: { ...sample, can_manage: true, agent: { ...sample.agent, id, name: mine.name, delegate_of: 'owner', runtime_hosted: true }, person: { id: 'owner', name: 'Casey', status: 'active', paused_at: null } },
    [`agents/${DEMO_ATLAS}`]: sample,
    [`agents/${DEMO_ATLAS}/access`]: demoAgentAccess(DEMO_ATLAS),
    [`agents/${DEMO_ATLAS}/powers`]: demoAgentPowers(DEMO_ATLAS),
    [`agents/${DEMO_ATLAS}/profile`]: { agent_id: DEMO_ATLAS, personal: false, revision: 'one', avatar_url: null, can_edit: true, can_edit_style: true, can_edit_timezone: true,
      draft: profileDraftOf(sample.agent, null, false), preview: { available: false, reason: null, delivery: '' } },
    [`agents/${DEMO_ATLAS}/autonomy`]: demoAgentAutonomy(DEMO_ATLAS),
    [`agents/${id}/billing`]: { ...billing, agent_id: id }, [`agents/${DEMO_ATLAS}/billing`]: { ...billing, agent_id: DEMO_ATLAS },
    'assistant/routines': { agent_id: id, version: 'one', manual: false, routines: [
      { id: 'triage', setting: { id: 'triage', enabled: true }, available: true, local: false, next_at: ago(-4), outcome: { status: 'success', finished_at: ago(1) } },
      { id: 'email-summary', setting: { id: 'email-summary', enabled: true, time: '08:00', timezone: 'America/Phoenix', weekdays: [1, 2, 3, 4, 5] }, available: true, local: false, next_at: ago(-600), outcome: null },
      { id: 'open-asks', setting: null, available: true, local: false, next_at: null, outcome: null },
      { id: 'invoice-drafts', setting: null, available: true, local: false, next_at: null, outcome: null }] },
    'assistant/activity': { ...DEMO_MY_ASSISTANT_ACTIVITY, drafts: ['Meeting notes', 'Review proposal'].map((subject, i) => ({ id: String(i), thread_id: String(i), subject })) },
    'assistant/memory': { remembering: true, total: 2, forgotten: NO_FORGOTTEN, groups: [{ key: 'overview', label: 'About you',
      entries: ['Prefers short updates', 'Reviews invoices on Fridays'].map((content, i) => ({ id: String(i), content, written_by: 'assistant', created_at: ago(600), updated_at: ago(600) })) }] },
    'me/connections': { ready: true, enabled: true, api_enabled: true, mcp_url: origin + '/api/mcp', workspace_name: 'Workspace', scopes: [], connections: [] }, 'me/identities': { identities: [] }, 'connect-ai': { ready: true, enabled: true, api_enabled: true },
    'agent-profiles': { profiles: [] }, 'agent-templates': { templates: [] }, agents: { agents: [] }, 'agents/tree': demoAgentTree(), 'agents-pause': { paused_at: null },
    'ai-server': { ...demoAiServerView(), heartbeat: { ...demoAiServerView().heartbeat!, account }, keys: demoAiServerView().keys.map(key => ({ ...key, heartbeat: key.heartbeat && { ...key.heartbeat, account } })) },
    'agents/troubles': { agents: account ? Object.fromEntries([id, ...demoAgentTree().agents.map(each => each.id)].map(each => [each, account]))
      : mix === 'failing' ? { [DEMO_ATLAS]: { kind: 'failing', since: ago(90), resets_at: null, detail: 'Process exited while running tools' } } : {} },
    'ai-budgets/mine': null, 'app-chat/conversations': { chats: [] }, 'context/agent': { can_edit: true, sections: [] },
    questions: [], 'notifications/snoozes': [], notifications: { notifications: [], unread: 0 }, updates: { role: 'install', pending: [] },
  };
  return (method: string, path: string) => (path in data ? data[path] : answer(method, path, null));
}

/** What is wrong with the cards on screen. Runs in the page. */
function faults(even: boolean) {
  const seen = (el: Element) => el.checkVisibility();
  const title = (el: Element) => (el.querySelector('h2, h3')?.textContent ?? 'untitled').slice(0, 40);
  const cards = [...document.querySelectorAll('main .glass-card')].filter(seen);
  const found: string[] = cards.length ? [] : ['no cards'];
  if (document.documentElement.scrollWidth > innerWidth + 1) found.push('wider than the screen');
  if (document.querySelector('main [aria-busy="true"]') && [...document.querySelectorAll('main [aria-busy="true"]')].some(seen)) found.push('still loading');
  const blankOf = (card: Element) => Math.round(card.getBoundingClientRect().bottom
    - Math.max(...[...card.querySelectorAll('*')].filter(el => !el.children.length && seen(el)).map(el => el.getBoundingClientRect().bottom)));
  cards.forEach((card, i) => {
    const box = card.getBoundingClientRect();
    // Cards side by side share the tallest one's height, so one of them has to be full.
    const beside = cards.filter(other => other !== card && !card.contains(other) && !other.contains(card)
      && other.getBoundingClientRect().top < box.bottom - 2 && other.getBoundingClientRect().bottom > box.top + 2);
    const blank = blankOf(card);
    if (blank > 80 && beside.every(other => blankOf(other) > 80)) found.push(`${blank}px empty in "${title(card)}"`);
    for (const other of cards.slice(i + 1)) {
      const next = other.getBoundingClientRect();
      if (!card.contains(other) && Math.min(box.right, next.right) - Math.max(box.left, next.left) > 2
        && Math.min(box.bottom, next.bottom) - Math.max(box.top, next.top) > 2) found.push(`"${title(card)}" and "${title(other)}" overlap`);
    }
  });
  // Nor may a card cover a line that stands on its own between cards.
  for (const line of [...document.querySelectorAll('main p')].filter(el => seen(el) && !el.closest('.glass-card'))) {
    const words = line.getBoundingClientRect();
    const over = cards.find(card => {
      const box = card.getBoundingClientRect();
      return Math.min(box.right, words.right) - Math.max(box.left, words.left) > 2 && Math.min(box.bottom, words.bottom) - Math.max(box.top, words.top) > 2;
    });
    if (over) found.push(`"${title(over)}" covers "${line.textContent?.trim().slice(0, 40)}"`);
  }
  // Neither half of a wide page may sit empty beside a full one.
  if (even && innerWidth >= 1024 && cards.length) {
    const page = document.querySelector('main')!.getBoundingClientRect();
    const middle = page.left + page.width / 2;
    const boxes = [...document.querySelectorAll('main .glass-card *')].filter(el => !el.children.length && seen(el)).flatMap(el => {
      // The words themselves: a short line's own box runs the whole width.
      if (!el.textContent?.trim()) return [el.getBoundingClientRect()];
      const words = document.createRange();
      words.selectNodeContents(el);
      return [...words.getClientRects()];
    }).filter(box => box.width > 1 && box.height > 1);
    for (const [side, inHalf] of [['left', (box: DOMRect) => box.left < middle - 40], ['right', (box: DOMRect) => box.right > middle + 40]] as const) {
      let reached = Math.min(...cards.map(card => card.getBoundingClientRect().top));
      for (const box of [...boxes.filter(inHalf), new DOMRect(0, Math.max(...boxes.map(each => each.bottom)), 0, 0)].sort((a, b) => a.top - b.top)) {
        if (box.top - reached > 320) found.push(`${Math.round(box.top - reached)}px empty on the ${side}, from ${Math.round(reached)}`);
        reached = Math.max(reached, box.bottom);
      }
    }
  }
  return found;
}

async function main() {
  const found = findBrowser();
  if (found.path === null) { console.log(skippedLine(found)); return; }
  const dir = arg('static') || '.next/static';
  const styles = (await readdir(dir, { recursive: true })).filter(path => path.endsWith('.css'));
  const css = (await Promise.all(styles.map(file => readFile(resolve(dir, file), 'utf8')))).join('\n');
  assert(css.includes('.glass-card'), 'Build PM first, or point --static at a dev server\'s styles');
  const js = await script();
  const session = await launch(found.path, origin);
  const jobs = pages.flatMap(([name, url]) => ([[1440, 'light'], [390, 'dark']] as const).map(([width, theme]) => ({ name, url, width, theme })));
  const total = jobs.length;
  const failures: string[] = [];
  const check = async ({ name, url, width, theme }: typeof jobs[number]) => {
    const context = await session.browser.newContext({ baseURL: origin, viewport: { width, height: 900 }, reducedMotion: 'reduce' });
    const page = await context.newPage();
    const errors: string[] = [];
    const answer = answers(name.split(' ')[2]);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', async route => {
      const request = route.request();
      const { pathname, protocol } = new URL(request.url());
      if (protocol === 'blob:') return route.continue();
      if (pathname.endsWith('.woff2')) return route.fulfill({ path: resolve(dir, 'media', pathname.split('/').pop()!), contentType: 'font/woff2' }).catch(() => route.abort());
      if (pathname === '/style.css') return route.fulfill({ body: css, contentType: 'text/css' });
      if (pathname === '/app.js') return route.fulfill({ body: js, contentType: 'text/javascript; charset=utf-8' });
      if (request.isNavigationRequest()) return route.fulfill({ contentType: 'text/html',
        body: `<!doctype html><html style="--font-dm-sans: 'DM Sans'; --font-dm-mono: 'DM Mono'" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/style.css"></head><body class="font-sans antialiased bg-surface"><main></main><script>globalThis.__name = f => f</script><script src="/app.js"></script></body></html>` });
      if (!pathname.startsWith('/api/workspace/')) return route.abort();
      return route.fulfill({ json: { success: true, data: answer(request.method(), decodeURIComponent(pathname.slice('/api/workspace/'.length))) } });
    });
    try {
      await page.goto(url);
      let wrong = ['not shown'];
      // Settled: right twice in a row, or still wrong when the time is up.
      for (let clean = 0, tries = 0; clean < 2 && tries < 24; tries++) {
        await page.waitForTimeout(400);
        wrong = await page.evaluate(faults, /settings|rules|connections|projects|limits|access/.test(name));
        clean = wrong.length ? 0 : clean + 1;
      }
      if (capture) {
        await mkdir('.playwright/layout', { recursive: true });
        await page.screenshot({ path: `.playwright/layout/${name.replaceAll(' ', '-')}-${width}.png`, fullPage: true, animations: 'disabled' });
      }
      const all = [...wrong, ...new Set(errors)];
      if (all.length) failures.push(`${name} (${width}): ${all.join('; ')}`);
    } finally {
      await context.close();
    }
  };
  try {
    await Promise.all(Array.from({ length: 6 }, async () => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await check(job).catch(error => failures.push(`${job!.name} (${job!.width}): ${error}`));
    }));
  } finally {
    await session.close();
  }
  console.log(`agent page layouts: ${total - failures.length} passed, ${failures.length} failed`);
  for (const failure of failures) console.log('- ' + failure);
  process.exitCode = failures.length ? 1 : 0;
}

if (require.main === module) void main().catch(error => { console.error(error); process.exitCode = 1; });
