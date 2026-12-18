/**
 * AI server backups, the app side (lib/api/ai-server-backups.ts, the
 * contract is docs/agents/runtime.md, Backups):
 *
 * - Pure: keepSet keeps the newest of each of the 7 latest UTC days and the
 *   4 latest ISO weeks (never more than 11), across day and week edges, and
 *   uploads started in the last 6 hours; backupState at the 36 hour edge,
 *   off, none and unknown; the card's wording; the browser-made passphrase
 *   and its .env line.
 * - Through the real v1 routes (withApi over a fake PostgREST on PGlite,
 *   storage in memory): another key gets 403 ai_server_key_only; a missing
 *   X-Runtime-Instance 409 instance_required; another runtime 409
 *   runtime_already_connected; over 50 MB 413; a fourth open upload 429;
 *   complete with no object or the wrong size 422 and the upload dropped;
 *   the whole path start, PUT, complete, list, download (no instance needed).
 * - Pruning deletes old backups from storage and rows; the heartbeat's
 *   backups field is stored (and a beat without it still works); the
 *   status read gives the backup state.
 *
 *   npm run -s test:ai-server-backups
 */
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { FakeStorage } from './inbound-email-fixtures';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };

const BUCKET = 'pm-ai-server-backups';
const HOUR = 3600_000;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function pureChecks() {
  const { keepSet, BACKUP_KEEP_DAILY, BACKUP_KEEP_WEEKLY } = await import('../src/lib/api/ai-server-backups');
  const { backupAlert, backupLine, backupState, makeBackupPassphrase, runtimeEnvFile, BACKUP_PASSPHRASE_NOTE } = await import('../src/lib/ai-server');

  // 60 days of backups, two a day (03:00 and 15:00 UTC), now Saturday 2026-12-05 18:00 UTC.
  const now = new Date('2026-12-05T18:00:00Z');
  const rows: { id: string; status: string; created_at: string; completed_at: string | null }[] = [];
  for (let d = 0; d < 60; d++) {
    for (const hour of [3, 15]) {
      const at = new Date(Date.UTC(2026, 11, 5 - d, hour));
      rows.push({ id: `${at.toISOString().slice(0, 13)}`, status: 'ready', created_at: at.toISOString(), completed_at: at.toISOString() });
    }
  }
  const kept = keepSet(rows, now);
  const keptIds = [...kept].sort().reverse();
  const daily = Array.from({ length: 7 }, (_, d) => new Date(Date.UTC(2026, 11, 5 - d, 15)).toISOString().slice(0, 13));
  // ISO weeks start Monday: Nov 30, Nov 23, Nov 16, Nov 9. The newest of each: Dec 5 (this week), Nov 29 (Sun), Nov 22, Nov 15.
  const weekly = ['2026-11-29T15', '2026-11-22T15', '2026-11-15T15'];
  // 9 in all: the two newest weeks' newest are also daily ones (Dec 5, Nov 29).
  check('keepSet: 7 daily (the newest of each day) and the newest of the 4 latest weeks', BACKUP_KEEP_DAILY === 7 && BACKUP_KEEP_WEEKLY === 4
    && daily.every((id) => kept.has(id)) && weekly.every((id) => kept.has(id)) && kept.size === 9, keptIds);
  check('keepSet: never the older of two on one day', !kept.has('2026-12-05T03') && !kept.has('2026-11-29T03'), keptIds);
  check('keepSet: nothing older than the 4th week', !keptIds.some((id) => id < '2026-11-15'), keptIds);

  // Gaps: days with no backup are skipped, so the 7 days reach back further; never more than 11.
  const sparse = rows.filter((_, i) => i % 6 === 0);
  const sparseKept = keepSet(sparse, now);
  check('keepSet: with gaps, the 7 most recent days that have one, at most 11 in all', sparseKept.size <= 11 && sparseKept.size >= 7
    && [...sparseKept].filter((id) => sparse.slice(0, 7).some((row) => row.id === id)).length === 7, { kept: [...sparseKept].sort() });

  // The UTC day edge: 23:59 and 00:01 are two days.
  const edge = [
    { id: 'late', status: 'ready', created_at: '2026-12-04T23:59:00Z', completed_at: '2026-12-04T23:59:00Z' },
    { id: 'early', status: 'ready', created_at: '2026-12-05T00:01:00Z', completed_at: '2026-12-05T00:01:00Z' },
  ];
  check('keepSet: 23:59 and 00:01 UTC are two days, both kept', keepSet(edge, now).size === 2);
  // The ISO week edge: 14 days of one a day, now Saturday Dec 5.
  const weekEdge = Array.from({ length: 14 }, (_, d) => {
    const at = new Date(Date.UTC(2026, 11, 5 - d, 12)).toISOString();
    return { id: at.slice(0, 10), status: 'ready', created_at: at, completed_at: at };
  });
  const weekKept = keepSet(weekEdge, now);
  // Days Dec 5..Nov 29 are daily; weeks: Nov 30 week (Dec 5), Nov 23 week (newest Nov 29, Sunday), Nov 16 week (Nov 22, Sunday, the oldest row).
  check('keepSet: a Sunday is the newest of its ISO week, the Monday after starts a new one', weekKept.has('2026-11-29') && weekKept.has('2026-11-22')
    && !weekKept.has('2026-11-28') && !weekKept.has('2026-11-23') && weekKept.size === 8, [...weekKept].sort());
  // Stuck uploads.
  const uploads = [
    { id: 'fresh', status: 'uploading', created_at: new Date(now.getTime() - 5 * HOUR).toISOString(), completed_at: null },
    { id: 'stuck', status: 'uploading', created_at: new Date(now.getTime() - 7 * HOUR).toISOString(), completed_at: null },
  ];
  const upKept = keepSet(uploads, now);
  check('keepSet: an upload started 5 hours ago stays, one from 7 hours ago goes', upKept.has('fresh') && !upKept.has('stuck'), [...upKept]);

  // backupState.
  const ago = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
  check('backupState: 36 hours old is ok, a minute more is late', backupState(ago(36), true, now) === 'ok' && backupState(new Date(now.getTime() - 36 * HOUR - 60_000).toISOString(), true, now) === 'late');
  check('backupState: off when the heartbeat says no passphrase, even with old backups', backupState(ago(2), false, now) === 'off' && backupState(null, false, now) === 'off');
  check('backupState: none yet with backups on', backupState(null, true, now, ago(10)) === 'none');
  check('backupState: none for more than 36 hours with backups on is late', backupState(null, true, now, ago(40)) === 'late');
  check('backupState: unknown when the runtime does not say and none was made', backupState(null, null, now) === 'unknown' && backupState(null, undefined, now) === 'unknown');
  check('backupState: an older runtime with backups still reads by age', backupState(ago(3), null, now) === 'ok');

  // The card's words.
  const ok = { state: 'ok' as const, last_at: ago(3), size_bytes: 1000, kept: 4 };
  check('card: "Last backup 3 h ago."', backupLine(ok, now) === 'Last backup 3 h ago.', backupLine(ok, now));
  check('card: the off line says how to turn them on', backupLine({ state: 'off', last_at: null, size_bytes: null, kept: 0 }, now)
    === 'Backups are off. Add BACKUP_PASSPHRASE to your server\'s .env to turn them on.');
  check('card: unknown says nothing', backupLine({ state: 'unknown', last_at: null, size_bytes: null, kept: 0 }, now) === null);
  const late = { state: 'late' as const, last_at: ago(50), size_bytes: 1000, kept: 4 };
  check('card: the late warning names how long and where to look', backupAlert(late, now) === 'No backup for 2 days. Check the server\'s logs: docker compose logs runtime.', backupAlert(late, now));
  check('card: no warning while ok', backupAlert(ok, now) === null && backupLine(late, now) === null);
  check('card: late with none yet', backupAlert({ state: 'late', last_at: null, size_bytes: null, kept: 0 }, now) === 'No backup yet. Check the server\'s logs: docker compose logs runtime.');

  // The passphrase and the .env line.
  const one = makeBackupPassphrase();
  const two = makeBackupPassphrase();
  check('passphrase: 24 random bytes as base64url (32 characters), different each time', /^[A-Za-z0-9_-]{32}$/.test(one) && one !== two, one);
  const fixed = makeBackupPassphrase((bytes) => bytes.fill(0xff));
  check('passphrase: base64url, no + / or =', fixed === '_'.repeat(32), fixed);
  const env = runtimeEnvFile({ pmUrl: 'https://pm.example.com', key: 'pk_live_' + 'a'.repeat(48), provider: 'codex', backupPassphrase: one });
  check('.env: carries BACKUP_PASSPHRASE when the wizard made one', env.split('\n').includes(`BACKUP_PASSPHRASE=${one}`));
  const bare = runtimeEnvFile({ pmUrl: 'https://pm.example.com', key: 'pk_live_' + 'a'.repeat(48), provider: 'codex' });
  check('.env: without one the line is empty (backups off), never a guessable placeholder', bare.split('\n').includes('BACKUP_PASSPHRASE='));
  check('wizard: the password manager sentence', BACKUP_PASSPHRASE_NOTE === 'Keep a copy of BACKUP_PASSPHRASE in your password manager. Without it a backup cannot be opened.');
}

async function main() {
  await pureChecks();

  const db = await createFullSchemaDatabase();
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
  const owner = await member('Olivia', 'owner');
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped') RETURNING id`, [sha(secret), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };

  const storage = new FakeStorage();
  const server = await startFakePostgrest(db, { handle: storage.handler });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { makeAiServerKey, aiServerView } = await import('../src/lib/api/ai-server');
    const { pruneBackups, BACKUP_MAX_BYTES } = await import('../src/lib/api/ai-server-backups');
    const service = createPmClient(server.url, 'fake-service-key');
    const backupsRoute = await import('../src/app/api/v1/ai-server/backups/route');
    const completeRoute = await import('../src/app/api/v1/ai-server/backups/[id]/complete/route');
    const downloadRoute = await import('../src/app/api/v1/ai-server/backups/[id]/download/route');
    const heartbeatRoute = await import('../src/app/api/v1/ai-server/heartbeat/route');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, params: Record<string, string>, apiKey: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;

    const ownerAccess = (await resolveMemberAccess(service, owner))!;
    const made = await makeAiServerKey(service, ownerAccess, owner);
    const ai = made.secret;
    const plainHost = await key(owner, ['agents.host']);
    const me = { 'x-runtime-instance': 'run-a' };

    // ── The heartbeat field ─────────────────────────────────────────────
    const beat = { version: '2.0.97', provider: 'codex', provider_ready: true, feed_connected: true, agents_hosted: 1, chat_workers: 3, errors: [], instance_id: 'run-a' };
    const plainBeat = await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, beat);
    check('heartbeat: a beat without backups still works (older runtimes), read as not said', plainBeat.status === 200 && plainBeat.body.data.backups_enabled === null, plainBeat.body);
    const onBeat = await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, { ...beat, backups: { enabled: true } });
    const stored = (await q<Loose>('SELECT backups_enabled FROM pm.ai_server_heartbeats WHERE api_key_id = $1', [made.key.id]))[0];
    check('heartbeat: backups.enabled is stored in backups_enabled', onBeat.status === 200 && onBeat.body.data.backups_enabled === true && stored?.backups_enabled === true, { body: onBeat.body, stored });
    const extra = await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, { ...beat, backups: { enabled: true, where: 's3' } });
    check('heartbeat: backups takes only enabled', extra.status === 422 || extra.status === 400, extra.body);

    const fresh = await aiServerView(service, ownerAccess);
    check('status: with backups on and none yet, the state is none', fresh.backup.state === 'none' && fresh.backup.kept === 0 && fresh.backup.last_at === null, fresh.backup);

    // ── Who may write ───────────────────────────────────────────────────
    const start = (apiKey: string, body: unknown, headers: Record<string, string> = me) => call(backupsRoute.POST, 'POST', '/api/v1/ai-server/backups', {}, apiKey, body, headers);
    const other = await start(plainHost, { size_bytes: 10 });
    check('start: another key is 403 ai_server_key_only', other.status === 403 && reason(other) === 'ai_server_key_only', other.body);
    const noHeader = await start(ai, { size_bytes: 10 }, {});
    check('start: without X-Runtime-Instance is 409 instance_required', noHeader.status === 409 && reason(noHeader) === 'instance_required', noHeader.body);
    const rival = await start(ai, { size_bytes: 10 }, { 'x-runtime-instance': 'run-b' });
    check('start: another runtime is 409 runtime_already_connected', rival.status === 409 && reason(rival) === 'runtime_already_connected', rival.body);
    const big = await start(ai, { size_bytes: BACKUP_MAX_BYTES + 1 });
    check('start: over 50 MB is 413 backup_too_large with max_bytes', big.status === 413 && reason(big) === 'backup_too_large' && big.body.error.details.max_bytes === 52428800, big.body);
    const otherList = await call(backupsRoute.GET, 'GET', '/api/v1/ai-server/backups', {}, plainHost);
    check('list: another key is 403', otherList.status === 403 && reason(otherList) === 'ai_server_key_only', otherList.body);

    // ── The whole path ──────────────────────────────────────────────────
    const bytes = Buffer.from(`PMRB1${'x'.repeat(995)}`);
    const link = await start(ai, { size_bytes: bytes.length, format: 1, runtime_version: '2.0.97' });
    const id = link.body?.data?.backup_id as string;
    check('start: 201 with a signed upload link, its token, expiry and the cap', link.status === 201 && typeof id === 'string' && typeof link.body.data.upload_url === 'string'
      && typeof link.body.data.token === 'string' && link.body.data.max_bytes === 52428800 && new Date(link.body.data.expires_at).getTime() > Date.now() + 1.9 * HOUR, link.body);
    const put = await fetch(link.body.data.upload_url, { method: 'PUT', body: bytes, headers: { 'content-type': 'application/octet-stream' } });
    check('upload: the runtime PUTs the file straight to storage', put.ok && storage.objects.has(`${BUCKET}/${id}.pmrb`), put.status);
    const done = await call(completeRoute.POST, 'POST', `/api/v1/ai-server/backups/${id}/complete`, { id }, ai, undefined, me);
    check('complete: marks it ready and answers the row', done.status === 200 && done.body.data.status === 'ready' && done.body.data.size_bytes === bytes.length
      && done.body.data.runtime_version === '2.0.97' && typeof done.body.data.completed_at === 'string', done.body);
    const again = await call(completeRoute.POST, 'POST', `/api/v1/ai-server/backups/${id}/complete`, { id }, ai, undefined, me);
    check('complete: again answers it as it is', again.status === 200 && again.body.data.id === id, again.body);
    const completeNoHeader = await call(completeRoute.POST, 'POST', `/api/v1/ai-server/backups/${id}/complete`, { id }, ai);
    check('complete: without X-Runtime-Instance is 409 instance_required', completeNoHeader.status === 409 && reason(completeNoHeader) === 'instance_required', completeNoHeader.body);
    const list = await call(backupsRoute.GET, 'GET', '/api/v1/ai-server/backups', {}, ai);
    check('list: the ready backup with id, created_at, size_bytes, format, runtime_version', list.status === 200 && list.body.data.length === 1
      && JSON.stringify(Object.keys(list.body.data[0]).sort()) === JSON.stringify(['created_at', 'format', 'id', 'runtime_version', 'size_bytes']), list.body);
    const download = await call(downloadRoute.GET, 'GET', `/api/v1/ai-server/backups/${id}/download`, { id }, ai);
    check('download: a link valid 5 minutes, with no instance header', download.status === 200 && typeof download.body.data.url === 'string'
      && Math.abs(new Date(download.body.data.expires_at).getTime() - Date.now() - 5 * 60_000) < 30_000, download.body);
    const otherDownload = await call(downloadRoute.GET, 'GET', `/api/v1/ai-server/backups/${id}/download`, { id }, plainHost);
    check('download: another key is 403', otherDownload.status === 403 && reason(otherDownload) === 'ai_server_key_only', otherDownload.body);
    const audit = await q<Loose>("SELECT count(*)::int AS n FROM pm.api_audit_log WHERE entity_id = $1 AND endpoint LIKE '%/complete'", [id]).catch(() => [{ n: -1 }]);
    check('complete: audited', audit[0]?.n >= 1, audit);
    const view = await aiServerView(service, ownerAccess);
    check('status: ok, with when, how big and how many', view.backup.state === 'ok' && view.backup.kept === 1 && view.backup.size_bytes === bytes.length && !!view.backup.last_at, view.backup);

    // ── Complete refuses what is not there ──────────────────────────────
    const missing = await start(ai, { size_bytes: 500 });
    const missingId = missing.body.data.backup_id as string;
    const noObject = await call(completeRoute.POST, 'POST', `/api/v1/ai-server/backups/${missingId}/complete`, { id: missingId }, ai, undefined, me);
    const missingRow = await q('SELECT id FROM pm.ai_server_backups WHERE id = $1', [missingId]);
    check('complete: nothing uploaded is 422 upload_missing and the upload is dropped', noObject.status === 422 && reason(noObject) === 'upload_missing' && missingRow.length === 0, noObject.body);
    const wrong = await start(ai, { size_bytes: 500 });
    const wrongId = wrong.body.data.backup_id as string;
    await fetch(wrong.body.data.upload_url, { method: 'PUT', body: Buffer.alloc(499, 1), headers: { 'content-type': 'application/octet-stream' } });
    const mismatch = await call(completeRoute.POST, 'POST', `/api/v1/ai-server/backups/${wrongId}/complete`, { id: wrongId }, ai, undefined, me);
    check('complete: the wrong size is 422 size_mismatch, and the object is removed', mismatch.status === 422 && reason(mismatch) === 'size_mismatch'
      && !storage.objects.has(`${BUCKET}/${wrongId}.pmrb`) && (await q('SELECT id FROM pm.ai_server_backups WHERE id = $1', [wrongId])).length === 0, mismatch.body);
    const notReady = await call(downloadRoute.GET, 'GET', `/api/v1/ai-server/backups/${randomUUID()}/download`, { id: randomUUID() }, ai);
    check('download: an unknown backup is 404', notReady.status === 404, notReady.body);

    // ── At most 3 open uploads ──────────────────────────────────────────
    const open = [await start(ai, { size_bytes: 10 }), await start(ai, { size_bytes: 10 }), await start(ai, { size_bytes: 10 })];
    const fourth = await start(ai, { size_bytes: 10 });
    check('start: a fourth open upload is 429 too_many_uploads', open.every((answer) => answer.status === 201) && fourth.status === 429 && reason(fourth) === 'too_many_uploads', fourth.body);
    const openId = open[0].body?.data?.backup_id as string;
    storage.objects.set(`${BUCKET}/${openId}.pmrb`, { bytes: Buffer.alloc(10), contentType: 'application/octet-stream' });
    const unfinished = await call(downloadRoute.GET, 'GET', `/api/v1/ai-server/backups/${openId}/download`, { id: openId }, ai);
    check('download: a backup still uploading is 404, even with its file there', unfinished.status === 404, unfinished.body);
    await q("UPDATE pm.ai_server_backups SET created_at = now() - interval '7 hours' WHERE status = 'uploading'");
    const afterStuck = await start(ai, { size_bytes: 10 });
    check('start: uploads stuck for more than 6 hours no longer count', afterStuck.status === 201, afterStuck.body);

    // ── Pruning ─────────────────────────────────────────────────────────
    // 20 more days of ready backups, one a day, each with its object.
    for (let d = 1; d <= 20; d++) {
      const rowId = randomUUID();
      await q(`INSERT INTO pm.ai_server_backups (id, path, size_bytes, status, created_at, completed_at)
        VALUES ($1, $2, 10, 'ready', now() - make_interval(days => $3), now() - make_interval(days => $3))`, [rowId, `${rowId}.pmrb`, d]);
      storage.objects.set(`${BUCKET}/${rowId}.pmrb`, { bytes: Buffer.alloc(10), contentType: 'application/octet-stream' });
    }
    const before = (await q<Loose>("SELECT count(*)::int AS n FROM pm.ai_server_backups WHERE status = 'ready'"))[0].n;
    const pruned = await pruneBackups(service);
    const readyAfter = await q<Loose>("SELECT id, path FROM pm.ai_server_backups WHERE status = 'ready'");
    const uploadingAfter = await q<Loose>("SELECT id FROM pm.ai_server_backups WHERE status = 'uploading'");
    const objectsLeft = [...storage.objects.keys()].filter((name) => name.startsWith(`${BUCKET}/`));
    check('prune: at most 11 ready backups stay, the 3 stuck uploads go, the fresh one stays', before === 21 && readyAfter.length <= 11 && readyAfter.length >= 7
      && uploadingAfter.length === 1 && pruned.removed === before - readyAfter.length + 3, { before, after: readyAfter.length, uploading: uploadingAfter.length, pruned });
    check('prune: their files are removed from storage too', readyAfter.every((row: Loose) => objectsLeft.includes(`${BUCKET}/${row.path}`))
      && objectsLeft.length === readyAfter.length, { objects: objectsLeft.length, rows: readyAfter.length });
    const twice = await pruneBackups(service);
    check('prune: safe to run again', twice.removed === 0, twice);
    storage.failRemove.add(readyAfter[0].path);
    await q("UPDATE pm.ai_server_backups SET created_at = now() - interval '400 days', completed_at = now() - interval '400 days' WHERE id = $1", [readyAfter[0].id]);
    await q(`INSERT INTO pm.ai_server_backups (id, path, size_bytes, status, created_at, completed_at) VALUES ($1, $2, 10, 'ready', now(), now())`, [randomUUID(), `${randomUUID()}.pmrb`]);
    await pruneBackups(service);
    check('prune: a row whose file could not be removed stays for the next run', (await q('SELECT id FROM pm.ai_server_backups WHERE id = $1', [readyAfter[0].id])).length === 1);
    storage.failRemove.clear();

    // ── Backups off ─────────────────────────────────────────────────────
    await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, { ...beat, backups: { enabled: false } });
    const off = await aiServerView(service, ownerAccess);
    check('status: off when the heartbeat says no passphrase', off.backup.state === 'off' && off.heartbeat?.backups_enabled === false, off.backup);

    // ── Module off ──────────────────────────────────────────────────────
    await q("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'agents'").catch(() => undefined);
    const moduleOff = await call(backupsRoute.GET, 'GET', '/api/v1/ai-server/backups', {}, ai);
    check('list: refused while AI agents is off', moduleOff.status === 403, moduleOff.body);
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`ai-server-backups: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`ai-server-backups: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
