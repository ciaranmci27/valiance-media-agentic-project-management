/**
 * Chat bots that stopped receiving messages (lib/chat/health.ts,
 * 20261229202855_chat_bot_health.sql), with the real code over an in-memory
 * database and made-up providers:
 *
 * - Each provider's answer is read for what it says: a healthy bot, a webhook
 *   that is gone or elsewhere, a refused token, failing deliveries. A quiet
 *   bot, an old error, a rate limit or a provider that is down is no problem.
 * - One notice per outage, told at the second check that finds it. One bad
 *   check says nothing, recovery clears everything, the next outage is told.
 * - A slow provider never holds up another bot, and nothing a provider said
 *   (or a token) reaches a row, a log or a notice.
 * - Each person reads the bots of the agents they see; only the people told
 *   get the banner.
 *
 *   npm run -s test:chat-health
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chatBotNotice } from '../src/lib/agent-setup-notice';
import { CHAT_PROBLEMS, chatBotName, chatProblemFix, chatProblemLine, type ChatTrouble } from '../src/lib/agent-trouble';
import { chatConnectionHealth } from '../src/lib/chat/types';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Loose = any;

const MINUTE = 60_000;
const SECRET = 'AAsecretsecretsecretsecretsecretsecret';
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

function wordChecks() {
  for (const provider of ['telegram', 'slack', 'discord']) {
    for (const problem of CHAT_PROBLEMS) {
      const [line, fix, ask] = [chatProblemLine(problem, provider, 'Label'), chatProblemFix(problem, provider, true), chatProblemFix(problem, provider, false)];
      check(`words: ${provider} ${problem} says what and what to do`, line.endsWith('.') && fix.endsWith('.') && fix !== ask, { line, fix });
    }
  }
  const bot: ChatTrouble = { connection_id: 'c1', provider: 'telegram', provider_label: 'Telegram', display_name: 'Nova', bot_handle: '@nova_bot', problem: 'token_refused', since: '2026-12-29T10:00:00Z', agent_ids: ['a1'], mine: true };
  check('words: a bot by its handle, a Slack app by its name', chatBotName(bot) === 'Telegram bot @nova_bot'
    && chatBotName({ provider: 'slack', provider_label: 'Slack', display_name: 'Acme', bot_handle: 'acme' }) === 'Slack app Acme');
  const banner = chatBotNotice([bot], true, '/projects', null, null);
  check('banner: names the bot and why, and links an Owner to its row', banner?.message === 'Telegram bot @nova_bot isn’t receiving messages. Telegram no longer accepts its token.'
    && banner.href === '/ai?tab=setup#chat-connections', banner);
  check('banner: not where the reason already shows, and a person is sent to their assistant', !chatBotNotice([bot], true, '/ai', 'setup', null)
    && chatBotNotice([bot], false, '/ai', 'setup', null)?.href === '/ai?tab=assistant' && !chatBotNotice([bot], false, '/ai', 'assistant', null));
  check('banner: dismissing one outage keeps it away, the next one returns', !chatBotNotice([bot], true, '/', null, banner!.since)
    && !!chatBotNotice([{ ...bot, since: '2026-12-30T10:00:00Z' }], true, '/', null, banner!.since));
  check('banner: only for the people who were told; two bots are counted', !chatBotNotice([{ ...bot, mine: false }], true, '/', null, null) && !chatBotNotice([], true, '/', null, null)
    && chatBotNotice([bot, { ...bot, connection_id: 'c2' }], true, '/', null, null)?.message === '2 chat bots aren’t receiving messages.');
  const row = { enabled: true, kind: 'company' as const, agents: [{ id: 'a', name: 'A', is_default: true }], last_inbound_at: new Date().toISOString(), last_refused_at: null };
  check('row: a problem reads Not receiving, unless it is switched off', chatConnectionHealth({ ...row, problem: { kind: 'webhook_gone', since: bot.since } }) === 'not_receiving'
    && chatConnectionHealth({ ...row, problem: null }) === 'connected' && chatConnectionHealth({ ...row, enabled: false, problem: { kind: 'webhook_gone', since: bot.since } }) === 'off');
}

async function adapterChecks() {
  const { chatAdapter, chatHttp } = await import('../src/lib/chat/providers');
  const real = chatHttp.fetch;
  const now = Date.now();
  const ask = async (provider: string, answer: Response | Error, heardAt: number | null = now - 60 * MINUTE) => {
    chatHttp.fetch = async () => { if (answer instanceof Error) throw answer; return answer; };
    return chatAdapter(provider)!.checkReceiving({ bot_token: `123456:${SECRET}` }, { inboundPath: '/api/chat/inbound/c1', heardAt, now })
      .catch((error: Loose) => `error:${error.code}${String(error.message).includes(SECRET) ? ':LEAK' : ''}`);
  };
  const hook = (result: Loose) => json({ ok: true, result: { url: 'https://pm.example.com/api/chat/inbound/c1', pending_update_count: 0, ...result } });
  const seconds = (minutesAgo: number) => Math.floor((now - minutesAgo * MINUTE) / 1000);
  try {
    const cases: [string, string, Response | Error, unknown, (number | null)?][] = [
      ['a webhook that points here is fine', 'telegram', hook({}), null],
      ['the app may answer at another host', 'telegram', hook({ url: 'https://old.example.com/api/chat/inbound/c1' }), null],
      ['no webhook is gone', 'telegram', hook({ url: '' }), 'webhook_gone'],
      ['another address took it over', 'telegram', hook({ url: 'https://other.example.com/hook' }), 'webhook_elsewhere'],
      ['another connection of ours is elsewhere too', 'telegram', hook({ url: 'https://pm.example.com/api/chat/inbound/c2' }), 'webhook_elsewhere'],
      ['messages wait and the last delivery failed', 'telegram', hook({ pending_update_count: 2, last_error_date: seconds(5) }), 'delivery_failing'],
      ['a failure with nothing waiting is over', 'telegram', hook({ last_error_date: seconds(5) }), null],
      ['messages waiting without a failure are on their way', 'telegram', hook({ pending_update_count: 2 }), null],
      ['an old failure says nothing', 'telegram', hook({ pending_update_count: 2, last_error_date: seconds(180) }), null, null],
      ['a message that got through since ends a failure', 'telegram', hook({ pending_update_count: 1, last_error_date: seconds(5) }), null, now - MINUTE],
      ['a revoked token', 'telegram', json({ ok: false, error_code: 401, description: 'Unauthorized' }, 401), 'token_refused'],
      ['a rate limit says nothing', 'telegram', json({ ok: false, error_code: 429, description: 'Too Many Requests' }, 429), 'error:429'],
      ['a provider that is down says nothing', 'telegram', new Error('ECONNRESET'), 'error:network'],
      ['a token that works', 'slack', json({ ok: true }), null],
      ['a revoked token', 'slack', json({ ok: false, error: 'token_revoked' }), 'token_refused'],
      ['a removed app', 'slack', json({ ok: false, error: 'account_inactive' }), 'token_refused'],
      ['its own trouble says nothing', 'slack', json({ ok: false, error: 'internal_error' }), 'error:internal_error'],
      ['a token that works', 'discord', json({ id: '1', bot: true }), null],
      ['a reset token', 'discord', json({ message: '401: Unauthorized' }, 401), 'token_refused'],
      ['a server error says nothing', 'discord', json({ message: 'oops' }, 502), 'error:http_502'],
    ];
    for (const [label, provider, answer, want, heardAt] of cases) {
      const got = await ask(provider, answer, heardAt);
      check(`${provider}: ${label}`, got === want, { got, want });
    }
  } finally {
    chatHttp.fetch = real;
  }
}

async function serverChecks() {
  const db = await createFullSchemaDatabase();
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => { await db.exec('RESET ROLE'); return (await db.query<T>(sql, params)).rows; };
  const person = async (name: string, role: string) => {
    const user = randomUUID();
    await q('INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object(\'display_name\', $3::text))', [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  const olivia = await person('Olivia', 'owner');
  const omar = await person('Omar', 'owner');
  const dana = await person('Dana', 'member');
  const milo = await person('Milo', 'member');
  const gina = await person('Gina', 'guest');
  const agent = async (name: string, delegateOf: string | null = null) => (await q<{ id: string }>(
    "INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ($1, $2, 'agent', $3, $4) RETURNING id",
    [name, `${name.toLowerCase()}@agents.example.com`, delegateOf, delegateOf ? 'personal-assistant' : null]))[0].id;
  const ops = await agent('Ops');
  const danas = await agent('Danabot', dana);
  await agent('Milobot', milo);

  const server = await startFakePostgrest(db);
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key',
    APP_ENCRYPTION_KEY: randomBytes(32).toString('hex'), WEBHOOK_SCHEDULER_ENABLED: 'true', WEBHOOK_SCHEDULER_SECRET: 's'.repeat(40),
  });
  const { chatHttp } = await import('../src/lib/chat/providers');
  const realFetch = chatHttp.fetch;
  const logged: string[] = [];
  const [warn, error] = [console.warn, console.error];
  console.warn = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  console.error = (...args: unknown[]) => { logged.push(args.map(String).join(' ')); };
  try {
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { deleteChatConnection, listChatConnections, sealCredentials, updateChatConnection } = await import('../src/lib/chat/connections');
    const { chatTroublesView, checkChatConnections } = await import('../src/lib/chat/health');
    const service = createPmClient(server.url, 'fake-service-key');
    const accessOf = async (id: string) => (await resolveMemberAccess(service, id))!;

    const connect = async (provider: string, kind: 'company' | 'personal', name: string, token: string, by = olivia) => {
      const id = randomUUID();
      await q(`INSERT INTO pm.chat_connections (id, provider, external_workspace_id, external_bot_id, display_name, bot_handle, credentials, kind, created_by, last_inbound_at)
        VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8, now() - interval '20 days')`,
      [id, provider, token.split(':')[0], name, `@${name.toLowerCase()}_bot`, sealCredentials(id, { bot_token: token, secret_token: 'x', signing_secret: 'x', relay_secret: 'x' }), kind, by]);
      return id;
    };
    const company = await connect('telegram', 'company', 'Acme', `111111:${SECRET}`);
    const slow = await connect('telegram', 'company', 'Slow', `222222:${SECRET}`);
    const personal = await connect('telegram', 'personal', 'Nova', `333333:${SECRET}`);
    await q('INSERT INTO pm.chat_connection_agents (connection_id, agent_id, is_default) VALUES ($1, $2, true)', [company, ops]);
    // Dana and Milo linked Telegram; only Dana ever wrote to the personal bot. Milo writes to the company one.
    for (const [member, external] of [[dana, '501'], [milo, '502']]) {
      await q("INSERT INTO pm.member_identities (member_id, provider, external_id, verified_at, verified_method) VALUES ($1, 'telegram', $2, now(), 'link')", [member, external]);
    }
    for (const [connection, external] of [[personal, '501'], [company, '502']]) {
      await q("INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_user_id, text, is_direct) VALUES ($1, 'inbound', 'unrouted', $2, $2, 'hi', true)", [connection, external]);
    }

    // The providers: a healthy answer for every bot, unless a test says otherwise.
    const here = (id: string) => ({ ok: true, result: { url: `https://pm.example.com/api/chat/inbound/${id}`, pending_update_count: 0 } });
    const idOf: Record<string, string> = { 111111: company, 222222: slow, 333333: personal };
    let answers: Record<string, () => Promise<Response>> = {};
    let calls = 0;
    chatHttp.fetch = async (input) => {
      calls += 1;
      const bot = /bot(\d+):/.exec(String(input))?.[1] ?? '';
      return answers[bot]?.() ?? json(String(input).includes('getWebhookInfo') ? here(idOf[bot]) : { ok: true, result: { id: Number(bot), username: 'acme_bot', first_name: 'Acme' } });
    };
    const refusedToken = async () => json({ ok: false, error_code: 401, description: `Unauthorized: bot${SECRET}` }, 401);
    const gone = async () => json({ ok: true, result: { url: '' } });
    const elsewhere = async () => json({ ok: true, result: { url: `https://other.example.com/${SECRET}`, pending_update_count: 0 } });

    let clock = Date.now() - 48 * 60 * MINUTE;
    const next = (minutes = 15) => { clock += minutes * MINUTE; return checkChatConnections(service, { now: new Date(clock), timeoutMs: 300 }); };
    const notices = (id: string) => q("SELECT user_id, title, message, link, category, is_read, done_at FROM pm.team_member_notifications WHERE entity_id = $1 ORDER BY user_id", [`${id}:chat`]);
    const open = async (id: string) => (await notices(id)).filter((n: Loose) => !n.done_at);
    const view = async (id: string) => (await chatTroublesView(service, await accessOf(id), id)).bots;
    const rowProblem = async (id: string) => (await listChatConnections(service, await accessOf(olivia), 'https://pm.example.com')).find((c) => c.id === id);

    // Healthy, and quiet for 20 days.
    const first = await next();
    await next();
    check('healthy: quiet bots that work are checked and never told', first.checked === 3 && first.failing === 0 && (await view(olivia)).length === 0
      && (await rowProblem(company))?.problem === null && (await notices(company)).length === 0, first);

    // One bad check, then fine.
    answers = { 111111: gone };
    await next();
    check('one bad check: nothing shows, nobody is told', (await notices(company)).length === 0 && (await view(olivia)).length === 0);
    answers = {};
    await next();
    answers = { 111111: gone };
    await next();
    check('one bad check: a later one starts over', (await notices(company)).length === 0);

    // Checks a moment apart are one check.
    await next(1);
    check('two runs a minute apart are not two checks', (await notices(company)).length === 0);
    const second = await next();
    const told = await open(company);
    check('second check: every Owner is told once, with the reason, the fix and where', second.told === 1 && told.length === 2 && [olivia, omar].every((id) => told.some((n: Loose) => n.user_id === id))
      && told[0].title === 'Telegram bot @acme_bot stopped receiving messages' && told[0].message.startsWith('Telegram no longer sends its messages here. Choose Replace token')
      && told[0].link === '/ai?tab=setup#chat-connections' && told[0].category === 'agent_offline', { second, told });
    const row = await rowProblem(company);
    check('second check: its row in setup reads Not receiving, with the reason', row?.problem?.kind === 'webhook_gone' && chatConnectionHealth(row) === 'not_receiving', row?.problem);
    await q("UPDATE pm.team_member_notifications SET is_read = true WHERE entity_id = $1", [`${company}:chat`]);
    answers = { 111111: elsewhere };
    const third = await next();
    await Promise.all([next(), next(0)]);
    check('still failing, for another reason: the reason follows, nobody is told again', third.told === 0 && (await notices(company)).length === 2 && (await open(company)).every((n: Loose) => n.is_read)
      && (await view(olivia))[0]?.problem === 'webhook_elsewhere');

    // A provider that does not answer neither ends an outage nor starts one.
    answers = { 111111: async () => { throw new Error('ECONNRESET'); }, 222222: () => new Promise<Response>(() => undefined) };
    // Two runs, each told to wait 300 ms: with the app's own 8 s they would take 16.
    const at = Date.now();
    const timedOut = await next();
    await next();
    check('timeout: a provider that never answers is no problem, and holds nobody up', timedOut.unknown === 2 && timedOut.checked === 3 && Date.now() - at < 15_000
      && (await notices(slow)).length === 0 && (await view(olivia)).length === 1, { timedOut, ms: Date.now() - at });

    // Who may see it.
    const company4 = async (id: string) => (await view(id)).find((bot) => bot.connection_id === company);
    check('who: Owners get the banner, a member the reason on the agent\'s page only, a guest nothing', (await company4(omar))?.mine === true && (await company4(dana))?.mine === false
      && (await company4(dana))?.agent_ids.join() === ops && !(await company4(gina)));

    // Works again.
    answers = {};
    await next();
    check('recovery: the banner, the reason and the notice are gone', (await view(olivia)).length === 0 && (await rowProblem(company))?.problem === null && (await open(company)).length === 0);

    // A second outage.
    answers = { 111111: refusedToken };
    await next();
    check('second outage: again nothing at its first check', (await open(company)).length === 0);
    await next();
    const again = await open(company);
    check('second outage: told again, once each', again.length === 2 && again.every((n: Loose) => !n.is_read && n.message.startsWith('Telegram no longer accepts its token.')), again);

    // An Owner replaces the token: it clears at once, without waiting for a check.
    answers = {};
    await updateChatConnection(service, await accessOf(olivia), olivia, company, { bot_token: `111111:${SECRET}` }, 'https://pm.example.com');
    check('fixed by an Owner: cleared at once', (await view(olivia)).length === 0 && (await open(company)).length === 0 && (await rowProblem(company))?.problem === null);

    // Two runs at the same time tell once.
    answers = { 111111: gone };
    await next();
    clock += 15 * MINUTE;
    const both = await Promise.all([next(0), next(0)]);
    check('two runs at once: one tells', both[0].told + both[1].told === 1 && (await open(company)).length === 2, both);
    // Heard from since that check: it works, whatever the check said.
    await q('UPDATE pm.chat_connections SET last_inbound_at = $2 WHERE id = $1', [company, new Date(clock + MINUTE).toISOString()]);
    check('a message that arrives after the check clears it at once', (await view(olivia)).length === 0 && (await rowProblem(company))?.problem === null);
    await q("UPDATE pm.chat_connections SET last_inbound_at = now() - interval '20 days' WHERE id = $1", [company]);
    await updateChatConnection(service, await accessOf(olivia), olivia, company, { enabled: false }, 'https://pm.example.com');
    const callsBefore = calls;
    const off = await next();
    check('switched off: over, and no longer checked', off.checked === 2 && calls === callsBefore + 2 && (await open(company)).length === 0 && (await view(olivia)).length === 0, off);

    // One request refused here, on a bot nobody wrote to since. Telegram says itself whether its messages arrive.
    await q('UPDATE pm.chat_connections SET last_refused_at = now() WHERE id = $1', [slow]);
    await next();
    await next();
    check('Telegram: a stray refused request is no outage while Telegram delivers', (await notices(slow)).length === 0 && !(await view(olivia)).some((bot) => bot.connection_id === slow));
    answers = { 222222: async () => json({ ok: true, result: { url: `https://pm.example.com/api/chat/inbound/${slow}`, pending_update_count: 1, last_error_date: Math.floor(clock / 1000) } }) };
    await q("UPDATE pm.chat_connections SET last_inbound_at = $2 WHERE id = $1", [slow, new Date(clock - 60 * MINUTE).toISOString()]);
    await next();
    await next();
    check('Telegram: refused requests name why it cannot deliver', (await view(olivia)).find((bot) => bot.connection_id === slow)?.problem === 'requests_refused', await view(olivia));
    await q('UPDATE pm.chat_connections SET last_refused_at = NULL WHERE id = $1', [slow]);
    answers = {};
    await next();

    // The personal bot: its own people and the Owner who connected it.
    answers = { 333333: refusedToken };
    await next();
    await next();
    const own = await open(personal);
    check('personal: told to the person who uses it and the Owner who connected it, nobody else', own.map((n: Loose) => n.user_id).sort().join() === [dana, olivia].sort().join(), own);
    const danas4 = own.find((n: Loose) => n.user_id === dana);
    check('personal: a person is asked to find an Owner, on their assistant\'s page', danas4?.message.endsWith('Ask an Owner to fix it.') && danas4.link === '/ai?tab=assistant', danas4);
    const [forDana, forOlivia, forOmar, forMilo] = [await view(dana), await view(olivia), await view(omar), await view(milo)];
    check('personal: who sees it', forDana[0]?.mine === true && forDana[0].agent_ids.join() === danas && forOlivia[0]?.mine === true
      && forOmar[0]?.mine === false && forOmar[0].agent_ids.join() === danas && forMilo.length === 0, { forDana, forOlivia, forOmar, forMilo });
    await deleteChatConnection(service, await accessOf(olivia), olivia, personal);
    check('removed: its notice is done and nothing is left', (await open(personal)).length === 0 && (await view(dana)).length === 0);

    // What the app hears itself: Slack's refused requests, a silent relay. A bot still being connected has not stopped.
    answers = {};
    const slack = await connect('slack', 'company', 'Team', 'xoxb-111');
    const discord = await connect('discord', 'company', 'Crew', 'discord-token');
    const setup = await connect('slack', 'personal', 'New', 'xoxb-222');
    await q('UPDATE pm.chat_connections SET last_refused_at = now() WHERE id = ANY($1)', [[slack, setup]]);
    await q('UPDATE pm.chat_connections SET last_inbound_at = NULL WHERE id = $1', [setup]);
    await q("UPDATE pm.chat_connections SET relay_seen_at = now() - interval '5 days' WHERE id = $1", [discord]);
    answers = { '': async () => json({ ok: true, id: '1', bot: true }) };
    await next();
    await next();
    const heard = new Map((await view(olivia)).map((bot) => [bot.connection_id, bot.problem]));
    check('heard: refused requests and a silent relay are told, a bot still being set up is not', heard.get(slack) === 'requests_refused' && heard.get(discord) === 'relay_silent' && !heard.has(setup)
      && (await open(setup)).length === 0, [...heard]);

    const stored = JSON.stringify([await q('SELECT * FROM pm.chat_connection_health'), await q('SELECT * FROM pm.team_member_notifications'), logged]);
    check('nothing a provider said, and no token, is stored, told or logged', !stored.includes(SECRET) && logged.length > 0 && !stored.includes('other.example.com'), logged.slice(0, 5));

    // The door, the module and the schedule.
    const route = await import('../src/app/api/internal/chat/health/route');
    const post = (authorization?: string) => route.POST(new Request('http://localhost/api/internal/chat/health', { method: 'POST', headers: authorization ? { authorization } : {} }));
    const [bare, wrong, right] = [await post(), await post(`Bearer ${'t'.repeat(40)}`), await post(`Bearer ${'s'.repeat(40)}`)];
    check('route: the scheduler\'s secret only', bare.status === 401 && wrong.status === 401 && right.status === 200, [bare.status, wrong.status, right.status]);
    const kick = async () => (await q('SELECT pm.chat_health_kick()::text AS k'))[0].k;
    const before = await kick();
    await q("INSERT INTO vault.decrypted_secrets (name, decrypted_secret) VALUES ('pm_webhook_scheduler_url', 'https://pm.example.com'), ('pm_webhook_scheduler_secret', 'x')");
    check('kick: calls the app once its scheduler is set up', before === null && await kick() === '1');
    await q("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'agents'");
    const callsOff = calls;
    check('module off: nothing is checked, nor kicked', (await next()).checked === 0 && calls === callsOff && await kick() === null);
    await q("UPDATE pm.workspace_modules SET enabled = true WHERE module_id = 'agents'");
    const grants = (await q(`SELECT has_table_privilege('authenticated', 'pm.chat_connection_health', 'SELECT') AS t, has_function_privilege('authenticated', 'pm.chat_connection_people(uuid)', 'EXECUTE') AS p,
      has_function_privilege('service_role', 'pm.chat_health_kick()', 'EXECUTE') AS k`))[0];
    check('grants: the server\'s only', !grants.t && !grants.p && !grants.k, grants);

    // The migration runs twice over a live database; before it, everything stays quiet.
    const dir = join(__dirname, '..', 'supabase', 'migrations');
    const migration = readFileSync(join(dir, readdirSync(dir).find((file) => file.endsWith('_chat_bot_health.sql'))!), 'utf8');
    await db.exec('RESET ROLE');
    await db.exec(`BEGIN; ${migration} COMMIT; BEGIN; ${migration} COMMIT;`);
    check('migration: running it again keeps what was found', (await q('SELECT count(*)::int AS n FROM pm.chat_connection_health'))[0].n > 0);
    await db.exec('DROP TABLE pm.chat_connection_health');
    const callsOld = calls;
    const old = await next();
    await updateChatConnection(service, await accessOf(olivia), olivia, slack, { enabled: false }, 'https://pm.example.com');
    check('before the migration: no provider is asked, and every screen reads as before', old.checked === 0 && calls === callsOld && (await view(olivia)).length === 0
      && (await rowProblem(slack))?.problem === null, old);
  } finally {
    Object.assign(console, { warn, error });
    chatHttp.fetch = realFetch;
    await server.close();
    await db.close();
  }
}

async function main() {
  wordChecks();
  await adapterChecks();
  await serverChecks();
  if (failures.length) {
    console.error(`${failures.length} failed:\n- ${failures.join('\n- ')}`);
    process.exit(1);
  }
  console.log(`chat health: ${passed} passed`);
}
void main().catch((error) => { console.error(error); process.exit(1); });
