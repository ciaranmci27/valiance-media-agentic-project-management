/**
 * Voice note transcripts kept with the chat message
 * (20261212600000_chat_transcripts.sql, lib/chat/transcripts.ts), through
 * the real v1 routes (withApi, supabase-js, a fake PostgREST over PGlite)
 * and MCP:
 * - The migration: additive, safe twice, transcript text with a 20000
 *   character check; retention's body is the previous one with only the
 *   chat step changed; schema.sql ends with it.
 * - Before the update: the route answers 503 migration_pending, and every
 *   read (start's history, GET message, the list, the app's thread) still
 *   works, with transcript null.
 * - The route: the agent holding its audio message keeps the words (replace,
 *   repeat); another worker or the agent without its worker (409
 *   claimed_by_other), another agent (404), an unclaimed message (409
 *   not_claimed), a lease that ran out (409 claim_expired), a message
 *   without audio (422 no_audio), empty or too long (422) are refused. MCP
 *   save_chat_transcript works as REST.
 * - Reads: the transcript is in start's history on the next message, GET
 *   message, its thread, the list and the person's thread in the app.
 * - Retention blanks it with the text (and the preview counts a message
 *   with only a transcript); a recent one keeps it.
 *
 *   npm run -s test:chat-transcripts
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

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
const MIGRATION_FILE = '20261212600000_chat_transcripts.sql';
const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const MIGRATION = readFileSync(join(MIGRATIONS, MIGRATION_FILE), 'utf8');
const VOICE = [{ kind: 'voice', name: 'note.ogg', mime_type: 'audio/ogg', size: 4096, duration_seconds: 6 }];
const PHOTO = [{ kind: 'photo', name: 'shot.png', mime_type: 'image/png', size: 2048 }];

/** The CREATE OR REPLACE FUNCTION pm.apply_data_retention() statement in a SQL text, or null. */
function retentionBody(sql: string): string | null {
  const start = sql.lastIndexOf('CREATE OR REPLACE FUNCTION pm.apply_data_retention()');
  if (start < 0) return null;
  const end = sql.indexOf('\n$$;', start);
  return end < 0 ? null : sql.slice(start, end + 4);
}

function fileChecks() {
  const previous = readdirSync(MIGRATIONS).filter((file) => file.endsWith('.sql') && file < MIGRATION_FILE).sort()
    .map((file) => retentionBody(readFileSync(join(MIGRATIONS, file), 'utf8'))).filter((body): body is string => !!body).pop();
  const now = retentionBody(MIGRATION);
  const before = (previous ?? '').split('\n');
  const after = (now ?? '').split('\n');
  const changed = after.map((line, index) => (line === before[index] ? null : { index, before: before[index], after: line })).filter(Boolean) as { before: string; after: string }[];
  check('retention: the body is the newest previous one with only the chat step changed', !!previous && before.length === after.length && changed.length === 2
    && changed[0].after.trim() === "UPDATE pm.chat_messages SET text = '', quotes = NULL, transcript = NULL WHERE id IN ("
    && changed[1].after.trim() === "WHERE (m.text <> '' OR m.quotes IS NOT NULL OR m.transcript IS NOT NULL) AND m.created_at < v_cutoff", changed);
  const schema = readFileSync(join(MIGRATIONS, '..', 'schema.sql'), 'utf8');
  check('schema.sql: ends with this migration under its banner, so its retention is the newest', retentionBody(schema) === now
    && schema.includes(`-- CHAT TRANSCRIPTS (${MIGRATION_FILE})\n-- ============================================================\n${MIGRATION}`));
}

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
  const atlas = await member('Atlas', 'agent');
  const nova = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ('Nova', 'nova@example.com', 'agent', $1, 'personal-assistant') RETURNING id", [ana]))[0].id;
  await q("UPDATE pm.team_members SET autonomy = 'autonomous' WHERE id = ANY($1::uuid[])", [[atlas, nova]]);
  const key = async (memberId: string) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, SCOPES]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, SCOPES]);
    return secret;
  };
  return { q, ana, atlas, nova, keys: { ana: await key(ana), atlas: await key(atlas), nova: await key(nova) } };
}

async function main() {
  fileChecks();
  const db = await createFullSchemaDatabase();
  // A database before the update: no transcript column.
  await db.exec('ALTER TABLE pm.chat_messages DROP COLUMN transcript');
  const server = await startFakePostgrest(db);
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: APP_KEY,
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  const s = await seed(db);

  try {
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const startRoute = await import('../src/app/api/v1/chat/messages/[id]/start/route');
    const finishRoute = await import('../src/app/api/v1/chat/messages/[id]/finish/route');
    const transcriptRoute = await import('../src/app/api/v1/chat/messages/[id]/transcript/route');
    const messageRoute = await import('../src/app/api/v1/chat/messages/[id]/route');
    const listRoute = await import('../src/app/api/v1/chat/messages/route');
    const threadRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/route');
    const { resetAppChatColumnChecks } = await import('../src/lib/chat/app');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, path: string, apiKey: string, body: unknown = {}, id = ''): Promise<Answer> => {
      const get = !body || path.includes('?') || handler === (messageRoute.GET as never);
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method: get ? 'GET' : 'POST',
        headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        ...(get ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve({ id }) } as never);
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    /** Ana writes to Nova in the app, with files when given (stored as a provider's would be). */
    const send = async (text: string, files: unknown[] | null = VOICE) => {
      const sent = await call(sendRoute.POST, '/api/v1/chat/app/messages', s.keys.ana, { agent_id: s.nova, text });
      await sleep(150);
      const id = sent.body?.data?.message?.id as string;
      if (files) await s.q('UPDATE pm.chat_messages SET attachments = $2::jsonb WHERE id = $1', [id, JSON.stringify(files)]);
      return id;
    };
    const start = (id: string, instance = 'w1') => call(startRoute.POST, `/api/v1/chat/messages/${id}/start`, s.keys.nova, { instance }, id);
    const save = (id: string, body: Loose, key = s.keys.nova) => call(transcriptRoute.POST, `/api/v1/chat/messages/${id}/transcript`, key, body, id);
    const readOne = (id: string) => call(messageRoute.GET as never, `/api/v1/chat/messages/${id}`, s.keys.nova, null, id);
    const list = () => call(listRoute.GET as never, '/api/v1/chat/messages?status=all&limit=100', s.keys.nova);
    const thread = async () => (await call(threadRoute.GET as never, `/api/v1/chat/app/conversations/${s.nova}?limit=50`, s.keys.ana, null, s.nova)).body?.data;
    const historyOf = (answer: Answer, id: string) => (answer.body?.data?.conversation?.messages ?? []).find((m: Loose) => m.id === id);

    // ── Before the update ───────────────────────────────────────────────
    resetAppChatColumnChecks();
    const early = await send('Listen to this');
    const earlyStart = await start(early);
    const earlySave = await save(early, { transcript: 'Book the venue for Friday', instance_id: 'w1' });
    check('before the update: the route answers 503 migration_pending', earlySave.status === 503 && reason(earlySave) === 'migration_pending', earlySave.body);
    const earlyOne = await readOne(early);
    const earlyThread = await thread();
    const earlyList = await list();
    check('before the update: start\'s history, GET message, the list and the app\'s thread still read, transcript null',
      earlyStart.status === 200 && historyOf(earlyStart, early)?.transcript === null
      && earlyOne.status === 200 && earlyOne.body?.data?.transcript === null
      && earlyList.status === 200 && earlyList.body?.data?.messages?.find((m: Loose) => m.id === early)?.transcript === null
      && earlyThread?.messages?.find((m: Loose) => m.id === early)?.transcript === null,
    { start: earlyStart.status, history: historyOf(earlyStart, early), one: earlyOne.body, list: earlyList.status, thread: earlyThread?.messages?.length });

    // ── The migration ───────────────────────────────────────────────────
    let twice = true;
    try { await db.exec(MIGRATION); await db.exec(MIGRATION); } catch (error) { twice = false; check('migration: runs twice', false, String(error)); }
    const column = (await s.q("SELECT data_type, is_nullable FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = 'chat_messages' AND column_name = 'transcript'"))[0];
    let tooLongStored = true;
    try { await s.q("UPDATE pm.chat_messages SET transcript = repeat('a', 20001) WHERE id = $1", [early]); } catch { tooLongStored = false; }
    check('migration: safe twice; transcript text, null by default, at most 20000 characters', twice && column?.data_type === 'text' && column.is_nullable === 'YES' && !tooLongStored, { column, tooLongStored });
    resetAppChatColumnChecks();

    // ── The route ───────────────────────────────────────────────────────
    const saved = await save(early, { transcript: '  Book the venue for Friday  ', instance_id: 'w1' });
    const stored = (await s.q('SELECT transcript FROM pm.chat_messages WHERE id = $1', [early]))[0];
    check('route: the agent holding its voice note keeps the words, trimmed (200 { id, transcript })', saved.status === 200 && saved.body?.data?.id === early
      && saved.body.data.transcript === 'Book the venue for Friday' && stored?.transcript === 'Book the venue for Friday', { saved: saved.body, stored });
    const again = await save(early, { transcript: 'Book the venue for Friday', instance_id: 'w1' });
    const replaced = await save(early, { transcript: 'Book the venue for Friday at noon', instance_id: 'w1' });
    const afterReplace = (await s.q('SELECT transcript FROM pm.chat_messages WHERE id = $1', [early]))[0];
    check('route: the same again changes nothing; a new one replaces it', again.status === 200 && again.body?.data?.transcript === 'Book the venue for Friday'
      && replaced.status === 200 && afterReplace?.transcript === 'Book the venue for Friday at noon', { again: again.body, replaced: replaced.body, afterReplace });
    const otherWorker = await save(early, { transcript: 'Not mine', instance_id: 'w2' });
    const noWorker = await save(early, { transcript: 'Not mine' });
    check('route: another worker, or the agent without its worker, is refused (409 claimed_by_other)', otherWorker.status === 409 && reason(otherWorker) === 'claimed_by_other'
      && noWorker.status === 409 && reason(noWorker) === 'claimed_by_other', { otherWorker: otherWorker.body, noWorker: noWorker.body });
    const otherAgent = await save(early, { transcript: 'Not mine' }, s.keys.atlas);
    check('route: another agent reads it as missing (404)', otherAgent.status === 404, otherAgent.body);
    const unclaimed = await send('Another note');
    const notClaimed = await save(unclaimed, { transcript: 'Words' });
    check('route: a message nobody holds is refused (409 not_claimed)', notClaimed.status === 409 && reason(notClaimed) === 'not_claimed', notClaimed.body);
    await start(unclaimed, 'w1');
    await s.q("UPDATE pm.chat_messages SET claim_expires_at = now() - interval '1 second' WHERE id = $1", [unclaimed]);
    const expired = await save(unclaimed, { transcript: 'Words', instance_id: 'w1' });
    check('route: a lease that ran out is refused (409 claim_expired)', expired.status === 409 && reason(expired) === 'claim_expired', expired.body);
    const empty = await save(early, { transcript: '   ', instance_id: 'w1' });
    const tooLong = await save(early, { transcript: 'a'.repeat(20001), instance_id: 'w1' });
    check('route: empty or longer than 20000 characters is 422', empty.status === 422 && tooLong.status === 422, { empty: empty.status, tooLong: tooLong.status });
    const unchanged = (await s.q('SELECT array_agg(transcript) AS t FROM pm.chat_messages WHERE id = ANY($1::uuid[])', [[early, unclaimed]]))[0].t;
    check('route: nothing refused changed a transcript', JSON.stringify(unchanged?.sort()) === JSON.stringify(['Book the venue for Friday at noon', null].sort()), unchanged);

    // Finished, then the next message: start's history carries the words.
    const finished = await call(finishRoute.POST, `/api/v1/chat/messages/${early}/finish`, s.keys.nova, { instance: 'w1', text: 'Booked.' }, early);
    const photo = await send('And this photo', PHOTO);
    const next = await start(photo, 'w1');
    check('reads: start\'s history on the next message carries the earlier voice note\'s transcript; a message without one reads null', finished.status === 201
      && historyOf(next, early)?.transcript === 'Book the venue for Friday at noon' && historyOf(next, photo)?.transcript === null,
    { finished: finished.status, early: historyOf(next, early), photo: historyOf(next, photo) });
    const noAudio = await save(photo, { transcript: 'A photo has no words', instance_id: 'w1' });
    check('route: a message without a voice note or audio file is refused (422 no_audio)', noAudio.status === 422 && reason(noAudio) === 'no_audio', noAudio.body);
    const one = await readOne(early);
    const photoRead = await readOne(photo);
    const listed = await list();
    check('reads: GET message and the list carry it; the next message\'s thread carries it too', one.body?.data?.transcript === 'Book the venue for Friday at noon'
      && listed.body?.data?.messages?.find((m: Loose) => m.id === early)?.transcript === 'Book the venue for Friday at noon'
      && photoRead.body?.data?.transcript === null && photoRead.body?.data?.thread?.find((m: Loose) => m.id === early)?.transcript === 'Book the venue for Friday at noon',
    { one: one.body?.data?.transcript, thread: photoRead.body?.data?.thread });
    const appThread = await thread();
    const inApp = appThread?.messages?.find((m: Loose) => m.id === early);
    const reply = appThread?.messages?.find((m: Loose) => m.reply_to === early);
    check('reads: the person\'s thread in the app shows what was heard under the voice note; the answer has none', inApp?.transcript === 'Book the venue for Friday at noon'
      && reply && reply.transcript === null, { inApp, reply });

    // ── MCP ─────────────────────────────────────────────────────────────
    const tool = PM_TOOLS.find((t) => t.name === 'save_chat_transcript')!;
    await s.q('UPDATE pm.chat_messages SET attachments = $2::jsonb WHERE id = $1', [photo, JSON.stringify([...PHOTO, { kind: 'audio', name: 'memo.m4a', mime_type: 'audio/mp4', size: 9000 }])]);
    const viaMcp = tool ? outcomeResult(await tool.run(tool.input.parse({ message_id: photo, transcript: 'The memo, as heard', instance_id: 'w1' }) as Record<string, unknown>,
      routeCaller({ key: s.keys.nova, origin: 'http://localhost' }), { memberId: s.nova }), tool.write).structuredContent as Loose : null;
    check('MCP: save_chat_transcript works as REST (an audio file counts too)', viaMcp?.ok === true && viaMcp.data?.transcript === 'The memo, as heard', viaMcp);

    // ── Retention blanks it with the text ───────────────────────────────
    await s.q('UPDATE pm.business_settings SET chat_retention_days = 7');
    const old = async (text: string) => (await s.q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, is_direct, is_request, text, attachments, transcript, created_at)
      SELECT connection_id, 'inbound', 'replied', conversation_id, member_id, agent_id, true, true, $2, $3::jsonb, 'Old words heard', now() - interval '30 days' FROM pm.chat_messages WHERE id = $1 RETURNING id`,
    [early, text, JSON.stringify(VOICE)]))[0].id;
    const oldWithText = await old('Old caption');
    const oldOnlyHeard = await old('');
    const { retentionPreview } = await import('../src/lib/api/data-retention');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const preview = await retentionPreview(getServiceClient(), { chat_retention_days: 7 });
    const [{ n: due }] = await s.q<{ n: number }>("SELECT count(*)::int AS n FROM pm.chat_messages WHERE (text <> '' OR quotes IS NOT NULL OR transcript IS NOT NULL) AND created_at < now() - interval '7 days'");
    check('retention: the preview counts a message with only a transcript too, as the job does', preview.chat_retention_days === due && due >= 2, { preview, due });
    const retention = (await s.q<{ r: Loose }>('SELECT pm.apply_data_retention() AS r'))[0]?.r;
    const blanked = await s.q('SELECT text, transcript FROM pm.chat_messages WHERE id = ANY($1::uuid[])', [[oldWithText, oldOnlyHeard]]);
    const recent = (await s.q('SELECT transcript FROM pm.chat_messages WHERE id = $1', [early]))[0];
    check('retention: an old message loses its text and its transcript, even one with only a transcript; a recent one keeps it', retention?.chat_texts >= 2
      && blanked.length === 2 && blanked.every((row: Loose) => row.text === '' && row.transcript === null) && recent?.transcript === 'Book the venue for Friday at noon', { retention, blanked, recent });
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.log(`chat transcripts: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.log(`  - ${failure}`);
    process.exit(1);
  }
  console.log(`chat transcripts: all ${passed} checks passed`);
}

main().catch((error) => {
  for (const failure of failures) console.log(`  - ${failure}`);
  console.error(error);
  process.exit(1);
});
