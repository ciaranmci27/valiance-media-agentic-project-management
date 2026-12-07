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
 *
 *   npm run -s test:live-chat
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
const APP_KEY = 'a'.repeat(64);
const SCOPES = ['notifications.manage_own', 'projects.read', 'tasks.read'];
const MIGRATION = readFileSync(new URL('../supabase/migrations/20261211000000_live_chat.sql', import.meta.url), 'utf8');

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
    atlas: await key(atlas, [...SCOPES, 'agents.act_for']), nova: await key(nova, SCOPES),
  };
  // Every write to a person's timeline, counted (what live sync echoes to their screens).
  await db.exec(`CREATE TABLE public.timeline_writes (at timestamptz DEFAULT clock_timestamp(), member_id uuid, agent_id uuid, row jsonb);
    CREATE FUNCTION public.count_timeline_write() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER AS $$
    BEGIN INSERT INTO public.timeline_writes (member_id, agent_id, row) VALUES (NEW.member_id, NEW.agent_id, to_jsonb(NEW)); RETURN NULL; END $$;
    CREATE TRIGGER count_timeline_write AFTER INSERT OR UPDATE ON pm.chat_timelines FOR EACH ROW EXECUTE FUNCTION public.count_timeline_write();`);
  return { q, ana, ben, atlas, nova, keys, users };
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
    const settle = () => sleep(150);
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
    const noRealtime = await start(s.keys.atlas, quiet, 'w1');
    check('start without Realtime: claimed, stream false (realtime_off)', noRealtime.status === 200 && noRealtime.body?.data?.claimed === true
      && noRealtime.body.data.stream === false && noRealtime.body.data.stream_reason === 'realtime_off', noRealtime.body);
    await call(releaseRoute.POST, `/api/v1/chat/messages/${quiet}/release`, s.keys.atlas, { instance_id: 'w1' }, quiet);

    // ── Realtime installed: the policy goes in ──────────────────────────
    await db.exec(REALTIME_STUB);
    await db.exec(MIGRATION);
    await db.exec(MIGRATION);
    const policy = (await db.query<Loose>("SELECT policyname, cmd, roles::text AS roles FROM pg_policies WHERE schemaname = 'realtime' AND tablename = 'messages'")).rows;
    check('migration with Realtime: one SELECT policy "pm: chat progress" for authenticated, no insert policy, safe twice', policy.length === 1
      && policy[0].policyname === 'pm: chat progress' && policy[0].cmd === 'SELECT' && /authenticated/.test(policy[0].roles), policy);
    resetLiveChatCaches();

    // ── start: one call, one timeline write ─────────────────────────────
    const asked = await send(s.atlas, 'Find the budget task');
    const before = await timelineWrites();
    const started = await start(s.keys.atlas, asked, 'w1');
    const afterStart = await timelineWrites();
    const d = started.body?.data;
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
    await sleep(1100);
    const sentBefore = broadcasts.length;
    const first = await progress(s.keys.atlas, asked, { instance: 'w1', attempt, seq: 1, kind: 'delta', offset: 0, delta: 'Looking' });
    const firstCast = broadcasts[sentBefore];
    check('progress: broadcast on Ana\'s private topic for this agent, with the message, conversation and attempt', first.status === 200 && first.body?.data?.ok === true && first.body.data.sent === true
      && firstCast?.topic === `pm:chat:${s.ana}:${s.atlas}` && firstCast.event === 'progress' && firstCast.private === true && firstCast.auth === 'Bearer fake-service-key'
      && firstCast.payload.message_id === asked && firstCast.payload.conversation_id === row.chat_conversation_id && firstCast.payload.attempt === attempt
      && firstCast.payload.kind === 'delta' && firstCast.payload.offset === 0 && firstCast.payload.delta === 'Looking' && firstCast.payload.seq === 1, { first: first.body, firstCast });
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
    // ── The private topic policy (last, once nothing else uses the database) ──
    await sleep(500);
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
