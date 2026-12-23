/**
 * Chat topics (lib/chat/topics.ts), through the real v1 routes (withApi,
 * supabase-js, a fake PostgREST over PGlite), the chat inbound route and
 * MCP, with every chat provider call stubbed (chatHttp.fetch):
 * - The pure rules: /new, the / menu, when the quiet chip shows, what is
 *   still open, what a message points at.
 * - Starting one: nothing said yet does nothing; then the divider in the
 *   app (a line the app says, topic true), context_reset_at, the running
 *   summaries cleared, the divider posted once to her Telegram DM. A second
 *   start with nothing said since does nothing.
 * - What the agent reads, on every connection (the app and Telegram): only
 *   messages after the divider, plus what is still open (an unanswered
 *   request, a question it started) and what a quote points at; a summary
 *   from before reads null; the message's thread so far starts there too.
 * - /new in her personal Telegram DM starts one (never recorded); again with
 *   nothing said does nothing; /new in a company group is ignored.
 * - An agent-initiated message never starts one; an agent's key is refused
 *   (REST and MCP); list_app_chat_topics lists them with the first message.
 * - The migration is additive and safe to run twice.
 *
 *   npm run -s test:chat-topics
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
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
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const ana = await member('Ana', 'member');
  await q("UPDATE pm.team_members SET timezone = 'UTC' WHERE id = $1", [ana]);
  const nova = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ('Nova', 'nova@example.com', 'agent', $1, 'personal-assistant') RETURNING id", [ana]))[0].id;
  const finance = await member('Finance Bot', 'agent');
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const keys = {
    ana: await key(ana, ['notifications.manage_own', 'projects.read', 'tasks.read']),
    nova: await key(nova, ['notifications.manage_own', 'projects.read', 'tasks.read']),
    finance: await key(finance, ['notifications.manage_own', 'projects.read', 'tasks.read', 'agents.act_for']),
  };
  const { sealCredentials } = await import('../src/lib/chat/connections');
  // Ana's personal Telegram bot and her verified account; a company Telegram bot in a group.
  const telegram = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('telegram', '777', 'Personal bot', 'pm1:pending', 'personal') RETURNING id"))[0].id;
  await q('UPDATE pm.chat_connections SET credentials = $2 WHERE id = $1', [telegram, sealCredentials(telegram, { bot_token: 'TG-TOKEN', secret_token: 's' })]);
  const company = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('telegram', '888', 'Company bot', 'pm1:pending', 'company') RETURNING id"))[0].id;
  await q('UPDATE pm.chat_connections SET credentials = $2 WHERE id = $1', [company, sealCredentials(company, { bot_token: 'TG-COMPANY', secret_token: 'c' })]);
  await q("INSERT INTO pm.member_identities (member_id, provider, external_id, verified_at, verified_method) VALUES ($1, 'telegram', '5001', now(), 'link')", [ana]);
  return { q, ana, nova, finance, keys, telegram, company };
}

async function main() {
  // ── The pure rules ──────────────────────────────────────────────────
  const { isNewTopicCommand, isNewTopicMessage, slashMatches } = await import('../src/lib/chat/compose');
  check('chat apps: "new topic" alone (any case, optional full stop) works like /new; more words or "/new" in the middle do not',
    isNewTopicMessage('new topic') && isNewTopicMessage('  New Topic. ') && isNewTopicMessage('/new') && !isNewTopicMessage('new topic please')
    && !isNewTopicMessage('a new topic') && !isNewTopicMessage('new topics') && !isNewTopicCommand('new topic'));
  check('command: /new alone (and /new@bot) is a new topic; words after it, or /news, are not', isNewTopicCommand('/new') && isNewTopicCommand(' /NEW ') && isNewTopicCommand('/new@acme_bot')
    && !isNewTopicCommand('/new plan') && !isNewTopicCommand('/news') && !isNewTopicCommand('new'));
  check('/ menu: New topic only while one can start, and first for /new', slashMatches('').every((a) => a.id !== 'new_topic')
    && slashMatches('', { newTopic: true }).some((a) => a.id === 'new_topic') && slashMatches('ne', { newTopic: true })[0]?.id === 'new_topic'
    && slashMatches('new').length === 0, slashMatches('ne', { newTopic: true }).map((a) => a.id));
  const { offerNewTopic, topicHasMessages, APP_CHAT_TOPIC_QUIET_MS } = await import('../src/lib/chat/app-chat');
  const now = Date.now();
  const old = new Date(now - APP_CHAT_TOPIC_QUIET_MS - 60_000).toISOString();
  const recent = new Date(now - APP_CHAT_TOPIC_QUIET_MS + 60_000).toISOString();
  check('chip: offered after a week of silence; not sooner, not right after a divider, not on an empty conversation',
    offerNewTopic([{ at: old }], now) && !offerNewTopic([{ at: recent }], now) && !offerNewTopic([{ at: old, topic: true }], now) && !offerNewTopic([], now));
  check('empty topic: nothing said since the divider (or ever) means a new topic would do nothing',
    !topicHasMessages([]) && !topicHasMessages([{ topic: false }, { topic: true }]) && topicHasMessages([{ topic: true }, {}]));
  const { stillOpen, pointsAt } = await import('../src/lib/chat/topics');
  const at = { now, asked: new Set(['asked']), answered: new Set(['answered-q']) };
  const later = new Date(now + 60_000).toISOString();
  check('open: waiting, held, awaiting approval, claimed, and an unanswered question it started stay open; answered ones and dividers do not',
    stillOpen({ id: 'a', direction: 'inbound', status: 'pending' }, at) && stillOpen({ id: 'b', direction: 'inbound', status: 'unrouted', handled_at: null }, at)
    && stillOpen({ id: 'asked', direction: 'inbound', status: 'unrouted', handled_at: later }, at) && !stillOpen({ id: 'c', direction: 'inbound', status: 'unrouted', handled_at: later }, at)
    && stillOpen({ id: 'd', direction: 'inbound', status: 'replied', claim_expires_at: later }, at) && !stillOpen({ id: 'e', direction: 'inbound', status: 'replied' }, at)
    && stillOpen({ id: 'q', direction: 'outbound', initiated: true }, at) && !stillOpen({ id: 'answered-q', direction: 'outbound', initiated: true }, at)
    && !stillOpen({ id: 'f', direction: 'outbound', initiated: false }, at) && !stillOpen({ id: 'g', direction: 'inbound', status: 'pending', dedupe_key: 'topic:x' }, at));
  check('points at: the message it answers, each quote, and the older quote_of', JSON.stringify(pointsAt({ reply_to_id: 'r', quotes: [{ message_id: 'q1' }, { message_id: 'q2' }], app_context: { quote_of: 'o' } })) === JSON.stringify(['r', 'q1', 'q2', 'o']));

  const db = await createFullSchemaDatabase();
  // The migration: additive and safe to run twice on a database that has it.
  const migration = readFileSync(new URL('../supabase/migrations/20261210000000_chat_topics.sql', import.meta.url), 'utf8');
  let twice = true;
  try { await db.exec(migration); await db.exec(migration); } catch (error) { twice = false; check('migration: runs twice', false, String(error)); }
  const column = (await db.query<Loose>("SELECT data_type FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = 'chat_timelines' AND column_name = 'context_reset_at'")).rows[0];
  check('migration: safe to run twice; chat_timelines.context_reset_at is a timestamptz', twice && column?.data_type === 'timestamp with time zone', column);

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
    if (url.endsWith('/sendMessage')) return json({ ok: true, result: { message_id: 9000 + calls.length } });
    return json({ ok: true, result: true });
  };

  try {
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const topicsRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/topics/route');
    const threadRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/route');
    const conversationRoute = await import('../src/app/api/v1/chat/conversations/[id]/route');
    const messageRoute = await import('../src/app/api/v1/chat/messages/[id]/route');
    const chatSendRoute = await import('../src/app/api/v1/chat/messages/route');
    const inboundRoute = await import('../src/app/api/chat/inbound/[id]/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string, options: { body?: unknown; id?: string } = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
      }), { params: Promise.resolve({ id: options.id ?? '' }) } as never);
      await sleep(120);
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const start = (apiKey: string, agentId: string) => call(topicsRoute.POST, 'POST', `/api/v1/chat/app/conversations/${agentId}/topics`, apiKey, { id: agentId });
    const telegramSends = () => calls.filter((c) => c.url.endsWith('/sendMessage'));
    let update = 100;
    const fromTelegram = async (connectionId: string, secret: string, text: string, chat: { id: number; type: string } = { id: 5001, type: 'private' }) => {
      update += 1;
      const body = { update_id: update, message: { message_id: update, from: { id: 5001, username: 'ana' }, chat, text, date: Math.floor(Date.now() / 1000) } };
      const response = await inboundRoute.POST(new Request(`https://pm.example.com/api/chat/inbound/${connectionId}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': secret }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: connectionId }) });
      await sleep(120);
      return { status: response.status, body: await response.json() as Loose };
    };
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

    // ── Nothing said yet: nothing to start ──────────────────────────────
    const empty = await start(s.keys.ana, s.nova);
    check('start: with nothing said yet, nothing changes (started false, no divider)', empty.status === 200 && empty.body.data.started === false && empty.body.data.message === null, empty.body);

    // ── The old topic, on two connections ───────────────────────────────
    const appSent = await call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', s.keys.ana, { body: { agent_id: s.nova, text: 'Old: plan the offsite' } });
    const oldAppId = appSent.body?.data?.message?.id as string;
    await s.q("UPDATE pm.chat_messages SET status = 'replied', created_at = $2 WHERE id = $1", [oldAppId, ago(60)]);
    const appConversation = (await s.q('SELECT chat_conversation_id FROM pm.chat_messages WHERE id = $1', [oldAppId]))[0]?.chat_conversation_id as string;
    const appConnection = (await s.q('SELECT connection_id FROM pm.chat_messages WHERE id = $1', [oldAppId]))[0]?.connection_id as string;
    const oldAnswer = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, reply_to_id, text, created_at)
      VALUES ($1, 'outbound', 'sent', $2, $3, $4, $5, 'Old: the offsite is on the 9th', $6) RETURNING id`, [appConnection, s.ana, s.ana, s.nova, oldAppId, ago(59)]))[0].id as string;
    const tgOld = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_user_id, member_id, agent_id, is_direct, text, created_at)
      VALUES ($1, 'inbound', 'replied', '5001', '5001', $2, $3, true, 'Old: book the train', $4) RETURNING id, chat_conversation_id`, [s.telegram, s.ana, s.nova, ago(58)]))[0];
    const tgConversation = tgOld.chat_conversation_id as string;
    const tgOpen = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_user_id, member_id, agent_id, is_direct, text, created_at)
      VALUES ($1, 'inbound', 'notified', '5001', '5001', $2, $3, true, 'Old but open: send me the invoice', $4) RETURNING id`, [s.telegram, s.ana, s.nova, ago(57)]))[0].id as string;
    const tgQuestion = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, initiated, text, created_at)
      VALUES ($1, 'outbound', 'sent', '5001', $2, $3, true, true, 'Old question: which hotel do you want?', $4) RETURNING id`, [s.telegram, s.ana, s.nova, ago(56)]))[0].id as string;
    await s.q("UPDATE pm.chat_conversations SET summary = 'Planning the offsite', summary_updated_at = $2, summary_by = $3 WHERE id = ANY($1::uuid[])", [[appConversation, tgConversation], ago(55), s.nova]);
    check('setup: both conversations exist and carry a running summary', !!appConversation && !!tgConversation
      && (await s.q("SELECT count(*)::int AS n FROM pm.chat_conversations WHERE summary IS NOT NULL AND id = ANY($1::uuid[])", [[appConversation, tgConversation]]))[0].n === 2);

    // Before any topic: the agent reads the whole DM.
    const readAs = (conversationId: string) => call(conversationRoute.GET, 'GET', `/api/v1/chat/conversations/${conversationId}`, s.keys.nova, { id: conversationId });
    const before = await readAs(tgConversation);
    check('before: Nova reads her whole Telegram DM, its summary, and no topic', before.status === 200 && before.body.data.messages.length === 3
      && before.body.data.summary === 'Planning the offsite' && before.body.data.topic_started_at === null, before.body);

    // ── An agent-initiated message never starts a topic ─────────────────
    const started = await call(chatSendRoute.POST, 'POST', '/api/v1/chat/messages', s.keys.nova, { body: { person_id: s.ana, text: 'Reminder: the offsite form is due' } });
    const resetAfterAgent = (await s.q('SELECT context_reset_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [s.ana, s.nova]))[0]?.context_reset_at;
    const dividersAfterAgent = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE dedupe_key LIKE 'app:notice:topic:%'"))[0].n;
    check('agent-initiated: a message Nova starts never starts a topic', started.status === 201 && resetAfterAgent == null && dividersAfterAgent === 0, { started: started.body, resetAfterAgent, dividersAfterAgent });
    await s.q("UPDATE pm.chat_messages SET created_at = $2 WHERE id = $1", [started.body?.data?.id, ago(54)]);
    const sendsBefore = telegramSends().length;

    // ── Ana starts a new topic in the app ───────────────────────────────
    const first = await start(s.keys.ana, s.nova);
    const divider = first.body?.data?.message;
    const timeline = (await s.q('SELECT context_reset_at, read_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [s.ana, s.nova]))[0];
    check('start: started, with the divider as a line the app says (topic true) and its words', first.status === 200 && first.body.data.started === true
      && divider?.from === 'app' && divider?.topic === true && /^New topic · .+\. Nova starts fresh from here\.$/.test(divider?.text ?? ''), first.body);
    check('start: context_reset_at is the divider\'s time, per person and agent', !!timeline?.context_reset_at && new Date(timeline.context_reset_at).toISOString() === new Date(divider?.at).toISOString(), { timeline, divider });
    const posted = telegramSends().slice(sendsBefore);
    check('start: the divider is posted once to her Telegram DM', posted.length === 1 && String(posted[0]?.body?.chat_id) === '5001' && String(posted[0]?.body?.text ?? '').includes('Nova starts fresh from here'), posted.map((c) => c.body));
    const copies = (await s.q("SELECT member_id, agent_id, status FROM pm.chat_messages WHERE connection_id = $1 AND dedupe_key LIKE 'topic:%'", [s.telegram]));
    check('start: the Telegram copy is recorded, outside her app timeline (no person or agent on it)', copies.length === 1 && copies[0].member_id === null && copies[0].agent_id === null && copies[0].status === 'sent', copies);
    const summaries = await s.q('SELECT summary FROM pm.chat_conversations WHERE id = ANY($1::uuid[])', [[appConversation, tgConversation]]);
    check('start: the running summaries start again (cleared on both connections)', summaries.length === 2 && summaries.every((row: Loose) => row.summary === null), summaries);

    const again = await start(s.keys.ana, s.nova);
    const dividerCount = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE dedupe_key LIKE 'app:notice:topic:%'"))[0].n;
    check('start: a second start with nothing said since does nothing (no divider, no post)', again.status === 200 && again.body.data.started === false && again.body.data.message === null
      && dividerCount === 1 && telegramSends().length === sendsBefore + 1, { again: again.body, dividerCount });

    const thread = await call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${s.nova}`, s.keys.ana, { id: s.nova });
    const shown = (thread.body?.data?.messages ?? []) as Loose[];
    check('app: her timeline keeps everything (nothing hidden) and shows the divider once, last', shown.some((m) => m.id === oldAppId) && shown.filter((m) => m.topic).length === 1 && shown[shown.length - 1]?.topic === true, shown.map((m) => `${m.from}:${m.text}`));

    // ── The new topic: what the agent reads ─────────────────────────────
    const newMessage = await call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', s.keys.ana, {
      body: { agent_id: s.nova, text: 'New: what about the train?', quotes: [{ message_id: oldAnswer, excerpt: 'the offsite is on the 9th', note: 'this date' }] },
    });
    const newId = newMessage.body?.data?.message?.id as string;
    const appRead = await readAs(appConversation);
    const appTexts = (appRead.body?.data?.messages ?? []).map((m: Loose) => m.text as string);
    check('context (app): after the divider only, plus the answer her quote points at; the old request stays out', appRead.status === 200
      && appTexts.includes('> Nova wrote:\n> the offsite is on the 9th\nthis date\n\nNew: what about the train?') && appTexts.includes('Old: the offsite is on the 9th') && !appTexts.includes('Old: plan the offsite')
      && !appTexts.some((t: string) => t.startsWith('New topic')), appTexts);
    check('context (app): topic_started_at says where it starts; the old summary reads null', appRead.body?.data?.topic_started_at && appRead.body.data.summary === null, appRead.body?.data);
    const tgRead = await readAs(tgConversation);
    const tgTexts = (tgRead.body?.data?.messages ?? []).map((m: Loose) => m.text as string);
    check('context (Telegram): the same cutoff on another connection: the open request and her unanswered question carry over, the answered one and the divider copy do not',
      tgRead.status === 200 && tgTexts.includes('Old but open: send me the invoice') && tgTexts.includes('Old question: which hotel do you want?')
      && !tgTexts.includes('Old: book the train') && !tgTexts.some((t: string) => t.startsWith('New topic')), tgTexts);
    const viaMessage = await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${newId}`, s.keys.nova, { id: newId });
    const threadTexts = (viaMessage.body?.data?.thread ?? []).map((m: Loose) => m.text as string);
    check('context (thread so far): the message\'s thread starts at the divider, with the quoted answer', viaMessage.status === 200
      && threadTexts.includes('Old: the offsite is on the 9th') && !threadTexts.includes('Old: plan the offsite'), threadTexts);
    const oldMessage = await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${tgOpen}`, s.keys.nova, { id: tgOpen });
    check('context: a message from before the divider, read now, keeps its own topic as context', oldMessage.status === 200
      && (oldMessage.body?.data?.thread ?? []).some((m: Loose) => m.text === 'Old: book the train'), oldMessage.body?.data?.thread);
    // She answers its question from Telegram: then it is no longer open.
    await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_user_id, member_id, agent_id, is_direct, reply_to_id, text)
      VALUES ($1, 'inbound', 'replied', '5001', '5001', $2, $3, true, $4, 'The one by the station')`, [s.telegram, s.ana, s.nova, tgQuestion]);
    const tgAfter = (await readAs(tgConversation)).body?.data?.messages?.map((m: Loose) => m.text) ?? [];
    check('context: a question it started, once answered, still shows as what her reply points at', tgAfter.includes('The one by the station') && tgAfter.includes('Old question: which hotel do you want?'), tgAfter);

    // ── /new in her personal Telegram DM ────────────────────────────────
    const sendsBeforeTg = telegramSends().length;
    const fromTg = await fromTelegram(s.telegram, 's', '/new');
    const resetNow = (await s.q('SELECT context_reset_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [s.ana, s.nova]))[0]?.context_reset_at;
    const recordedCommand = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE text = '/new'"))[0].n;
    check('telegram: /new in her DM starts a topic, posted back to the DM once, the command never recorded', fromTg.status === 200 && fromTg.body?.status === 'topic_started'
      && new Date(resetNow).getTime() > new Date(timeline.context_reset_at).getTime() && telegramSends().length === sendsBeforeTg + 1 && recordedCommand === 0, { fromTg: fromTg.body, recordedCommand });
    const tgAgain = await fromTelegram(s.telegram, 's', '/new');
    const emptyReply = telegramSends().slice(sendsBeforeTg + 1);
    const recordedEmpty = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE text = '/new'"))[0].n;
    check('telegram: /new again with nothing said starts nothing and says so once in her DM', tgAgain.status === 200 && tgAgain.body?.status === 'ignored' && tgAgain.body?.reason === 'topic_empty'
      && emptyReply.length === 1 && emptyReply[0].body?.text === 'Nothing new to start from yet.' && String(emptyReply[0].body?.chat_id) === '5001' && recordedEmpty === 0,
    { body: tgAgain.body, sent: emptyReply.map((c) => c.body) });
    // "new topic" (Slack keeps / for itself): the same as /new in her DM, after something was said.
    await fromTelegram(s.telegram, 's', 'Next: the budget');
    const sendsBeforeWords = telegramSends().length;
    const words = await fromTelegram(s.telegram, 's', 'New topic.');
    const recordedWords = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE text = 'New topic.'"))[0].n;
    check('telegram: "New topic." in her DM starts a topic too, posted back once, never recorded', words.body?.status === 'topic_started'
      && telegramSends().length >= sendsBeforeWords + 1 && recordedWords === 0, { words: words.body, recordedWords });
    const groupNew = await fromTelegram(s.company, 'c', '/new', { id: -300, type: 'supergroup' });
    const groupRows = (await s.q('SELECT count(*)::int AS n FROM pm.chat_messages WHERE connection_id = $1', [s.company]))[0].n;
    check('company channel: /new in a group is ignored (nothing starts, nothing recorded or passed on)', groupNew.status === 200 && groupNew.body?.reason === 'new_topic_dm_only' && groupRows === 0, groupNew.body);

    // ── Who may: people only; MCP the same ──────────────────────────────
    const asAgent = await start(s.keys.finance, s.nova);
    check('refused: an agent\'s key never starts a topic (403 people_only)', asAgent.status === 403 && reason(asAgent) === 'people_only', asAgent.body);
    const mcpStart = PM_TOOLS.find((tool) => tool.name === 'start_app_chat_topic');
    const mcpList = PM_TOOLS.find((tool) => tool.name === 'list_app_chat_topics');
    const viaAgent = mcpStart ? outcomeResult(await mcpStart.run(mcpStart.input.parse({ agent_id: s.nova }) as Record<string, unknown>,
      routeCaller({ key: s.keys.finance, origin: 'http://localhost' }), { memberId: s.finance }), mcpStart.write).structuredContent as Loose : null;
    check('MCP: start_app_chat_topic refuses an agent', JSON.stringify(viaAgent ?? {}).includes('people_only'), viaAgent);
    await call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', s.keys.ana, { body: { agent_id: s.nova, text: 'Third topic opener' } });
    const viaAna = mcpStart ? outcomeResult(await mcpStart.run(mcpStart.input.parse({ agent_id: s.nova }) as Record<string, unknown>,
      routeCaller({ key: s.keys.ana, origin: 'http://localhost' }), { memberId: s.ana }), mcpStart.write).structuredContent as Loose : null;
    check('MCP: start_app_chat_topic starts one for her', JSON.stringify(viaAna ?? {}).includes('"started":true'), viaAna);
    const listed = mcpList ? outcomeResult(await mcpList.run(mcpList.input.parse({ agent_id: s.nova }) as Record<string, unknown>,
      routeCaller({ key: s.keys.ana, origin: 'http://localhost' }), { memberId: s.ana }), mcpList.write).structuredContent as Loose : null;
    const topics = (listed?.data?.topics ?? listed?.topics ?? []) as Loose[];
    check('MCP: list_app_chat_topics lists every topic newest first, each with the first thing said after it', topics.length === 4
      && topics[0].first === null && topics[1].first?.text === 'Third topic opener' && topics[3].first?.text?.startsWith('New: what about the train?'), listed);

    // ── A start that saved its divider but stopped before moving the cutoff ──
    // (a failed write, or a stale schema cache right after a migration): the next start finishes it.
    await call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', s.keys.ana, { body: { agent_id: s.nova, text: 'Fourth topic opener' } });
    const cutoff = (await s.q('SELECT context_reset_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [s.ana, s.nova]))[0]?.context_reset_at;
    const model = (await s.q("SELECT connection_id, conversation_id, text FROM pm.chat_messages WHERE dedupe_key LIKE 'app:notice:topic:%' ORDER BY created_at DESC LIMIT 1"))[0];
    const stranded = (await s.q(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, is_direct, member_id, agent_id, text, dedupe_key, created_at)
      VALUES ($1, 'outbound', 'sent', $2, true, $3, $4, $5, $6, now()) RETURNING created_at`,
      [model.connection_id, model.conversation_id, s.ana, s.nova, model.text, `app:notice:topic:${s.ana}:${s.nova}:${new Date(cutoff).getTime()}`]))[0];
    const resumed = await start(s.keys.ana, s.nova);
    const movedTo = (await s.q('SELECT context_reset_at FROM pm.chat_timelines WHERE member_id = $1 AND agent_id = $2', [s.ana, s.nova]))[0]?.context_reset_at;
    const strandedCount = (await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE dedupe_key = $1", [`app:notice:topic:${s.ana}:${s.nova}:${new Date(cutoff).getTime()}`]))[0].n;
    check('half-finished start: the next start finishes it from the saved divider (cutoff moves, no second divider)', resumed.body?.data?.started === true
      && new Date(movedTo).toISOString() === new Date(stranded.created_at).toISOString() && strandedCount === 1, { resumed: resumed.body, movedTo, stranded });
    const after = await start(s.keys.ana, s.nova);
    check('half-finished start: once finished, another start with nothing said does nothing', after.body?.data?.started === false, after.body);
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`chat topics: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exit(1);
  }
  console.log(`chat topics: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
