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
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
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
  const server = await startFakePostgrest(db);
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: APP_KEY,
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  const s = await seed(db);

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
      await sleep(120);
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
    check('agent: Finance Bot reads it as any chat message: provider app, the task as context and in the text, act_for for Ana', read?.status === 200
      && read.body.data.provider === 'app' && read.body.data.connection_kind === 'company' && read.body.data.context?.id === s.task
      && read.body.data.text.includes('Fix the redirects') && read.body.data.act_for?.body?.provider === 'app' && read.body.data.act_for?.body?.external_id === s.ana, read?.body);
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
    const dmSearch = await call(searchRoute.GET, 'GET', '/api/v1/chat/app/search?q=40k', s.keys.ana);
    check('search: finds the company DM answer', (dmSearch.body?.data?.results ?? []).some((r: Loose) => r.message.text === 'DM answer: about 40k'), dmSearch.body);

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
      && anaNotice.length === 1 && benNotice.length === 1 && String(benNotice[0]?.text).includes('on hold'), { anaPaused: anaPaused.body, benPaused: benPaused.body, anaNotice, benNotice });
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
    await sleep(300);
    const forwarded = calls.slice(before).filter((c) => c.url.includes('/sendMessage'));
    check('away: not on screen for a minute, the answer also goes to her Telegram, never what she typed', novaReply.status === 201 && forwarded.length === 1
      && String(forwarded[0].body.text).includes('Two tasks are due today.') && !String(forwarded[0].body.text).includes('Anything due today?') && forwarded[0].body.chat_id === '5001', { novaReply: novaReply.body, forwarded });
    const ask2 = await send(s.keys.ana, { agent_id: s.nova, text: 'And tomorrow?' });
    await call(readRoute.POST, 'POST', `/api/v1/chat/app/conversations/${s.nova}/read`, s.keys.ana, { id: s.nova, body: { seen_only: true } });
    before = calls.length;
    await call(replyRoute.POST, 'POST', `/api/v1/chat/messages/${ask2.body?.data?.message?.id}/reply`, s.keys.nova, { id: ask2.body?.data?.message?.id, body: { text: 'One task tomorrow.' } });
    await sleep(300);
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
    const waiting = events(`&since=${encodeURIComponent(cursor)}&wait=10`);
    await sleep(150);
    const sentAt = Date.now();
    const quick = await sendRoute.POST(new NextRequest('http://localhost/api/v1/chat/app/messages', {
      method: 'POST', headers: { 'x-api-key': s.keys.ana, 'content-type': 'application/json' }, body: JSON.stringify({ agent_id: s.finance, text: 'How fast is this?' }),
    }), { params: Promise.resolve({}) } as never);
    const heard = await waiting;
    const latency = Date.now() - sentAt;
    check('speed: a long-poll on Finance Bot\'s feed hears her message at once (well under the 2 s probe)', quick.status === 201 && heard.status === 200
      // The wait registered just before the send: without the wake it hears nothing until the first probe, 2 s later.
      && (heard.body?.data ?? []).length === 1 && heard.body?.meta?.wait?.waited_ms < 1800, { latency, heard: heard.body?.meta, count: heard.body?.data?.length });
    console.log(`in-app-chat: send to feed (long-poll) ${latency} ms`);
  } finally {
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
