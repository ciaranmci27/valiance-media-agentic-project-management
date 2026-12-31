/**
 * What a person meets in their first minutes with a personal assistant, on a
 * disposable database with a stand-in for Telegram (nothing leaves here):
 * - A message sent while the assistant is starting is answered once, kept,
 *   never called unanswered, and reaches the assistant when it is ready.
 * - A link message that could not be sent leaves nothing behind: the next
 *   message gets a new link. Wrong codes still use a link up.
 * - The context pack always names the time zone and the local time, with no
 *   saved style, and says when it had to use the workspace's zone.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-assistant-first-run.ts
 */
import { randomUUID } from 'node:crypto';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows and answers are read field by field
type Loose = any;
const APP = 'https://pm.example.com';
const SECRET = 'a'.repeat(64);

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key',
    NEXT_PUBLIC_APP_URL: APP, APP_ENCRYPTION_KEY: '7'.repeat(64),
  });
  const { chatHttp } = await import('../src/lib/chat/providers/adapter');
  const realFetch = chatHttp.fetch;
  let sent: { chat: string; text: string }[] = [];
  let telegramDown = false;
  chatHttp.fetch = async (input, init) => {
    const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
    if (!String(input).endsWith('/sendMessage')) return json({ ok: true, result: true });
    if (telegramDown) return json({ ok: false, error_code: 400, description: 'Bad Request: message could not be sent' });
    const body = JSON.parse(String(init?.body ?? '{}'));
    sent.push({ chat: String(body.chat_id), text: String(body.text) });
    return json({ ok: true, result: { message_id: sent.length } });
  };
  try {
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { sealCredentials } = await import('../src/lib/chat/connections');
    const { handleChatInbound } = await import('../src/lib/chat/inbound');
    const { sendAppMessage } = await import('../src/lib/chat/app');
    const { listAssistantMessages } = await import('../src/lib/chat/messages');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { confirmLinkRequest, LINK_CODE_MAX_MISSES } = await import('../src/lib/api/identities');
    const { buildContextPack, renderContextPack } = await import('../src/lib/api/agent-context');
    const service = getServiceClient();
    const q = async <T = Loose>(sql: string, values: unknown[] = []) => {
      await db.exec('RESET ROLE');
      return (await db.query<T>(sql, values)).rows;
    };
    await q('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
    await q('UPDATE pm.workspace_modules SET enabled = true');
    await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled = true');
    const member = async (name: string, role: string, zone: string | null = null, delegateOf: string | null = null) => (await q<{ id: string }>(
      `INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ($1, $2, $3, $4) RETURNING id`,
      [name, `${name.toLowerCase().replace(/[^a-z]+/g, '.')}@example.com`, role, delegateOf]).then(async (rows) => {
      if (zone) await q('UPDATE pm.team_members SET timezone = $1 WHERE id = $2', [zone, rows[0].id]);
      return rows;
    }))[0].id;
    const owner = await member('Olivia', 'owner', 'Europe/London');
    const ben = await member('Ben', 'member', 'America/Phoenix');
    const nova = await member('Nova', 'agent', null, ben);

    const connection = async (kind: string, name: string) => {
      const id = randomUUID();
      await q('INSERT INTO pm.chat_connections (id, provider, display_name, credentials, kind) VALUES ($1, $2, $3, $4, $5)',
        [id, 'telegram', name, sealCredentials(id, { bot_token: '1:x', secret_token: SECRET }), kind]);
      return id;
    };
    const personalBot = await connection('personal', 'Assistants');
    const companyBot = await connection('company', 'Company');
    let update = 1000;
    const say = async (from: number, text: string, bot = personalBot) => {
      update += 1;
      return handleChatInbound(service, bot, {
        headers: new Headers({ 'x-telegram-bot-api-secret-token': SECRET }),
        body: JSON.stringify({ update_id: update, message: { message_id: update, from: { id: from }, chat: { id: from, type: 'private' }, text } }),
      }, APP) as Promise<{ status: number; body: Loose }>;
    };
    const link = (memberId: string, id: number) => q(
      "INSERT INTO pm.member_identities (member_id, provider, external_id, verified_at, verified_method) VALUES ($1, 'telegram', $2, now(), 'link')", [memberId, String(id)]);
    const key = (memberId: string) => q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, '{tasks.read}', 'scoped')`, [randomUUID(), memberId]);

    // ── Starting ──────────────────────────────────────────────────────
    await link(ben, 501);
    const first = await say(501, 'What is due today?');
    check('starting: the bot answers at once, with the name and what happens next', sent.length === 1
      && /Nova is still starting/.test(sent[0].text) && /answer/.test(sent[0].text), sent);
    const second = await say(501, 'Hello?');
    check('starting: a second message gets no second line', sent.length === 1 && second.status === 200, sent);
    const benAccess = (await resolveMemberAccess(service, ben))!;
    const inApp = await sendAppMessage(service, { id: ben, access: benAccess, channel: 'app' }, { agent_id: nova, text: 'From the app' } as Loose);
    check('starting: the app keeps a message too, and adds no line of its own', inApp.delivery === 'held' && inApp.message.hold === 'held' && inApp.notice === null, inApp);
    await q("UPDATE pm.chat_messages SET created_at = created_at - interval '5 minutes' WHERE direction = 'inbound'");
    const marked = await q('SELECT id FROM pm.mark_unanswered_chat(200)');
    check('starting: a long start is never called unanswered', marked.length === 0, marked);
    await key(nova);
    const access = (await resolveMemberAccess(service, nova))!;
    const waiting = await listAssistantMessages(service, { memberId: nova, access, scopes: [], personalOnly: false } as Loose, { status: 'pending', limit: 50 });
    check('starting: once it is ready it gets every message, oldest first', waiting.messages.map((m) => m.id).join() === [first.body.id, second.body.id, inApp.message.id].join(),
      { got: waiting.messages.map((m) => m.text), first: first.body, second: second.body });
    sent = [];
    const ready = await say(501, 'And tomorrow?');
    check('ready: a message goes straight to it, with no line from the app', ready.body.status === 'pending' && sent.length === 0, { body: ready.body, sent });

    const desk = await member('Desk', 'agent');
    await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.act_for', 'api', 'allow')", [desk]);
    await q('INSERT INTO pm.chat_connection_agents (connection_id, agent_id, is_default) VALUES ($1, $2, true)', [companyBot, desk]);
    sent = [];
    const company = await say(501, 'Are you there?', companyBot);
    check('starting: a company agent says so too, and keeps the message', sent.length === 1 && /Desk is still starting/.test(sent[0].text) && company.body.held === true, { sent, body: company.body });

    // ── The link message ──────────────────────────────────────────────
    sent = [];
    const open = (id: number) => q<{ id: string }>('SELECT id FROM pm.identity_link_requests WHERE external_id = $1 AND consumed_at IS NULL AND expires_at > now()', [String(id)]);
    for (const bot of [personalBot, companyBot]) {
      const stranger = bot === personalBot ? 601 : 602;
      sent = [];
      telegramDown = true;
      await say(stranger, 'hi', bot);
      telegramDown = false;
      check('link: one that could not be sent does not stay open', (await open(stranger)).length === 0);
      await say(stranger, 'hi again', bot);
      check('link: the next message gets a new link and code, no waiting', sent.length === 1 && /\/link\/pl_/.test(sent[0].text) && /type this code/.test(sent[0].text)
        && (await open(stranger)).length === 1, sent);
      await say(stranger, 'and again', bot);
      check('link: one that arrived is not sent twice', sent.length === 2 && /sent you a link/.test(sent[1].text) && (await open(stranger)).length === 1, sent);
    }
    const token = /\/link\/(pl_[a-f0-9]+)/.exec(sent[0]?.text ?? '')?.[1] ?? '';
    const outcomes: string[] = [];
    for (let i = 0; i < LINK_CODE_MAX_MISSES; i++) {
      outcomes.push(await confirmLinkRequest(service, token, { id: owner, role: 'owner' }, '0000').then(() => 'linked', (error) => error.details?.reason ?? String(error)));
    }
    check('link: wrong codes still count, and the last one uses the link up', outcomes.slice(0, -1).every((o) => o === 'code_wrong') && outcomes.at(-1) === 'link_used'
      && (await open(602)).length === 0, outcomes);

    // ── The clock ─────────────────────────────────────────────────────
    const packFor = async (id: string) => {
      const viewer = { memberId: id, access: (await resolveMemberAccess(service, id))!, scopes: ['tasks.read'] };
      return buildContextPack(service, viewer, { memberId: id, key: { id: null, name: null, scopes: ['tasks.read'], readOnly: false, source: 'this_key' }, mode: 'self' });
    };
    const localNow = (zone: string) => new Date().toLocaleDateString('en-US', { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
    const plain = await packFor(nova);
    check('clock: a new assistant with no saved style knows its person\'s zone and the local time', plain.clock?.timezone === 'America/Phoenix'
      && plain.clock.says.includes('Ben') && plain.clock.says.includes(localNow('America/Phoenix')) && !plain.profile, plain.clock);
    check('clock: the Markdown says it too', renderContextPack(plain).includes(plain.clock?.says ?? 'missing'));
    const offset = (Date.parse(`${plain.clock?.local_time}Z`) - Date.now()) / 3_600_000;
    check('clock: the local time is the zone\'s own', Math.abs(offset + 7) < 0.1, plain.clock);
    await q(`INSERT INTO pm.assistant_preferences (agent_id, updated_by, writing_style) VALUES ($1, $2, '{"preset":"custom","tone":"warm","length":"short","initiative":"respond","decisions":"ask","emailTone":"match","emailLength":"match","greeting":"","signature":"","avoid":"","example":""}')`, [nova, ben]);
    // Changing the zone marks it as set (a trigger), so the flag is cleared after.
    await q("UPDATE pm.team_members SET timezone = 'UTC' WHERE id = $1", [ben]);
    await q('UPDATE pm.team_members SET timezone_set = false WHERE id = $1', [ben]);
    const unset = await packFor(nova);
    check('clock: a person who set no zone gets the workspace\'s, said as such', unset.clock?.timezone === 'Europe/London' && /has not set a time zone/.test(unset.clock.says), unset.clock);
    check('clock: a saved style never names another zone', !!unset.profile && unset.profile.says.some((line) => line.includes('"Europe/London"')) && !unset.profile.says.some((line) => line.includes('"UTC"')), unset.profile);
    await q("UPDATE pm.team_members SET timezone = 'UTC', timezone_set = true WHERE id = $1", [ben]);
    check('clock: UTC on purpose stays UTC', (await packFor(nova)).clock?.timezone === 'UTC');
    check('clock: a company agent uses the workspace\'s', (await packFor(desk)).clock?.timezone === 'Europe/London');
  } finally {
    chatHttp.fetch = realFetch;
    await server.close();
    await db.close();
  }
  if (failures.length) {
    console.error(`assistant-first-run: ${failures.length} failed, ${passed} passed`);
    for (const f of failures) console.error(`  FAIL ${f}`);
    process.exit(1);
  }
  console.log(`assistant-first-run: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
