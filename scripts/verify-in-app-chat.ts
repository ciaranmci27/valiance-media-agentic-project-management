/**
 * In-app chat (lib/chat/app.ts), through the real v1 routes (withApi,
 * supabase-js, a fake PostgREST over PGlite) and MCP, with every chat
 * provider call stubbed (chatHttp.fetch):
 * - A person writes to their own assistant and to a company agent they may
 *   reach; each message is an ordinary chat message on the app's connection
 *   (provider app) and lands on the agent's event feed as chat.message.
 * - Refused: an agent outside the agent's audience (403 agent_not_available),
 *   someone else's assistant (404), an agent's key writing as a person (403
 *   people_only, REST and MCP).
 * - The agent reads it (context, act_for), mints its pass with provider app,
 *   shows typing, and replies through the ordinary reply route; the answer
 *   lands in the person's app conversation; unread counts, then read.
 * - The timeline merges the person's DMs with the agent on other channels
 *   (Telegram), in time order, each with its provider; channel talk stays out.
 * - Away: with away_forward on and the conversation not on screen, the
 *   answer also goes to their linked Telegram; on screen, it does not.
 *
 *   npm run -s test:in-app-chat
 */
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { until } from './lib/steady';
import { chatHttp } from '../src/lib/chat/providers/adapter';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const APP_KEY = 'f'.repeat(64);
const PERSON_SCOPES = ['notifications.manage_own', 'projects.read', 'tasks.read'];
const AGENT_SCOPES = ['notifications.manage_own', 'projects.read', 'tasks.read', 'agents.act_for'];

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  await member('Olivia', 'owner');
  // Assistants on, so Ana's is working (a quiet notice would otherwise join the conversation).
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const ana = await member('Ana', 'member');
  const ben = await member('Ben', 'member');
  const assistant = async (name: string, email: string, person: string) =>
    (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ($1, $2, 'agent', $3, 'personal-assistant') RETURNING id", [name, email, person]))[0].id;
  const nova = await assistant('Nova', 'nova@example.com', ana);
  const bens = await assistant('Bix', 'bix@example.com', ben);
  const finance = await member('Finance Bot', 'agent');
  const vault = await member('Vault Bot', 'agent');
  // Ledger Bot asks its managers first; Paused Bot is on hold; Plain Bot may not act for people.
  const ledger = await member('Ledger Bot', 'agent');
  const paused = await member('Paused Bot', 'agent');
  const plain = await member('Plain Bot', 'agent');
  await q('UPDATE pm.team_members SET ask_first = true WHERE id = $1', [ledger]);
  await q('UPDATE pm.team_members SET agent_paused_at = now() WHERE id = $1', [paused]);
  // Vault Bot is only for Ben: Ana is outside its audience.
  await q("INSERT INTO pm.agent_audience (agent_id, kind, ref) VALUES ($1, 'member', $2)", [vault, ben]);
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const keys = {
    ana: await key(ana, PERSON_SCOPES), ben: await key(ben, PERSON_SCOPES),
    nova: await key(nova, ['notifications.manage_own', 'projects.read', 'tasks.read']),
    finance: await key(finance, AGENT_SCOPES), vault: await key(vault, AGENT_SCOPES),
    ledger: await key(ledger, AGENT_SCOPES), paused: await key(paused, AGENT_SCOPES),
  };
  // A project and task Ana can open, and one she cannot.
  const project = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Website relaunch', 'active') RETURNING id"))[0].id;
  const hidden = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Board pack', 'active') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [project, ana]);
  const task = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, status, priority) VALUES ($1, 'Fix the redirects', 'todo', 'medium') RETURNING id", [project]))[0].id;
  const hiddenTask = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, status, priority) VALUES ($1, 'Board numbers', 'todo', 'medium') RETURNING id", [hidden]))[0].id;
  // Ana's Telegram: a personal bot, her verified account, and a DM with Nova earlier.
  const { sealCredentials } = await import('../src/lib/chat/connections');
  const telegram = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('telegram', '777', 'Personal bot', 'pm1:pending', 'personal') RETURNING id"))[0].id;
  await q('UPDATE pm.chat_connections SET credentials = $2 WHERE id = $1', [telegram, sealCredentials(telegram, { bot_token: 'TG-TOKEN', secret_token: 's' })]);
  await q("INSERT INTO pm.member_identities (member_id, provider, external_id, verified_at, verified_method) VALUES ($1, 'telegram', '5001', now(), 'link')", [ana]);
  await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.act_for', 'api', 'deny') ON CONFLICT DO NOTHING", [plain]);
  return { q, ana, ben, nova, bens, finance, vault, ledger, paused, plain, keys, project, task, hiddenTask, telegram };
}

async function main() {
  const db = await createFullSchemaDatabase();
  let messageReads = 0;
  let onRead: ((url: URL) => Promise<void>) | undefined;
  const server = await startFakePostgrest(db, { handle: async (req, _res, url) => {
    if (req.method === 'GET' && url.pathname.endsWith('/chat_messages')) messageReads++;
    if (req.method === 'GET' && onRead) await onRead(url);
    return false;
  } });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: APP_KEY,
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  const s = await seed(db);

  // Match Next's after() lifecycle. Drain nested callbacks before asserting
  // both delivery and non-delivery, even when the database is busy.
  const nextServer = createRequire(__filename)('next/server') as { after: (work: () => unknown) => void };
  const originalAfter = nextServer.after;
  const pending: (() => unknown)[] = [];
  nextServer.after = (work) => { pending.push(work); };
  const settle = async () => { while (pending.length) await pending.shift()!(); };

  const calls: { url: string; body: Loose }[] = [];
  chatHttp.fetch = async (input, init) => {
    const url = String(input);
    let body: Loose;
    try { body = JSON.parse(String(init?.body ?? '{}')); } catch { body = {}; }
    calls.push({ url, body });
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.endsWith('/sendMessage')) return json({ ok: true, result: { message_id: 9001 } });
    return json({ ok: true, result: true });
  };

  try {
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const listRoute = await import('../src/app/api/v1/chat/app/conversations/route');
    const threadRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/route');
    const readRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/read/route');
    const unreadRoute = await import('../src/app/api/v1/chat/app/unread/route');
    const searchRoute = await import('../src/app/api/v1/chat/app/search/route');
    const settingsRoute = await import('../src/app/api/v1/chat/app/settings/route');
    const messageRoute = await import('../src/app/api/v1/chat/messages/[id]/route');
    const replyRoute = await import('../src/app/api/v1/chat/messages/[id]/reply/route');
    const claimRoute = await import('../src/app/api/v1/chat/messages/[id]/claim/route');
    const typingRoute = await import('../src/app/api/v1/chat/conversations/[id]/typing/route');
    const delegationsRoute = await import('../src/app/api/v1/delegations/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string, options: { body?: unknown; id?: string; headers?: Record<string, string> } = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...(options.headers ?? {}) },
        ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
      }), { params: Promise.resolve({ id: options.id ?? '' }) } as never);
      await settle();
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const send = (apiKey: string, body: unknown) => call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', apiKey, { body });
    const thread = (apiKey: string, agentId: string) => call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${agentId}`, apiKey, { id: agentId });
    const feedFor = async (agentId: string, messageId: string) => s.q("SELECT event_type, data FROM pm.event_feed WHERE agent_id = $1 AND subject_id = $2 AND event_type = 'chat.message'", [agentId, messageId]);

    // ── The shortcut: Cmd+J on a Mac, Alt+J elsewhere (Ctrl+J is the browser's Downloads) ──
    const { isAskShortcut } = await import('../src/lib/chat/app-chat');
    const key = (k: Partial<KeyboardEvent>) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, code: 'KeyJ', ...k });
    check('shortcut: Alt+J off a Mac and Cmd+J on one; never Ctrl+J', isAskShortcut(key({ altKey: true }), false) && !isAskShortcut(key({ ctrlKey: true }), false)
      && isAskShortcut(key({ metaKey: true }), true) && !isAskShortcut(key({ ctrlKey: true }), true) && !isAskShortcut(key({ altKey: true, shiftKey: true }), false));

    // ── How your newest message stands (the row under it) ────────────────
    const { chatWait } = await import('../src/lib/chat/app-chat');
    const ready = { state: 'ready' as const, state_words: null };
    const justNow = new Date().toISOString();
    const mineWaiting = { from: 'me' as const, status: 'waiting' as const, hold: null, at: justNow };
    check('wait: right after Send (sending) the typing bubble shows at once, not claimed', JSON.stringify(chatWait({ messages: [{ from: 'me', status: null, delivery: 'sending', at: justNow }], working: false, agent: ready, now: Date.now() })) === JSON.stringify({ kind: 'typing', claimed: false }));
    check('wait: sent and not picked up yet, still the typing bubble', chatWait({ messages: [mineWaiting], working: false, agent: ready, now: Date.now() })?.kind === 'typing');
    check('wait: once claimed or typing, claimed', JSON.stringify(chatWait({ messages: [mineWaiting], working: true, agent: ready, now: Date.now() })) === JSON.stringify({ kind: 'typing', claimed: true }));
    const longAgo = new Date(Date.now() - 3 * 60_000).toISOString();
    check('wait: a message nobody picked up for over 2 minutes shows no dots (it reads Sent); claimed, any age shows them', chatWait({ messages: [{ ...mineWaiting, at: longAgo }], working: false, agent: ready, now: Date.now() }) === null
      && chatWait({ messages: [{ ...mineWaiting, at: longAgo }], working: true, agent: ready, now: Date.now() })?.kind === 'typing');
    check('wait: unanswered reads the line with Try again; with the agent away, the away line instead', chatWait({ messages: [{ ...mineWaiting, status: 'unanswered' }], working: false, agent: ready, now: Date.now() })?.kind === 'unanswered'
      && chatWait({ messages: [{ ...mineWaiting, status: 'unanswered' }], working: false, agent: { state: 'paused', state_words: 'Paused' }, now: Date.now() })?.kind === 'away');
    check('wait: answered, nothing shows', chatWait({ messages: [{ ...mineWaiting, status: 'answered' }, { from: 'agent', status: null, at: justNow }], working: false, agent: ready, now: Date.now() }) === null);
    check('wait: an offline agent never shows typing: away, offline', JSON.stringify(chatWait({ messages: [mineWaiting], working: false, agent: { state: 'offline', state_words: "Can't answer right now" }, now: Date.now() })) === JSON.stringify({ kind: 'away', why: 'offline' }));
    // Held by a used-up AI budget: the line, and Extend for someone who manages budgets (even under the app's own line).
    const budgetWait = { line: "This month's AI budget is used up. Olivia has been told.", told: { id: 'o', name: 'Olivia' }, can_extend: false, extend_step_usd: 5, subject_id: 's', subject_name: 'Dana' };
    const budgetHeldMine = { ...mineWaiting, hold: 'held' as const };
    const budgetAppLine = { from: 'app' as const, status: null, at: justNow };
    const onBudget = (canExtend: boolean) => ({ state: 'on_hold' as const, state_words: 'AI budget used up', budget: { ...budgetWait, can_extend: canExtend } });
    check('wait: held by a used-up AI budget reads away, budget, with its line', JSON.stringify(chatWait({ messages: [budgetHeldMine], working: false, agent: onBudget(false), now: Date.now() }))
      === JSON.stringify({ kind: 'away', why: 'budget', budget: budgetWait, show_line: true }));
    check('wait: under the app\'s own budget line, nothing more for someone who cannot extend; Extend still shows for a manager',
      chatWait({ messages: [budgetHeldMine, budgetAppLine], working: false, agent: onBudget(false), now: Date.now() }) === null
      && (chatWait({ messages: [budgetHeldMine, budgetAppLine], working: false, agent: onBudget(true), now: Date.now() }) as Loose)?.budget?.can_extend === true
      && (chatWait({ messages: [budgetHeldMine, budgetAppLine], working: false, agent: onBudget(true), now: Date.now() }) as Loose)?.show_line === false
      && (chatWait({ messages: [budgetHeldMine], working: false, agent: onBudget(true), now: Date.now() }) as Loose)?.show_line === true);
    check('wait: when the app\'s own line already says why (right after yours), no second line', chatWait({ messages: [{ from: 'me', status: 'waiting', hold: 'held', at: justNow }, { from: 'app', status: null, at: justNow }], working: false, agent: { state: 'paused', state_words: 'Paused' }, now: Date.now() }) === null
      && chatWait({ messages: [mineWaiting, { from: 'app', status: null, at: justNow }], working: false, agent: { state: 'offline', state_words: "Can't answer right now" }, now: Date.now() }) === null);
    check('wait: held for a paused assistant: away, paused', chatWait({ messages: [{ from: 'me', status: 'waiting', hold: 'held', at: justNow }], working: false, agent: ready, now: Date.now() })?.kind === 'away');
    check('wait: awaiting approval or not sent: the app line says why, no row', chatWait({ messages: [{ from: 'me', status: 'not_sent', hold: 'approval', at: justNow }, { from: 'app', status: null, at: justNow }], working: false, agent: ready, now: Date.now() }) === null
      && chatWait({ messages: [{ from: 'me', status: null, delivery: 'failed', at: justNow }], working: false, agent: ready, now: Date.now() }) === null);

    const { noticeParts } = await import('../src/lib/chat/app-chat');
    check('notice: a path on its last line becomes the link, out of the words', JSON.stringify(noticeParts('Nova is paused. Resume it.\n/assistant'))
      === JSON.stringify({ text: 'Nova is paused. Resume it.', link: { label: 'Open Your assistant', path: '/assistant' } }) && noticeParts('No path here.').link === null);

    // ── Previews are plain text ─────────────────────────────────────────
    const { plainPreview } = await import('../src/lib/chat/app-chat');
    const previews: [string, string][] = [
      ['You have **4 in progress and 15 to do** in [Website relaunch](/projects/abc).', 'You have 4 in progress and 15 to do in Website relaunch.'],
      ['## Today\n- *Fix* the `redirects`\n- __Ship__ it\n1. ~~old~~ new', 'Today Fix the redirects Ship it old new'],
      ['> Quoted line\n\n```ts\nconst x = 1;\n```', 'Quoted line const x = 1;'],
      ['snake_case_name and 2*3*4 stay', 'snake_case_name and 2*3*4 stay'],
      ['![chart](https://x.test/c.png) see <https://x.test>', 'chart see https://x.test'],
      ['Nova is paused. Resume it on your Assistant page.\n/assistant', 'Nova is paused. Resume it on your Assistant page.'],
    ];
    for (const [input, want] of previews) check(`preview: ${JSON.stringify(input).slice(0, 40)} reads as plain text`, plainPreview(input) === want, { got: plainPreview(input), want });

    // ── Who Ana may write to ────────────────────────────────────────────
    const list = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const listed = (list.body?.data?.chats ?? []).map((chat: Loose) => chat.agent.id);
    check('list: Ana sees her own assistant first and the company agent she may reach, never Vault Bot or Ben\'s assistant', list.status === 200
      && listed[0] === s.nova && listed.includes(s.finance) && !listed.includes(s.vault) && !listed.includes(s.bens) && !listed.includes(s.plain)
      && listed.includes(s.ledger) && listed.includes(s.paused)
      && list.body.data.chats[0].agent.kind === 'assistant', list.body);
    check('list: with nothing said yet, open_agent_id is her assistant', list.body?.data?.open_agent_id === s.nova, list.body?.data?.open_agent_id);

    // ── To her assistant ────────────────────────────────────────────────
    const toNova = await send(s.keys.ana, { agent_id: s.nova, text: 'What should I work on next?', client_id: 'client-0001' });
    const novaMessageId = toNova.body?.data?.message?.id;
    const novaRow = novaMessageId ? (await s.q('SELECT m.*, c.provider, c.kind FROM pm.chat_messages m JOIN pm.chat_connections c ON c.id = m.connection_id WHERE m.id = $1', [novaMessageId]))[0] : null;
    check('send: Ana writes to her assistant: 201 sent, an ordinary chat message on the app\'s personal connection', toNova.status === 201 && toNova.body.data.delivery === 'sent'
      && novaRow?.provider === 'app' && novaRow?.kind === 'personal' && novaRow?.member_id === s.ana && novaRow?.agent_id === s.nova && novaRow?.direction === 'inbound'
      && toNova.body.data.message.from === 'me' && toNova.body.data.message.client_id === 'client-0001', { toNova: toNova.body, novaRow });
    const novaFeed = novaMessageId ? await feedFor(s.nova, novaMessageId) : [];
    check('feed: the message is on her assistant\'s event feed as chat.message', novaFeed.length === 1, novaFeed);
    const retried = await send(s.keys.ana, { agent_id: s.nova, text: 'What should I work on next?', client_id: 'client-0001' });
    const novaCount = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE member_id = $1 AND agent_id = $2 AND direction = 'inbound'", [s.ana, s.nova]))[0].n;
    check('send: a retry with the same client_id is the same message, never a second', retried.status === 201 && retried.body.data.message.id === novaMessageId && novaCount === 1, { retried: retried.body, novaCount });

    // ── To a company agent she may reach, about a task ──────────────────
    const toFinance = await send(s.keys.ana, { agent_id: s.finance, text: 'Can you check the invoice for this?', context: { task_id: s.task } });
    const financeMessageId = toFinance.body?.data?.message?.id;
    check('send: Ana writes to Finance Bot about a task: 201 sent, with the task as context', toFinance.status === 201 && toFinance.body.data.delivery === 'sent'
      && toFinance.body.data.message.context?.kind === 'task' && toFinance.body.data.message.context?.name === 'Fix the redirects', toFinance.body);
    const financeFeed = financeMessageId ? await feedFor(s.finance, financeMessageId) : [];
    check('feed: the company agent gets chat.message too', financeFeed.length === 1, financeFeed);
    const hiddenContext = await send(s.keys.ana, { agent_id: s.finance, text: 'And this one?', context: { task_id: s.hiddenTask } });
    check('send: a task she cannot open reads as missing (404), nothing recorded', hiddenContext.status === 404, hiddenContext.body);

    // ── Refused ─────────────────────────────────────────────────────────
    const toVault = await send(s.keys.ana, { agent_id: s.vault, text: 'hi' });
    check('refused: an agent outside her audience is 403 agent_not_available', toVault.status === 403 && reason(toVault) === 'agent_not_available', toVault.body);
    const toBens = await send(s.keys.ana, { agent_id: s.bens, text: 'hi' });
    check('refused: someone else\'s assistant reads as missing (404)', toBens.status === 404, toBens.body);
    const agentAsPerson = await send(s.keys.finance, { agent_id: s.nova, text: 'I am Ana' });
    check('refused: an agent\'s key never writes as a person (403 people_only)', agentAsPerson.status === 403 && reason(agentAsPerson) === 'people_only', agentAsPerson.body);
    const mcpSend = PM_TOOLS.find((tool) => tool.name === 'send_app_chat_message');
    const viaMcp = mcpSend ? outcomeResult(await mcpSend.run(mcpSend.input.parse({ agent_id: s.nova, text: 'I am Ana' }) as Record<string, unknown>,
      routeCaller({ key: s.keys.finance, origin: 'http://localhost' }), { memberId: s.finance }), mcpSend.write).structuredContent as Loose : null;
    check('refused: over MCP too, send_app_chat_message refuses an agent', JSON.stringify(viaMcp ?? {}).includes('people_only'), viaMcp);

    // ── The agent's side: read, act for her, typing, reply ──────────────
    const read = financeMessageId ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${financeMessageId}`, s.keys.finance, { id: financeMessageId }) : null;
    check('agent: Finance Bot reads it as any chat message: provider app, the task (outside its projects) as kind and id only, act_for for Ana', read?.status === 200
      && read.body.data.provider === 'app' && read.body.data.connection_kind === 'company' && read.body.data.context?.id === s.task
      && read.body.data.context?.name === "(an item you can't open)" && read.body.data.context?.path === ''
      && read.body.data.text.endsWith(`[About the task (id ${s.task}) (an item you can't open)]`) && !JSON.stringify(read.body).includes('Fix the redirects')
      && read.body.data.act_for?.body?.provider === 'app' && read.body.data.act_for?.body?.external_id === s.ana, read?.body);
    const mint = await call(delegationsRoute.POST, 'POST', '/api/v1/delegations', s.keys.finance, { body: read?.body?.data?.act_for?.body ?? {} });
    check('agent: it mints a pass for Ana with provider app', mint.status === 201 && mint.body.data.principal?.id === s.ana, mint.body);
    const vaultMint = await call(delegationsRoute.POST, 'POST', '/api/v1/delegations', s.keys.vault, { body: { provider: 'app', external_id: s.ana } });
    check('agent: an agent she never wrote to cannot act for her (403 act_for_no_recent_message)', vaultMint.status === 403 && reason(vaultMint) === 'act_for_no_recent_message', vaultMint.body);

    const claimed = financeMessageId ? await call(claimRoute.POST, 'POST', `/api/v1/chat/messages/${financeMessageId}/claim`, s.keys.finance, { id: financeMessageId, body: {} }) : null;
    const working = await thread(s.keys.ana, s.finance);
    const unreadWorking = await call(unreadRoute.GET, 'GET', '/api/v1/chat/app/unread', s.keys.ana);
    check('working: the unread read names Finance Bot as working on hers (the Ask button\'s dots)', (unreadWorking.body?.data?.working ?? []).includes(s.finance), unreadWorking.body);
    check('working: once Finance Bot claims her message, her conversation shows it working', claimed?.status === 200 && !!working.body?.data?.working_until
      && Date.parse(working.body.data.working_until) > Date.now() && working.body.data.agent.state === 'working', { claimed: claimed?.body, working: working.body });
    const conversationId = read?.body?.data?.chat_conversation_id;
    const typed = conversationId ? await call(typingRoute.POST, 'POST', `/api/v1/chat/conversations/${conversationId}/typing`, s.keys.finance, { id: conversationId, body: {} }) : null;
    check('working: the typing call answers for the app (indicator typing, repeat every 8 seconds)', typed?.status === 200 && typed.body.data.provider === 'app'
      && typed.body.data.indicator === 'typing' && typed.body.data.sent === true && typed.body.data.repeat_after_seconds === 8, typed?.body);

    const noPass = financeMessageId ? await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${financeMessageId}/reply`, s.keys.finance, { id: financeMessageId, body: { text: 'Done.' } }) : null;
    check('reply: a company agent still needs X-Act-For for her (403 act_for_required)', noPass?.status === 403 && reason(noPass!) === 'act_for_required', noPass?.body);
    const replied = financeMessageId ? await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${financeMessageId}/reply`, s.keys.finance, {
      id: financeMessageId, body: { text: 'The invoice is **paid**. See [the task](/projects/x/tasks/y).' }, headers: { 'x-act-for': mint.body?.data?.token ?? '' },
    }) : null;
    check('reply: the ordinary reply route answers in the app (201), no provider called', replied?.status === 201 && calls.filter((c) => c.url.includes('/sendMessage')).length === 0, replied?.body);
    const after = await thread(s.keys.ana, s.finance);
    const answer = (after.body?.data?.messages ?? []).find((m: Loose) => m.from === 'agent');
    const mine = (after.body?.data?.messages ?? []).find((m: Loose) => m.id === financeMessageId);
    check('reply: the answer lands in Ana\'s app conversation, her message reads answered, and working stops', after.status === 200 && answer?.text?.includes('paid')
      && answer?.provider === 'app' && answer?.reply_to === financeMessageId && mine?.status === 'answered' && after.body.data.working_until === null, after.body);

    // ── Unread and read ─────────────────────────────────────────────────
    const unread = await call(unreadRoute.GET, 'GET', '/api/v1/chat/app/unread', s.keys.ana);
    check('unread: one answer waits, from Finance Bot', unread.status === 200 && unread.body.data.unread === 1 && unread.body.data.agents[0] === s.finance && unread.body.data.available === true, unread.body);
    check('unread: once answered, nobody reads as working', Array.isArray(unread.body?.data?.working) && !unread.body.data.working.includes(s.finance), unread.body);
    const chatsBefore = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const financeChat = chatsBefore.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.finance);
    check('unread: the list counts it, with the answer as the last message', financeChat?.unread === 1 && financeChat?.last_message?.from === 'agent', financeChat);
    const novaChat = chatsBefore.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.nova);
    check('list: her unanswered last message carries its status (waiting), the answer none', novaChat?.last_message?.from === 'me' && novaChat?.last_message?.status === 'waiting'
      && financeChat?.last_message?.status === null, { nova: novaChat?.last_message, finance: financeChat?.last_message });
    const sentNova = (await thread(s.keys.ana, s.nova)).body?.data?.messages?.find((m: Loose) => m.from === 'me');
    check('timeline: a message on its way to the agent has no hold', sentNova && sentNova.hold === null, sentNova);
    const marked = await call(readRoute.POST, 'POST', `/api/v1/chat/app/conversations/${s.finance}/read`, s.keys.ana, { id: s.finance });
    const unreadAfter = await call(unreadRoute.GET, 'GET', '/api/v1/chat/app/unread', s.keys.ana);
    check('read: marking it read clears the count', marked.status === 200 && !!marked.body.data.read_at && unreadAfter.body?.data?.unread === 0, { marked: marked.body, unreadAfter: unreadAfter.body });
    const timelineRow = (await s.q('SELECT read_at, last_message_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [s.ana, s.finance]))[0];
    check('read: her timeline row holds the read mark and the last message, no text', !!timelineRow?.read_at && !!timelineRow?.last_message_at && !('text' in (timelineRow ?? {})), timelineRow);

    // ── The merged timeline ─────────────────────────────────────────────
    const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    const tgIn = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_user_id, member_id, agent_id, is_direct, text, created_at)
      VALUES ($1, 'inbound', 'replied', '5001', '5001', $2, $3, true, 'From Telegram: remind me at 3', $4) RETURNING id`, [s.telegram, s.ana, s.nova, at(30)]))[0].id;
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, reply_to_id, text, created_at)
      VALUES ($1, 'outbound', 'sent', '5001', $2, $3, $4, 'Reminder set for 3pm.', $5)`, [s.telegram, s.ana, s.nova, tgIn, at(29)]);
    // Older than the in-app message, so it belongs before it.
    const merged = await thread(s.keys.ana, s.nova);
    const texts = (merged.body?.data?.messages ?? []).map((m: Loose) => `${m.provider}:${m.from}:${m.text}`);
    check('timeline: her Telegram DM with Nova and her in-app message read as one conversation, in time order, each with its channel', merged.status === 200
      && texts.length === 3 && texts[0] === 'telegram:me:From Telegram: remind me at 3' && texts[1] === 'telegram:agent:Reminder set for 3pm.' && texts[2] === 'app:me:What should I work on next?', texts);
    // A company channel conversation is others' to read too: never in her timeline.
    const slackCompany = (await s.q("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('slack', 'T9', 'Company', 'pm1:x', 'company') RETURNING id"))[0].id;
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, route, text)
      VALUES ($1, 'inbound', 'notified', 'C0FIN', $2, $3, false, 'channel', 'In the channel')`, [slackCompany, s.ana, s.finance]);
    const financeThread = await thread(s.keys.ana, s.finance);
    check('timeline: channel talk stays out of it', !(financeThread.body?.data?.messages ?? []).some((m: Loose) => m.text === 'In the channel'), financeThread.body);
    // Her Slack DM with Finance Bot, and its reply (replies are recorded without is_direct), are hers; a reply in the channel is not.
    const channelMsg = (await s.q("SELECT id FROM pm.chat_messages WHERE text = 'In the channel'"))[0].id;
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, reply_to_id, text)
      VALUES ($1, 'outbound', 'sent', 'C0FIN', $2, $3, $4, 'Channel answer')`, [slackCompany, s.ana, s.finance, channelMsg]);
    const dmIn = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, route, text)
      VALUES ($1, 'inbound', 'replied', 'D0ANA', $2, $3, true, 'direct', 'DM: what is our cash?') RETURNING id`, [slackCompany, s.ana, s.finance]))[0].id;
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, reply_to_id, text)
      VALUES ($1, 'outbound', 'sent', 'D0ANA', $2, $3, $4, 'DM answer: about 40k')`, [slackCompany, s.ana, s.finance, dmIn]);
    const withDm = await thread(s.keys.ana, s.finance);
    const dmTexts = (withDm.body?.data?.messages ?? []).map((m: Loose) => `${m.provider}:${m.from}:${m.text}`);
    check('timeline: a company agent\'s Slack DM with her and its answer are in it; its answer in the channel is not', dmTexts.includes('slack:me:DM: what is our cash?')
      && dmTexts.includes('slack:agent:DM answer: about 40k') && !dmTexts.some((t: string) => t.includes('Channel answer')), dmTexts);
    const dmList = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const dmLast = dmList.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.finance)?.last_message;
    check('list: that DM answer is the last message with Finance Bot', dmLast?.text === 'DM answer: about 40k' && dmLast?.provider === 'slack', dmLast);
    check('list: open_agent_id is the agent she talked to last, on any channel', dmList.body?.data?.open_agent_id === s.finance, dmList.body?.data?.open_agent_id);
    const dmSearch = await call(searchRoute.GET, 'GET', '/api/v1/chat/app/search?q=40k', s.keys.ana);
    check('search: finds the company DM answer', (dmSearch.body?.data?.results ?? []).some((r: Loose) => r.message.text === 'DM answer: about 40k'), dmSearch.body);

    // A send that fails never asks the managers; a company agent that cannot act for people refuses before anything else.
    const asks = async () => (await s.q("SELECT count(*)::int AS n FROM pm.questions"))[0].n;
    const asksBefore = await asks();
    const emptyToLedger = await send(s.keys.ana, { agent_id: s.ledger, text: '' });
    const badFileToLedger = await send(s.keys.ana, { agent_id: s.ledger, text: 'With a file', files: [{ upload_id: randomUUID(), name: 'missing.pdf' }] });
    check('ask first: an empty message or a missing file is refused without asking the managers', emptyToLedger.status === 422 && badFileToLedger.status >= 400
      && (await asks()) === asksBefore, { empty: emptyToLedger.status, badFile: badFileToLedger.body, asks: (await asks()) - asksBefore });
    const plainWithBadRef = await send(s.keys.ana, { agent_id: s.plain, text: 'About this', refs: [{ kind: 'task', id: s.hiddenTask }] });
    check('refused: an agent that may not act for people answers agent_cannot_act_for before a ref is checked', reason(plainWithBadRef) === 'agent_cannot_act_for', plainWithBadRef.body);

    // Ask first: the message waits on the managers, and is no proof for acting for her.
    const toLedger = await send(s.keys.ana, { agent_id: s.ledger, text: 'Can you book the invoice?' });
    check('ask first: writing to Ledger Bot asks its managers (awaiting_approval)', toLedger.status === 201 && toLedger.body.data.delivery === 'awaiting_approval', toLedger.body);
    const ledgerThread = await thread(s.keys.ana, s.ledger);
    const ledgerMine = (ledgerThread.body?.data?.messages ?? []).find((m: Loose) => m.from === 'me');
    check('ask first: her message reads hold approval, in the answer and the timeline', toLedger.body?.data?.message?.hold === 'approval' && ledgerMine?.hold === 'approval' && ledgerMine?.status === 'not_sent', { sent: toLedger.body?.data?.message, ledgerMine });
    const ledgerAgain = await send(s.keys.ana, { agent_id: s.ledger, text: 'Can you book it?', client_id: 'ledger-retry-1' });
    const ledgerRetry = await send(s.keys.ana, { agent_id: s.ledger, text: 'Can you book it?', client_id: 'ledger-retry-1' });
    check('ask first: a retry with the same client_id still reads awaiting_approval, hold approval', ledgerAgain.body?.data?.delivery === 'awaiting_approval'
      && ledgerRetry.body?.data?.delivery === 'awaiting_approval' && ledgerRetry.body?.data?.message?.hold === 'approval', ledgerRetry.body);
    const ledgerMint = await call(delegationsRoute.POST, 'POST', '/api/v1/delegations', s.keys.ledger, { body: { provider: 'app', external_id: s.ana } });
    check('ask first: until approved, Ledger Bot cannot act for her (403 act_for_no_recent_message)', ledgerMint.status === 403 && reason(ledgerMint) === 'act_for_no_recent_message', ledgerMint.body);

    // On hold: each person who writes hears why, once each, not only the first.
    const anaPaused = await send(s.keys.ana, { agent_id: s.paused, text: 'Status?' });
    const benPaused = await send(s.keys.ben, { agent_id: s.paused, text: 'Status?' });
    const anaNotice = (await thread(s.keys.ana, s.paused)).body?.data?.messages?.filter((m: Loose) => m.from === 'app') ?? [];
    const benNotice = (await thread(s.keys.ben, s.paused)).body?.data?.messages?.filter((m: Loose) => m.from === 'app') ?? [];
    check('on hold: Ana and Ben each get the on-hold line in their own conversation', anaPaused.status === 201 && benPaused.status === 201
      && anaNotice.length === 1 && benNotice.length === 1 && String(benNotice[0]?.text).includes('paused'), { anaPaused: anaPaused.body, benPaused: benPaused.body, anaNotice, benNotice });
    const found = await call(searchRoute.GET, 'GET', '/api/v1/chat/app/search?q=reminder', s.keys.ana);
    check('search: finds her messages and answers across channels', found.status === 200 && found.body.data.results.length === 1 && found.body.data.results[0].message.provider === 'telegram', found.body);
    const benThread = await thread(s.keys.ben, s.nova);
    check('timeline: nobody else reads it (Ana\'s assistant is 404 for Ben)', benThread.status === 404, benThread.body);

    // ── Away: also to her Telegram ──────────────────────────────────────
    const benAway = await call(settingsRoute.PATCH, 'PATCH', '/api/v1/chat/app/settings', s.keys.ben, { body: { away_forward: true } });
    check('away: turning it on without a linked chat app is 409 chat_not_linked', benAway.status === 409 && reason(benAway) === 'chat_not_linked', benAway.body);
    const anaAway = await call(settingsRoute.PATCH, 'PATCH', '/api/v1/chat/app/settings', s.keys.ana, { body: { away_forward: true } });
    check('away: Ana turns it on; it goes to her Telegram', anaAway.status === 200 && anaAway.body.data.away_forward === true && anaAway.body.data.away_channel?.provider === 'telegram', anaAway.body);
    const ask = await send(s.keys.ana, { agent_id: s.nova, text: 'Anything due today?' });
    await s.q("UPDATE pm.app_chat_settings SET seen_at = now() - interval '5 minutes' WHERE member_id = $1", [s.ana]);
    let before = calls.length;
    const novaReply = await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${ask.body?.data?.message?.id}/reply`, s.keys.nova, { id: ask.body?.data?.message?.id, body: { text: 'Two tasks are due today.' } });
    const forwarded = calls.slice(before).filter((c) => c.url.includes('/sendMessage'));
    check('away: not on screen for a minute, the answer also goes to her Telegram, never what she typed', novaReply.status === 201 && forwarded.length === 1
      && String(forwarded[0].body.text).includes('Two tasks are due today.') && !String(forwarded[0].body.text).includes('Anything due today?') && forwarded[0].body.chat_id === '5001', { novaReply: novaReply.body, forwarded });
    const ask2 = await send(s.keys.ana, { agent_id: s.nova, text: 'And tomorrow?' });
    await call(readRoute.POST, 'POST', `/api/v1/chat/app/conversations/${s.nova}/read`, s.keys.ana, { id: s.nova, body: { seen_only: true } });
    before = calls.length;
    await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${ask2.body?.data?.message?.id}/reply`, s.keys.nova, { id: ask2.body?.data?.message?.id, body: { text: 'One task tomorrow.' } });
    check('away: with the conversation on screen, the answer stays in the app', calls.slice(before).filter((c) => c.url.includes('/sendMessage')).length === 0, calls.slice(before));
    const budgets = (await s.q("SELECT subject FROM pm.chat_rate_limits WHERE subject LIKE '%' || $1", [s.ana])).map((row: Loose) => row.subject);
    check('away: forwarded answers have their own hourly budget, never the one question and approval notices use', budgets.includes(`out:away:member:${s.ana}`)
      && !budgets.includes(`out:to:member:${s.ana}`), budgets);

    // ── Held: her assistant is paused, so it keeps her message for later ──
    // Paused by her (suspended by its own person).
    await s.q("UPDATE pm.team_members SET status = 'suspended', suspended_by = $2, suspended_at = now() WHERE id = $1", [s.nova, s.ana]);
    const toPausedNova = await send(s.keys.ana, { agent_id: s.nova, text: 'Held for later?' });
    const heldMine = ((await thread(s.keys.ana, s.nova)).body?.data?.messages ?? []).find((m: Loose) => m.text === 'Held for later?');
    check('held: a paused assistant keeps her message (held), and it reads hold held', toPausedNova.body?.data?.delivery === 'held'
      && toPausedNova.body?.data?.message?.hold === 'held' && heldMine?.hold === 'held' && heldMine?.status === 'waiting', { sent: toPausedNova.body, heldMine });
    const heldNotice = ((await thread(s.keys.ana, s.nova)).body?.data?.messages ?? []).filter((m: Loose) => m.from === 'app').pop();
    check('held: the paused line keeps its text as before and adds link (Open Your assistant, /assistant), purely additive', !!heldNotice && heldNotice.link?.path === '/assistant'
      && heldNotice.link?.label === 'Open Your assistant' && /\n\/assistant$/.test(heldNotice.text), heldNotice);
    await s.q("UPDATE pm.team_members SET status = 'active', suspended_by = NULL, suspended_at = NULL WHERE id = $1", [s.nova]);

    // ── Unanswered: nobody answered in time, so the person is told ──────
    const { sweepUnansweredChat } = await import('../src/lib/chat/unanswered');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const svc = getServiceClient();
    const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
    const agentMessagesRoute = await import('../src/app/api/v1/chat/messages/route');
    // A claim that lands between the sweep's look and its mark is never marked.
    const racing = (client: Loose, before: () => Promise<void>): Loose => {
      let fired = false;
      const once = async () => { if (!fired) { fired = true; await before(); } };
      const wrap = (builder: Loose): Loose => new Proxy(builder, {
        get(target, prop) {
          if (prop === 'then') return (res: Loose, rej: Loose) => once().then(() => target.then(res, rej));
          const value = Reflect.get(target, prop);
          return typeof value === 'function' ? (...args: unknown[]) => { const out = value.apply(target, args); return out && typeof out === 'object' && 'then' in out ? wrap(out) : out; } : value;
        },
      });
      return new Proxy(client, {
        get(target, prop) {
          if (prop === 'rpc') return (...args: unknown[]) => wrap(target.rpc(...args));
          if (prop === 'from') {
            return (table: string) => {
              const query = target.from(table);
              if (table !== 'chat_messages') return query;
              return new Proxy(query, { get(qt, qp) { const v = Reflect.get(qt, qp); if (qp === 'update' && typeof v === 'function') return (...a: unknown[]) => wrap(v.apply(qt, a)); return typeof v === 'function' ? v.bind(qt) : v; } });
            };
          }
          const value = Reflect.get(target, prop);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    };
    const raced = await send(s.keys.ana, { agent_id: s.finance, text: 'Race: claimed just in time' });
    const racedId = raced.body?.data?.message?.id;
    await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = $1', [racedId, ago(3 * 60_000)]);
    await sweepUnansweredChat(racing(svc, async () => {
      await s.q("UPDATE pm.chat_messages SET claimed_at = now(), claim_expires_at = now() + interval '5 minutes', claim_instance = 'race' WHERE id = $1", [racedId]);
    }));
    const racedRow = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [racedId]))[0];
    check('unanswered: a claim that lands while the sweep runs is never marked (one statement re-tests as it marks)', racedRow?.status !== 'unanswered', racedRow);
    await s.q("UPDATE pm.chat_messages SET status = 'handled', handled_at = now() WHERE id = $1", [racedId]);

    const lonely = await send(s.keys.ana, { agent_id: s.finance, text: 'Is anyone there?' });
    const lonelyId = lonely.body?.data?.message?.id;
    await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = $1', [lonelyId, ago(3 * 60_000)]);
    const fresh = await send(s.keys.ana, { agent_id: s.nova, text: 'Just sent, give it a moment' });
    const swept = await sweepUnansweredChat(svc);
    const again = await sweepUnansweredChat(svc);
    const lonelyView = ((await thread(s.keys.ana, s.finance)).body?.data?.messages ?? []).find((m: Loose) => m.id === lonelyId);
    const freshRow = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [fresh.body?.data?.message?.id]))[0];
    check('unanswered: unclaimed for over 2 minutes it reads unanswered in her conversation, once; a fresh one is left alone', swept.marked >= 1 && again.marked === 0
      && lonelyView?.status === 'unanswered' && freshRow?.status !== 'unanswered', { swept, again, lonelyView, freshRow });
    const financeList = await call(agentMessagesRoute.GET, 'GET', '/api/v1/chat/messages', s.keys.finance);
    check('unanswered: it stays in the agent\'s default (pending) list, so a busy agent still sees it', (financeList.body?.data?.messages ?? financeList.body?.data ?? []).some?.((m: Loose) => m.id === lonelyId), financeList.body?.data);
    const owners = (await s.q("SELECT id FROM pm.team_members WHERE role = 'owner'")).map((row: Loose) => row.id);
    const ownerNotes = await s.q("SELECT title, message, category, link FROM pm.team_member_notifications WHERE entity_id = $1 AND category = 'agent_offline' AND user_id = ANY($2::uuid[])", [s.finance, owners]);
    check('unanswered: the agent\'s owners get one agent update, with who (no clock), never the text', ownerNotes.length === owners.length && ownerNotes.length >= 1
      && String(ownerNotes[0].title).startsWith('Finance Bot missed') && !String(ownerNotes[0].message).includes('anyone there') && !String(ownerNotes[0].message).includes('UTC')
      && ownerNotes[0].link === `/agent/${s.finance}`, ownerNotes);

    // A claim that ran out in Telegram: one system reply there, never twice.
    const tgLate = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_user_id, member_id, agent_id, is_direct, text, created_at, claimed_at, claim_expires_at, claim_instance)
      VALUES ($1, 'inbound', 'notified', '5001', '5001', $2, $3, true, 'Telegram: did you get this?', $4, $4, $5, 'w1') RETURNING id`, [s.telegram, s.ana, s.nova, ago(5 * 60_000), ago(60_000)]))[0].id;
    const sentBefore = calls.filter((c) => c.url.includes('/sendMessage')).length;
    const tgSweep = await sweepUnansweredChat(svc);
    await sweepUnansweredChat(svc);
    const sorry = calls.filter((c) => c.url.includes('/sendMessage')).slice(sentBefore);
    const tgRow = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [tgLate]))[0];
    check('unanswered: a claim that ran out in Telegram gets one system reply there, never twice', tgSweep.marked === 1 && tgRow?.status === 'unanswered'
      && sorry.length === 1 && String(sorry[0].body?.text ?? '').includes("Nova couldn't answer this just now"), { tgSweep, tgRow, sorry });
    const unansweredBudgets = (await s.q("SELECT subject FROM pm.chat_rate_limits WHERE subject LIKE '%' || $1", [s.ana])).map((row: Loose) => row.subject);
    check('unanswered: the chat app notice has its own budget (out:unanswered:member), never the question and approval one', unansweredBudgets.includes(`out:unanswered:member:${s.ana}`)
      && !unansweredBudgets.includes(`out:to:member:${s.ana}`), unansweredBudgets);
    const ownerAgain = await s.q("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_id = $1 AND category = 'agent_offline'", [s.finance]);
    await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = (SELECT id FROM pm.chat_messages WHERE text = $1)', ['Just sent, give it a moment', ago(3 * 60_000)]);

    // An explicit in-app report stays private even when away forwarding is on.
    const reportRoute = await import('../src/app/api/v1/chat/messages/route');
    const reportBody = { provider: 'app', person_id: s.ana, text: 'Your open questions today.' };
    const report = (apiKey: string, body = {}, key: string | null = randomUUID()) =>
      call(reportRoute.POST, 'POST', '/api/v1/chat/messages', apiKey, {
        body: { ...reportBody, ...body }, headers: key ? { 'Idempotency-Key': key } : {},
      });
    await s.q("UPDATE pm.app_chat_settings SET seen_at = now() - interval '5 minutes' WHERE member_id = $1", [s.ana]);
    before = calls.length;
    const fire = 'cron:open-asks:2026-12-18T14:00Z';
    const sent = await report(s.keys.nova, {}, fire);
    const receipt = sent.body?.data;
    check('report: the personal assistant reaches only its person', sent.status === 201 && !!receipt?.id
      && receipt.status === 'sent' && receipt.provider === 'app' && receipt.direct === true && receipt.to.person_id === s.ana, sent.body);
    const reportRetry = await report(s.keys.nova, {}, fire);
    check('report: retry returns the first receipt', reportRetry.status === 201 && reportRetry.body?.data?.id === receipt?.id, reportRetry.body);
    const afterReport = await thread(s.keys.ana, s.nova);
    const reports = afterReport.body?.data?.messages.filter((m: Loose) => m.text === reportBody.text);
    check('report: one private in-app message, never forwarded', reports?.length === 1 && reports[0].from === 'agent'
      && reports[0].provider === 'app' && calls.length === before, reports);
    for (const [label, response] of [
      ['other person', await report(s.keys.nova, { person_id: s.ben })],
      ['company agent', await report(s.keys.finance)],
      ['person', await report(s.keys.ana)],
    ] as const) check(`report: reject ${label}`, response.status === 403, response);
    const byChannel = await report(s.keys.nova, { person_id: undefined, channel: 'elsewhere' });
    const byConnection = await report(s.keys.nova, { connection_id: s.telegram });
    check('report: reject delivery selectors before approval', byChannel.status === 422 && byConnection.status === 422, { byChannel, byConnection });
    check('report: a per-fire key is required', (await report(s.keys.nova, {}, null)).status === 400);
    await s.q('UPDATE pm.business_settings SET assistants_enabled = false');
    check('report: disabled assistants cannot deliver', (await report(s.keys.nova)).status >= 400);
    await s.q('UPDATE pm.business_settings SET assistants_enabled = true');

    // Try again: the same words go as a fresh request; the old one stays as it was.
    const retry = await send(s.keys.ana, { agent_id: s.finance, text: 'Is anyone there?', client_id: 'retry-after-unanswered-1' });
    const old = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [lonelyId]))[0];
    check('try again: a fresh request with the same words, the old one still unanswered', retry.status === 201 && retry.body.data.message.id !== lonelyId
      && retry.body.data.message.status === 'waiting' && old?.status === 'unanswered', { retry: retry.body, old });

    // Three misses in a row: Not responding, until it answers again.
    // What Finance Bot answered earlier in this script, earlier still: the misses are its newest.
    await s.q("UPDATE pm.chat_messages SET created_at = $2 WHERE agent_id = $1 AND direction = 'inbound' AND status IN ('replied', 'handled')", [s.finance, ago(30 * 60_000)]);
    for (const text of ['Miss two', 'Miss three']) {
      const missed = await send(s.keys.ana, { agent_id: s.finance, text });
      await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = $1', [missed.body?.data?.message?.id, ago(4 * 60_000)]);
    }
    await sweepUnansweredChat(svc);
    const grouped = await s.q("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_id = $1 AND category = 'agent_offline'", [s.finance]);
    check('unanswered: a dead agent raises one owner update an hour, not one per message', grouped[0].n === ownerAgain[0].n && grouped[0].n === owners.length, { grouped, ownerAgain });
    const listDown = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const financeDown = listDown.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.finance)?.agent;
    check('not responding: three unanswered in a row reads Not responding', financeDown?.state === 'not_responding' && financeDown?.state_words === 'Not responding', financeDown);

    // A late reply still lands, and clears Not responding.
    const beforeLate = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [lonelyId]))[0];
    const lateRead = await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${lonelyId}`, s.keys.finance, { id: lonelyId });
    const lateMint = await call(delegationsRoute.POST, 'POST', '/api/v1/delegations', s.keys.finance, { body: lateRead.body?.data?.act_for?.body ?? {} });
    const late = await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${lonelyId}/reply`, s.keys.finance, { id: lonelyId, body: { text: 'Sorry, I am here now.' }, headers: { 'x-act-for': lateMint.body?.data?.token ?? '' } });
    const lateView = ((await thread(s.keys.ana, s.finance)).body?.data?.messages ?? []).find((m: Loose) => m.id === lonelyId);
    const listUp = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const financeUp = listUp.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.finance)?.agent;
    const afterLate = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [lonelyId]))[0];
    const lateAnswer = ((await thread(s.keys.ana, s.finance)).body?.data?.messages ?? []).find((m: Loose) => m.reply_to === lonelyId);
    check('unanswered: a late reply to a request already marked unanswered still lands: the answer shows, the request reads answered (its line goes), and Not responding clears',
      beforeLate?.status === 'unanswered' && late.status === 201 && afterLate?.status === 'replied' && lateView?.status === 'answered'
      && lateAnswer?.text === 'Sorry, I am here now.' && financeUp?.state !== 'not_responding', { beforeLate, late: late.body, afterLate, lateView, lateAnswer, financeUp });

    // A fresh heartbeat is no sign of working (host scripts send it even while an agent is hung): two minutes, a true miss.
    await s.q("INSERT INTO pm.agent_health (member_id, container, reported_at) VALUES ($1, 'finance', now()) ON CONFLICT (member_id) DO UPDATE SET reported_at = now()", [s.finance]);
    const hung = await send(s.keys.ana, { agent_id: s.finance, text: 'Hung but heartbeating' });
    const hungId = hung.body?.data?.message?.id;
    await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = $1', [hungId, ago(3 * 60_000)]);
    await sweepUnansweredChat(svc);
    const hungRow = (await s.q('SELECT status, missed FROM pm.chat_messages WHERE id = $1', [hungId]))[0];
    check('unanswered: a fresh heartbeat without a live lease is no sign of working: two minutes, and a true miss', hungRow?.status === 'unanswered' && hungRow?.missed === true, hungRow);
    await s.q("UPDATE pm.chat_messages SET status = 'handled', handled_at = now() WHERE id = $1", [hungId]);
    await s.q('DELETE FROM pm.agent_health WHERE member_id = $1', [s.finance]);

    // A busy agent (a live lease on another open request) gets ten minutes, and those are not true misses.
    const inHand = await send(s.keys.ana, { agent_id: s.finance, text: 'Being worked on right now' });
    const workingId = inHand.body?.data?.message?.id;
    await s.q("UPDATE pm.chat_messages SET claimed_at = now(), claim_expires_at = now() + interval '20 minutes', claim_instance = 'busy' WHERE id = $1", [workingId]);
    const busyIds: string[] = [];
    for (const text of ['Busy one', 'Busy two', 'Busy three']) {
      const sent = await send(s.keys.ana, { agent_id: s.finance, text });
      busyIds.push(sent.body?.data?.message?.id);
    }
    await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = ANY($1::uuid[])', [busyIds, ago(3 * 60_000)]);
    await sweepUnansweredChat(svc);
    const busyEarly = await s.q('SELECT status FROM pm.chat_messages WHERE id = ANY($1::uuid[])', [busyIds]);
    await s.q('UPDATE pm.chat_messages SET created_at = $2 WHERE id = ANY($1::uuid[])', [busyIds, ago(11 * 60_000)]);
    await sweepUnansweredChat(svc);
    const busyLate = await s.q('SELECT status, missed FROM pm.chat_messages WHERE id = ANY($1::uuid[])', [busyIds]);
    await s.q("UPDATE pm.chat_messages SET created_at = now() WHERE id = ANY($1::uuid[])", [busyIds]);
    await s.q("UPDATE pm.chat_messages SET status = 'handled', handled_at = now(), claimed_at = NULL, claim_expires_at = NULL WHERE id = $1", [workingId]);
    const busyList = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const busyAgent = busyList.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.finance)?.agent;
    check('unanswered: a busy agent gets ten minutes, not two; marked after that they are not true misses, so it never reads Not responding',
      busyEarly.every((row: Loose) => row.status !== 'unanswered') && busyLate.every((row: Loose) => row.status === 'unanswered' && row.missed === false)
      && busyAgent?.state !== 'not_responding', { busyEarly, busyLate, busyAgent });

    // ── Refs: what a message points at (@-mentions), quotes, around and search by agent ──
    const refsRoute = await import('../src/app/api/v1/chat/app/refs/route');
    const refs = (apiKey: string, query: string) => call(refsRoute.GET, 'GET', `/api/v1/chat/app/refs?${query}`, apiKey);
    const initiative = (await s.q<{ id: string }>("INSERT INTO pm.initiatives (project_id, name, status) VALUES ($1, 'Launch week', 'active') RETURNING id", [s.project]))[0].id;
    const countMine = async () => (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE member_id = $1 AND direction = 'inbound'", [s.ana]))[0].n;
    const mineBefore = await countMine();
    const hiddenRef = await send(s.keys.ana, { agent_id: s.nova, text: 'About this hidden one', refs: [{ kind: 'task', id: s.task }, { kind: 'task', id: s.hiddenTask }] });
    check('refs: a task she cannot open reads as missing (404), nothing recorded', hiddenRef.status === 404 && (await countMine()) === mineBefore, hiddenRef.body);
    const personNoTeam = await send(s.keys.ana, { agent_id: s.nova, text: 'Ask Ben', refs: [{ kind: 'person', id: s.ben }] });
    check('refs: a person without team.read reads as missing (404)', personNoTeam.status === 404, personNoTeam.body);
    await s.q("UPDATE pm.api_keys SET scopes = array_append(scopes, 'team.read') WHERE team_member_id = $1", [s.ana]);
    await s.q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'team.read', 'api', 'allow') ON CONFLICT DO NOTHING", [s.ana]);
    const tooMany = await send(s.keys.ana, { agent_id: s.nova, text: 'Six things', refs: Array.from({ length: 6 }, () => ({ kind: 'task', id: s.task })) });
    check('refs: more than 5 is refused (validation error)', tooMany.status >= 400 && tooMany.status < 500 && tooMany.body?.error?.code === 'VALIDATION_ERROR', tooMany.body);

    const toFinanceRefs = await send(s.keys.ana, { agent_id: s.finance, text: 'Look at these', refs: [{ kind: 'project', id: s.project }, { kind: 'person', id: s.ben }, { kind: 'initiative', id: initiative }, { kind: 'project', id: s.project }] });
    const refsMsg = toFinanceRefs.body?.data?.message;
    check('refs: a project, a person and an initiative she can open are stored in order, duplicates gone; the project is the context; Finance Bot cannot open the project',
      toFinanceRefs.status === 201 && refsMsg?.refs?.map((r: Loose) => r.kind).join() === 'project,person,initiative'
      && refsMsg.refs?.[0]?.path === `/projects/${s.project}` && refsMsg.refs?.[1]?.path === `/team/${s.ben}` && refsMsg.refs?.[2]?.path === `/projects/${s.project}/initiatives/${initiative}`
      && refsMsg.refs?.[0]?.agent_can_open === false && refsMsg.context?.id === s.project && refsMsg.quote_of === null, toFinanceRefs.body);
    const asAgent = refsMsg ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${refsMsg.id}`, s.keys.finance, { id: refsMsg.id }) : null;
    const agentRead = JSON.stringify(asAgent?.body ?? null);
    check('refs: what the agent cannot open (no team.read, not in the project) reaches it as kind and id only, never a name or path, in refs[], context and the About line', asAgent?.status === 200
      && asAgent.body.data.refs?.length === 3 && asAgent.body.data.context?.id === s.project && asAgent.body.data.context?.name === "(an item you can't open)"
      && asAgent.body.data.refs.every((r: Loose) => r.name === "(an item you can't open)" && r.path === '' && r.agent_can_open === false)
      && String(asAgent.body.data.text).endsWith(`[About: project (id ${s.project}) (an item you can't open), person (id ${s.ben}) (an item you can't open), initiative (id ${initiative}) (an item you can't open)]`)
      && !/Website relaunch|"Ben"|Launch week|\/team\/|\/initiatives\//.test(agentRead), asAgent?.body);
    const mixed = await send(s.keys.ana, { agent_id: s.finance, text: 'Mixed', context: { task_id: s.task }, refs: [{ kind: 'person', id: s.ben }] });
    const mixedRead = mixed.body?.data?.message?.id ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${mixed.body.data.message.id}`, s.keys.finance, { id: mixed.body.data.message.id }) : null;
    check('context: a context unlike every ref is checked on its own: kind and id only to an agent outside its project', mixed.status === 201 && mixedRead?.status === 200
      && mixedRead.body.data.context?.id === s.task && mixedRead.body.data.context?.name === "(an item you can't open)"
      && !JSON.stringify(mixedRead.body).includes('Fix the redirects') && !JSON.stringify(mixedRead.body).includes(`task=${s.task}`) && !JSON.stringify(mixedRead.body).includes(`/tasks/${s.task}`), mixedRead?.body ?? mixed.body);
    await s.q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [s.project, s.finance]);
    const memberNow = await send(s.keys.ana, { agent_id: s.finance, text: 'Now you are in it', refs: [{ kind: 'task', id: s.task }] });
    check('refs: once Finance Bot is in the project, it can open the task', memberNow.status === 201 && memberNow.body.data.message.refs?.[0]?.agent_can_open === true
      && memberNow.body.data.message.refs?.[0]?.path === `/tasks/${s.task}`, memberNow.body);
    const oldShape = financeMessageId ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${financeMessageId}`, s.keys.finance, { id: financeMessageId }) : null;
    check('context: sent while the agent could not open it, it stays kind and id only (no refs)', oldShape?.body?.data?.context?.id === s.task && oldShape.body.data.refs === undefined
      && oldShape.body.data.text.endsWith(`[About the task (id ${s.task}) (an item you can't open)]`) && !JSON.stringify(oldShape.body).includes('Fix the redirects'), oldShape?.body);
    // History: a context stored before it carried agent_can_open is checked with the agent's access today, never assumed.
    if (financeMessageId) await s.q("UPDATE pm.chat_messages SET app_context = app_context - 'agent_can_open' WHERE id = $1", [financeMessageId]);
    const history = financeMessageId ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${financeMessageId}`, s.keys.finance, { id: financeMessageId }) : null;
    check('context: an old unflagged context the agent can open today reads the exact old line', history?.body?.data?.text?.endsWith(`[About the task "Fix the redirects" (id ${s.task})]`), history?.body);
    const hiddenOld = await send(s.keys.ana, { agent_id: s.finance, text: 'And the other one', context: { task_id: s.task } });
    const hiddenId = hiddenOld.body?.data?.message?.id;
    await s.q("UPDATE pm.chat_messages SET app_context = jsonb_set(app_context - 'agent_can_open', '{name}', '\"Board numbers\"') || jsonb_build_object('id', $2::text, 'path', '/projects/hidden-place') WHERE id = $1", [hiddenId, s.hiddenTask]);
    const hiddenRead = hiddenId ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${hiddenId}`, s.keys.finance, { id: hiddenId }) : null;
    check('context: an old unflagged context the agent cannot open today is redacted', hiddenRead?.status === 200 && hiddenRead.body.data.context?.id === s.hiddenTask
      && !JSON.stringify(hiddenRead.body).includes('Board numbers') && !JSON.stringify(hiddenRead.body).includes('/projects/hidden-place'), hiddenRead?.body);
    const longName = 'L'.repeat(400);
    const longIds = (await s.q<{ id: string }>(`INSERT INTO pm.tasks (project_id, title, status, priority) SELECT $1, $2, 'todo', 'medium' FROM generate_series(1, 5) RETURNING id`, [s.project, longName])).map((r) => r.id);
    const long = await send(s.keys.ana, { agent_id: s.nova, text: 'Long names', refs: longIds.map((id) => ({ kind: 'task', id })), context: { task_id: longIds[0] } });
    const stored = long.body?.data?.message?.id ? (await s.q('SELECT app_context::text AS v FROM pm.chat_messages WHERE id = $1', [long.body.data.message.id]))[0]?.v ?? '' : '';
    check('refs: names are cut, and app_context stays under 2000 characters', long.status === 201 && stored.length < 2000 && long.body.data.message.refs?.length === 5
      && long.body.data.message.refs?.every((r: Loose) => r.name.length <= 120), { status: long.status, length: stored.length });

    // Quote
    const quoted = await send(s.keys.ana, { agent_id: s.finance, text: '> The invoice is paid\n\nThanks, and the other one?', quote_of: answer?.id });
    const quotedInThread = ((await thread(s.keys.ana, s.finance)).body?.data?.messages ?? []).find((m: Loose) => m.id === quoted.body?.data?.message?.id);
    check('quote: quote_of is stored and shown on the timeline message', quoted.status === 201 && !!answer?.id && quotedInThread?.quote_of === answer.id, { quoted: quoted.body, quotedInThread });
    const quotedAgent = quoted.body?.data?.message?.id ? await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${quoted.body.data.message.id}`, s.keys.finance, { id: quoted.body.data.message.id }) : null;
    // An older client's quote_of is one quote of the whole answer: the pasted lines leave the text, and the agent reads the quote once, then the words.
    check('quote: the agent reads quote_of, the quote and then the words in the text', quotedAgent?.body?.data?.quote_of === answer?.id && quotedAgent?.body?.data?.quotes?.[0]?.message_id === answer?.id
      && !!quotedAgent?.body?.data?.text?.startsWith('> Finance Bot wrote:\n> The invoice is paid') && quotedAgent.body.data.text.endsWith('\n\nThanks, and the other one?'), quotedAgent?.body);
    const foreignQuote = await send(s.keys.ana, { agent_id: s.nova, text: 'Quoting another chat', quote_of: answer?.id });
    check('quote: a message from another conversation reads as missing (404)', foreignQuote.status === 404, foreignQuote.body);

    // Around and search by agent
    const filler: string[] = [];
    for (let i = 0; i < 14; i++) filler.push((await s.q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, is_request, text, created_at)
      SELECT connection_id, 'inbound', 'replied', conversation_id, member_id, agent_id, true, true, $2, $3 FROM pm.chat_messages WHERE id = $1 RETURNING id`, [novaMessageId, `Filler ${i}`, at(400 - i)]))[0].id);
    const hitId = filler[12];
    const around = await call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${s.nova}?around=${hitId}`, s.keys.ana, { id: s.nova });
    const aroundTexts = (around.body?.data?.messages ?? []).map((m: Loose) => m.text);
    check('around: the hit with up to 10 before it and what comes after, oldest first, has_more and has_newer false', around.status === 200
      && aroundTexts.indexOf('Filler 12') === 10 && aroundTexts[9] === 'Filler 11' && aroundTexts[11] === 'Filler 13' && around.body.data.has_more === true && around.body.data.has_newer === false, { aroundTexts, more: around.body?.data?.has_more });
    const aroundForeign = await call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${s.nova}?around=${financeMessageId}`, s.keys.ana, { id: s.nova });
    check('around: a message of another conversation reads as missing (404)', aroundForeign.status === 404, aroundForeign.body);
    const searchAll = await call(searchRoute.GET, 'GET', '/api/v1/chat/app/search?q=Filler%201', s.keys.ana);
    const searchFinance = await call(searchRoute.GET, 'GET', `/api/v1/chat/app/search?q=Filler%201&agent_id=${s.finance}`, s.keys.ana);
    check('search: agent_id keeps only that agent\'s messages', (searchAll.body?.data?.results ?? []).length > 0 && (searchFinance.body?.data?.results ?? []).length === 0, { all: searchAll.body, finance: searchFinance.body });

    // The refs read
    const foundBoard = await refs(s.keys.ana, `q=${encodeURIComponent('Board')}`);
    const foundFix = await refs(s.keys.ana, `q=fix&agent_id=${s.finance}`);
    check('refs read: search finds only what she can open (never the hidden board items), with agent_can_open for the agent', foundBoard.status === 200 && (foundBoard.body.data.results ?? []).length === 0
      && foundFix.body?.data?.results?.[0]?.id === s.task && foundFix.body.data.results[0].meta === 'Website relaunch' && foundFix.body.data.results[0].agent_can_open === true
      && foundFix.body.data.results[0].status === 'todo', { foundBoard: foundBoard.body, foundFix: foundFix.body });
    const foundPeople = await refs(s.keys.ana, 'q=be');
    check('refs read: people by name, never agents', (foundPeople.body?.data?.results ?? []).some((r: Loose) => r.kind === 'person' && r.id === s.ben)
      && !(foundPeople.body?.data?.results ?? []).some((r: Loose) => r.kind === 'person' && r.id === s.bens), foundPeople.body);
    await s.q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [s.task, s.ana]);
    const recents = await refs(s.keys.ana, '');
    check('refs read: recents are her assigned open tasks and her projects', recents.body?.data?.results?.some((r: Loose) => r.kind === 'task' && r.id === s.task && r.assignee?.id === s.ana)
      && recents.body.data.results.some((r: Loose) => r.kind === 'project' && r.id === s.project) && !recents.body.data.results.some((r: Loose) => r.id === s.hiddenTask), recents.body);
    const byIds = await refs(s.keys.ana, `ids=${[s.task, s.hiddenTask, s.project, initiative, s.ben, s.nova, 'junk'].join(',')}&agent_id=${s.nova}`);
    const idKinds = (byIds.body?.data?.results ?? []).map((r: Loose) => `${r.kind}:${r.id}:${r.agent_can_open}`).sort();
    check('refs read: ids returns only those she can open, any kind (agents never), each with agent_can_open', byIds.status === 200
      && JSON.stringify(idKinds) === JSON.stringify([`initiative:${initiative}:true`, `person:${s.ben}:false`, `project:${s.project}:true`, `task:${s.task}:true`].sort()), idKinds);
    const refsAsAgent = await refs(s.keys.finance, 'q=fix');
    check('refs read: an agent\'s key is refused (403 people_only)', refsAsAgent.status === 403 && reason(refsAsAgent) === 'people_only', refsAsAgent.body);

    // ── The composer's rules (lib/chat/compose.ts) ──────────────────────
    const compose = await import('../src/lib/chat/compose');
    check('mention: @ at the start or after a space opens the picker with what follows', JSON.stringify(compose.mentionAt('@web', 4)) === JSON.stringify({ start: 0, query: 'web' })
      && JSON.stringify(compose.mentionAt('ask (@ana', 9)) === JSON.stringify({ start: 5, query: 'ana' }) && compose.mentionAt('hi @', 4)?.query === '');
    check('mention: never inside an email address', compose.mentionAt('mail ana@acme.test', 18) === null && compose.mentionAt('ana@a', 5) === null);
    check('mention: a full name with up to two spaces, never a line break or a leading space', compose.mentionAt('@Ana Silva Cruz', 15)?.query === 'Ana Silva Cruz'
      && compose.mentionAt('@a b c d', 8) === null && compose.mentionAt('@ana\nx', 6) === null && compose.mentionAt('@ ana', 5) === null);
    check('mention: only up to the caret', compose.mentionAt('@website and more', 3)?.query === 'we' && compose.mentionAt('no mention here', 5) === null);
    check('slash: only at the very start, one word, caret right after', compose.slashAt('/sum', 4)?.query === 'sum' && compose.slashAt('/', 1)?.query === ''
      && compose.slashAt('x /sum', 6) === null && compose.slashAt('a/b', 3) === null && compose.slashAt('/summarize this', 15) === null);
    check('slash: matches by any word of the action', compose.slashMatches('rem').map((a) => a.id).join() === 'reminder' && compose.slashMatches('').length === 4
      && compose.slashMatches('task').map((a) => a.id).join() === 'create_task');
    check('trigger: taking the typed @word out leaves one space', JSON.stringify(compose.withoutTrigger('ask @web now', 4, 8)) === JSON.stringify({ text: 'ask now', caret: 4 }));
    // Quotes wait above the box as bubbles, each with its own reply (spec 2d).
    const qm = '11111111-1111-4111-8111-111111111111';
    const atlasQuote = { message_id: qm, excerpt: 'You have 4 in progress,\n  2 due this week.', from: 'agent' as const, author: 'Atlas' };
    const firstAdd = compose.addQuoteDraft([], atlasQuote);
    check('quote draft: added in order with its words whitespace collapsed and an empty reply', firstAdd.result === 'added' && firstAdd.index === 0
      && firstAdd.list[0].excerpt === 'You have 4 in progress, 2 due this week.' && firstAdd.list[0].note === '' && firstAdd.list[0].author === 'Atlas', firstAdd);
    const sameAgain = compose.addQuoteDraft(firstAdd.list, { ...atlasQuote, excerpt: 'you have 4 in progress 2 due this week' });
    check('quote draft: the same words of the same message again are not added twice (focus the one there)', sameAgain.result === 'exists' && sameAgain.index === 0 && sameAgain.list.length === 1, sameAgain);
    check('quote draft: the same words from another message are a second quote', compose.addQuoteDraft(firstAdd.list, { ...atlasQuote, message_id: '22222222-2222-4222-8222-222222222222' }).result === 'added');
    const five = Array.from({ length: 5 }, (_, i) => ({ ...atlasQuote, excerpt: `part ${i}`, note: '' }));
    const sixth = compose.addQuoteDraft(five, { ...atlasQuote, excerpt: 'part 6' });
    check('quote draft: a sixth is refused (Up to 5 quotes per message)', sixth.result === 'full' && sixth.list.length === 5 && compose.addQuoteDraft([], { ...atlasQuote, excerpt: '   ' }).result === 'empty');
    const longPick = compose.addQuoteDraft([], { ...atlasQuote, excerpt: 'word '.repeat(400) }).list[0].excerpt;
    check('quote draft: a long selection is cut at 1,000 characters on a word with ...', longPick.length <= 1000 && longPick.endsWith('...') && !longPick.includes('wor...'), longPick.length);
    check('quote draft: a whole message quotes its plain words (no Markdown, links as their words)',
      compose.wholeMessageExcerpt('You have **4 in progress**.\n\n[Happy Innovations](https://app.example.com/projects/x)') === 'You have 4 in progress. Happy Innovations');
    const withNote = [{ ...firstAdd.list[0], note: '  Move the Acme one  ' }];
    check('quote draft: sent as the server takes them, each reply trimmed, nothing else', JSON.stringify(compose.quotesToSend(withNote)) === JSON.stringify([{ message_id: qm, excerpt: 'You have 4 in progress, 2 due this week.', note: 'Move the Acme one' }]));
    check('send: words in any field or a file make a message', compose.sendCheck({ text: '', quotes: withNote, files: false }).ok && compose.sendCheck({ text: 'hi', quotes: [], files: false }).ok
      && compose.sendCheck({ text: '', quotes: [], files: true }).ok && compose.sendCheck({ text: '  ', quotes: [], files: false }).problem === 'empty');
    const needsReply = compose.sendCheck({ text: '', quotes: [{ note: ' ' }], files: false });
    check('send: a quote with no reply goes only with general words, else it says so', !needsReply.ok && needsReply.problem === 'quote_needs_reply' && needsReply.words === 'Write a reply to the quote, or remove it'
      && compose.sendCheck({ text: 'And this', quotes: [{ note: '' }], files: false }).ok
      && compose.sendCheck({ text: '', quotes: [{ note: 'yes' }, { note: '' }], files: false }).problem === 'quote_needs_reply');
    check('send: the general words and the replies together stay under the limit', compose.sendCheck({ text: 'x'.repeat(7990), quotes: [{ note: 'y'.repeat(10) }], files: false }).ok
      && compose.sendCheck({ text: 'x'.repeat(7990), quotes: [{ note: 'y'.repeat(11) }], files: false }).problem === 'too_long');
    check('enter: sends on a pointer screen, a new line with Shift or on a touch screen, nothing while composing a word',
      compose.enterAction({ key: 'Enter', shiftKey: false }, false) === 'send' && compose.enterAction({ key: 'Enter', shiftKey: true }, false) === 'newline'
      && compose.enterAction({ key: 'Enter', shiftKey: false }, true) === 'newline' && compose.enterAction({ key: 'Enter', shiftKey: false, isComposing: true }, false) === null
      && compose.enterAction({ key: 'a', shiftKey: false }, false) === null);
    check('arrows: up at the very start goes to the field above, down at the very end to the field below, never with a selection',
      compose.arrowMove('ArrowUp', { start: 0, end: 0, length: 5 }) === 'prev' && compose.arrowMove('ArrowUp', { start: 2, end: 2, length: 5 }) === null
      && compose.arrowMove('ArrowDown', { start: 5, end: 5, length: 5 }) === 'next' && compose.arrowMove('ArrowDown', { start: 0, end: 5, length: 5 }) === null
      && compose.arrowMove('ArrowUp', { start: 0, end: 0, length: 0 }) === 'prev');
    check('collapse: an answer folds to 60% of the thread, never under 320px, and only when that hides more than 120px', compose.foldHeight(1000) === 600 && !compose.shouldCollapse(720, 1000) && compose.shouldCollapse(721, 1000)
      && compose.foldHeight(400) === 320 && !compose.shouldCollapse(440, 400) && compose.shouldCollapse(441, 400));
    const memory = new Map<string, string>();
    const store = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => { memory.set(k, v); }, removeItem: (k: string) => { memory.delete(k); } };
    const dk = compose.draftKey('m1', 'a1');
    const ref = { kind: 'task' as const, id: 't1', name: 'Fix', path: '/p', agent_can_open: false };
    compose.writeDraft(store, dk, { text: 'half a thought', refs: [ref] });
    check('draft: kept per person and agent, text and chips, read back as written', dk === 'chat-draft:m1:a1' && JSON.stringify(compose.readDraft(store, dk)) === JSON.stringify({ text: 'half a thought', refs: [ref] })
      && compose.readDraft(store, compose.draftKey('m1', 'a2')) === null);
    compose.writeDraft(store, dk, { text: '  ', refs: [] });
    check('draft: an empty draft is removed', !memory.has(dk));
    memory.set(dk, '{not json');
    const throwing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); }, removeItem: () => { throw new Error('denied'); } };
    let threw = false;
    try { compose.writeDraft(throwing, dk, { text: 'x', refs: [] }); compose.clearDraft(throwing, dk); } catch { threw = true; }
    check('draft: unreadable or blocked storage reads as no draft and never throws', compose.readDraft(store, dk) === null && compose.readDraft(throwing, dk) === null && !threw);
    memory.set(dk, JSON.stringify({ text: 'x', refs: [{ kind: 'bogus', id: 'y', name: 'z' }, ...Array.from({ length: 7 }, (_, i) => ({ kind: 'person', id: `p${i}`, name: 'P' }))] }));
    check('draft: junk chips are dropped and at most 5 kept', compose.readDraft(store, dk)?.refs.length === 5 && compose.readDraft(store, dk)?.refs.every((r) => r.kind === 'person') === true);
    const draftQuotes = [{ message_id: qm, excerpt: 'You have 4 in progress', note: 'Move it', from: 'agent' as const, author: 'Atlas' }];
    compose.writeDraft(store, dk, { text: '', refs: [], quotes: draftQuotes });
    check('draft: quotes and their replies are kept, even with no other words', JSON.stringify(compose.readDraft(store, dk)) === JSON.stringify({ text: '', refs: [], quotes: draftQuotes }));
    memory.set(dk, JSON.stringify({ text: 'x', refs: [], quotes: [{ message_id: qm, excerpt: '', from: 'agent', author: 'A' }, { message_id: qm, excerpt: 'ok', from: 'bot', author: 'A' }, { excerpt: 'no id', from: 'me', author: 'A' },
      ...Array.from({ length: 7 }, (_, i) => ({ message_id: qm, excerpt: `q${i}`, from: 'me', author: 'You' }))] }));
    const junkQuotes = compose.readDraft(store, dk)?.quotes ?? [];
    check('draft: junk quotes are dropped, at most 5 kept, a missing reply reads empty', junkQuotes.length === 5 && junkQuotes.every((q) => q.from === 'me' && q.note === '' && q.excerpt.startsWith('q')), junkQuotes);
    const pid = '141dc1f7-f7d7-4821-818a-11e9d9f59bff';
    const tid = '087a83f3-59df-494f-8e2c-66d78a3e6651';
    const iid = '4ecdfb73-bbb3-4475-8212-3327ff3aff9c';
    check('cards: app links name the record (a task in ?task= or /tasks/, an initiative), bare ids follow, each once', JSON.stringify(compose.refIdsIn(`See [x](/projects/${pid}?task=${tid}) and /projects/${pid}/initiatives/${iid} and ${pid}.`))
      === JSON.stringify([tid, iid, pid]));

    // ── Speed: a long-poll open on this server hears a new message at once, not at the next probe ──
    const eventsRoute = await import('../src/app/api/v1/events/route');
    const events = async (query: string) => {
      const response = await eventsRoute.GET(new NextRequest(`http://localhost/api/v1/events?types=chat.message${query}`, { headers: { 'x-api-key': s.keys.finance } }), { params: Promise.resolve({}) } as never);
      return { status: response.status, body: await response.json() as Loose };
    };
    // Drain whatever is on Finance Bot's feed, then wait from there.
    let cursor = (await events('')).body?.meta?.next_cursor;
    for (let i = 0; i < 20; i++) {
      const page = await events(`&since=${encodeURIComponent(cursor)}`);
      cursor = page.body?.meta?.next_cursor ?? cursor;
      if (!page.body?.meta?.has_more) break;
    }
    // No regular probe comes within the wait, so only the send itself can wake it.
    const { LONG_POLL, openWaitCount } = await import('../src/lib/api/long-poll');
    const probeEvery = LONG_POLL.checkIntervalMs;
    LONG_POLL.checkIntervalMs = 120_000;
    const waiting = events(`&since=${encodeURIComponent(cursor)}&wait=25`);
    await until(() => openWaitCount() === 1, 'the long-poll to open');
    const sentAt = Date.now();
    const quick = await sendRoute.POST(new NextRequest('http://localhost/api/v1/chat/app/messages', {
      method: 'POST', headers: { 'x-api-key': s.keys.ana, 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: s.finance, text: 'How fast is this?' }),
    }), { params: Promise.resolve({}) } as never);
    const heard = await waiting;
    LONG_POLL.checkIntervalMs = probeEvery;
    const latency = Date.now() - sentAt;
    check('speed: a long-poll on Finance Bot\'s feed hears her message at once (the send wakes it, not the regular probe)', quick.status === 201 && heard.status === 200
      && (heard.body?.data ?? []).length === 1 && heard.body?.meta?.wait?.ended === 'event', { latency, heard: heard.body?.meta, count: heard.body?.data?.length });
    console.log(`in-app-chat: send to feed (long-poll) ${latency} ms`);

    // ── Can't connect: no message box, why and who fixes it (agent.unavailable) ──
    const { unavailableReason } = await import('../src/lib/chat/app-chat');
    const { unavailableWords } = await import('../src/components/chat/chat-ui');
    check('unavailable: broken no_key, key_lapsed and offline, and on hold with its host silent, are the three reasons',
      unavailableReason({ state: 'broken', reason: 'no_key' }) === 'not_connected' && unavailableReason({ state: 'broken', reason: 'key_lapsed' }) === 'key_lapsed'
      && unavailableReason({ state: 'broken', reason: 'offline' }) === 'not_reporting' && unavailableReason({ state: 'on_hold', reason: 'agent_paused', hostDown: true }) === 'not_reporting');
    check('unavailable: messages that only wait keep it null (paused, on hold, budget used up even with its host silent, getting ready, working)',
      [{ state: 'paused', reason: null }, { state: 'on_hold', reason: 'agent_paused' }, { state: 'on_hold', reason: 'paused_by_admin' }, { state: 'on_hold', reason: 'budget_used_up', hostDown: true },
        { state: 'getting_ready', reason: null }, { state: 'working', reason: null }, undefined].every((status) => unavailableReason(status) === null));
    const wordsFor = (kind: 'assistant' | 'company', unavailable: Loose) => unavailableWords({ name: 'Ashley', kind, unavailable });
    const youFix = wordsFor('assistant', { reason: 'not_connected', fixer: 'you', fix_href: '/ai?tab=setup' });
    const adminFix = wordsFor('assistant', { reason: 'key_lapsed', fixer: 'admin', fix_href: null });
    check('unavailable words: a heading per reason; the fix and its button when the reader fixes it, else that the admin was told',
      youFix?.title === "Ashley isn't connected" && youFix.description === 'Connect it in AI > Setup and it can start answering.' && youFix.action?.label === 'Open AI setup' && youFix.action.href === '/ai?tab=setup'
      && adminFix?.title === "Ashley's key expired" && adminFix.description === "Your admin has been told. You can chat again once it's back." && adminFix.action === null
      && wordsFor('company', { reason: 'not_reporting', fixer: 'admin', fix_href: null })?.title === 'Ashley stopped responding'
      && wordsFor('company', { reason: 'not_reporting', fixer: 'you', fix_href: '/ai/agents/x' })?.action?.label === 'Open Ashley'
      && !('footer' in youFix) && unavailableWords({ name: 'Ashley', kind: 'assistant', unavailable: null }) === null, { youFix, adminFix });

    const companyAgent = async (name: string) => {
      const id = (await s.q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, created_at) VALUES ($1, $2, 'agent', now() - interval '2 hours') RETURNING id", [name, `${name.toLowerCase().replace(/\s+/g, '')}@example.com`]))[0].id;
      await s.q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.act_for', 'api', 'allow') ON CONFLICT DO NOTHING", [id]);
      return id;
    };
    const addKey = async (memberId: string, state: 'live' | 'revoked') => {
      const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
      await s.q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, revoked_at)
        VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped', $4)`, [createHash('sha256').update(secret).digest('hex'), memberId, AGENT_SCOPES, state === 'revoked' ? new Date().toISOString() : null]);
      return secret;
    };
    const ghost = await companyAgent('Ghost Bot');
    const lapsed = await companyAgent('Lapsed Bot');
    await addKey(lapsed, 'revoked');
    const silent = await companyAgent('Silent Bot');
    await addKey(silent, 'live');
    await s.q("INSERT INTO pm.agent_health (member_id, container, reported_at, expected_interval_seconds) VALUES ($1, 'silent', now() - interval '1 day', 60)", [silent]);
    // Paused Bot (on hold) with its host silent too: resuming alone will not bring it back.
    await s.q("INSERT INTO pm.agent_health (member_id, container, reported_at, expected_interval_seconds) VALUES ($1, 'paused', now() - interval '1 day', 60) ON CONFLICT (member_id) DO UPDATE SET reported_at = now() - interval '1 day', expected_interval_seconds = 60", [s.paused]);
    const listFor = async (apiKey: string) => {
      const answer = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', apiKey);
      return new Map<string, Loose>((answer.body?.data?.chats ?? []).map((chat: Loose) => [chat.agent.id, chat.agent]));
    };
    const anaSees = await listFor(s.keys.ana);
    check('unavailable (company, read by someone who does not manage it): never connected, key lapsed and stopped reporting, each with fixer admin and no link',
      JSON.stringify(anaSees.get(ghost)?.unavailable) === JSON.stringify({ reason: 'not_connected', fixer: 'admin', fix_href: null })
      && JSON.stringify(anaSees.get(lapsed)?.unavailable) === JSON.stringify({ reason: 'key_lapsed', fixer: 'admin', fix_href: null })
      && JSON.stringify(anaSees.get(silent)?.unavailable) === JSON.stringify({ reason: 'not_reporting', fixer: 'admin', fix_href: null })
      && anaSees.get(s.paused)?.unavailable?.reason === 'not_reporting',
      { ghost: anaSees.get(ghost), lapsed: anaSees.get(lapsed), silent: anaSees.get(silent), paused: anaSees.get(s.paused) });
    check('unavailable: agents that answer or only wait keep it null (ready, on hold with a live host)', anaSees.get(s.finance)?.unavailable === null
      && anaSees.has(s.finance) && anaSees.get(s.nova)?.unavailable === null, { finance: anaSees.get(s.finance), nova: anaSees.get(s.nova) });
    await s.q("UPDATE pm.agent_health SET reported_at = now() WHERE member_id = $1", [s.paused]);
    const pausedLive = (await listFor(s.keys.ana)).get(s.paused);
    check('unavailable: on hold with its host reporting is a wait (null), as before', pausedLive?.state === 'on_hold' && pausedLive?.unavailable === null, pausedLive);

    // Someone who manages the agent (here an agent owner) fixes it on its page.
    await s.q('INSERT INTO pm.agent_owners (agent_id, member_id) VALUES ($1, $2)', [ghost, s.ana]);
    const owned = (await listFor(s.keys.ana)).get(ghost);
    check('unavailable (company, read by its manager): fixer you, fixed on its page', JSON.stringify(owned?.unavailable) === JSON.stringify({ reason: 'not_connected', fixer: 'you', fix_href: `/ai/agents/${ghost}` }), owned);

    // Ana's own assistant loses its key: her admin fixes it, and is told (the notification), so the words are true.
    await s.q('UPDATE pm.api_keys SET revoked_at = now() WHERE team_member_id = $1', [s.nova]);
    const novaDown = await thread(s.keys.ana, s.nova);
    const told = await s.q("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_type = 'member' AND entity_id = $1", [s.nova]);
    check('unavailable (own assistant, someone else administers it): key lapsed, fixer admin, and the admin is told',
      JSON.stringify(novaDown.body?.data?.agent?.unavailable) === JSON.stringify({ reason: 'key_lapsed', fixer: 'admin', fix_href: null }) && told[0].n >= 1, { agent: novaDown.body?.data?.agent, told });
    // A message sent anyway (over the API): the conversation's one can't-connect state already says why, so no app line joins the history.
    const appLines = async () => (await thread(s.keys.ana, s.nova)).body?.data?.messages?.filter((m: Loose) => m.from === 'app').length ?? 0;
    const linesBefore = await appLines();
    const toDown = await send(s.keys.ana, { agent_id: s.nova, text: 'Are you there?' });
    const linesAfter = await appLines();
    check('unavailable: a message to an agent that cannot connect adds no "can\'t answer right now" line (notice null, no new app line)',
      toDown.status === 201 && toDown.body?.data?.notice === null && linesAfter === linesBefore, { toDown: toDown.body, linesBefore, linesAfter });
    // An Owner's own assistant, never connected: nobody else to tell, they fix it in AI > Setup.
    const olivia = (await s.q<{ id: string }>("SELECT id FROM pm.team_members WHERE role = 'owner' LIMIT 1"))[0].id;
    const oliviaKey = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await s.q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions) VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(oliviaKey).digest('hex'), olivia, PERSON_SCOPES]);
    await s.q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [olivia, PERSON_SCOPES]);
    const oliviaAssistant = (await s.q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template, created_at) VALUES ('Ashley', 'ashley@example.com', 'agent', $1, 'personal-assistant', now() - interval '2 hours') RETURNING id", [olivia]))[0].id;
    const oliviaSees = (await listFor(oliviaKey)).get(oliviaAssistant);
    const { ASSISTANT_SERVICE_HREF } = await import('../src/lib/assistant');
    check('unavailable (own assistant, the reader is the Owner): not connected, fixer you, fixed in AI > Setup',
      JSON.stringify(oliviaSees?.unavailable) === JSON.stringify({ reason: 'not_connected', fixer: 'you', fix_href: ASSISTANT_SERVICE_HREF }), oliviaSees);

    // A busy assistant cannot crowd another chat out of the list or unread count.
    await s.q("UPDATE pm.chat_timelines SET read_at = now() WHERE member_id = $1", [s.ana]);
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, text, created_at)
      SELECT connection_id, 'outbound', 'sent', conversation_id, member_id, agent_id, 'Quiet answer', now() + interval '1 minute'
      FROM pm.chat_messages WHERE id = $1`, [financeMessageId]);
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, text, created_at)
      SELECT connection_id, 'outbound', 'sent', conversation_id, member_id, agent_id, 'Busy ' || n, date_trunc('milliseconds', now()) + interval '2 minutes'
      FROM pm.chat_messages CROSS JOIN generate_series(1, 1001) AS n WHERE id = $1`, [novaMessageId]);
    const crowded = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const quiet = crowded.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.finance);
    const busyChat = crowded.body?.data?.chats?.find((chat: Loose) => chat.agent.id === s.nova);
    check('list: a quiet chat keeps its preview and unread count', quiet?.last_message?.text === 'Quiet answer' && quiet.unread === 1, quiet);
    check('list: ties across pages count once each', busyChat?.unread === 1001, busyChat);
    await s.q("UPDATE pm.chat_timelines SET read_at = now() + interval '3 minutes' WHERE member_id = $1 AND agent_id = $2", [s.ana, s.nova]);
    const onlyQuiet = await call(unreadRoute.GET, 'GET', '/api/v1/chat/app/unread', s.keys.ana);
    check('unread: newer read answers do not displace an older unread answer', onlyQuiet.body?.data?.unread === 1 && onlyQuiet.body.data.agents[0] === s.finance, onlyQuiet.body);
    const tied = await s.q("SELECT id FROM pm.chat_messages WHERE agent_id = $1 ORDER BY created_at DESC, id DESC LIMIT 2", [s.nova]);
    const readOlder = (agentId: string, id: string) => call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${agentId}?limit=1&before=${id}`, s.keys.ana, { id: agentId });
    const older = await readOlder(s.nova, tied[0].id);
    check('history: the next row with the same timestamp is not skipped', older.body?.data?.messages?.[0]?.id === tied[1].id, older.body);
    const atMessage = (agentId: string, id: string) => call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${agentId}?around=${id}`, s.keys.ana, { id: agentId });
    check('history: a channel row cannot be a jump target', (await atMessage(s.finance, channelMsg)).status === 404);
    const jump = await atMessage(s.nova, tied[1].id);
    check('history: jumping to a tied message shows its neighbors in cursor order',
      jump.body?.data?.messages?.[10]?.id === tied[1].id && jump.body?.data?.messages?.[11]?.id === tied[0].id && !jump.body.data.has_newer);
    check('history: an anchor in a different thread is refused', (await readOlder(s.finance, tied[0].id)).status === 404);
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, route, text, created_at)
      SELECT $1, 'inbound', 'replied', 'C0FIN', $2, $3, false, 'channel', 'Private channel', now() + interval '4 minutes'
      FROM generate_series(1, 102)`, [slackCompany, s.ana, s.finance]);
    messageReads = 0;
    await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    const baselineReads = messageReads;
    // Replies to channel messages lack is_direct. They must be filtered before pagination too.
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, reply_to_id, text, created_at)
      SELECT connection_id, 'outbound', 'sent', conversation_id, member_id, agent_id, id, 'Channel reply', now() + interval '5 minutes'
      FROM pm.chat_messages WHERE text = 'Private channel'`);
    messageReads = 0;
    const withChannels = await call(listRoute.GET, 'GET', '/api/v1/chat/app/conversations', s.keys.ana);
    check('previews: a busy channel does not page through replies or hide a DM',
      baselineReads > 0 && messageReads === baselineReads && withChannels.body?.data?.chats?.find((c: Loose) => c.agent.id === s.finance)?.last_message?.text === 'Quiet answer', { baselineReads, messageReads });
    const sparse = await thread(s.keys.ana, s.finance);
    check('history: a full page of filtered channels does not hide older direct messages',
      sparse.body?.data?.messages?.at(-1)?.text === 'Quiet answer' && !sparse.body.data.messages.some((m: Loose) => m.text === 'Private channel'), sparse.status);

    await s.q("UPDATE pm.chat_messages SET text = $1 WHERE id = $2", [`See [the task](/tasks/${s.task}).`, sparse.body.data.messages.at(-1).id]);
    // Hold back the agent's status response until the linked task read arrives.
    // The timeout only releases a serial implementation so the test can report the failure.
    let resolveTask!: () => void;
    const taskRead = new Promise<void>((resolve) => { resolveTask = resolve; });
    let overlapped = false;
    onRead = async (url) => {
      if (url.pathname.endsWith('/tasks') && url.searchParams.get('id')?.includes(s.task)) resolveTask();
      if (url.pathname.endsWith('/chat_messages') && url.searchParams.get('select')?.includes('missed')) {
        overlapped = await Promise.race([taskRead.then(() => true), sleep(20_000).then(() => false)]);
      }
    };
    const linked = await thread(s.keys.ana, s.finance);
    onRead = undefined;
    check('thread: a slow agent status does not delay resolving an authorized task link',
      overlapped && linked.body?.data?.ref_items?.[s.task]?.kind === 'task', { overlapped, refs: linked.body?.data?.ref_items });
  } finally {
    nextServer.after = originalAfter;
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`in-app-chat: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`in-app-chat: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
