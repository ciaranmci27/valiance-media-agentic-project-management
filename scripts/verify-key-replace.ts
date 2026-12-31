/**
 * Replacing a key without breaking what uses it, and the alerts when an agent
 * stops getting work done (20261231204031_safe_key_replace.sql), on the real
 * schema behind the PostgREST stand-in, through withApi and the services:
 *
 * - The migration, run twice on the schema before it, matches schema.sql.
 * - A new secret changes nothing until it is used. Then the old one works
 *   while something uses it (8 idle days, 30 at most, never past its own
 *   end), and can be stopped at once. It stays one key all along.
 * - Who may; what is refused; the guard against changing a secret any other way.
 * - An agent turned away with a key that ended tells its people once, and
 *   never while another way in works.
 * - A failed job outside the AI server tells once; one that works settles it.
 * - Rare check-ins: up to 31 days, offline at most 6 hours after a missed one.
 *
 *   npm run -s test:key-replace
 */
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { heartbeatStaleAfterSeconds } from '../src/lib/agent-status';
import { createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Loose = any;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

const MIGRATIONS = join(__dirname, '..', 'supabase', 'migrations');
const MIGRATION = readdirSync(MIGRATIONS).find((name) => name.endsWith('_safe_key_replace.sql'))!;

async function migrationChecks() {
  const sql = readFileSync(join(MIGRATIONS, MIGRATION), 'utf8');
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  check('schema.sql names the migration', schema.includes(`(${MIGRATION})`));
  // The schema before it, from the commit that added the one before (only while that commit is in this clone).
  let before: string;
  try {
    const base = execFileSync('git', ['log', '--diff-filter=A', '--format=%H', '--', `supabase/migrations/${MIGRATION}`], { cwd: join(__dirname, '..'), encoding: 'utf8' }).trim().split('\n').filter(Boolean).pop();
    before = execFileSync('git', ['show', `${base ? `${base}~1` : 'HEAD'}:./supabase/schema.sql`], { cwd: join(__dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return;
  }
  const [old, fresh] = await Promise.all([createFullSchemaDatabase({ schemaSql: before }), createFullSchemaDatabase()]);
  for (let run = 0; run < 2; run++) await old.exec(`BEGIN;\n${sql}\nCOMMIT;`);
  const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(old));
  check('the migration, run twice on the schema before it, matches schema.sql', diff.length === 0, diff.slice(0, 8));
  await Promise.all([old.close(), fresh.close()]);
}

/** Both halves by default; `migration` or `behavior` runs one, so they can run side by side. */
const only = process.argv[2];

async function main() {
  if (only !== 'behavior') await migrationChecks();
  if (only === 'migration') return;
  const db = await createFullSchemaDatabase();
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => { await db.exec('RESET ROLE'); return (await db.query<T>(sql, params)).rows; };
  const fails = async (sql: string, params: unknown[] = []) => q(sql, params).then(() => null, (error: Error) => error.message);
  const person = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id as string;
  };
  const owner = await person('Olivia', 'owner');
  const admin = await person('Adam', 'admin');
  const agent = async (name: string, hosted = false) => (await q("INSERT INTO pm.team_members (name, email, role, runtime_hosted) VALUES ($1, $2, 'agent', $3) RETURNING id", [name, `${name.toLowerCase()}@agents.example.com`, hosted]))[0].id as string;
  const SCOPES = ['tasks.read'];
  const key = async (memberId: string, secret: string, extra: { scopes?: string[]; expires?: string | null; by?: string | null } = {}) => (await q(
    "INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, created_by, scopes, permissions, expires_at, created_by_key_id) VALUES ('Nightly', $1, $2, $3, $4, $5, 'scoped', $6, $7) RETURNING id",
    [secret.slice(0, 15), hash(secret), memberId, owner, extra.scopes ?? SCOPES, extra.expires ?? null, extra.by ?? null]))[0].id as string;
  await q("INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES ('agent', 'tasks.read', 'api') ON CONFLICT DO NOTHING");
  const bells = async (id: string) => q('SELECT user_id, title, message, category FROM pm.team_member_notifications WHERE entity_id = $1 ORDER BY created_at', [id]);
  const settle = () => new Promise((resolve) => { setTimeout(resolve, 60); });

  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { resolveApiKey } = await import('../src/lib/api/middleware');
    const { sessionCaller } = await import('../src/lib/api/agent-workspace');
    const { replaceApiKey, finishKeyReplace, keyReplacements } = await import('../src/lib/api/key-replace');
    const { rotateApiKey } = await import('../src/lib/api/key-rotate');
    const replaceRoute = await import('../src/app/api/v1/api-keys/[id]/replace/route');
    const service = getServiceClient();
    const actorOf = async (memberId: string) => ({ ...sessionCaller(memberId, (await resolveMemberAccess(service, memberId))!), apiKeyId: null, endpoint: 'test', via: 'app' as const });
    const boss = await actorOf(owner);
    /** What a request with this secret gets: its key's id, or why not. */
    const signIn = async (secret: string): Promise<string> => {
      const answer = await resolveApiKey(secret, null).then((r) => r.keyRow.id, (e: Loose) => e.details?.reason ?? e.message);
      await settle();
      return answer;
    };
    const state = async (id: string) => (await keyReplacements(service, [id])).get(id) ?? null;
    const reason = (work: Promise<unknown>) => work.then(() => null, (e: Loose) => e.details?.reason ?? e.message);
    const age = (id: string, days: number) => q(`UPDATE pm.api_key_secrets SET replaced_at = replaced_at - make_interval(days => $2), last_used_at = last_used_at - make_interval(days => $2) WHERE key_id = $1 AND state = 'old'`, [id, days]);

    // ── A replacement waits ──
    const nightly = await agent('Nightly');
    const id = await key(nightly, 'pk_live_old_secret_1');
    check('the key works', await signIn('pk_live_old_secret_1') === id);
    const made = await replaceApiKey(service, boss, id, {});
    check('replace: a new secret, the old one not stopped', made.secret.startsWith('pk_live_') && !made.old_stopped);
    check('waiting: shown with its prefix only', (await state(id))?.waiting?.prefix === made.prefix && (await state(id))?.old === null, await state(id));
    await q("UPDATE pm.api_key_secrets SET created_at = created_at - interval '200 days'");
    check('waiting: the old secret still works, however long', await signIn('pk_live_old_secret_1') === id);
    const again = await replaceApiKey(service, boss, id, {});
    check('replaced again before use: the first new one never works', await signIn(made.secret) === 'invalid_api_key');
    check('cancel: the new one is dropped, the old one stays', (await finishKeyReplace(service, boss, id, { keep: 'old' })).kept === 'old'
      && await signIn(again.secret) === 'invalid_api_key' && await signIn('pk_live_old_secret_1') === id && await state(id) === null);
    check('cancel twice says so', await reason(finishKeyReplace(service, boss, id, { keep: 'old' })) === 'nothing_to_finish');

    // ── Its first use ──
    const next = await replaceApiKey(service, boss, id, {});
    const both = await Promise.all([signIn(next.secret), signIn(next.secret), signIn('pk_live_old_secret_1')]);
    check('first use, twice at once: the same key, and the old one still works', both.every((answer) => answer === id), both);
    check('it is still one key', (await q('SELECT count(*)::int AS n FROM pm.api_keys WHERE team_member_id = $1', [nightly]))[0].n === 1);
    check('the key carries the new secret; the old one is listed', (await q('SELECT key_prefix FROM pm.api_keys WHERE id = $1', [id]))[0].key_prefix === next.prefix && (await state(id))?.waiting === null && (await state(id))?.old?.prefix === 'pk_live_old_sec', await state(id));
    await age(id, 7);
    check('old: a weekly job still gets in, and that keeps it', await signIn('pk_live_old_secret_1') === id);
    await age(id, 7);
    check('old: again a week later', await signIn('pk_live_old_secret_1') === id);
    await age(id, 9);
    check('old: ended once nothing used it for 8 days', await signIn('pk_live_old_secret_1') === 'api_key_expired' && await state(id) === null);
    check('the new one works', await signIn(next.secret) === id);

    // ── 30 days at most, stop now, leaked ──
    const third = await replaceApiKey(service, boss, id, {});
    await signIn(third.secret);
    await q("UPDATE pm.api_key_secrets SET replaced_at = now() - interval '31 days', last_used_at = now() WHERE key_id = $1 AND secret_hash = $2", [id, hash(next.secret)]);
    check('old: 30 days at most, even in use', await signIn(next.secret) === 'api_key_expired');
    const fourth = await replaceApiKey(service, boss, id, {});
    await signIn(fourth.secret);
    check('stop now: the old one ends at once', (await finishKeyReplace(service, boss, id, { keep: 'new' })).kept === 'new' && await signIn(third.secret) === 'api_key_expired' && await signIn(fourth.secret) === id);
    const leaked = await replaceApiKey(service, boss, id, { stop_old_now: true });
    check('leaked: the old one stops before the new one is used', leaked.old_stopped && await signIn(fourth.secret) === 'api_key_expired' && await signIn(leaked.secret) === id);
    const late = await replaceApiKey(service, boss, id, {});
    check('stop now while it waits: the new one takes over', (await finishKeyReplace(service, boss, id, { keep: 'new' })).kept === 'new' && await signIn(leaked.secret) === 'api_key_expired' && await signIn(late.secret) === id);

    // ── Ends, pause, revoke, rotation ──
    const ends = await key(nightly, 'pk_live_ends_soon_1', { expires: new Date(Date.now() + 3_600_000).toISOString() });
    const longer = await replaceApiKey(service, boss, ends, {});
    await signIn(longer.secret);
    check("old: never past its own end; the key takes the new one's", Date.parse((await state(ends))!.old!.ends_at) <= Date.now() + 3_600_000
      && (await q('SELECT expires_at FROM pm.api_keys WHERE id = $1', [ends]))[0].expires_at?.toISOString?.() === (longer.expires_at ? new Date(longer.expires_at).toISOString() : undefined));
    const lasting = await key(nightly, 'pk_live_no_end_1');
    const shorter = await replaceApiKey(service, boss, lasting, {});
    await signIn(shorter.secret);
    check('old: works while its key does', await signIn('pk_live_no_end_1') === lasting);
    await q("UPDATE pm.api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1", [lasting]);
    check('old: never outlives a key that ended', await signIn(shorter.secret) === 'api_key_expired' && await signIn('pk_live_no_end_1') === 'api_key_expired' && await state(lasting) === null);
    const late2 = await key(nightly, 'pk_live_ran_out_1');
    const unused = await replaceApiKey(service, boss, late2, {});
    await q("UPDATE pm.api_keys SET expires_at = now() - interval '1 minute' WHERE id = $1", [late2]);
    check('ran out while the new one waits: still shown, and it can be cancelled', !!(await state(late2))?.waiting && (await finishKeyReplace(service, boss, late2, { keep: 'old' })).kept === 'old'
      && await signIn(unused.secret) === 'invalid_api_key' && await signIn('pk_live_ran_out_1') === 'api_key_expired');
    const held = await replaceApiKey(service, boss, ends, {});
    await q('UPDATE pm.api_keys SET paused_at = now() WHERE id = $1', [ends]);
    check('paused: neither secret works, and the new one keeps waiting', await signIn(held.secret) === 'api_key_paused' && await signIn(longer.secret) === 'api_key_paused' && !!(await state(ends))?.waiting);
    check('paused: not replaced', await reason(replaceApiKey(service, boss, ends, {})) === 'key_paused');
    await q('UPDATE pm.api_keys SET paused_at = NULL WHERE id = $1', [ends]);
    const rotated = await rotateApiKey(service, boss, ends, { overlap_hours: 1 });
    await signIn(held.secret);
    check('rotated meanwhile: every older secret ends with the overlap', Date.parse((await q('SELECT expires_at FROM pm.api_keys WHERE id = $1', [ends]))[0].expires_at) <= Date.now() + 3_600_000
      && (await state(ends))!.old !== null && Date.parse((await state(ends))!.old!.ends_at) <= Date.now() + 3_600_000 && await reason(replaceApiKey(service, boss, ends, {})) === 'not_replaceable');
    const waiting = await replaceApiKey(service, boss, rotated.key.id, {});
    await q('SELECT pm.revoke_api_key_tree($1)', [rotated.key.id]);
    check('revoked: every secret of it stops', (await Promise.all([waiting.secret, rotated.secret, held.secret, longer.secret].map(signIn))).every((a) => a === 'invalid_api_key'));

    // ── Who, and what never ──
    check('an admin without the power cannot', !!await reason(replaceApiKey(service, await actorOf(admin), id, {})));
    const serverKey = (await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, ai_server) VALUES ('AI server', 'pk_live', 'srv', $1, ARRAY['agents.host'], 'scoped', true) RETURNING id`, [owner]))[0].id;
    const collected = await key(nightly, 'pk_live_collected_1', { by: serverKey });
    check('a key the AI server keeps is not replaced', await reason(replaceApiKey(service, boss, collected, {})) === 'ai_server_renews');
    check('nor the AI server key', !!await reason(replaceApiKey(service, boss, serverKey, {})));
    const mine = await key(owner, 'pk_live_owner_key_1', { scopes: ['tasks.read', 'api_keys.manage_all'] });
    const call = (secret: string, target: string) => replaceRoute.POST(new NextRequest(`http://app.test/api/v1/api-keys/${target}/replace`, { method: 'POST', headers: { 'x-api-key': secret, 'content-type': 'application/json' }, body: '{}' }), { params: Promise.resolve({ id: target }) });
    const itself = await (await call('pk_live_owner_key_1', mine)).json();
    check('v1: a key never replaces itself', itself.error?.details?.reason === 'own_key', itself);
    const viaApi = await call('pk_live_owner_key_1', id);
    const viaBody = await viaApi.json();
    check('v1: an Owner key replaces an agent\'s, never cached', viaApi.status === 201 && viaApi.headers.get('cache-control') === 'no-store' && await signIn(viaBody.data?.secret) === id, viaBody);
    check('the audit log never holds a secret or a hash', !(await q('SELECT coalesce(string_agg(row_to_json(l)::text, \'\'), \'\') AS t FROM pm.api_audit_log l'))[0].t.includes(viaBody.data?.secret) && !(await q("SELECT coalesce(string_agg(row_to_json(l)::text, ''), '') AS t FROM pm.api_audit_log l"))[0].t.includes(hash(viaBody.data?.secret ?? '')));
    check('guard: a secret changes no other way', /secret and creation time cannot change/.test(await fails("UPDATE pm.api_keys SET key_hash = 'x' WHERE id = $1", [id]) ?? '')
      && /secret and creation time cannot change/.test(await fails("UPDATE pm.api_keys SET key_prefix = 'x' WHERE id = $1", [id]) ?? ''));
    const grants = await q(`SELECT p.proname, has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE') AS open
      FROM pg_proc p WHERE p.pronamespace = 'pm'::regnamespace AND p.proname IN ('start_api_key_replace','finish_api_key_replace','resolve_api_key_secret','promote_api_key_secret','api_key_replacements','api_key_secret_ends_at','note_refused_api_key','tell_of_failed_runs')`);
    check('server only: functions and table', grants.length === 8 && grants.every((g) => !g.open) && !(await q("SELECT has_table_privilege('authenticated', 'pm.api_key_secrets', 'SELECT') AS open"))[0].open, grants);

    // ── An agent turned away ──
    const cut = await agent('Cutoff');
    const cutKey = await key(cut, 'pk_live_cutoff_key_1');
    await signIn('pk_live_cutoff_key_1');
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [cutKey]);
    const { noteRefusedKey } = await import('../src/lib/api/key-replace');
    check('turned away: its people hear once', await signIn('pk_live_cutoff_key_1') === 'invalid_api_key' && (await bells(cut)).length === 1 && (await bells(cut))[0].title === "Cutoff can't connect"
      && (await bells(cut))[0].user_id === owner && (await bells(cut))[0].category === 'agent_offline', await bells(cut));
    await q('UPDATE pm.team_member_notifications SET is_read = true');
    noteRefusedKey(service, hash('pk_live_cutoff_key_1'), Date.now() + 3_600_000);
    await settle();
    check('turned away again: nothing new', (await bells(cut)).length === 1);
    const cutNew = await key(cut, 'pk_live_cutoff_key_2');
    await q("UPDATE pm.api_keys SET last_used_at = now() + interval '1 second' WHERE id = $1", [cutNew]);
    const refused = async (secret: string) => (await q('SELECT pm.note_refused_api_key($1) AS told', [hash(secret)]))[0].told as boolean;
    check('another way in works: an old copy is nobody\'s news, and the mark clears', !(await refused('pk_live_cutoff_key_1')) && (await q("SELECT 1 FROM pm.watchdog_marks WHERE kind = 'key_refused' AND subject_id = $1", [cut])).length === 0);
    await q("UPDATE pm.api_keys SET last_used_at = now() - interval '9 days' WHERE id = $1", [cutNew]);
    check('and once that one is quiet too: told again', await refused('pk_live_cutoff_key_1'));
    check('a key nobody knows, or a person\'s: never', !(await refused('pk_live_nobody')) && !(await refused('pk_live_owner_key_1')));
    const stopped = await agent('Stopped');
    const stoppedKey = await key(stopped, 'pk_live_stopped_1');
    await signIn('pk_live_stopped_1');
    await q('UPDATE pm.api_keys SET last_used_at = now() WHERE id = $1', [stoppedKey]);
    await replaceApiKey(service, boss, stoppedKey, { stop_old_now: true });
    check('stopped because it leaked, new one not in place yet: told to put it there', await signIn('pk_live_stopped_1') === 'api_key_expired' && /Put the new one where Stopped runs/.test((await bells(stopped))[0]?.message ?? ''), await bells(stopped));
    await q('UPDATE pm.team_members SET agent_paused_at = now() WHERE id = $1', [cut]);
    await q("DELETE FROM pm.watchdog_marks WHERE kind = 'key_refused'");
    check('a paused agent: never', !(await refused('pk_live_cutoff_key_1')));

    // ── Failed jobs outside the AI server ──
    const run = (agentId: string, status: string, hoursAgo: number, summary: string | null = null) => q(
      "INSERT INTO pm.agent_runs (agent_id, status, title, summary, started_at, finished_at) VALUES ($1, $2, 'Daily check', $3, now() - make_interval(mins => $4 + 5), now() - make_interval(mins => $4))", [agentId, status, summary, Math.round(hoursAgo * 60)]);
    const tell = async () => (await q('SELECT pm.tell_of_failed_runs() AS n'))[0].n as number;
    const daily = await agent('Daily');
    await run(daily, 'succeeded', 24);
    check('runs: one that worked says nothing', await tell() === 0);
    await run(daily, 'failed', 0.2, 'Could not reach the store');
    check('runs: a daily job that failed is told the first time', await tell() === 1 && (await bells(daily))[0]?.title === "Daily's last job failed" && (await bells(daily))[0]?.message === 'Daily check: Could not reach the store', await bells(daily));
    await run(daily, 'failed', 0.1);
    check('runs: told once while it keeps failing', await tell() === 0);
    await run(daily, 'succeeded', 0.05);
    check('runs: one that works settles it', await tell() === 0 && (await q("SELECT 1 FROM pm.watchdog_marks WHERE kind = 'run_failed'")).length === 0);
    await run(daily, 'timed_out', 0.01);
    check('runs: a try soon after one that worked waits for more', await tell() === 0);
    await run(daily, 'failed', 0.008); await run(daily, 'failed', 0.006, 'x');
    check('runs: the third in a row is told', await tell() === 1 && (await q("SELECT 1 FROM pm.team_member_notifications WHERE title = 'Daily''s last 3 jobs failed'")).length === 1, await bells(daily));
    const hosted = await agent('Hosted', true);
    await run(hosted, 'failed', 0.1);
    check('runs: an agent on the AI server is told about from its turns', await tell() === 0);

    // ── Rare check-ins ──
    const sqlStale = async (seconds: number | null) => (await q('SELECT pm.heartbeat_stale_after_seconds($1::integer) AS s', [seconds]))[0].s as number;
    const gaps = [null, 0, 30, 60, 3600, 21_600, 43_200, 86_400, 604_800, 2_678_400];
    const pairs = await Promise.all(gaps.map(async (s) => [s, await sqlStale(s), heartbeatStaleAfterSeconds(s)]));
    check('stale: the same rule in the database and the app', pairs.every(([, a, b]) => a === b), pairs);
    check('stale: short gaps as before, long ones 6 hours after the missed one', await sqlStale(3600) === 7260 && await sqlStale(604_800) === 604_800 + 21_600 + 60);
    check('health: a weekly agent reports', await fails("INSERT INTO pm.agent_health (member_id, reported_at, expected_interval_seconds) VALUES ($1, now(), 604800)", [daily]) === null);
  } finally {
    await server.close();
    await db.close();
  }
}

main().then(() => {
  if (failures.length) {
    console.error(`${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  ✗ ${failure}`);
    process.exit(1);
  }
  console.log(`key replace: ${passed} checks passed`);
  process.exit(0);
}, (error) => { console.error(error); process.exit(1); });
