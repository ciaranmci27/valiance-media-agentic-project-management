/**
 * "Agent is working" in chat (lib/chat/working.ts), through the real v1
 * routes (withApi, supabase-js, a fake PostgREST over PGlite) and MCP, with
 * every provider call stubbed (chatHttp.fetch):
 * - Telegram: a claim sends one sendChatAction typing to the request's chat
 *   (and topic); an extend sends one; the typing route sends one; a second
 *   call within 3 seconds is skipped (sent false, rate_limited).
 * - Discord: POST /channels/{id}/typing, in the thread when there is one.
 * - Slack: no typing (not_supported); an :eyes: reaction on claim, swapped
 *   for a tick on reply, removed on handled and release; a token without
 *   reactions:write fails nothing.
 * - A provider failure never fails a claim, extend, reply or handled.
 * - An agent with nothing routed there is refused (404); someone else's
 *   lease is 409 claimed_by_other; an answered conversation 409 message_done.
 *
 *   npm run -s test:chat-typing
 */
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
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
/**
 * Work a route queues with after() (the working signal): held until
 * flushAfter, so each call's provider requests are counted with that call
 * however slowly they run, never with the next one.
 */
const afterQueue: (() => unknown)[] = [];
function installAfter() {
  const nextServer = createRequire(__filename)('next/server') as { after: (work: () => unknown) => void };
  nextServer.after = (work) => { afterQueue.push(work); };
}
async function flushAfter(): Promise<void> {
  while (afterQueue.length) await afterQueue.shift()!();
}

const APP_KEY = 'e'.repeat(64);
const AGENT_SCOPES = ['notifications.manage_own', 'projects.read', 'tasks.read'];
const TG_CHAT = '-1001234567890';
const DISCORD_CHANNEL = '111111111111111111';
const DISCORD_THREAD = '222222222222222222';
const SLACK_CHANNEL = 'C0TYPING1';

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
  const builder = await member('Builder', 'agent');
  const scout = await member('Scout', 'agent');
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const keys = { builder: await key(builder, AGENT_SCOPES), scout: await key(scout, AGENT_SCOPES) };
  const { sealCredentials } = await import('../src/lib/chat/connections');
  const connection = async (provider: string, workspace: string, credentials: Record<string, string>) => {
    const id = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ($1, $2, $1, 'pm1:pending', 'company') RETURNING id", [provider, workspace]))[0].id;
    await q('UPDATE pm.chat_connections SET credentials = $2 WHERE id = $1', [id, sealCredentials(id, credentials)]);
    return id;
  };
  const telegram = await connection('telegram', '777', { bot_token: 'TG-TOKEN', secret_token: 's', buttons: '1' });
  const discord = await connection('discord', 'G1', { bot_token: 'DC-TOKEN', relay_secret: 'r' });
  const slack = await connection('slack', 'T1', { bot_token: 'xoxb-SLACK', signing_secret: 'x' });
  const message = async (connectionId: string, agent: string, fields: { conversation: string; external: string; thread?: string | null; direct?: boolean }) => {
    const id = (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_message_id, thread_id, is_direct, agent_id, text, is_request)
      VALUES ($1, 'inbound', 'pending', $2, $3, $4, $5, $6, 'Can you check the invoice?', true) RETURNING id`,
    [connectionId, fields.conversation, fields.external, fields.thread ?? null, fields.direct ?? false, agent]))[0].id;
    const conv = (await q<{ chat_conversation_id: string }>('SELECT chat_conversation_id FROM pm.chat_messages WHERE id = $1', [id]))[0].chat_conversation_id;
    return { id, conv };
  };
  return { q, builder, scout, keys, telegram, discord, slack, message };
}

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db);
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: APP_KEY,
  });
  const s = await seed(db);

  // Every provider call is recorded and answered here; nothing leaves the machine.
  const calls: { url: string; body: Loose; auth: string }[] = [];
  const failing = new Set<string>();
  installAfter();
  chatHttp.fetch = async (input, init) => {
    const url = String(input);
    const raw = String(init?.body ?? '');
    let body: Loose;
    try { body = JSON.parse(raw || '{}'); } catch { body = Object.fromEntries(new URLSearchParams(raw)); }
    calls.push({ url, body, auth: new Headers(init?.headers).get('authorization') ?? '' });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
    if ([...failing].some((part) => url.includes(part))) {
      if (url.includes('discord.com')) return json({ code: 50013, message: 'Missing Permissions' }, 403);
      if (url.includes('slack.com')) return json({ ok: false, error: 'missing_scope' });
      return json({ ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' });
    }
    if (url.endsWith('/sendChatAction')) return json({ ok: true, result: true });
    if (url.endsWith('/sendMessage')) return json({ ok: true, result: { message_id: 4242 } });
    if (url.endsWith('/typing')) return new Response(null, { status: 204 });
    if (url.includes('discord.com') && url.endsWith('/messages')) return json({ id: '333333333333333333' });
    if (url.endsWith('/reactions.add') || url.endsWith('/reactions.remove')) return json({ ok: true });
    if (url.endsWith('/chat.postMessage')) return json({ ok: true, ts: '1700000001.0001' });
    return json({ ok: false, error: 'unknown_method' });
  };
  const since = (from: number, part: string) => calls.slice(from).filter((c) => c.url.includes(part));

  try {
    const msgClaim = await import('../src/app/api/v1/chat/messages/[id]/claim/route');
    const msgExtend = await import('../src/app/api/v1/chat/messages/[id]/extend/route');
    const msgRelease = await import('../src/app/api/v1/chat/messages/[id]/release/route');
    const convClaim = await import('../src/app/api/v1/chat/conversations/[id]/claim/route');
    const convExtend = await import('../src/app/api/v1/chat/conversations/[id]/extend/route');
    const convRelease = await import('../src/app/api/v1/chat/conversations/[id]/release/route');
    const typingRoute = await import('../src/app/api/v1/chat/conversations/[id]/typing/route');
    const replyRoute = await import('../src/app/api/v1/chat/messages/[id]/reply/route');
    const handledRoute = await import('../src/app/api/v1/chat/messages/[id]/handled/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, path: string, id: string, apiKey: string, body: unknown = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method: 'POST', headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id }) } as never);
      // The working signal runs after the answer (after()): run it to the end before counting.
      await flushAfter();
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason ?? answer.body?.data?.reason;
    const typing = (apiKey: string, conv: string, body: unknown = {}) => call(typingRoute.POST, `/api/v1/chat/conversations/${conv}/typing`, conv, apiKey, body);
    // Opens the 3-second window again, as if time passed.
    const later = () => s.q("UPDATE pm.chat_rate_limits SET window_start = now() - interval '10 seconds' WHERE subject LIKE 'typing:%'");

    // ── Telegram ─────────────────────────────────────────────────────────
    const tg = await s.message(s.telegram, s.builder, { conversation: TG_CHAT, external: '501', thread: '77' });
    let from = calls.length;
    const claimed = await call(msgClaim.POST, `/api/v1/chat/messages/${tg.id}/claim`, tg.id, s.keys.builder, { instance_id: 'w1' });
    const claimTyping = since(from, '/sendChatAction');
    check('telegram: a claim answers as before and sends one typing action to the request\'s chat and topic', claimed.status === 200 && claimed.body.data.claim?.instance_id === 'w1'
      && claimTyping.length === 1 && claimTyping[0].body.chat_id === TG_CHAT && claimTyping[0].body.action === 'typing' && claimTyping[0].body.message_thread_id === 77
      && claimTyping[0].url.includes('/botTG-TOKEN/'), { claimed: claimed.body, claimTyping });
    from = calls.length;
    const extended = await call(msgExtend.POST, `/api/v1/chat/messages/${tg.id}/extend`, tg.id, s.keys.builder, { instance_id: 'w1' });
    check('telegram: an extend sends one typing action', extended.status === 200 && since(from, '/sendChatAction').length === 1, { extended: extended.body, calls: since(from, '') });
    await later();
    from = calls.length;
    const typed = await typing(s.keys.builder, tg.conv, { instance_id: 'w1' });
    check('telegram: the typing route sends one and tells the worker how often to repeat it', typed.status === 200 && typed.body.data.sent === true && typed.body.data.provider === 'telegram'
      && typed.body.data.indicator === 'typing' && typed.body.data.repeat_after_seconds === 4 && typed.body.data.lasts_seconds === 5
      && since(from, '/sendChatAction').length === 1 && since(from, '/sendChatAction')[0].body.chat_id === TG_CHAT, { typed: typed.body, calls: since(from, '') });
    from = calls.length;
    const again = await typing(s.keys.builder, tg.conv, { instance_id: 'w1' });
    check('telegram: a second call within 3 seconds is skipped: 200, sent false, rate_limited, nothing sent', again.status === 200 && again.body.data.sent === false
      && again.body.data.reason === 'rate_limited' && since(from, '/sendChatAction').length === 0, { again: again.body, calls: since(from, '') });
    const mcp = PM_TOOLS.find((tool) => tool.name === 'send_chat_typing');
    await later();
    const viaMcp = mcp ? outcomeResult(await mcp.run(mcp.input.parse({ conversation_id: tg.conv, instance_id: 'w1' }) as Record<string, unknown>,
      routeCaller({ key: s.keys.builder, origin: 'http://localhost' }), { memberId: s.builder }), mcp.write).structuredContent as Loose : null;
    check('mcp: send_chat_typing sends it', viaMcp?.data?.sent === true, viaMcp);
    const otherWorker = await typing(s.keys.builder, tg.conv, { instance_id: 'w2' });
    check('telegram: another worker while w1 holds it is 409 claimed_by_other', otherWorker.status === 409 && reason(otherWorker) === 'claimed_by_other', otherWorker.body);
    const scoutTyping = await typing(s.keys.scout, tg.conv);
    check('typing: an agent with nothing routed to the conversation is refused (404)', scoutTyping.status === 404, scoutTyping.body);
    const missing = await typing(s.keys.builder, randomUUID());
    check('typing: an unknown conversation is 404', missing.status === 404, missing.body);

    // A provider failure never fails a claim, extend, reply or handled.
    const tg2 = await s.message(s.telegram, s.builder, { conversation: '424242', external: '9', direct: true });
    failing.add('/sendChatAction');
    from = calls.length;
    const failedClaim = await call(convClaim.POST, `/api/v1/chat/conversations/${tg2.conv}/claim`, tg2.conv, s.keys.builder, {});
    const failedExtend = await call(convExtend.POST, `/api/v1/chat/conversations/${tg2.conv}/extend`, tg2.conv, s.keys.builder, {});
    check('failure: Telegram refusing the typing action never fails the claim or extend', failedClaim.status === 200 && failedClaim.body.data.claim !== null
      && failedExtend.status === 200 && since(from, '/sendChatAction').length === 2, { failedClaim: failedClaim.body, failedExtend: failedExtend.body });
    await later();
    const refusedTyping = await typing(s.keys.builder, tg2.conv);
    check('failure: the typing route answers 200 sent false provider_refused with the code', refusedTyping.status === 200 && refusedTyping.body.data.sent === false
      && refusedTyping.body.data.reason === 'provider_refused' && refusedTyping.body.data.code === '403', refusedTyping.body);
    failing.delete('/sendChatAction');
    const replied = await call(replyRoute.POST, `/api/v1/chat/messages/${tg2.id}/reply`, tg2.id, s.keys.builder, { text: 'About 40k in checking.' });
    check('telegram: the reply goes out', replied.status === 201, replied.body);
    const done = await typing(s.keys.builder, tg2.conv);
    check('typing: a conversation whose requests are all answered is 409 message_done', done.status === 409 && reason(done) === 'message_done', done.body);

    // ── Discord ──────────────────────────────────────────────────────────
    const dc = await s.message(s.discord, s.builder, { conversation: DISCORD_CHANNEL, external: '444444444444444444', thread: DISCORD_THREAD });
    from = calls.length;
    const dcClaim = await call(convClaim.POST, `/api/v1/chat/conversations/${dc.conv}/claim`, dc.conv, s.keys.builder, {});
    const dcTyping = since(from, '/typing');
    check('discord: a claim sends one typing call, in the thread, with the bot token', dcClaim.status === 200 && dcTyping.length === 1
      && dcTyping[0].url === `https://discord.com/api/v10/channels/${DISCORD_THREAD}/typing` && dcTyping[0].auth === 'Bot DC-TOKEN', { dcClaim: dcClaim.body, dcTyping });
    await later();
    const dcTyped = await typing(s.keys.builder, dc.conv);
    check('discord: the typing route sends one; repeat every 8 seconds', dcTyped.body.data?.sent === true && dcTyped.body.data.repeat_after_seconds === 8 && dcTyped.body.data.lasts_seconds === 10, dcTyped.body);
    failing.add('discord.com');
    await later();
    from = calls.length;
    const dcRefused = await typing(s.keys.builder, dc.conv);
    const dcExtend = await call(convExtend.POST, `/api/v1/chat/conversations/${dc.conv}/extend`, dc.conv, s.keys.builder, {});
    check('discord: a refusal is sent false provider_refused, never an error; the extend still answers 200', dcRefused.status === 200 && dcRefused.body.data.reason === 'provider_refused'
      && dcRefused.body.data.code === '50013' && dcExtend.status === 200, { dcRefused: dcRefused.body, dcExtend: dcExtend.body });
    failing.delete('discord.com');
    const dcRelease = await call(convRelease.POST, `/api/v1/chat/conversations/${dc.conv}/release`, dc.conv, s.keys.builder, {});
    check('discord: release answers as before', dcRelease.status === 200 && dcRelease.body.data.released === true, dcRelease.body);

    // ── Slack ────────────────────────────────────────────────────────────
    const sl = await s.message(s.slack, s.builder, { conversation: SLACK_CHANNEL, external: '1700000000.0001' });
    from = calls.length;
    const slClaim = await call(msgClaim.POST, `/api/v1/chat/messages/${sl.id}/claim`, sl.id, s.keys.builder, {});
    const adds = since(from, '/reactions.add');
    check('slack: a claim puts one :eyes: reaction on the request', slClaim.status === 200 && adds.length === 1 && adds[0].body.name === 'eyes'
      && adds[0].body.channel === SLACK_CHANNEL && adds[0].body.timestamp === '1700000000.0001' && adds[0].auth === 'Bearer xoxb-SLACK', { slClaim: slClaim.body, adds });
    from = calls.length;
    await call(msgExtend.POST, `/api/v1/chat/messages/${sl.id}/extend`, sl.id, s.keys.builder, {});
    const slTyped = await typing(s.keys.builder, sl.conv);
    check('slack: extend and typing add nothing more; typing answers not_supported, indicator reaction', since(from, 'slack.com').length === 0 && slTyped.status === 200
      && slTyped.body.data.sent === false && slTyped.body.data.reason === 'not_supported' && slTyped.body.data.indicator === 'reaction' && slTyped.body.data.repeat_after_seconds === null, { slTyped: slTyped.body, calls: since(from, '') });
    from = calls.length;
    const slReply = await call(replyRoute.POST, `/api/v1/chat/messages/${sl.id}/reply`, sl.id, s.keys.builder, { text: 'Done.' });
    const removed = since(from, '/reactions.remove');
    const ticked = since(from, '/reactions.add');
    check('slack: the reply swaps :eyes: for a tick', slReply.status === 201 && removed.length === 1 && removed[0].body.name === 'eyes'
      && ticked.length === 1 && ticked[0].body.name === 'white_check_mark', { slReply: slReply.body, removed, ticked });
    const sl2 = await s.message(s.slack, s.builder, { conversation: SLACK_CHANNEL, external: '1700000000.0002' });
    await call(msgClaim.POST, `/api/v1/chat/messages/${sl2.id}/claim`, sl2.id, s.keys.builder, {});
    from = calls.length;
    const slHandled = await call(handledRoute.POST, `/api/v1/chat/messages/${sl2.id}/handled`, sl2.id, s.keys.builder, {});
    check('slack: handled takes :eyes: off and posts nothing', slHandled.status === 200 && since(from, '/reactions.remove').length === 1
      && since(from, '/reactions.add').length === 0 && since(from, '/chat.postMessage').length === 0, { slHandled: slHandled.body, calls: since(from, '') });
    const sl3 = await s.message(s.slack, s.builder, { conversation: SLACK_CHANNEL, external: '1700000000.0003' });
    await call(msgClaim.POST, `/api/v1/chat/messages/${sl3.id}/claim`, sl3.id, s.keys.builder, {});
    from = calls.length;
    const slRelease = await call(msgRelease.POST, `/api/v1/chat/messages/${sl3.id}/release`, sl3.id, s.keys.builder, {});
    check('slack: release takes :eyes: off', slRelease.status === 200 && since(from, '/reactions.remove').length === 1 && since(from, '/reactions.remove')[0].body.timestamp === '1700000000.0003', since(from, ''));
    failing.add('/reactions.');
    const sl4 = await s.message(s.slack, s.builder, { conversation: SLACK_CHANNEL, external: '1700000000.0004' });
    const noScopeClaim = await call(msgClaim.POST, `/api/v1/chat/messages/${sl4.id}/claim`, sl4.id, s.keys.builder, {});
    const noScopeHandled = await call(handledRoute.POST, `/api/v1/chat/messages/${sl4.id}/handled`, sl4.id, s.keys.builder, {});
    check('slack: a token without reactions:write fails neither the claim nor handled', noScopeClaim.status === 200 && noScopeHandled.status === 200, { noScopeClaim: noScopeClaim.body, noScopeHandled: noScopeHandled.body });
    failing.delete('/reactions.');
  } finally {
    await server.close();
    await db.close();
  }

  console.log(`chat typing: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
