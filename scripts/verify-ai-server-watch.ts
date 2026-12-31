/**
 * The AI server down alert (20261206900000_ai_server_backups_and_watch.sql):
 *
 * - The migration is its schema.sql section word for word, upgrades the
 *   schema before it to the same database, runs twice, and keeps the
 *   previous release's heartbeats working. The backups bucket is private
 *   with no storage policies; the backups table is server only.
 * - pm.ai_server_watch(): a beat 599 seconds old is not down, one 601
 *   seconds old is down once (even across two runs); Owners and people who
 *   manage agents are told, other members and agents are not; back tells
 *   once, and a second outage is told again; a paused, revoked or
 *   never-connected key is skipped; silence of more than a day is marked
 *   without a notice; nothing runs while AI agents is off; the watchdog
 *   leaves its mark alone.
 * - GET /api/v1/ai-server/status gives the key's heartbeat down_since.
 * - Needs you: an Owner's AI server down is one row, first, not snoozable;
 *   the card's and the row's words.
 *
 *   npm run -s test:ai-server-watch
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyMigrationsFrom, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';

const MIGRATION = '20261206900000_ai_server_backups_and_watch.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const BANNER = `\n-- ============================================================\n-- AI SERVER BACKUPS AND WATCH (${MIGRATION})\n-- ============================================================\n`;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Loose = any;

async function migrationChecks() {
  const at = SCHEMA_SQL.indexOf(BANNER);
  const next = SCHEMA_SQL.indexOf('\n-- ============================================================\n-- ', at + BANNER.length);
  // Found by its banner: later migrations add their own sections after it.
  // A later migration (safe_key_replace) adds two kinds of mark; schema.sql holds them in place.
  const now = ([
    ["'webhook_failing', 'ai_server_down'));", "'webhook_failing', 'ai_server_down', 'key_refused', 'run_failed'));"],
    ['What pm.run_watchdog and pm.ai_server_watch already did', 'What the checks already did'],
    ['AI server keys whose runtime stopped responding (ai_server_down, subject_id the key). Server only.',
      'AI server keys whose runtime stopped responding (ai_server_down, subject_id the key), agents turned away with a key that ended (key_refused) and agents whose jobs fail (run_failed). Server only.'],
  ] as const).reduce((sql, [was, is]) => sql.replace(was, () => is), MIGRATION_SQL).trim();
  check('schema.sql: its section is the migration, word for word', at > 0 && SCHEMA_SQL.slice(at + BANNER.length, next < 0 ? undefined : next).trim() === now);
  check('migration: no em or en dash', !MIGRATION_SQL.includes(String.fromCharCode(0x2013)) && !MIGRATION_SQL.includes(String.fromCharCode(0x2014)));

  const old = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, at) });
  await old.exec('RESET ROLE');
  const owner = (await old.query<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Old', 'old@example.com', 'owner') RETURNING id")).rows[0].id;
  const key = (await old.query<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, ai_server)
    VALUES ('AI server', 'pk_live', 'h', $1, ARRAY['agents.host'], 'scoped', true) RETURNING id`, [owner])).rows[0].id;
  await old.query("INSERT INTO pm.ai_server_heartbeats (api_key_id, version, reported_at) VALUES ($1, '2.0.92', now())", [key]);
  await old.query("INSERT INTO pm.watchdog_marks (kind, subject_id) VALUES ('agent_offline', $1)", [owner]);
  await applyMigrationsFrom(old, MIGRATION);
  await applyMigrationsFrom(old, MIGRATION);
  const beat = (await old.query<Loose>('SELECT version, backups_enabled FROM pm.ai_server_heartbeats WHERE api_key_id = $1', [key])).rows[0];
  check('upgrade: a heartbeat from before is kept, backups not said (null), and it runs twice', beat?.version === '2.0.92' && beat.backups_enabled === null, beat);
  // The previous release's heartbeat write names none of the new columns.
  await old.query(`INSERT INTO pm.ai_server_heartbeats (api_key_id, version, provider, provider_ready, feed_connected, agents_hosted, chat_workers, errors, reported_at)
    VALUES ($1, '2.0.92', 'codex', true, true, 1, 1, '[]', now())
    ON CONFLICT (api_key_id) DO UPDATE SET version = excluded.version, reported_at = excluded.reported_at`, [key]);
  check('upgrade: the previous release still records heartbeats', (await old.query('SELECT 1 FROM pm.ai_server_heartbeats WHERE api_key_id = $1', [key])).rows.length === 1);
  check('upgrade: earlier watchdog marks are kept', (await old.query("SELECT 1 FROM pm.watchdog_marks WHERE kind = 'agent_offline'")).rows.length === 1);
  const fresh = await createFullSchemaDatabase();
  const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(old));
  check('upgrade: the migration, run on the schema before it, matches schema.sql', diff.length === 0, diff.slice(0, 10));
  await old.close();

  await fresh.exec('RESET ROLE');
  const bucket = (await fresh.query<Loose>("SELECT public, file_size_limit FROM storage.buckets WHERE id = 'pm-ai-server-backups'")).rows[0];
  check('bucket: pm-ai-server-backups is private, 50 MB a file', bucket?.public === false && Number(bucket.file_size_limit) === 52428800, bucket);
  const policies = (await fresh.query<Loose>("SELECT policyname FROM pg_policies WHERE schemaname = 'storage' AND (qual ILIKE '%ai-server-backups%' OR with_check ILIKE '%ai-server-backups%')")).rows;
  check('bucket: no storage policies name it (server only)', policies.length === 0, policies);
  const grants = (await fresh.query<Loose>(`SELECT grantee, string_agg(privilege_type, ',' ORDER BY privilege_type) p FROM information_schema.role_table_grants
    WHERE table_schema = 'pm' AND table_name = 'ai_server_backups' GROUP BY grantee ORDER BY grantee`)).rows;
  check('backups table: service role only', grants.every((g: Loose) => !['anon', 'authenticated', 'PUBLIC'].includes(g.grantee))
    && grants.some((g: Loose) => g.grantee === 'service_role'), grants);
  const fnGrants = (await fresh.query<Loose>(`SELECT has_function_privilege('anon', 'pm.ai_server_watch()', 'EXECUTE') a, has_function_privilege('authenticated', 'pm.ai_server_watch()', 'EXECUTE') m,
    has_function_privilege('service_role', 'pm.ai_server_watch()', 'EXECUTE') s`)).rows[0];
  check('pm.ai_server_watch: nobody but the job runs it', !fnGrants.a && !fnGrants.m && !fnGrants.s, fnGrants);
  const comments = (await fresh.query<Loose>(`SELECT a.attname FROM pg_attribute a WHERE a.attrelid = 'pm.ai_server_backups'::regclass AND a.attnum > 0 AND NOT a.attisdropped
    AND col_description(a.attrelid, a.attnum) IS NULL`)).rows;
  check('backups table: every column has a comment', comments.length === 0, comments);
  await fresh.close();
}

async function watchChecks() {
  const db = await createFullSchemaDatabase();
  await db.exec('RESET ROLE');
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await q('UPDATE pm.workspace_modules SET enabled = true');
  const person = async (name: string, role: string, extra: { status?: string; manage?: boolean } = {}) => {
    const id = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role, status) VALUES ($1, $2, $3, $4) RETURNING id',
      [name, `${name.toLowerCase()}@example.com`, role, extra.status ?? 'active']))[0].id;
    if (extra.manage) await q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.manage', 'app', 'allow')", [id]);
    return id;
  };
  const olivia = await person('Olivia', 'owner');
  const otto = await person('Otto', 'owner');
  const gone = await person('Gone', 'owner', { status: 'suspended' });
  const maya = await person('Maya', 'member', { manage: true });
  const mo = await person('Mo', 'member');
  const bot = await person('Bot', 'agent', { manage: true });
  const key = async (extra = '') => {
    const id = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, ai_server)
      VALUES ('AI server', 'pk_live', $1, $2, ARRAY['agents.host'], 'scoped', true) RETURNING id`, [randomUUID(), olivia]))[0].id;
    if (extra) await q(`UPDATE pm.api_keys SET ${extra} WHERE id = $1`, [id]);
    return id;
  };
  const beat = (id: string, secondsAgo: number) => q(`INSERT INTO pm.ai_server_heartbeats (api_key_id, reported_at, instance_id) VALUES ($1, now() - make_interval(secs => $2), 'rt-1')
    ON CONFLICT (api_key_id) DO UPDATE SET reported_at = excluded.reported_at`, [id, secondsAgo]);
  const watch = async () => (await q<{ r: Loose }>('SELECT pm.ai_server_watch() AS r'))[0].r;
  const notices = (id: string) => q<Loose>("SELECT user_id, title, message, link, category, done_at FROM pm.team_member_notifications WHERE entity_type = 'ai_server' AND entity_id = $1 ORDER BY created_at, title", [id]);
  const mark = async (id: string) => (await q<Loose>("SELECT since, notified_at FROM pm.watchdog_marks WHERE kind = 'ai_server_down' AND subject_id = $1", [id]))[0] ?? null;

  const server = await key();
  await beat(server, 599);
  await watch();
  check('watch: a beat 599 seconds old is not down', (await mark(server)) === null && (await notices(server)).length === 0);

  await beat(server, 601);
  const first = await watch();
  const second = await watch();
  const told = await notices(server);
  const toldTo = new Set(told.map((n: Loose) => n.user_id));
  check('watch: 601 seconds without a beat is down once, even across two runs', first.down === 1 && second.down === 0 && told.length === 3 && !!(await mark(server))?.notified_at, { first, second, told });
  check('watch: every active Owner and every person who manages agents is told; a suspended Owner, other members and agents are not',
    toldTo.has(olivia) && toldTo.has(otto) && toldTo.has(maya) && !toldTo.has(gone) && !toldTo.has(mo) && !toldTo.has(bot), told);
  const oliviaNotice = told.find((n: Loose) => n.user_id === olivia);
  const mayaNotice = told.find((n: Loose) => n.user_id === maya);
  check('watch: the notice says what happened, an agent notice linked to AI > Setup for Owners and AI for others',
    oliviaNotice?.title === 'Your AI server stopped responding' && oliviaNotice.category === 'agent_offline'
    && oliviaNotice.message === 'No word from it for 10 minutes. Assistants and agents on it are not answering; messages wait until it is back.'
    && oliviaNotice.link === '/ai?tab=setup#ai-server' && mayaNotice?.link === '/ai', told);
  const isAgent = (await q<{ a: boolean }>("SELECT pm.notification_is_agent('agent_offline') AND pm.notification_is_agent('agent_back') AS a"))[0].a;
  check('watch: its notices show in the AI home (agent notices)', isAgent);

  // Between 180 and 600 seconds it stays down.
  await beat(server, 300);
  await watch();
  check('watch: a beat 5 minutes old is not back yet', (await mark(server)) !== null);

  await q("UPDATE pm.team_member_notifications SET is_read = true WHERE entity_type = 'ai_server' AND user_id = $1", [olivia]);
  await beat(server, 30);
  const back = await watch();
  const afterBack = await notices(server);
  const backTo = afterBack.filter((n: Loose) => n.title === 'Your AI server is back');
  check('watch: back tells each person once, as agent_back', back.back === 1 && (await mark(server)) === null && backTo.length === 3
    && backTo.every((n: Loose) => n.category === 'agent_back' && n.message === 'It is answering again.'), afterBack);
  check('watch: the read outage notice moves to done once it is back', afterBack.some((n: Loose) => n.user_id === olivia && n.category === 'agent_offline' && n.done_at !== null), afterBack);
  check('watch: back is told once', (await watch()).back === 0 && (await notices(server)).filter((n: Loose) => n.title === 'Your AI server is back').length === 3);

  await beat(server, 700);
  const again = await watch();
  const second2 = (await notices(server)).filter((n: Loose) => n.user_id === olivia && n.title === 'Your AI server stopped responding' && n.done_at === null);
  check('watch: a second outage is told again', again.down === 1 && second2.length === 1, await notices(server));

  // The watchdog of the previous release leaves this mark alone.
  await q('SELECT pm.run_watchdog()');
  check('watch: pm.run_watchdog leaves the AI server mark alone', (await mark(server)) !== null);

  // Paused, revoked, never connected: never down; a mark they hold goes without a word.
  const paused = await key('paused_at = now()');
  const revoked = await key('revoked_at = now()');
  const never = await key();
  await beat(paused, 900);
  await beat(revoked, 900);
  await watch();
  check('watch: a paused, revoked or never-connected key is never down', !(await mark(paused)) && !(await mark(revoked)) && !(await mark(never))
    && (await notices(paused)).length === 0 && (await notices(revoked)).length === 0 && (await notices(never)).length === 0);
  await q('UPDATE pm.api_keys SET paused_at = now() WHERE id = $1', [server]);
  const before = (await notices(server)).length;
  const dropped = await watch();
  check('watch: pausing a down key drops its mark without a word', dropped.dropped === 1 && !(await mark(server)) && (await notices(server)).length === before, dropped);

  // Silent for more than a day before the watch saw it: marked, not told.
  const stale = await key();
  await beat(stale, 2 * 86400);
  await watch();
  const staleMark = await mark(stale);
  check('watch: silence of more than a day is marked without a notice', !!staleMark && staleMark.notified_at === null && (await notices(stale)).length === 0, staleMark);
  await beat(stale, 10);
  await watch();
  check('watch: back from an untold outage says nothing', !(await mark(stale)) && (await notices(stale)).length === 0);

  // Only the key heard from most recently counts: one left behind when the
  // server moved to a new key (replaced, not revoked) is never down.
  await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [stale]);
  const oldKey = await key();
  await beat(oldKey, 900);
  await watch();
  check('watch: the AI server key heard from most recently is watched', !!(await mark(oldKey)) && (await notices(oldKey)).length === 3);
  const newKey = await key();
  await beat(newKey, 10);
  const moved = await watch();
  check('watch: an outage told on one key ends with one "is back" when the server answers on a new key', !(await mark(oldKey)) && moved.back === 1
    && (await notices(oldKey)).filter((n: Loose) => n.title === 'Your AI server is back').length === 3
    && (await notices(oldKey)).filter((n: Loose) => n.category === 'agent_offline').every((n: Loose) => n.done_at), moved);
  const leftBehind = await key();
  await beat(leftBehind, 900);
  await watch();
  check('watch: a replaced but unrevoked key gives no notice', !(await mark(leftBehind)) && (await notices(leftBehind)).length === 0);
  await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = ANY($1)', [[oldKey, newKey, leftBehind]]);

  // AI agents off: nothing.
  const quiet = await key();
  await beat(quiet, 900);
  await q("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'agents'");
  const off = await watch();
  check('watch: nothing is marked or sent while AI agents is off', off.skipped === true && !(await mark(quiet)) && (await notices(quiet)).length === 0, off);
  await q("UPDATE pm.workspace_modules SET enabled = true WHERE module_id = 'agents'");

  // The category mirror knows the AI server.
  const cats = await q<{ a: string; b: string }>("SELECT pm.notification_category('ai_server', NULL, 'Your AI server stopped responding') a, pm.notification_category('ai_server', NULL, 'Your AI server is back') b");
  check('category: an AI server notice is agent_offline, or agent_back when it is back', cats[0].a === 'agent_offline' && cats[0].b === 'agent_back', cats);
  await db.close();
}

/** GET /api/v1/ai-server/status: down_since on the key's heartbeat while the alert holds. */
async function statusChecks() {
  const db = await createFullSchemaDatabase();
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec('RESET ROLE');
  const user = randomUUID();
  await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, 'olivia@example.com', jsonb_build_object('display_name', 'Olivia'))", [user]);
  const owner = (await q<{ id: string }>("UPDATE pm.team_members SET role = 'owner' WHERE auth_user_id = $1 RETURNING id", [user]))[0].id;
  const keyId = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, ai_server)
    VALUES ('AI server', 'pk_live', 'h', $1, ARRAY['agents.host'], 'scoped', true) RETURNING id`, [owner]))[0].id;
  await q("INSERT INTO pm.ai_server_heartbeats (api_key_id, reported_at, instance_id) VALUES ($1, now() - interval '20 minutes', 'rt-1')", [keyId]);
  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { aiServerView } = await import('../src/lib/api/ai-server');
    const service = createPmClient(server.url, 'fake-service-key');
    const access = (await resolveMemberAccess(service, owner))!;
    const up = await aiServerView(service, access);
    check('status: no outage, down_since null', up.keys[0]?.heartbeat?.down_since === null && up.heartbeat?.down_since === null, up.keys[0]?.heartbeat);
    await db.exec('RESET ROLE');
    await q('SELECT pm.ai_server_watch()');
    const since = (await q<{ since: string }>("SELECT since FROM pm.watchdog_marks WHERE kind = 'ai_server_down' AND subject_id = $1", [keyId]))[0]?.since;
    const down = await aiServerView(service, access);
    const got = down.keys[0]?.heartbeat?.down_since;
    check('status: down_since is the last beat, on the key and the newest heartbeat', !!since && !!got && new Date(got).getTime() === new Date(since).getTime()
      && down.heartbeat?.down_since === got, { got, since });
    // Back before the next watch: the mark still holds, but a fresh beat reads as back.
    await db.exec('RESET ROLE');
    await q("UPDATE pm.ai_server_heartbeats SET reported_at = now() - interval '60 seconds' WHERE api_key_id = $1", [keyId]);
    const backNow = await aiServerView(service, access);
    check('status: a beat in the last 3 minutes clears down_since before the next watch', backNow.keys[0]?.heartbeat?.down_since === null && backNow.heartbeat?.down_since === null
      && (await q("SELECT 1 FROM pm.watchdog_marks WHERE kind = 'ai_server_down'")).length === 1, backNow.keys[0]?.heartbeat);
    // A key left behind (an older one not revoked) never reads as down.
    const newer = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, ai_server, created_at)
      VALUES ('AI server 2', 'pk_live', 'h2', $1, ARRAY['agents.host'], 'scoped', true, now() - interval '1 day') RETURNING id`, [owner]))[0].id;
    await q("UPDATE pm.ai_server_heartbeats SET reported_at = now() - interval '20 minutes' WHERE api_key_id = $1", [keyId]);
    await q("INSERT INTO pm.ai_server_heartbeats (api_key_id, reported_at, instance_id) VALUES ($1, now() - interval '5 minutes', 'rt-2')", [newer]);
    const replaced = await aiServerView(service, access);
    check('status: a replaced but unrevoked key has no down_since, nor the newest heartbeat', replaced.keys.every((k) => !k.heartbeat?.down_since) && !replaced.heartbeat?.down_since,
      replaced.keys.map((k) => k.heartbeat));
  } finally {
    await server.close();
    await db.close();
  }
}

async function screenChecks() {
  const { computeNeedsYou } = await import('../src/lib/autonomy');
  const { buildAgentNeedsYou } = await import('../src/lib/agents-tab');
  const { attentionRows } = await import('../src/lib/my-attention');
  const { aiServerDownLine, aiServerDownSinceWords } = await import('../src/lib/ai-server');
  const { agentNeedsYouWithoutSnoozed, needsYouWithoutSnoozed } = await import('../src/lib/notifications');
  const since = new Date(Date.now() - 14 * 60_000).toISOString();
  const base = { tasks: [], suggestions: [], projects: [], teamMemberId: 'me', includeSuggestions: false, oversight: true };
  const down = computeNeedsYou({ ...base, aiServer: { down_since: since } });
  check('needs you: an AI server that stopped responding is one item, with since', down.length === 1 && down[0].kind === 'ai_server' && down[0].since === since, down);
  check('needs you: nothing when it is up, or for anyone not given it (not an Owner)', computeNeedsYou({ ...base, aiServer: { down_since: null } }).length === 0
    && computeNeedsYou(base).length === 0);
  check('needs you: snoozes never hide it', needsYouWithoutSnoozed(down, new Set(['task:x', 'question:y'])).length === 1);
  const agents = buildAgentNeedsYou({ needsYou: down, tasks: [], team: [], suggestions: [], projects: [] });
  const items = attentionRows(down, agents);
  check('hub: one AI server row, counted in the total', agents.total === 1 && agents.aiServer?.since === since
    && items.length === 1 && items[0].key === 'a:server' && items[0].kind === 'ai_server', { agents, items });
  const kept = agentNeedsYouWithoutSnoozed(agents, new Set(['task:x']));
  check('hub: an active snooze keeps the AI server row and its count', kept.aiServer?.since === since && kept.total === 1 && attentionRows(down, kept).length === 1, kept);
  check('a server outage has no personal agent', items[0]?.agentId === null);
  check('the server row uses the same outage the badge counted', items[0]?.kind === 'ai_server' && items[0].payload.since === since);
  const { aiServerDownByKey } = await import('../src/lib/ai-server');
  const at = new Date('2026-12-05T20:00:00Z');
  const marks = new Map([['old', '2026-12-05T19:00:00Z'], ['new', '2026-12-05T19:40:00Z']]);
  const both = aiServerDownByKey([{ api_key_id: 'old', reported_at: '2026-12-05T19:00:00Z', watched: true }, { api_key_id: 'new', reported_at: '2026-12-05T19:40:00Z', watched: true }], marks, at);
  check('down by key: only the key heard from most recently', both.get('old') === null && both.get('new') === '2026-12-05T19:40:00Z', [...both]);
  const pausedNewer = aiServerDownByKey([{ api_key_id: 'old', reported_at: '2026-12-05T19:00:00Z', watched: true }, { api_key_id: 'new', reported_at: '2026-12-05T19:40:00Z', watched: false }], marks, at);
  check('down by key: a paused key is not the one watched', pausedNewer.get('old') === '2026-12-05T19:00:00Z' && pausedNewer.get('new') === null, [...pausedNewer]);
  const fresh = aiServerDownByKey([{ api_key_id: 'new', reported_at: '2026-12-05T19:58:00Z', watched: true }], marks, at);
  check('down by key: a beat in the last 3 minutes is back, mark or not', fresh.get('new') === null, [...fresh]);
  check('card: the down line', aiServerDownLine(since) === 'Stopped responding 14 min ago. Assistants and agents are not answering.', aiServerDownLine(since));
  const now = new Date('2026-12-05T20:00:00Z');
  check('row: since a time today', /^Since \d{1,2}:\d{2}\s?[AP]M$/.test(aiServerDownSinceWords('2026-12-05T19:05:00Z', now)), aiServerDownSinceWords('2026-12-05T19:05:00Z', now));
  check('row: since an earlier day says the day', /^Since Nov 20, \d{1,2}:\d{2}\s?[AP]M$/.test(aiServerDownSinceWords('2026-11-20T15:05:00Z', now)), aiServerDownSinceWords('2026-11-20T15:05:00Z', now));
}

async function main() {
  await migrationChecks();
  await watchChecks();
  await statusChecks();
  await screenChecks();
  console.log(`AI server watch: ${passed} passed, ${failures.length} failed`);
  for (const failure of failures) console.error(`  FAIL ${failure}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
