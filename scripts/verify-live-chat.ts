/**
 * Live chat (lib/chat/stream.ts), through the real v1 routes (withApi,
 * supabase-js, a fake PostgREST over PGlite) and MCP, with Realtime's
 * broadcast endpoint and every chat provider stubbed:
 * - The migration: additive, safe twice, skips the Realtime policy cleanly
 *   where Realtime is not installed (streaming off), and adds it where it
 *   is. The private topic policy: a member receives only their own
 *   pm:chat:<member>:* topics; another member and anon receive nothing.
 * - start: one call claims (message and conversation), mints the act-for
 *   pass for a company agent, answers the conversation and stream; one
 *   timeline write. Another worker is refused; the same worker renews with
 *   the same attempt. Gates: a reply an approval would hold (held), a chat
 *   app (channel), no Realtime (realtime_off).
 * - progress: the lease (wrong agent 404, wrong worker, stale attempt,
 *   expired), not_streaming, the rate limit (429 with retry_after_ms), the
 *   broadcast on the person's topic with labels filled from progress_label,
 *   and no database read at all on a warm server.
 * - finish: the reply with its steps (the newest 30) and worked_ms, the
 *   request replied, both leases let go, one timeline write, the final
 *   broadcast; progress after it is refused.
 * - stop: people only (403 people_only for an agent, 404 for someone
 *   else's); while running, chat.stop on the agent's feed (opt in) and the
 *   stop broadcast, progress refused, start refused afterwards (handled);
 *   with nobody on it, handled at once.
 * - MCP: every tool has a short progress label; start, progress and finish
 *   work through it; stop refuses an agent.
 * - Chat apps (Telegram here, its API stubbed): the stream edits migration,
 *   safe twice. start answers stream_mode edit only to a runtime that asks
 *   (stream_modes) and only while the agent's stream_replies is on. The
 *   first checkpoint sends the draft where the reply goes and records it
 *   once; deltas, empty text, the same text and posts inside the edit gap
 *   are skipped; later text edits the draft with no database read on a warm
 *   server; a cold server edits the recorded draft; a draft another server
 *   recorded first wins. The per connection budget skips quietly. A refused
 *   edit is 409 not_streaming (edit_failed). finish edits the draft to the
 *   final text (long text: the rest as new messages); a short rate limit is
 *   waited out once, a long one removes the draft and sends one message. A
 *   failed turn and a held finish (202) remove the draft. A post up to
 *   300 ms early (jitter) is taken. A slow first send that lands after its
 *   answer finished (here, after a failed turn, or on another server) is
 *   deleted and never recorded. A reply with in_thread false does not go
 *   into a draft that replied to the request. A draft recorded between
 *   finish's read and its replied or handled write is deleted; after a
 *   failed edit, finish never edits the draft (it goes, the reply is new).
 *
 *   npm run -s test:live-chat
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { settle } from './lib/after-work';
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
const realNow = Date.now;
/** The app's clock: it can stand still, so the time a call takes on a busy machine is never part of a check. It never goes back. */
const clock = {
  ahead: 0,
  stoppedAt: null as number | null,
  stop() { clock.stoppedAt = Date.now(); },
  pass(ms: number) { if (clock.stoppedAt === null) clock.ahead += ms; else clock.stoppedAt += ms; },
  run() { clock.ahead = Math.max(clock.ahead, Date.now() - realNow()); clock.stoppedAt = null; },
};
Date.now = () => clock.stoppedAt ?? realNow() + clock.ahead;
const APP_KEY = 'a'.repeat(64);
const SCOPES = ['notifications.manage_own', 'projects.read', 'tasks.read'];
const MIGRATION = readFileSync(new URL('../supabase/migrations/20261211000000_live_chat.sql', import.meta.url), 'utf8');
const EDITS_MIGRATION = readFileSync(new URL('../supabase/migrations/20261212300000_chat_stream_edits.sql', import.meta.url), 'utf8');

// Supabase's Realtime pieces the policy needs (realtime.messages and realtime.topic()), as the hosted schema has them.
const REALTIME_STUB = `
  CREATE SCHEMA IF NOT EXISTS realtime;
  CREATE TABLE IF NOT EXISTS realtime.messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), topic text NOT NULL, extension text NOT NULL,
    payload jsonb, event text, private boolean DEFAULT false, inserted_at timestamp DEFAULT now(), updated_at timestamp DEFAULT now());
  ALTER TABLE realtime.messages ENABLE ROW LEVEL SECURITY;
  GRANT USAGE ON SCHEMA realtime TO authenticated, anon;
  REVOKE USAGE ON SCHEMA realtime FROM service_role;
  GRANT SELECT ON realtime.messages TO authenticated, anon;
  CREATE OR REPLACE FUNCTION realtime.topic() RETURNS text LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('realtime.topic', true), '')::text $$;
  GRANT EXECUTE ON FUNCTION realtime.topic() TO authenticated, anon;`;

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  const users = new Map<string, string>();
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
    const id = (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
    users.set(id, user);
    return id;
  };
  await member('Olivia', 'owner');
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const ana = await member('Ana', 'member');
  const ben = await member('Ben', 'member');
  const atlas = await member('Atlas', 'agent');
  await q("UPDATE pm.team_members SET autonomy = 'autonomous' WHERE id = $1", [atlas]);
  // Relay answers in Telegram (the edit mode checks), on its own so its autonomy can change.
  const relay = await member('Relay', 'agent');
  await q("UPDATE pm.team_members SET autonomy = 'autonomous' WHERE id = $1", [relay]);
  const nova = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ('Nova', 'nova@example.com', 'agent', $1, 'personal-assistant') RETURNING id", [ana]))[0].id;
  // Nova's person asked it to check before every internal change: its replies wait on an approval.
  await q("UPDATE pm.team_members SET autonomy = 'ask_all' WHERE id = $1", [nova]);
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const keys = {
    ana: await key(ana, SCOPES), ben: await key(ben, SCOPES),
    atlas: await key(atlas, [...SCOPES, 'agents.act_for']), nova: await key(nova, SCOPES), relay: await key(relay, SCOPES),
  };
  // Every write to a person's timeline, counted (what live sync echoes to their screens).
  await db.exec(`CREATE TABLE public.timeline_writes (at timestamptz DEFAULT clock_timestamp(), member_id uuid, agent_id uuid, row jsonb);
    CREATE FUNCTION public.count_timeline_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN INSERT INTO public.timeline_writes (member_id, agent_id, row) VALUES (NEW.member_id, NEW.agent_id, to_jsonb(NEW)); RETURN NULL; END $$;
    CREATE TRIGGER count_timeline_write AFTER INSERT OR UPDATE ON pm.chat_timelines FOR EACH ROW EXECUTE FUNCTION public.count_timeline_write();`);
  return { q, ana, ben, atlas, nova, relay, keys, users };
}

async function main() {
  const db = await createFullSchemaDatabase();
  // ── The migration where Realtime is not installed ───────────────────
  let twice = true;
  try { await db.exec(MIGRATION); await db.exec(MIGRATION); } catch (error) { twice = false; check('migration: runs twice without Realtime', false, String(error)); }
  const columns = (await db.query<Loose>("SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = 'chat_messages' AND column_name IN ('steps', 'worked_ms', 'stop_requested_at') ORDER BY 1")).rows;
  const notReady = (await db.query<Loose>('SELECT pm.chat_live_ready() AS ok')).rows[0].ok;
  check('migration: safe twice; steps jsonb, worked_ms integer, stop_requested_at timestamptz; no Realtime here, so not ready', twice && notReady === false
    && JSON.stringify(columns.map((c: Loose) => `${c.column_name}:${c.data_type}`)) === JSON.stringify(['steps:jsonb', 'stop_requested_at:timestamp with time zone', 'worked_ms:integer']), { columns, notReady });
  const grants = (await db.query<Loose>(`SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon
    FROM pg_proc p WHERE p.pronamespace = 'pm'::regnamespace AND p.proname IN ('chat_start', 'chat_stream_state', 'chat_record_app_reply', 'chat_live_ready')`)).rows;
  check('migration: the four new functions are the server\'s alone', grants.length === 4 && grants.every((g: Loose) => !g.auth && !g.anon), grants);
  let editsTwice = true;
  try { await db.exec(EDITS_MIGRATION); await db.exec(EDITS_MIGRATION); } catch (error) { editsTwice = false; check('stream edits migration: runs twice', false, String(error)); }
  const editColumns = (await db.query<Loose>(`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'pm' AND ((table_name = 'team_members' AND column_name = 'agent_stream_replies') OR (table_name = 'chat_messages' AND column_name = 'stream_draft')) ORDER BY 1`)).rows;
  check('stream edits migration: safe twice; team_members.agent_stream_replies boolean not null default true, chat_messages.stream_draft jsonb', editsTwice
    && editColumns.length === 2 && editColumns[0].table_name === 'chat_messages' && editColumns[0].data_type === 'jsonb' && editColumns[0].is_nullable === 'YES'
    && editColumns[1].data_type === 'boolean' && editColumns[1].is_nullable === 'NO' && editColumns[1].column_default === 'true', editColumns);

  const realFetch = globalThis.fetch;
  const server = await startFakePostgrest(db);
  // Realtime's broadcast endpoint is answered here; every other database call is counted.
  const broadcasts: { topic: string; event: string; payload: Loose; private: boolean; auth: string }[] = [];
  let dbCalls = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith('/realtime/v1/api/broadcast')) {
      const body = JSON.parse(String(init?.body ?? '{}'));
      for (const message of body.messages ?? []) broadcasts.push({ ...message, auth: new Headers(init?.headers).get('authorization') ?? '' });
      return new Response(null, { status: 202 });
    }
    if (url.startsWith(server.url)) dbCalls += 1;
    return realFetch(input as RequestInfo, init);
  }) as typeof fetch;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: APP_KEY,
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  chatHttp.fetch = async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const s = await seed(db);

  try {
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const startRoute = await import('../src/app/api/v1/chat/messages/[id]/start/route');
    const progressRoute = await import('../src/app/api/v1/chat/messages/[id]/progress/route');
    const finishRoute = await import('../src/app/api/v1/chat/messages/[id]/finish/route');
    const stopRoute = await import('../src/app/api/v1/chat/messages/[id]/stop/route');
    const conversationReleaseRoute = await import('../src/app/api/v1/chat/conversations/[id]/release/route');
    const releaseRoute = await import('../src/app/api/v1/chat/messages/[id]/release/route');
    const eventsRoute = await import('../src/app/api/v1/events/route');
    const threadRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/route');
    const { resetLiveChatCaches, LIVE_CHAT } = await import('../src/lib/chat/stream');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, path: string, apiKey: string, body: unknown = {}, id = '', headers: Record<string, string> = {}): Promise<Answer> => {
      const get = path.includes('?');
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method: get ? 'GET' : 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...headers },
        ...(get ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve({ id }) } as never);
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const send = async (agentId: string, text: string) => {
      const sent = await call(sendRoute.POST, '/api/v1/chat/app/messages', s.keys.ana, { agent_id: agentId, text });
      await settle();
      return sent.body?.data?.message?.id as string;
    };
    const start = (key: string, id: string, instance: string) => call(startRoute.POST, `/api/v1/chat/messages/${id}/start`, key, { instance }, id);
    const progress = (key: string, id: string, body: Loose) => call(progressRoute.POST as never, `/api/v1/chat/messages/${id}/progress`, key, body, id);
    const finish = (key: string, id: string, body: Loose, actFor?: string) => call(finishRoute.POST, `/api/v1/chat/messages/${id}/finish`, key, body, id, actFor ? { 'x-act-for': actFor } : {});
    const stop = (key: string, id: string) => call(stopRoute.POST, `/api/v1/chat/messages/${id}/stop`, key, {}, id);
    const thread = async (agentId: string) => (await call(threadRoute.GET as never, `/api/v1/chat/app/conversations/${agentId}?limit=50`, s.keys.ana, {}, agentId)).body?.data;
    const timelineWrites = async () => (await s.q<{ n: number }>('SELECT count(*)::int AS n FROM public.timeline_writes'))[0].n;
    const step = (n: number, extra: Loose = {}) => ({ id: `s${n}`, tool: 'mcp__pm__search_tasks', status: 'done', started_at: new Date().toISOString(), ms: 120, ...extra });

    // ── No Realtime: start says so, nothing streams ─────────────────────
    const quiet = await send(s.atlas, 'What is due this week?');
    const dispatch = (key: string, id: string) => call(startRoute.POST, `/api/v1/chat/messages/${id}/start`, key, { instance: 'w1', dispatch: true }, id);
    const wrongOwner = await dispatch(s.keys.nova, quiet);
    check('dispatch: a different agent cannot claim or read the request', wrongOwner.status === 404 && !wrongOwner.body?.data, wrongOwner.status);
    const noRealtime = await dispatch(s.keys.atlas, quiet);
    const routed = noRealtime.body?.data?.message;
    check('dispatch: the claim carries the mapped request, its person, conversation and act-for body', routed?.id === quiet
      && routed.text === 'What is due this week?' && routed.claim?.instance_id === 'w1' && routed.chat_conversation_id && routed.person?.id === s.ana
      && routed.act_for?.body?.external_id === s.ana && typeof noRealtime.body.data.act_for?.token === 'string', noRealtime.status);
    check('start without Realtime: claimed, stream false (realtime_off)', noRealtime.status === 200 && noRealtime.body?.data?.claimed === true
      && noRealtime.body.data.stream === false && noRealtime.body.data.stream_reason === 'realtime_off', noRealtime.body);
    await call(releaseRoute.POST, `/api/v1/chat/messages/${quiet}/release`, s.keys.atlas, { instance_id: 'w1' }, quiet);

    // ── Realtime installed: the policy goes in ──────────────────────────
    await db.exec(REALTIME_STUB);
    await db.exec(MIGRATION);
    await db.exec(MIGRATION);
    // The later migration again, as a database that took them in order has it (chat_stream_state's newer fields).
    await db.exec(EDITS_MIGRATION);
    const policy = (await db.query<Loose>("SELECT policyname, cmd, roles::text AS roles FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages'")).rows;
    check('migration with Realtime: one SELECT policy "pm: chat progress" for authenticated, no insert policy, safe twice', policy.length === 1
      && policy[0].policyname === 'pm: chat progress' && policy[0].cmd === 'SELECT' && /authenticated/.test(policy[0].roles), policy);
    resetLiveChatCaches();

    // ── start: one call, one timeline write ─────────────────────────────
    const asked = await send(s.atlas, 'Find the budget task');
    const later = await dispatch(s.keys.atlas, asked);
    check('dispatch: a late event cannot jump ahead of an older unanswered request', later.status === 409 && reason(later) === 'earlier_request'
      && (await s.q('SELECT claim_instance FROM pm.chat_messages WHERE id = $1', [asked]))[0]?.claim_instance === null, later.status);
    const before = await timelineWrites();
    const started = await start(s.keys.atlas, asked, 'w1');
    const afterStart = await timelineWrites();
    const d = started.body?.data;
    check('start: existing clients do not receive the extra copy', !!d && !('message' in d));
    const row = (await s.q('SELECT claimed_at, claim_instance, chat_conversation_id FROM pm.chat_messages WHERE id = $1', [asked]))[0];
    const conv = (await s.q('SELECT holder_agent_id, holder_instance FROM pm.chat_conversations WHERE id = $1', [row.chat_conversation_id]))[0];
    check('start: claims the message and its conversation for the worker, answers status, history, the pass and stream true', started.status === 200
      && d?.stream === true && d.stream_reason === undefined && d.status === 'pending' && d.attempt === new Date(row.claimed_at).getTime() && row.claim_instance === 'w1'
      && conv?.holder_agent_id === s.atlas && conv?.holder_instance === 'w1'
      && d.conversation?.messages?.some((m: Loose) => m.id === asked && m.text === 'Find the budget task')
      && typeof d.act_for?.token === 'string' && d.act_for?.principal?.id === s.ana, { act_for: d?.act_for, stream: d?.stream, attempt: d?.attempt, row, conv, history: d?.conversation?.messages?.length });
    check('start: the person\'s timeline is written once (Thinking), not once per lease', afterStart - before === 1, { writes: afterStart - before });
        const other = await start(s.keys.atlas, asked, 'w2');
    check('start: another worker is refused (409 claimed_by_other)', other.status === 409 && reason(other) === 'claimed_by_other', other.body);
    const again = await start(s.keys.atlas, asked, 'w1');
    check('start: the same worker renews, with the same attempt', again.status === 200 && again.body?.data?.renewed === true && again.body.data.attempt === d.attempt, again.body?.data);
    const afterAgain = await timelineWrites();
    const working = await thread(s.atlas);
    check('thread: while it works, working_since is when the worker took it (the Thinking row counts from it)', !!working?.working_until
      && working.working_since && new Date(working.working_since).getTime() === d.attempt, { until: working?.working_until, since: working?.working_since, attempt: d.attempt });
    const attempt = d.attempt as number;
    const token = again.body.data.act_for.token as string;

    // ── progress: lease, gates, rate, broadcast, no reads when warm ────
    const wrongAgent = await progress(s.keys.nova, asked, { instance: 'w1', attempt, seq: 1, kind: 'delta', offset: 0, delta: 'Hi' });
    check('progress: another agent reads it as missing (404)', wrongAgent.status === 404, wrongAgent.body);
    const wrongWorker = await progress(s.keys.atlas, asked, { instance: 'w9', attempt, seq: 1, kind: 'delta', offset: 0, delta: 'Hi' });
    check('progress: another worker is refused (409 claimed_by_other)', wrongWorker.status === 409 && reason(wrongWorker) === 'claimed_by_other', wrongWorker.body);
    const stale = await progress(s.keys.atlas, asked, { instance: 'w1', attempt: attempt - 1000, seq: 1, kind: 'delta', offset: 0, delta: 'Hi' });
    check('progress: an older attempt is refused (409 stale_attempt)', stale.status === 409 && reason(stale) === 'stale_attempt', stale.body);
    const badBody = await progress(s.keys.atlas, asked, { instance: 'w1', attempt, seq: 1, kind: 'delta', delta: 'no offset' });
    check('progress: a delta without its offset is refused (422)', badBody.status === 422, badBody.body);
    clock.stop();
    clock.pass(1_100);
    const sentBefore = broadcasts.length;
    const first = await progress(s.keys.atlas, asked, { instance: 'w1', attempt, seq: 1, kind: 'delta', offset: 0, delta: 'Looking' });
    const firstCast = broadcasts[sentBefore];
    check('progress: broadcast on Ana\'s private topic for this agent, with the message, conversation and attempt', first.status === 200 && first.body?.data?.ok === true && first.body.data.sent === true
      && firstCast?.topic === `pm:chat:${s.ana}:${s.atlas}` && firstCast.event === 'progress' && firstCast.private === true && firstCast.auth === 'Bearer fake-service-key'
      && firstCast.payload.message_id === asked && firstCast.payload.conversation_id === row.chat_conversation_id && firstCast.payload.attempt === attempt
      && firstCast.payload.kind === 'delta' && firstCast.payload.offset === 0 && firstCast.payload.delta === 'Looking' && firstCast.payload.seq === 1, { first: first.body, firstCast });
    await settle();
    const callsBefore = dbCalls;
    const warm = await progress(s.keys.atlas, asked, {
      instance: 'w1', attempt, seq: 2, kind: 'checkpoint', text: 'Looking it up', segment: 1,
      steps: [step(1, { status: 'running', object: 'Q3 budget' }), step(2, { tool: 'web_search', status: 'failed' })],
    });
    const warmReads = dbCalls - callsBefore;
    const cast = broadcasts[broadcasts.length - 1]?.payload;
    check('progress: a warm server reads nothing from the database for a post', warm.status === 200 && warmReads === 0, { warmReads, body: warm.body });
    check('progress: a checkpoint carries the text and steps; a PM tool gets its progress label, the object stays in her own chat, an unknown tool has no label',
      cast?.kind === 'checkpoint' && cast.text === 'Looking it up' && cast.segment === 1 && cast.steps?.[0]?.label === 'Searching tasks'
      && cast.steps[0].object === 'Q3 budget' && cast.steps[1].label === undefined && cast.steps[1].status === 'failed', cast);
    const burst = [];
    for (let i = 0; i < LIVE_CHAT.progressPerSecond + 1; i++) burst.push(await progress(s.keys.atlas, asked, { instance: 'w1', attempt, seq: 10 + i, kind: 'delta', offset: 7, delta: '.' }));
    clock.run();
    const limited = burst[burst.length - 1];
    check('progress: more than 4 a second for one message is 429 progress_rate_limited with retry_after_ms', limited.status === 429 && reason(limited) === 'progress_rate_limited'
      && limited.body.error.details.retry_after_ms > 0 && limited.body.error.details.retry_after_ms <= 1000, limited.body);
    const tableWrites = await timelineWrites();
    check('progress: nothing is written to the timeline while it streams', tableWrites === afterAgain, { tableWrites, afterAgain });

    // ── Gates: held, channel ────────────────────────────────────────────
    const toNova = await send(s.nova, 'Remind me what I asked yesterday');
    const novaStart = await start(s.keys.nova, toNova, 'n1');
    check('start: a reply an approval would hold does not stream (stream false, held); no pass for a personal assistant', novaStart.status === 200
      && novaStart.body?.data?.stream === false && novaStart.body.data.stream_reason === 'held' && novaStart.body.data.act_for === null, novaStart.body?.data);
    await sleep(1100);
    const novaProgress = await progress(s.keys.nova, toNova, { instance: 'n1', attempt: novaStart.body.data.attempt, seq: 1, kind: 'delta', offset: 0, delta: 'x' });
    check('progress: refused with 409 not_streaming (why held) when start said stream false', novaProgress.status === 409 && reason(novaProgress) === 'not_streaming'
      && novaProgress.body.error.details.why === 'held', novaProgress.body);
    resetLiveChatCaches();
    const novaCold = await progress(s.keys.nova, toNova, { instance: 'n1', attempt: novaStart.body.data.attempt, seq: 2, kind: 'delta', offset: 0, delta: 'x' });
    check('progress: a server that did not see start reads the same gate (409 not_streaming, held)', novaCold.status === 409 && novaCold.body?.error?.details?.why === 'held', novaCold.body);
    const telegram = (await s.q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('telegram', '999', 'Company bot', 'pm1:pending', 'company') RETURNING id"))[0].id;
    const tgMessage = (await s.q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_message_id, agent_id, text, is_request)
      VALUES ($1, 'inbound', 'pending', '-100', '7', $2, 'In the channel', true) RETURNING id`, [telegram, s.atlas]))[0].id;
    const tgStart = await start(s.keys.atlas, tgMessage, 'w1');
    check('start: a chat app message does not stream (stream false, channel)', tgStart.status === 200 && tgStart.body?.data?.stream === false && tgStart.body.data.stream_reason === 'channel', tgStart.body?.data);

    // ── Lease expired ──────────────────────────────────────────────────
    const expiring = await send(s.atlas, 'Second question');
    const expStart = await start(s.keys.atlas, expiring, 'w1');
    await s.q("UPDATE pm.chat_messages SET claim_expires_at = now() - interval '1 second' WHERE id = $1", [expiring]);
    resetLiveChatCaches();
    const expired = await progress(s.keys.atlas, expiring, { instance: 'w1', attempt: expStart.body.data.attempt, seq: 1, kind: 'delta', offset: 0, delta: 'x' });
    check('progress: a lease that ran out is refused (409 claim_expired)', expired.status === 409 && reason(expired) === 'claim_expired', expired.body);

    // ── finish: the reply with its steps, one timeline write ────────────
    const writesBefore = await timelineWrites();
    const castsBefore = broadcasts.length;
    const steps = Array.from({ length: 35 }, (_, i) => step(i + 1, { object: `Task ${i + 1}` }));
    const done = await finish(s.keys.atlas, asked, { instance: 'w1', attempt, text: 'The budget task is due Friday.', steps, worked_ms: 14_200 }, token);
    await settle();
    const reply = (await s.q('SELECT text, steps, worked_ms, reply_to_id FROM pm.chat_messages WHERE id = $1', [done.body?.data?.id]))[0];
    const request = (await s.q('SELECT status, claim_instance, claim_expires_at FROM pm.chat_messages WHERE id = $1', [asked]))[0];
    const convAfter = (await s.q('SELECT holder_agent_id FROM pm.chat_conversations WHERE id = $1', [row.chat_conversation_id]))[0];
    check('finish: the reply is saved with the newest 30 steps (labels filled) and worked_ms', done.status === 201 && reply?.text === 'The budget task is due Friday.'
      && reply.reply_to_id === asked && reply.steps?.length === 30 && reply.steps[0].id === 's6' && reply.steps[0].label === 'Searching tasks'
      && reply.steps[0].object === 'Task 6' && reply.worked_ms === 14_200 && done.body.data.steps_saved === 30, { body: done.body, reply });
    check('finish: the request is replied and both leases let go', request?.status === 'replied' && request.claim_instance === null && request.claim_expires_at === null
      && convAfter?.holder_agent_id === null, { request, convAfter });
    check('finish: the person\'s timeline is written once', (await timelineWrites()) - writesBefore === 1, { writes: (await timelineWrites()) - writesBefore });
    const final = broadcasts.slice(castsBefore).find((b) => b.payload?.kind === 'final');
    check('finish: open screens are told to show the saved reply (final, reply_id)', final?.topic === `pm:chat:${s.ana}:${s.atlas}` && final.payload.reply_id === done.body.data.id
      && final.payload.message_id === asked && final.payload.outcome === 'answered', final);
    const after = await thread(s.atlas);
    const saved = after?.messages?.find((m: Loose) => m.id === done.body?.data?.id);
    check('thread: the saved answer carries its steps and worked_ms; working_since clears with the lease', saved?.steps?.length === 30 && saved.steps[0].label === 'Searching tasks'
      && saved.worked_ms === 14_200 && after.working_since === null, { saved: saved && { steps: saved.steps?.length, worked_ms: saved.worked_ms }, since: after?.working_since });
    const late = await progress(s.keys.atlas, asked, { instance: 'w1', attempt, seq: 99, kind: 'delta', offset: 0, delta: 'late' });
    check('progress after finish: refused (409 message_done)', late.status === 409 && reason(late) === 'message_done', late.body);
    const noPass = await (async () => {
      const m = await send(s.atlas, 'Third question');
      const st = await start(s.keys.atlas, m, 'w1');
      return finish(s.keys.atlas, m, { instance: 'w1', attempt: st.body.data.attempt, text: 'Without the pass' });
    })();
    check('finish: /reply\'s gates hold (a company request needs X-Act-For: 403 act_for_required)', noPass.status === 403 && reason(noPass) === 'act_for_required', noPass.body);

    // ── stop ─────────────────────────────────────────────────────────────
    const running = await send(s.atlas, 'Write the long report');
    const runStart = await start(s.keys.atlas, running, 'w1');
    const byAgent = await stop(s.keys.atlas, running);
    check('stop: an agent\'s key is refused (403 people_only)', byAgent.status === 403 && reason(byAgent) === 'people_only', byAgent.body);
    const byBen = await stop(s.keys.ben, running);
    check('stop: someone else\'s request reads as missing (404)', byBen.status === 404, byBen.body);
    const stopCasts = broadcasts.length;
    const stopped = await stop(s.keys.ana, running);
    await settle();
    const stopRow = (await s.q('SELECT status, stop_requested_at FROM pm.chat_messages WHERE id = $1', [running]))[0];
    const feedRow = (await s.q("SELECT member_id, agent_id, data FROM pm.event_feed WHERE event_type = 'chat.stop' AND subject_id = $1", [running]))[0];
    const stopCast = broadcasts.slice(stopCasts).find((b) => b.payload?.kind === 'stop');
    check('stop while running: marked, still open for its worker to finish; chat.stop on the agent\'s feed; open screens hear stop', stopped.status === 200
      && stopped.body?.data?.stopped === true && stopped.body.data.running === true && stopRow?.status === 'pending' && stopRow.stop_requested_at
      && feedRow?.member_id === s.atlas && feedRow.data?.message?.instance_id === 'w1' && stopCast?.topic === `pm:chat:${s.ana}:${s.atlas}`, { stopped: stopped.body, stopRow, feedRow, stopCast });
    await sleep(1100);
    const afterStop = await progress(s.keys.atlas, running, { instance: 'w1', attempt: runStart.body.data.attempt, seq: 1, kind: 'delta', offset: 0, delta: 'x' });
    check('stop: progress is refused at once (409 not_streaming, why stopped)', afterStop.status === 409 && afterStop.body?.error?.details?.why === 'stopped', afterStop.body);
    const defaultFeed = await call(eventsRoute.GET as never, '/api/v1/events?since=f1.0.0', s.keys.atlas);
    const stopFeed = await call(eventsRoute.GET as never, '/api/v1/events?since=f1.0.0&types=chat.stop', s.keys.atlas);
    const typesOf = (answer: Answer) => ((answer.body?.data ?? []) as Loose[]).map((e: Loose) => e.type);
    check('feed: chat.stop only when asked for by name; then it names the message and finish', !typesOf(defaultFeed).includes('chat.stop')
      && typesOf(stopFeed).includes('chat.stop') && (stopFeed.body?.data ?? []).some((e: Loose) => e.subject?.id === running && e.data?.finish?.path?.endsWith('/finish')),
    { defaultTypes: typesOf(defaultFeed), stop: stopFeed.body });
    // Its worker lets it go instead of finishing: it is never started again.
    await call(releaseRoute.POST, `/api/v1/chat/messages/${running}/release`, s.keys.atlas, { instance_id: 'w1' }, running);
    await call(conversationReleaseRoute.POST, `/api/v1/chat/conversations/${row.chat_conversation_id}/release`, s.keys.atlas, { instance_id: 'w1' }, row.chat_conversation_id);
    const restart = await start(s.keys.atlas, running, 'w1');
    const restartRow = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [running]))[0];
    check('stop: a stopped request is never started again (409 message_stopped), and is marked handled', restart.status === 409 && reason(restart) === 'message_stopped'
      && restartRow?.status === 'handled', { restart: restart.body, restartRow });
    const waiting = await send(s.atlas, 'Never mind this one');
    const stopWaiting = await stop(s.keys.ana, waiting);
    const waitingRow = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [waiting]))[0];
    check('stop with nobody on it: handled at once, not answered', stopWaiting.body?.data?.stopped === true && stopWaiting.body.data.running === false && waitingRow?.status === 'handled', { stopWaiting: stopWaiting.body, waitingRow });
    const stopDone = await stop(s.keys.ana, asked);
    check('stop on an answered request: nothing changes (stopped false)', stopDone.status === 200 && stopDone.body?.data?.stopped === false && stopDone.body.data.status === 'replied', stopDone.body);
    // A failed turn after stop: outcome failed without text marks it handled, posts nothing.
    const failing = await send(s.atlas, 'Fails');
    const failStart = await start(s.keys.atlas, failing, 'w1');
    const failed = await finish(s.keys.atlas, failing, { instance: 'w1', attempt: failStart.body.data.attempt, outcome: 'failed' });
    const failRow = (await s.q("SELECT status, (SELECT count(*)::int FROM pm.chat_messages r WHERE r.reply_to_id = m.id) AS replies FROM pm.chat_messages m WHERE id = $1", [failing]))[0];
    check('finish failed without text: handled, nothing posted, lease let go', failed.status === 200 && failRow?.status === 'handled' && failRow.replies === 0, { failed: failed.body, failRow });
    // Stopped part way: the words written so far are the saved reply, marked stopped (the app shows Stopped).
    const partial = await send(s.atlas, 'Stop me part way');
    const partStart = await start(s.keys.atlas, partial, 'w1');
    await stop(s.keys.ana, partial);
    const partDone = await finish(s.keys.atlas, partial, { instance: 'w1', attempt: partStart.body.data.attempt, outcome: 'failed', text: 'You have', steps: [step(1)], worked_ms: 5_000 }, partStart.body.data.act_for?.token);
    const partThread = await thread(s.atlas);
    const partReply = partThread?.messages?.find((m: Loose) => m.reply_to === partial);
    const plainReply = partThread?.messages?.find((m: Loose) => m.id === done.body?.data?.id);
    check('stopped part way: the partial words are saved and read back as stopped; a normal answer is not', partDone.status === 201 && partReply?.text === 'You have'
      && partReply.stopped === true && plainReply?.stopped === false, { partDone: partDone.body, partReply, plain: plainReply?.stopped });

    // ── MCP ──────────────────────────────────────────────────────────────
    const unlabeled = PM_TOOLS.filter((tool) => !tool.progressLabel || tool.progressLabel.length > 40 || !/^[A-Z][a-z]+(ing)?\b/.test(tool.progressLabel));
    check('MCP: every tool has a short present-tense progress label (40 characters or fewer)', unlabeled.length === 0, unlabeled.map((tool) => `${tool.name}: ${tool.progressLabel}`).slice(0, 10));
    const tool = (name: string) => PM_TOOLS.find((t) => t.name === name)!;
    const viaMcp = async (name: string, key: string, args: Loose, memberId: string) => {
      const t = tool(name);
      return outcomeResult(await t.run(t.input.parse(args) as Record<string, unknown>, routeCaller({ key, origin: 'http://localhost' }), { memberId }), t.write).structuredContent as Loose;
    };
    const mcpMessage = await send(s.atlas, 'Through MCP');
    const mcpStart = await viaMcp('start_chat_message', s.keys.atlas, { message_id: mcpMessage, instance: 'w1' }, s.atlas);
    await sleep(1100);
    const mcpProgress = await viaMcp('post_chat_progress', s.keys.atlas, { message_id: mcpMessage, instance: 'w1', attempt: mcpStart?.data?.attempt, seq: 1, kind: 'delta', offset: 0, delta: 'Hi' }, s.atlas);
    check('MCP: start_chat_message and post_chat_progress work as REST', mcpStart?.ok === true && mcpStart.data?.stream === true && mcpProgress?.ok === true && mcpProgress.data?.sent === true, { mcpStart, mcpProgress });
    const mcpStop = await viaMcp('stop_chat_message', s.keys.atlas, { message_id: mcpMessage }, s.atlas);
    check('MCP: stop_chat_message refuses an agent (people_only)', JSON.stringify(mcpStop ?? {}).includes('people_only'), mcpStop);
    // ── Chat apps: the reply streams by editing one message ─────────────
    const { sealCredentials } = await import('../src/lib/chat/connections');
    const tg: { method: string; body: Loose }[] = [];
    const tgQueue: Record<string, Loose[]> = {};
    // A slow send: Telegram has the next message, and answers once the test lets it.
    const tgSlow: Promise<void>[] = [];
    const slowSend = () => {
      let land!: () => void;
      tgSlow.push(new Promise<void>((resolve) => { land = resolve; }));
      return land;
    };
    let tgMessageId = 500;
    const plainStub = chatHttp.fetch;
    chatHttp.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const method = String(input).split('/').pop() ?? '';
      tg.push({ method, body: JSON.parse(String(init?.body ?? '{}')) });
      const answer = tgQueue[method]?.shift() ?? (method === 'sendMessage' ? { ok: true, result: { message_id: ++tgMessageId } } : { ok: true, result: true });
      if (method === 'sendMessage') await tgSlow.shift();
      return new Response(JSON.stringify(answer), { status: answer.error_code ?? 200, headers: { 'content-type': 'application/json' } });
    };
    const tgCalls = (method: string, from = 0) => tg.slice(from).filter((c) => c.method === method);
    const tgBot = (await s.q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('telegram', '1001', 'Stream bot', 'pm1:pending', 'company') RETURNING id"))[0].id;
    await s.q('UPDATE pm.chat_connections SET credentials = $2 WHERE id = $1', [tgBot, sealCredentials(tgBot, { bot_token: 'TG-TOKEN', secret_token: 's' })]);
    let tgExternal = 70;
    const tgAsk = async (direct = true) => (await s.q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_message_id, external_user_id, is_direct, agent_id, text, is_request)
      VALUES ($1, 'inbound', 'pending', $2, $3, '4242', $4, $5, 'How is the launch going?', true) RETURNING id`, [tgBot, direct ? '4242' : '-300', String(++tgExternal), direct, s.relay]))[0].id;
    const startEdit = (id: string, modes?: string[]) => call(startRoute.POST, `/api/v1/chat/messages/${id}/start`, s.keys.relay, { instance: 'r1', ...(modes ? { stream_modes: modes } : {}) }, id);
    const checkpoint = (id: string, at: number, seq: number, text: string) => progress(s.keys.relay, id, { instance: 'r1', attempt: at, seq, kind: 'checkpoint', text, steps: [] });
    const finishEdit = (id: string, body: Loose) => finish(s.keys.relay, id, { instance: 'r1', ...body });
    const draftOf = async (id: string) => (await s.q('SELECT stream_draft FROM pm.chat_messages WHERE id = $1', [id]))[0]?.stream_draft ?? null;
    const sending = (from: number) => until(() => tgCalls('sendMessage', from).length === 1, 'the first draft to go out');
    const tgLimited = (seconds: number) => ({ ok: false, error_code: 429, description: `Too Many Requests: retry after ${seconds}`, parameters: { retry_after: seconds } });

    const unasked = await startEdit(await tgAsk());
    check('edit mode: a runtime that does not ask keeps stream false (channel), as before', unasked.status === 200 && unasked.body?.data?.stream === false
      && unasked.body.data.stream_reason === 'channel' && unasked.body.data.stream_mode === undefined, unasked.body?.data);
    await s.q('UPDATE pm.team_members SET agent_stream_replies = false WHERE id = $1', [s.relay]);
    const off = await startEdit(await tgAsk(), ['edit']);
    await s.q('UPDATE pm.team_members SET agent_stream_replies = true WHERE id = $1', [s.relay]);
    check('edit mode: with the agent\'s stream_replies off, stream false (stream_replies_off)', off.status === 200 && off.body?.data?.stream === false
      && off.body.data.stream_reason === 'stream_replies_off', off.body?.data);
    const appAsk = await send(s.atlas, 'Asked by a new runtime');
    const appEdit = await call(startRoute.POST, `/api/v1/chat/messages/${appAsk}/start`, s.keys.atlas, { instance: 'w1', stream_modes: ['edit'] }, appAsk);
    check('edit mode: the app\'s own chat still streams live (no stream_mode)', appEdit.status === 200 && appEdit.body?.data?.stream === true && appEdit.body.data.stream_mode === undefined, appEdit.body?.data);

    const one = await tgAsk();
    const oneStart = await startEdit(one, ['edit', 'something_later']);
    const a1 = oneStart.body?.data?.attempt as number;
    check('edit mode: asked for, a chat app answer streams by editing (stream_mode edit, edit_every_ms 2000 in a private chat, first_hold_ms 1500; unknown modes ignored)',
      oneStart.status === 200 && oneStart.body.data.stream === true && oneStart.body.data.stream_reason === undefined && oneStart.body.data.stream_mode === 'edit'
      && oneStart.body.data.edit_every_ms === 2000 && oneStart.body.data.first_hold_ms === 1500, oneStart.body?.data);
    const groupStart = await startEdit(await tgAsk(false), ['edit']);
    check('edit mode: a group waits longer between edits (edit_every_ms 3000)', groupStart.body?.data?.stream_mode === 'edit' && groupStart.body.data.edit_every_ms === 3000, groupStart.body?.data);

    // What start does after its answer (typing, the audit log) and the key's first full check are done before counting.
    await settle();
    clock.stop();
    // The delta reads the key and the lease again, so both are fresh for all the checks below, however long the start above took.
    resetLiveChatCaches();
    const mark = tg.length;
    const delta = await progress(s.keys.relay, one, { instance: 'r1', attempt: a1, seq: 1, kind: 'delta', offset: 0, delta: 'Going' });
    await settle();
    const quietAt = dbCalls;
    const blank = await checkpoint(one, a1, 2, '  ');
    check('edit mode: a delta and empty text are taken and skipped (sent false): nothing sent, nothing read', delta.status === 200 && delta.body?.data?.sent === false
      && blank.status === 200 && blank.body?.data?.sent === false && tg.length === mark && dbCalls === quietAt, { delta: delta.body, blank: blank.body, tg: tg.slice(mark), reads: dbCalls - quietAt });
    await settle();
    const firstAt = dbCalls;
    const firstPost = await checkpoint(one, a1, 3, 'The launch is on track.');
    const firstWrites = dbCalls - firstAt;
    const sent1 = tgCalls('sendMessage', mark);
    const stored = await draftOf(one);
    check('edit mode: the first text goes where the reply goes and is recorded as the draft in one write', firstPost.status === 200 && firstPost.body?.data?.sent === true
      && sent1.length === 1 && String(sent1[0].body.chat_id) === '4242' && sent1[0].body.text === 'The launch is on track.' && firstWrites === 1
      && stored?.message_id === String(tgMessageId) && stored.conversation_id === '4242' && stored.via === 'bot', { first: firstPost.body, sent1, stored, firstWrites });
    const draftId = tgMessageId;
    clock.pass(1_500);
    const early = await checkpoint(one, a1, 4, 'The launch is on track. Two');
    check('edit mode: inside the edit gap a post is skipped (sent false), nothing sent', early.status === 200 && early.body?.data?.sent === false && tg.length === mark + 1, { early: early.body, tg: tg.slice(mark) });
    clock.pass(2_100);
    await settle();
    const warmAt = dbCalls;
    const second = await checkpoint(one, a1, 5, 'The launch is on track. Two tasks left.');
    const edits1 = tgCalls('editMessageText', mark);
    check('edit mode: after the gap the draft is edited in place, with no database read on a warm server', second.status === 200 && second.body?.data?.sent === true
      && edits1.length === 1 && edits1[0].body.message_id === draftId && String(edits1[0].body.chat_id) === '4242' && edits1[0].body.text === 'The launch is on track. Two tasks left.'
      && dbCalls === warmAt, { second: second.body, edits1, reads: dbCalls - warmAt });
    clock.pass(2_100);
    const same = await checkpoint(one, a1, 6, 'The launch is on track. Two tasks left.');
    check('edit mode: the same text again is skipped', same.body?.data?.sent === false && tgCalls('editMessageText', mark).length === 1, same.body);
    resetLiveChatCaches();
    const cold = await checkpoint(one, a1, 7, 'The launch is on track. Two tasks left: QA and docs.');
    const edits2 = tgCalls('editMessageText', mark);
    check('edit mode: a server that did not see start edits the recorded draft (never a second message)', cold.status === 200 && cold.body?.data?.sent === true
      && edits2.length === 2 && edits2[1].body.message_id === draftId && tgCalls('sendMessage', mark).length === 1, { cold: cold.body, edits2 });
    clock.run();
    const badDraft = await s.q("UPDATE pm.chat_messages SET stream_draft = '{\"via\": \"bot\"}'::jsonb WHERE id = $1", [one]).then(() => false, () => true);
    check('edit mode: a draft without its message id is refused by the database', badDraft);
    const final1 = 'The launch is on track: QA and docs are left, both due Friday.';
    const done1 = await finishEdit(one, { attempt: a1, text: final1 });
    const edits3 = tgCalls('editMessageText', mark);
    const reply1 = (await s.q('SELECT external_message_id, status FROM pm.chat_messages WHERE reply_to_id = $1', [one]))[0];
    const asked1Row = (await s.q('SELECT status FROM pm.chat_messages WHERE id = $1', [one]))[0];
    check('finish: the draft is edited to the final text at once (never held for the gap), no new message; the reply records the draft', done1.status === 201
      && edits3.length === 3 && edits3[2].body.message_id === draftId && edits3[2].body.text === final1 && tgCalls('sendMessage', mark).length === 1
      && reply1?.external_message_id === String(draftId) && reply1.status === 'sent' && asked1Row?.status === 'replied', { done1: done1.body, edits3: edits3.slice(2), reply1 });

    // finish: a short rate limit is waited out; long text fills the draft and the rest goes as new messages.
    const two = await tgAsk();
    const a2 = (await startEdit(two, ['edit'])).body?.data?.attempt as number;
    const mark2 = tg.length;
    await checkpoint(two, a2, 1, 'Writing the long report.');
    const draft2 = tgMessageId;
    tgQueue.editMessageText = [tgLimited(1)];
    const long = `${'word '.repeat(1000)}end`;
    const waitedFrom = Date.now();
    const done2 = await finishEdit(two, { attempt: a2, text: long });
    const waited = Date.now() - waitedFrom;
    const e2 = tgCalls('editMessageText', mark2);
    const s2 = tgCalls('sendMessage', mark2);
    check('finish: a 1 second rate limit is waited out once; long text fills the draft (4000 or fewer) and the rest is a new message', done2.status === 201
      && waited >= 1000 && e2.length === 2 && e2[1].body.message_id === draft2 && e2[1].body.text.length <= 4000 && s2.length === 2
      && `${e2[1].body.text} ${s2[1].body.text}` === long && tgCalls('deleteMessage', mark2).length === 0, { status: done2.status, waited, edits: e2.length, sends: s2.length });

    // finish: a long rate limit removes the draft and sends the reply once.
    const three = await tgAsk();
    const a3 = (await startEdit(three, ['edit'])).body?.data?.attempt as number;
    const mark3 = tg.length;
    await checkpoint(three, a3, 1, 'Checking.');
    const draft3 = tgMessageId;
    tgQueue.editMessageText = [tgLimited(30)];
    const done3 = await finishEdit(three, { attempt: a3, text: 'All checks passed.' });
    const deleted3 = tgCalls('deleteMessage', mark3);
    const s3 = tgCalls('sendMessage', mark3);
    const reply3 = (await s.q('SELECT external_message_id FROM pm.chat_messages WHERE reply_to_id = $1', [three]))[0];
    check('finish: a long rate limit falls back: the draft is deleted, then the reply is sent as one new message', done3.status === 201
      && tgCalls('editMessageText', mark3).length === 1 && deleted3.length === 1 && deleted3[0].body.message_id === draft3
      && s3.length === 2 && s3[1].body.text === 'All checks passed.' && reply3?.external_message_id === String(tgMessageId)
      && tg.findIndex((c, i) => i >= mark3 && c.method === 'deleteMessage') < tg.findIndex((c, i) => i >= mark3 + 2 && c.method === 'sendMessage'), { done3: done3.body, deleted3, sends: s3.length, reply3 });

    // progress: a refused edit stops the stream; a failed turn with no text removes the draft.
    const four = await tgAsk();
    const a4 = (await startEdit(four, ['edit'])).body?.data?.attempt as number;
    const mark4 = tg.length;
    await checkpoint(four, a4, 1, 'Starting.');
    const draft4 = tgMessageId;
    clock.pass(2_100);
    tgQueue.editMessageText = [tgLimited(5)];
    const refusedEdit = await checkpoint(four, a4, 2, 'Starting. More.');
    const refusedAgain = await checkpoint(four, a4, 3, 'Starting. More. Again.');
    check('progress: a rate limited edit is 409 not_streaming (why edit_failed); later posts are refused without calling Telegram', refusedEdit.status === 409
      && reason(refusedEdit) === 'not_streaming' && refusedEdit.body.error.details.why === 'edit_failed' && refusedAgain.status === 409
      && refusedAgain.body?.error?.details?.why === 'edit_failed' && tgCalls('editMessageText', mark4).length === 1, { refusedEdit: refusedEdit.body, refusedAgain: refusedAgain.body });
    const failed4 = await finishEdit(four, { attempt: a4, outcome: 'failed' });
    await settle();
    const deleted4 = tgCalls('deleteMessage', mark4);
    check('finish failed without text: handled, and the draft is deleted (after the answer) and forgotten', failed4.status === 200
      && deleted4.length === 1 && deleted4[0].body.message_id === draft4 && (await draftOf(four)) === null, { failed4: failed4.body, deleted4 });

    // Two servers: a draft another server recorded firstPost wins; this one's message goes.
    const five = await tgAsk();
    const a5 = (await startEdit(five, ['edit'])).body?.data?.attempt as number;
    await s.q('UPDATE pm.chat_messages SET stream_draft = $2::jsonb WHERE id = $1', [five, JSON.stringify({ message_id: '9001', conversation_id: '4242', thread_id: null, via: 'bot' })]);
    const mark5 = tg.length;
    const raced = await checkpoint(five, a5, 1, 'First words.');
    const ours = tgMessageId;
    const deleted5 = tgCalls('deleteMessage', mark5);
    check('edit mode: when another server recorded a draft first, this server\'s message is deleted and the recorded one kept', raced.status === 200
      && tgCalls('sendMessage', mark5).length === 1 && deleted5.length === 1 && deleted5[0].body.message_id === ours && (await draftOf(five))?.message_id === '9001', { raced: raced.body, deleted5 });
    // The budget per connection: spent, a post is skipped quietly.
    const budget = LIVE_CHAT.editsPerMinute as Record<string, number>;
    const kept = budget.telegram;
    budget.telegram = 0;
    clock.pass(2_100);
    const overBudget = await checkpoint(five, a5, 2, 'First words. More.');
    budget.telegram = kept;
    const inBudget = await checkpoint(five, a5, 3, 'First words. More words.');
    const e5 = tgCalls('editMessageText', mark5);
    check('edit mode: over the connection\'s edit budget a post is skipped quietly; within it, the winning draft is edited', overBudget.status === 200
      && overBudget.body?.data?.sent === false && inBudget.body?.data?.sent === true && e5.length === 1 && e5[0].body.message_id === 9001, { overBudget: overBudget.body, inBudget: inBudget.body, e5 });

    // An approval holds the finish (202): the draft goes.
    const six = await tgAsk();
    const viaMcpStart = await viaMcp('start_chat_message', s.keys.relay, { message_id: six, instance: 'r1', stream_modes: ['edit'] }, s.relay);
    const a6 = viaMcpStart?.data?.attempt as number;
    check('MCP: start_chat_message takes stream_modes and answers stream_mode edit', viaMcpStart?.ok === true && viaMcpStart.data?.stream_mode === 'edit', viaMcpStart);
    const mark6 = tg.length;
    await checkpoint(six, a6, 1, 'Almost there.');
    const draft6 = tgMessageId;
    await s.q("UPDATE pm.team_members SET autonomy = 'ask_all' WHERE id = $1", [s.relay]);
    const held = await finishEdit(six, { attempt: a6, text: 'Here is the answer.' });
    await settle();
    await s.q("UPDATE pm.team_members SET autonomy = 'autonomous' WHERE id = $1", [s.relay]);
    const deleted6 = tgCalls('deleteMessage', mark6);
    check('finish held by an approval (202): the draft is deleted and forgotten, nothing edited', held.status === 202 && deleted6.length === 1
      && deleted6[0].body.message_id === draft6 && tgCalls('editMessageText', mark6).length === 0 && (await draftOf(six)) === null, { held: held.status, deleted6 });

    // The runtime posts exactly edit_every_ms after its last post started: a post that arrives a little early is still taken.
    const nine = await tgAsk();
    const a9 = (await startEdit(nine, ['edit'])).body?.data?.attempt as number;
    const mark9 = tg.length;
    clock.stop();
    await checkpoint(nine, a9, 1, 'Counting.');
    clock.pass(2_000 - 250);
    const nearGap = await checkpoint(nine, a9, 2, 'Counting. Twelve so far.');
    clock.run();
    check('edit mode: a post up to 300 ms before the gap (network jitter) is taken, not dropped', nearGap.status === 200 && nearGap.body?.data?.sent === true
      && tgCalls('editMessageText', mark9).length === 1, { nearGap: nearGap.body, edits: tgCalls('editMessageText', mark9).length });
    await finishEdit(nine, { attempt: a9, text: 'Twelve.' });

    // A slow first send: the runtime gave up waiting and finished meanwhile. One message stays.
    const seven = await tgAsk();
    const a7 = (await startEdit(seven, ['edit'])).body?.data?.attempt as number;
    await settle();
    const mark7 = tg.length;
    const draft7 = tgMessageId + 1;
    const land7 = slowSend();
    const slow7 = checkpoint(seven, a7, 1, 'Looking into it.');
    await sending(mark7);
    const done7 = await finishEdit(seven, { attempt: a7, text: 'All good: nothing is late.' });
    land7();
    const late7 = await slow7;
    await settle();
    const sends7 = tgCalls('sendMessage', mark7);
    const deleted7 = tgCalls('deleteMessage', mark7);
    const reply7 = (await s.q('SELECT external_message_id FROM pm.chat_messages WHERE reply_to_id = $1', [seven]))[0];
    check('slow first draft: a finish meanwhile sends the reply; the draft that lands later is deleted and never recorded (one message stays)', done7.status === 201
      && late7.status === 200 && late7.body?.data?.sent === false && sends7.length === 2 && deleted7.length === 1 && deleted7[0].body.message_id === draft7
      && reply7?.external_message_id === String(draft7 + 1) && (await draftOf(seven)) === null, { done7: done7.status, late7: late7.body, sends: sends7.length, deleted7, reply7, draft: await draftOf(seven) });

    // The same with a failed turn: nothing is posted and the late draft goes.
    const eight = await tgAsk();
    const a8 = (await startEdit(eight, ['edit'])).body?.data?.attempt as number;
    await settle();
    const mark8 = tg.length;
    const draft8 = tgMessageId + 1;
    const land8 = slowSend();
    const slow8 = checkpoint(eight, a8, 1, 'Trying.');
    await sending(mark8);
    const failed8 = await finishEdit(eight, { attempt: a8, outcome: 'failed' });
    land8();
    await slow8;
    await settle();
    const deleted8 = tgCalls('deleteMessage', mark8);
    check('slow first draft: a failed turn meanwhile leaves no message (the late draft is deleted, nothing recorded)', failed8.status === 200
      && tgCalls('sendMessage', mark8).length === 1 && deleted8.length === 1 && deleted8[0].body.message_id === draft8 && (await draftOf(eight)) === null,
    { failed8: failed8.body, deleted8, draft: await draftOf(eight) });

    // Finished on another server (this one never heard): the request is answered, so the guarded write refuses the late draft.
    const ten = await tgAsk();
    const a10 = (await startEdit(ten, ['edit'])).body?.data?.attempt as number;
    await settle();
    const mark10 = tg.length;
    const draft10 = tgMessageId + 1;
    const land10 = slowSend();
    const slow10 = checkpoint(ten, a10, 1, 'On it.');
    await sending(mark10);
    await s.q("UPDATE pm.chat_messages SET status = 'replied', handled_at = now() WHERE id = $1", [ten]);
    land10();
    const late10 = await slow10;
    const deleted10 = tgCalls('deleteMessage', mark10);
    check('slow first draft: answered on another server meanwhile, the late draft is deleted, not recorded, and progress hears message_done', late10.status === 409
      && reason(late10) === 'message_done' && deleted10.length === 1 && deleted10[0].body.message_id === draft10 && (await draftOf(ten)) === null,
    { late10: late10.body, deleted10, draft: await draftOf(ten) });

    // in_thread false: the draft replied to the request in the group, the reply goes on its own, so the draft goes and the reply is sent.
    const eleven = await tgAsk(false);
    const a11 = (await startEdit(eleven, ['edit'])).body?.data?.attempt as number;
    const mark11 = tg.length;
    await checkpoint(eleven, a11, 1, 'Checking the group.');
    const draft11 = tgMessageId;
    const stored11 = await draftOf(eleven);
    const done11 = await finishEdit(eleven, { attempt: a11, text: 'Posted on its own.', in_thread: false });
    const sends11 = tgCalls('sendMessage', mark11);
    const deleted11 = tgCalls('deleteMessage', mark11);
    check('in_thread false after a draft that replied to the request: the draft is deleted and the reply sent on its own, not edited in', done11.status === 201
      && sends11.length === 2 && sends11[0].body.reply_parameters !== undefined && stored11?.reply_to === sends11[0].body.reply_parameters?.message_id?.toString()
      && sends11[1].body.text === 'Posted on its own.' && sends11[1].body.reply_parameters === undefined
      && deleted11.length === 1 && deleted11[0].body.message_id === draft11 && tgCalls('editMessageText', mark11).length === 0,
    { done11: done11.status, sends11, deleted11, stored11 });

    // An edit failed here (it may still land late): finish never edits the draft; it goes and the reply is sent as a new message.
    const fourteen = await tgAsk();
    const a14 = (await startEdit(fourteen, ['edit'])).body?.data?.attempt as number;
    const mark14 = tg.length;
    await checkpoint(fourteen, a14, 1, 'Reading the notes.');
    const draft14 = tgMessageId;
    clock.pass(2_100);
    tgQueue.editMessageText = [tgLimited(5)];
    const broken14 = await checkpoint(fourteen, a14, 2, 'Reading the notes. Three found.');
    const done14 = await finishEdit(fourteen, { attempt: a14, text: 'Three notes, all about the launch.' });
    const sends14 = tgCalls('sendMessage', mark14);
    const deleted14 = tgCalls('deleteMessage', mark14);
    const reply14 = (await s.q('SELECT external_message_id FROM pm.chat_messages WHERE reply_to_id = $1', [fourteen]))[0];
    check('finish after a failed edit: the draft is deleted and the reply sent as a new message, never edited in', broken14.status === 409 && done14.status === 201
      && tgCalls('editMessageText', mark14).length === 1 && deleted14.length === 1 && deleted14[0].body.message_id === draft14
      && sends14.length === 2 && sends14[1].body.text === 'Three notes, all about the launch.' && reply14?.external_message_id === String(tgMessageId),
    { done14: done14.status, edits: tgCalls('editMessageText', mark14).length, deleted14, sends: sends14.length, reply14 });

    // Another server's slow first draft is recorded after finish read the request and before it marked it answered
    // (a trigger writes it in that window): the reply's own write sees it, and it is deleted.
    await db.exec(`CREATE TABLE public.late_drafts (id uuid PRIMARY KEY, draft jsonb NOT NULL);
      CREATE FUNCTION public.land_late_draft() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF OLD.status IN ('pending', 'notified') AND NEW.status IN ('replied', 'handled') AND NEW.stream_draft IS NULL THEN
          NEW.stream_draft := (SELECT draft FROM public.late_drafts WHERE id = NEW.id);
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER land_late_draft BEFORE UPDATE ON pm.chat_messages FOR EACH ROW EXECUTE FUNCTION public.land_late_draft();`);
    const lateDraft = (id: string, messageId: string) => s.q('INSERT INTO public.late_drafts (id, draft) VALUES ($1, $2::jsonb)',
      [id, JSON.stringify({ message_id: messageId, conversation_id: '4242', thread_id: null, via: 'bot' })]);
    const twelve = await tgAsk();
    const a12 = (await startEdit(twelve, ['edit'])).body?.data?.attempt as number;
    await settle();
    const mark12 = tg.length;
    await lateDraft(twelve, '9200');
    const done12 = await finishEdit(twelve, { attempt: a12, text: 'The final answer.' });
    await settle();
    const deleted12 = tgCalls('deleteMessage', mark12);
    check('finish: a draft recorded between finish\'s read and its replied write is deleted after the answer and forgotten', done12.status === 201
      && tgCalls('sendMessage', mark12).length === 1 && deleted12.length === 1 && deleted12[0].body.message_id === 9200 && (await draftOf(twelve)) === null,
    { done12: done12.status, deleted12, draft: await draftOf(twelve) });
    const thirteen = await tgAsk();
    const a13 = (await startEdit(thirteen, ['edit'])).body?.data?.attempt as number;
    await settle();
    const mark13 = tg.length;
    await lateDraft(thirteen, '9201');
    const failed13 = await finishEdit(thirteen, { attempt: a13, outcome: 'failed' });
    await settle();
    const deleted13 = tgCalls('deleteMessage', mark13);
    check('finish failed: a draft recorded between its read and its handled write is deleted after the answer and forgotten', failed13.status === 200
      && tgCalls('sendMessage', mark13).length === 0 && deleted13.length === 1 && deleted13[0].body.message_id === 9201 && (await draftOf(thirteen)) === null,
    { failed13: failed13.body, deleted13, draft: await draftOf(thirteen) });
    chatHttp.fetch = plainStub;

    // Send now and an ordinary queued follow-up both name the exact inbound request.
    const guardSql = readFileSync(new URL('../supabase/migrations/20261216184000_chat_turn_guard.sql', import.meta.url), 'utf8');
    await db.exec(guardSql);
    await db.exec(guardSql);
    const guarded = (fields: Loose) => call(sendRoute.POST, '/api/v1/chat/app/messages', s.keys.ana,
      { agent_id: s.nova, text: 'Include Tuesday', client_id: randomUUID(), ...fields });
    const addition = { interrupt_of: toNova, client_id: randomUUID(), quotes: [{ message_id: toNova, excerpt: 'yesterday', note: 'And today' }] };
    check('send now: an approval gate leaves the request untouched', (await guarded(addition)).status === 409);
    await s.q("UPDATE pm.team_members SET autonomy = 'autonomous' WHERE id = $1", [s.nova]);
    check('send now: other conversations are refused', (await guarded({ interrupt_of: running })).status === 404);
    check('send now: the full prompt must fit before interrupting', (await guarded({ interrupt_of: toNova, text: 'x'.repeat(7999) })).status === 422);
    check('queue: a still-running request has no saved answer', (await guarded({ after_reply_to: toNova })).status === 409);
    const refId = randomUUID();
    await s.q('UPDATE pm.chat_messages SET app_context=$1, attachments=$2 WHERE id=$3', [
      JSON.stringify({ refs: [{ kind: 'task', id: refId, name: 'Private task', agent_can_open: false }] }),
      JSON.stringify([{ kind: 'document', name: 'report.txt', ref: 'fixture-file' }]), toNova,
    ]);
    const sentNow = await guarded(addition);
    const replaced = sentNow.body?.data?.message;
    const retryNow = await guarded(addition);
    const replacedOld = (await s.q("SELECT status, stop_requested_at, (SELECT count(*)::int FROM pm.event_feed WHERE subject_id=$1 AND event_type='chat.stop') AS stops FROM pm.chat_messages WHERE id=$1", [toNova]))[0];
    check('send now: raw text, one saved copy, one stop and the old request closed',
      sentNow.status === 201 && replaced?.interrupt_of === toNova && replaced.text === 'Include Tuesday'
      && retryNow.body?.data?.message?.id === replaced.id && replacedOld.status === 'handled' && replacedOld.stop_requested_at && replacedOld.stops === 1, { sentNow, replacedOld });
    if (replaced?.id) {
      const changed = await guarded({ ...addition, text: 'A different message' });
      check('send now: reusing the key for a different request fails', changed.status === 409 && reason(changed) === 'client_id_used', changed);
      const stillBusy = await dispatch(s.keys.nova, replaced.id);
      check('send now: the worker must release its conversation before the next turn', reason(stillBusy) === 'earlier_request', stillBusy);
      const stopFallback = await progress(s.keys.nova, toNova, { instance: 'n1', attempt: novaStart.body.data.attempt, seq: 3, kind: 'delta', offset: 0, delta: 'x' });
      check('send now: even if the event was missed, progress confirms stop', stopFallback.body?.error?.details?.why === 'stopped', stopFallback);
      const refused = await s.q("SELECT pm.chat_record_app_reply($1, $2, 'n1', 'Late reply')", [toNova, s.nova])
        .then(() => false, (error) => error.code === 'PCT01');
      check('send now: SQL refuses an answer that passed the lease check before the stop', refused);
      const partial = await finish(s.keys.nova, toNova, { instance: 'n1', text: 'Half an answer' });
      check('send now: a late partial is never posted', partial.status === 409 && reason(partial) === 'message_done'
        && !(await s.q('SELECT id FROM pm.chat_messages WHERE reply_to_id=$1', [toNova])).length, partial);
      const convId = novaStart.body.data.conversation.id;
      await call(conversationReleaseRoute.POST, `/api/v1/chat/conversations/${convId}/release`, s.keys.nova, { instance_id: 'n1' }, convId);
      const againNow = await guarded({ interrupt_of: replaced.id, text: 'Use a table' });
      const newest = againNow.body?.data?.message?.id;
      const oldStart = await dispatch(s.keys.nova, replaced.id);
      check('send now: pre-claim interruption closes the previous request', oldStart.status === 409 && reason(oldStart) === 'message_done', oldStart);
      const combined = await dispatch(s.keys.nova, newest);
      const words = combined.body?.data?.message?.text ?? '';
      check('send now: one request includes original text, quoted reply and both additions',
        ['Remind me what I asked yesterday', 'And today', 'Include Tuesday', 'Use a table'].every((part) => words.includes(part)), combined);
      check('send now: protected refs stay redacted, files reach the agent once and stay on the original bubble',
        words.includes(refId) && !words.includes('Private task') && combined.body?.data?.message?.attachments?.length === 1
        && combined.body.data.message.attachments[0].download.path.includes(newest) && !replaced.attachments.length, combined.status);
      check('send now: history retains the link and separate words', (await thread(s.nova)).messages.some((m: Loose) => m.id === newest && m.interrupt_of === replaced.id && m.text === 'Use a table'));
      const oneAnswer = await finish(s.keys.nova, newest, { instance: 'w1', text: 'One reply' });
      check('send now: if the answer won, nothing else is sent', oneAnswer.status === 201 && (await guarded({ interrupt_of: newest })).status === 409);
      const duplicate = await finish(s.keys.nova, newest, { instance: 'w1', text: 'A repeated response' });
      check('send now: a retry cannot add a second combined answer', duplicate.status === 409 && reason(duplicate) === 'message_done', duplicate);
      await s.q("UPDATE pm.team_members SET autonomy = 'ask_all' WHERE id = $1", [s.nova]);
      const afterSaved = await guarded({ after_reply_to: newest });
      check('queue: an agent that requires approval can take a follow-up after a saved reply', afterSaved.status === 201, afterSaved);
      check('queue: a matching saved answer allows only the next request', (await guarded({ after_reply_to: newest })).status === 409);
      const followUp = await start(s.keys.nova, afterSaved.body?.data?.message?.id, 'w1');
      check('queue: the new reply still requires approval', followUp.body?.data?.stream === false && followUp.body.data.stream_reason === 'held', followUp.body?.data);
      await s.q("UPDATE pm.team_members SET autonomy = 'autonomous' WHERE id = $1", [s.nova]);
      await s.q('UPDATE pm.chat_timelines SET context_reset_at=now() WHERE member_id=$1 AND agent_id=$2', [s.ana, s.nova]);
      check('send now: a new topic invalidates the target', (await guarded({ interrupt_of: afterSaved.body?.data?.message?.id })).status === 409);
    }

    // ── The private topic policy (last, once nothing else uses the database) ──
    await settle();
    // What Realtime does when someone joins a private topic: reads realtime.messages as them with the topic set.
    await db.query("INSERT INTO realtime.messages (topic, extension, event, private) VALUES ($1, 'broadcast', 'progress', true), ($2, 'broadcast', 'progress', true)",
      [`pm:chat:${s.ana}:${s.atlas}`, `pm:chat:${s.ben}:${s.atlas}`]);
    const joins = async (role: 'authenticated' | 'anon', who: string | null, topic: string) => {
      await db.exec('BEGIN');
      try {
        await db.query("SELECT set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claim.role', $2, true), set_config('request.jwt.claims', $4, true), set_config('realtime.topic', $3, true)",
          [who ?? '', role, topic, JSON.stringify(who ? { role, sub: who } : { role })]);
        await db.exec(`SET LOCAL ROLE ${role}`);
        return (await db.query<Loose>("SELECT count(*)::int AS n FROM realtime.messages WHERE topic = realtime.topic() AND extension = 'broadcast'")).rows[0].n > 0;
      } finally { await db.exec('ROLLBACK'); }
    };
    const anaOwn = await joins('authenticated', s.users.get(s.ana)!, `pm:chat:${s.ana}:${s.atlas}`);
    const anaOther = await joins('authenticated', s.users.get(s.ana)!, `pm:chat:${s.ben}:${s.atlas}`);
    const anon = await joins('anon', null, `pm:chat:${s.ana}:${s.atlas}`);
    const lookalike = await joins('authenticated', s.users.get(s.ana)!, `pm:chatx:${s.ana}:${s.atlas}`);
    check('private topic: Ana receives her own topic only; Ben\'s, a look-alike topic and anon get nothing', anaOwn && !anaOther && !anon && !lookalike, { anaOwn, anaOther, anon, lookalike });
  } finally {
    globalThis.fetch = realFetch;
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.log(`live chat: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exit(1);
  }
  console.log(`live chat: all ${passed} checks passed`);
}

main().catch((error) => {
  for (const failure of failures) console.log(`  - ${failure}`);
  console.error(error);
  process.exit(1);
});
