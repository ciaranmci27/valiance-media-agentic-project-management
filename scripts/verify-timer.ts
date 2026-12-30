/**
 * The timer, from the press to the database: the browser's writes
 * (src/lib/time-writes.ts over the action outbox) sent to the real routes, on
 * synthetic data in an in-memory database.
 * - Start then Stop at once, a create sent twice, a create that fails: no
 *   minute is lost and none is counted twice.
 * - Several timers at once for whoever may run them, one across projects, tabs
 *   and the API for whoever may not; agents keep their own rules.
 * - A late or repeated press never undoes a newer one.
 * - New time is billable or not as the project says; old time never moves.
 * - People correct their own time until it is on an invoice or paid out.
 * - Times are read and shown in the person's own zone, also when clocks change.
 *
 *   npm run -s test:timer
 */
import assert from 'node:assert/strict';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { __outboxEntriesForTests, __resetOutboxForTests, __setOnlineForTests, registerOutboxKind, retry, startOutbox } from '../src/lib/action-outbox';
import { createTime, editTime, keepRefused, mergeTime, overlayTime, refreshedTime, TIME_OUTBOX_KIND, timerWrite, unsavedTime } from '../src/lib/time-writes';
import { applyTimerAction, clientInternalHours, getWorkedMs, isRunning, runningSince } from '../src/lib/time-entry-utils';
import { dateOf, editedSegment, editedTimes, timeOf, timeTaskChoices, typedRange } from '../src/components/time/time-form';
import { movedInto } from '../src/components/time/second-tap';
import { entryHold, entryRights } from '../src/lib/time-entry-lock';
import { momentIn } from '../src/lib/time-zone';
import { sanitizeProjectForAccess } from '../src/lib/api/access';
import { billsHourly, defaultWorkType } from '../src/lib/project-billing';
import type { AccessContext } from '../src/lib/access-control';
import type { TimeEntry } from '../src/lib/types';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;

const iso = (ms: number) => new Date(ms).toISOString();
const MIN = 60_000;
const near = (a: number, b: number, slack = 5_000) => Math.abs(a - b) <= slack;

// ── Rules without a server ───────────────────────────────────────────────

function zones() {
  // The clock is read in the zone, on both sides of a change.
  assert.equal(iso(momentIn('2026-12-10T09:00', 'America/Phoenix')), '2026-12-10T16:00:00.000Z');
  assert.equal(iso(momentIn('2026-07-10T09:00', 'America/New_York')), '2026-07-10T13:00:00.000Z');
  assert.equal(iso(momentIn('2026-12-10T09:00', 'America/New_York')), '2026-12-10T14:00:00.000Z');
  // Spring forward, 8 March: 01:00 to 04:00 is two hours of work. Fall back, 1 November: 00:30 to 03:00 is three and a half.
  const spring = typedRange({ date: '2026-03-08', startTime: '01:00', endTime: '04:00' }, 'America/New_York');
  const fall = typedRange({ date: '2026-11-01', startTime: '00:30', endTime: '03:00' }, 'America/New_York');
  assert.ok(!('error' in spring) && !('error' in fall));
  assert.equal((spring.end - spring.start) / MIN, 120);
  assert.equal((fall.end - fall.start) / MIN, 210);
  // An end before its start is the next day; over the change it still counts what passed.
  const night = typedRange({ date: '2026-03-07', startTime: '22:00', endTime: '06:00' }, 'America/New_York');
  assert.ok(!('error' in night));
  assert.equal((night.end - night.start) / MIN, 420);

  for (const zone of ['America/New_York', 'Asia/Kolkata', 'Pacific/Auckland', 'UTC']) {
    const entry = { id: 'a', start_time: '2026-11-01T04:10:37.250Z', end_time: '2026-11-01T09:42:12.900Z', segments: [{ start: '2026-11-01T04:10:37.250Z', end: '2026-11-01T09:42:12.900Z' }] } as TimeEntry;
    const shown = { date: dateOf(entry.start_time, zone), startTime: timeOf(entry.start_time, zone), endTime: timeOf(entry.end_time!, zone) };
    assert.equal(editedTimes(entry, shown, zone), null, `${zone}: saving what is shown changes nothing`);
    const moved = editedTimes(entry, { ...shown, endTime: timeOf(iso(Date.parse(entry.end_time!) + 30 * MIN), zone) }, zone);
    assert.ok(moved && !('error' in moved));
    assert.equal(moved.start_time, entry.start_time, `${zone}: the start keeps its seconds`);
  }
  const broken = {
    id: 'a', start_time: '2026-12-10T09:00:00.000Z', end_time: '2026-12-10T12:00:00.000Z',
    segments: [{ start: '2026-12-10T09:00:00.000Z', end: '2026-12-10T10:00:00.000Z' }, { start: '2026-12-10T11:00:00.000Z', end: '2026-12-10T12:00:00.000Z' }],
  } as TimeEntry;
  assert.deepEqual(editedSegment(broken, 0, { startTime: '09:00', endTime: '11:30' }, 'UTC'), { error: 'This overlaps the stretch after it' });
}

/** Who a second tap must not press: a timer now where another one was. */
function secondTaps() {
  assert.deepEqual(movedInto(['a'], ['b']), ['b'], 'the next one comes to the line');
  assert.deepEqual(movedInto(['a', 'b', 'c', 'd'], ['a', 'c', 'd']), ['c', 'd'], 'those under the stopped one move up, the one above stays');
  assert.deepEqual(movedInto(['a', 'b'], ['new', 'a', 'b']), ['new', 'a'], 'a new one at the top moves the rest down');
  assert.deepEqual(movedInto(['a'], ['a', 'b', 'c']), [], 'opening the list takes nobody\'s place');
  assert.deepEqual(movedInto([], ['a']), []);
}

function clocks() {
  const start = '2026-12-10T09:00:00.000Z', noon = '2026-12-10T12:00:00.000Z', one = '2026-12-10T13:00:00.000Z', late = '2026-12-10T17:00:00.000Z';
  const running = { start_time: start, end_time: null, segments: [{ start, end: null }] };
  const paused = applyTimerAction(running, 'pause', noon);
  assert.deepEqual(paused.segments, [{ start, end: noon }]);
  assert.equal(applyTimerAction(paused, 'pause', one), paused, 'a second Pause is nothing');
  const resumed = applyTimerAction(paused, 'resume', one);
  assert.equal(runningSince(resumed), Date.parse(one));
  // The first Pause again, late: the timer that was resumed since keeps running.
  assert.equal(applyTimerAction(resumed, 'pause', noon), resumed);
  const stopped = applyTimerAction(resumed, 'stop', late);
  assert.equal(getWorkedMs(stopped as TimeEntry), 7 * 60 * MIN);
  for (const press of ['pause', 'resume', 'stop'] as const) assert.equal(applyTimerAction(stopped, press, late), stopped, `${press} on a stopped entry is nothing`);
  // A forgotten timer ends when the work did, whatever was counted after.
  const real = applyTimerAction(resumed, 'stop_at', '2026-12-10T11:00:00.000Z');
  assert.deepEqual([real.end_time, real.segments], ['2026-12-10T11:00:00.000Z', [{ start, end: '2026-12-10T11:00:00.000Z' }]]);
}

function rights() {
  const invoice = (status: string, deleted_at: string | null = null) => ({ project_invoices: { invoice_number: 'INV-012', status, deleted_at } });
  const payout = (voided_at: string | null = null) => ({ team_member_payouts: { payment_date: '2026-12-01', voided_at } });
  assert.deepEqual(entryHold({ invoices: [invoice('draft')] }), { by: 'invoice', reason: 'On invoice INV-012' });
  assert.deepEqual(entryHold({ invoices: [invoice('cancelled')] })?.by, 'cancelled');
  assert.equal(entryHold({ invoices: [invoice('sent', '2026-12-01')] }), null, 'an invoice in Trash holds nothing');
  assert.equal(entryHold({ payouts: [payout('2026-12-02')] }), null, 'a voided payout holds nothing');
  assert.equal(entryHold({ payouts: [payout()] })?.reason, 'Already paid out');

  const entry = { member_id: 'me', approval_status: 'approved' as const, held: null };
  const me = { memberId: 'me', managesOwn: true, managesAll: false, moneyOn: true, ownerRole: 'member' };
  const mine = entryRights(entry, me);
  assert.deepEqual([mine.time, mine.type, mine.remove, mine.resubmits], [true, true, false, true]);
  const held = entryRights({ ...entry, held: { by: 'invoice', reason: 'On invoice INV-012' } }, me);
  assert.deepEqual([held.notes, held.time, held.type, held.lock], [true, false, false, 'On invoice INV-012']);
  assert.equal(entryRights(entry, { ...me, memberId: 'other' }).notes, false);
}

/** A teammate who may not see rates still starts client work as client work. */
function typeWithoutRates() {
  const member = { member_id: 'me', role: 'member', status: 'active', app_permissions: ['time.manage_own'], api_permissions: [], project_ids: ['p'] } as unknown as AccessContext;
  const seen = (project: Record<string, unknown>) => sanitizeProjectForAccess({ id: 'p', hourly_rate: 150, fixed_price: 900, ...project }, member) as Loose;
  for (const [project, type] of [
    [{ bills_client: true, client_time_billing: 'hourly' }, 'client'],
    [{ bills_client: true, client_time_billing: 'included' }, 'client'],
    [{ bills_client: false, client_time_billing: 'hourly' }, 'internal'],
    // The project's own choice, while it is billed.
    [{ bills_client: true, client_time_billing: 'hourly', default_work_type: 'internal' }, 'internal'],
    [{ bills_client: false, client_time_billing: 'hourly', default_work_type: 'client' }, 'internal'],
    // A database before bills_client.
    [{ client_time_billing: 'hourly' }, 'client'],
    [{ client_time_billing: 'included' }, 'internal'],
  ] as const) {
    const shown = seen(project);
    assert.equal(defaultWorkType(shown), type, JSON.stringify(project));
    assert.deepEqual([shown.hourly_rate, shown.fixed_price, shown.client_time_billing, billsHourly(shown)], [null, null, undefined, false], 'no money comes with it');
  }
  assert.equal('bills_client' in seen({}), false);
  // Who reads company finances reads all that "Not invoiced yet" is made of, and still no billing details.
  const books = sanitizeProjectForAccess({ id: 'p', hourly_rate: 150, fixed_price: 900, billing_email: 'x' }, { ...member, app_permissions: ['finance.company.read'] }) as Loose;
  assert.deepEqual([books.hourly_rate, books.fixed_price, books.billing_email], [150, 900, null]);
}

function rows() {
  const row = (id: string, updated_at: string, over: Partial<TimeEntry> = {}) => ({ id, updated_at, description: updated_at, ...over }) as TimeEntry;
  const now = [row('a', '2026-12-10T10:00:05Z', { held: { by: 'invoice', reason: 'x' } }), row('b', '2026-12-10T10:00:00Z')];
  assert.equal(mergeTime(now, [row('a', '2026-12-10T10:00:01Z')])[0], now[0], 'an answer from before is left out');
  assert.equal(mergeTime(now, [row('a', '2026-12-10T10:00:09Z')])[0].held?.reason, 'x', 'an answer keeps what holds the entry');
  const fresh = refreshedTime(now, [row('a', '2026-12-10T10:00:00Z', { held: null }), row('b', '2026-12-10T10:00:07Z')]);
  assert.deepEqual(fresh.map((one) => [one.updated_at, one.held]), [['2026-12-10T10:00:05Z', null], ['2026-12-10T10:00:07Z', undefined]]);
  const split = clientInternalHours([{ work_type: 'client' }, { work_type: 'internal' }, { work_type: null }] as Loose[], () => 2);
  assert.deepEqual(split, { client: 4, internal: 2, total: 6 });
}

// ── The browser, the routes and the database ─────────────────────────────

const LOGINS = {
  owner: { id: randomUUID(), email: 'olivia@agency.example' },
  ana: { id: randomUUID(), email: 'ana@agency.example' },
};
let signedIn = LOGINS.owner;

async function authStandIn(request: IncomingMessage, response: ServerResponse, url: URL) {
  if (url.pathname !== '/auth/v1/user' || request.method !== 'GET') return false;
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, created_at: '2026-11-25T00:00:00Z' }));
  return true;
}

function installSession(supabaseUrl: string) {
  const name = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const store = {
    getAll: () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const user = { id: signedIn.id, email: signedIn.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-25T00:00:00Z' };
      const session = {
        access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: signedIn.id, email: signedIn.email, role: 'authenticated', aud: 'authenticated', exp })}.sig`,
        refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp, user,
      };
      return [{ name, value: `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}` }];
    },
    get: (key: string) => store.getAll().find((cookie) => cookie.name === key),
    set: () => undefined,
  };
  (createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> }).cookies = async () => store;
}

class MemoryStorage {
  data = new Map<string, string>();
  getItem(key: string) { return this.data.get(key) ?? null; }
  setItem(key: string, value: string) { this.data.set(key, value); }
  removeItem(key: string) { this.data.delete(key); }
}

/** Linking time: what they work on or just finished leads, and nothing is left out. */
function taskChoices() {
  const now = Date.parse('2026-12-26T12:00:00Z');
  const task = (id: string, status: string, more: object = {}) => ({ id, title: id, status, assignee_ids: [], ...more }) as never;
  const choices = timeTaskChoices([
    task('old', 'done', { completed_at: '2026-03-01T12:00:00Z', assignee_ids: ['me'] }), task('open', 'todo'), task('going', 'in_progress'),
    task('others-done', 'done', { completed_at: '2026-12-25T12:00:00Z', assignee_ids: ['them'] }), task('mine', 'todo', { assignee_ids: ['me'] }),
    task('mine-going', 'in_progress', { assignee_ids: ['me'] }), task('worked', 'todo'), task('undated', 'done'), task('still-logging', 'done', { completed_at: '2026-11-20T12:00:00Z' }),
    task('just-done', 'done', { completed_at: '2026-12-26T11:00:00Z', assignee_ids: ['me'] }),
  ], [{ member_id: 'me', task_ids: ['worked'], start_time: '2026-12-24T12:00:00Z' }, { member_id: 'me', task_ids: ['still-logging'], start_time: '2026-12-23T12:00:00Z' }, { member_id: 'me', task_ids: ['old'], start_time: '2026-02-24T12:00:00Z' }, { member_id: 'them', task_ids: ['open'], start_time: '2026-12-26T11:30:00Z' }] as never, 'me', now);
  assert.deepEqual(choices.map((choice) => choice.value), ['just-done', 'worked', 'still-logging', 'mine-going', 'mine', 'others-done', 'going', 'open', 'old', 'undated']);
  assert.deepEqual(choices.filter((choice) => choice.suggested).map((choice) => choice.value), ['just-done', 'worked', 'still-logging', 'mine-going']);
  assert.deepEqual(choices.filter((choice) => choice.done).map((choice) => choice.value), ['just-done', 'still-logging', 'others-done', 'old', 'undated']);
  // The same step in two pieces of work says which.
  const placed = timeTaskChoices([task('one', 'todo', { initiative_id: 'harbor' }), task('two', 'todo', { initiative_id: 'gone' })], [], 'me', now, new Map([['harbor', 'Harbor launch']]));
  assert.deepEqual(placed.map((choice) => [choice.value, choice.detail]), [['one', 'Harbor launch'], ['two', undefined]]);
}

async function main() {
  taskChoices();
  zones();
  secondTaps();
  clocks();
  rights();
  typeWithoutRates();
  rows();

  (createRequire(__filename)('next/server') as { after: (work: () => unknown) => void }).after = () => undefined;
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0, handle: authStandIn });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  installSession(server.url);
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query<Loose>(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => (await q(sql + ' RETURNING id', args))[0].id as string;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET auto_approve_human_hours=false');
    await q('UPDATE pm.workspace_modules SET enabled=true');
    // Installs add members themselves; this older trigger would add a second one per login.
    await q('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
    const member = async (name: string, role: string, login?: { id: string; email: string }) => {
      const made = await id("INSERT INTO pm.team_members(name,email,role,timezone) VALUES ($1,$2,$3,'America/Phoenix')", [name, login?.email ?? `${name.toLowerCase()}@agency.example`, role]);
      if (login) {
        await q('INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,$2,now())', [login.id, login.email]);
        await q('UPDATE pm.team_members SET auth_user_id=$1 WHERE id=$2', [login.id, made]);
      }
      return made;
    };
    const olivia = await member('Olivia', 'owner', LOGINS.owner), ana = await member('Ana', 'member', LOGINS.ana), robo = await member('Robo', 'agent');
    await q("INSERT INTO pm.team_member_hourly_rates(member_id,hourly_rate,effective_at) VALUES ($1,40,'2020-01-01')", [ana]);
    const project = async (name: string, bills: boolean) => {
      const made = await id('INSERT INTO pm.projects(name,time_tracking_enabled,hourly_tracking,hourly_rate,bills_client) VALUES ($1,true,$2,100,$2)', [name, bills]);
      for (const one of [ana, robo]) await q('INSERT INTO pm.project_members(project_id,member_id) VALUES ($1,$2)', [made, one]);
      return made;
    };
    const site = await project('Site', true), app = await project('App', true), ours = await project('Ours', false);

    const route = await import('../src/app/api/workspace/time-entries/route');
    const send = async (method: string, body?: unknown, query = '') => {
      const handler = { GET: route.GET, POST: route.POST, PATCH: route.PATCH, DELETE: route.DELETE }[method]!;
      return handler(new Request(`http://localhost/api/workspace/time-entries${query}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) }));
    };
    const app_ = async (method: string, body?: unknown, query = '') => {
      const response = await send(method, body, query);
      return { status: response.status, json: await response.json() as Loose };
    };
    const secret = async (person: string) => {
      const key = 'pk_live_' + randomUUID().replaceAll('-', '');
      await q("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions) VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')",
        [createHash('sha256').update(key).digest('hex'), person, ['projects.read', 'projects.read_all', 'time.read_all', 'time.manage_own']]);
      return key;
    };
    const v1 = {
      list: await import('../src/app/api/v1/projects/[id]/time-entries/route'),
      one: await import('../src/app/api/v1/projects/[id]/time-entries/[entryId]/route'),
      resume: await import('../src/app/api/v1/projects/[id]/time-entries/[entryId]/resume/route'),
    };
    const api = async (key: string, handler: Loose, method: string, projectId: string, body?: unknown, entryId = '') => {
      const response = await handler(new NextRequest(`http://localhost/api/v1/projects/${projectId}/time-entries/${entryId}`, {
        method, headers: { 'x-api-key': key, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve({ id: projectId, entryId }) });
      return { status: response.status, json: await response.json() as Loose };
    };
    const row = async (one: string) => {
      const [found] = await q('SELECT * FROM pm.project_time_entries WHERE id=$1', [one]);
      const text = (value: Date | null) => value && value.toISOString();
      const entry = { ...found, start_time: text(found.start_time), end_time: text(found.end_time) };
      return { ...entry, hours: getWorkedMs(entry) / 3_600_000 };
    };
    const all = () => q('SELECT * FROM pm.project_time_entries WHERE deleted_at IS NULL');
    const runningOf = async (person: string) => (await all()).filter((one) => one.member_id === person && one.end_time === null && one.segments.at(-1).end === null).map((one) => one.id);
    const clear = async () => { await q("UPDATE pm.project_time_entries SET end_time=now(), segments=jsonb_build_array(jsonb_build_object('start',start_time,'end',now())) WHERE end_time IS NULL"); };

    // ── The browser ──
    signedIn = LOGINS.ana;
    let screen: TimeEntry[] = [];
    let refuse: { status: number; error: string } | 'drop' | 'lose' | null = null;
    let sent: string[] = [];
    const retries: Array<() => void> = [];
    const storage = new MemoryStorage();
    const kinds = () => registerOutboxKind(TIME_OUTBOX_KIND, {
      done: (entry, data) => {
        const { paused_timers: paused = [], ...saved } = data as TimeEntry & { paused_timers?: TimeEntry[] };
        screen = mergeTime(screen, [saved, ...paused], (entry.meta as Loose).id);
      },
      failed: (entry) => !!keepRefused(entry),
    });
    const browser = () => {
      __resetOutboxForTests({
        storage, timer: (run) => { retries.push(run); return 0; },
        fetch: (async (_url: string, init: RequestInit) => {
          const body = init.body ? JSON.parse(String(init.body)) : undefined;
          sent.push(`${init.method}${body?.action ? ` ${body.action}` : ''}`);
          const how = refuse;
          if (how === 'drop') throw new TypeError('Failed to fetch');
          if (how && how !== 'lose') return Response.json({ error: how.error }, { status: how.status });
          const answer = await send(init.method!, body);
          // It was saved, and the answer never came back.
          if (how === 'lose') throw new TypeError('Failed to fetch');
          return answer;
        }) as typeof fetch,
      });
      kinds();
      startOutbox(ana);
    };
    browser();
    const shown = () => overlayTime(screen, __outboxEntriesForTests());
    const fresh = (projectId: string, at: number, over: Partial<TimeEntry> = {}) => ({
      id: randomUUID(), project_id: projectId, member_id: ana, start_time: iso(at), end_time: null, segments: [{ start: iso(at), end: null }], description: '', work_type: 'client', hourly_rate: 0,
      approval_status: 'draft', created_at: iso(at), updated_at: iso(at), task_ids: [], ...over,
    }) as TimeEntry;
    const start = (entry: TimeEntry) => createTime(entry, { typed: false, alone: true, others: shown().filter((one) => one.member_id === ana && isRunning(one)).map((one) => one.id), label: 'Start' });

    // Ana is held to one timer until the section on several.
    const holdToOne = (person: string, one = true) => (one
      ? q("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'time.run_several', 'app', 'deny') ON CONFLICT DO NOTHING", [person])
      : q("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = 'time.run_several'", [person]));
    await holdToOne(ana);

    // Start then Stop at once: the Stop waits for the start, with the moment it was pressed.
    const t0 = Date.now() - 40 * MIN;
    const quick = fresh(site, t0, { description: 'Typed first' });
    const started = start(quick);
    assert.ok(isRunning(shown().find((one) => one.id === quick.id)!), 'shown before it is saved');
    const words = editTime(quick, { description: 'Typed while it saved' });
    const stopped = timerWrite(quick.id, 'stop', iso(t0 + 2 * MIN));
    assert.equal(shown().find((one) => one.id === quick.id)!.end_time, iso(t0 + 2 * MIN), 'stopped on screen at once');
    assert.equal(sent.length, 1, 'only the start left');
    assert.deepEqual((await Promise.all([started, words, stopped])).map((one) => one.status), ['done', 'done', 'done']);
    assert.deepEqual(sent, ['POST', 'PATCH', 'PATCH stop']);
    const saved = await row(quick.id);
    assert.deepEqual([Date.parse(saved.end_time), saved.description, Number(saved.hours).toFixed(3)], [t0 + 2 * MIN, 'Typed while it saved', '0.033']);

    // The answer was lost: the same start goes again and is one entry.
    refuse = 'lose';
    const once = fresh(site, Date.now() - 30 * MIN);
    const lost = start(once);
    for (let wait = 0; !retries.length && wait < 500; wait++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await all()).filter((one) => one.id === once.id).length, 1);
    refuse = null;
    for (const run of retries.splice(0)) run();
    assert.equal((await lost).status, 'done');
    assert.equal((await all()).filter((one) => one.id === once.id).length, 1, 'one entry, not two');
    // Two at the very same moment.
    const twin = { id: randomUUID(), project_id: app, start_time: iso(Date.now() - 20 * MIN) };
    const both = await Promise.all([app_('POST', twin), app_('POST', twin)]);
    assert.ok(both.every((one) => one.status < 300 && one.json.data.id === twin.id), JSON.stringify(both));
    assert.equal((await all()).filter((one) => one.id === twin.id).length, 1);
    // It paused the one on the other project, where the new one began.
    assert.deepEqual(await runningOf(ana), [twin.id]);
    assert.equal(Date.parse((await row(once.id)).segments.at(-1).end), Date.parse(twin.start_time));
    // Sent again as finished, and deleted just before that is written: not a success with a deleted entry in it.
    const gone = { id: randomUUID(), project_id: app, start_time: iso(Date.now() - 18 * MIN) };
    assert.equal((await app_('POST', gone)).status, 201);
    const network = globalThis.fetch;
    let deletedFirst = false;
    globalThis.fetch = async (input, init) => {
      const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
      if (!deletedFirst && method === 'PATCH' && String(input instanceof Request ? input.url : input).includes('/project_time_entries')) {
        deletedFirst = true;
        await q('UPDATE pm.project_time_entries SET deleted_at=now() WHERE id=$1', [gone.id]);
      }
      return network(input, init);
    };
    const again = await app_('POST', { ...gone, end_time: iso(Date.now() - 15 * MIN) }).finally(() => { globalThis.fetch = network; });
    assert.ok(deletedFirst);
    assert.equal(again.status, 404, JSON.stringify(again.json));
    await q("UPDATE pm.project_time_entries SET end_time=NULL, segments=jsonb_build_array(jsonb_build_object('start',start_time,'end',NULL)) WHERE id=$1", [twin.id]);
    // Someone else's id is refused, and its entry stays.
    signedIn = LOGINS.owner;
    assert.equal((await app_('POST', { ...twin, start_time: iso(Date.now()) })).status, 409);
    signedIn = LOGINS.ana;
    await clear();

    // One running timer: another project, another tab, the API, and Resume.
    screen = (await app_('GET')).json.data;
    const first = fresh(site, Date.now() - 15 * MIN), second = fresh(app, Date.now() - 10 * MIN);
    await start(first);
    const switched = start(second);
    assert.deepEqual(shown().filter((one) => isRunning(one)).map((one) => one.id), [second.id], 'the other one pauses in the same action');
    await switched;
    assert.deepEqual(await runningOf(ana), [second.id]);
    assert.deepEqual(screen.filter(isRunning).map((one) => one.id), [second.id], 'the answer brings the paused one along');
    assert.equal(Date.parse((await row(first.id)).segments[0].end), Date.parse(second.start_time), 'no minute counts twice');
    const tabs = await Promise.all([site, ours].map((one) => app_('POST', { id: randomUUID(), project_id: one, start_time: iso(Date.now() - (one === site ? 5 : 4) * MIN) })));
    assert.ok(tabs.every((one) => one.status === 201), JSON.stringify(tabs));
    assert.deepEqual(await runningOf(ana), [tabs[1].json.data.id], 'two tabs at once: the newest runs');
    const anas = await secret(ana);
    const back = await app_('PATCH', { id: second.id, action: 'resume', at: iso(Date.now() - 2 * MIN) });
    assert.deepEqual([back.status, back.json.data.paused_timers.map((one: Loose) => one.id)], [200, [tabs[1].json.data.id]]);
    const over = await api(anas, v1.resume.POST, 'POST', ours, undefined, tabs[1].json.data.id);
    assert.equal(over.status, 200, JSON.stringify(over.json));
    assert.deepEqual(await runningOf(ana), [tabs[1].json.data.id], 'the API follows the same rule');
    assert.deepEqual(over.json.data.paused_timers, [{ id: second.id, project_id: app }]);
    // A start that arrives after a newer one does not take over.
    const late = await app_('POST', { id: randomUUID(), project_id: site, start_time: iso(Date.now() - 60 * MIN) });
    assert.equal(late.status, 201, JSON.stringify(late.json));
    assert.equal(Date.parse(late.json.data.end_time), Date.parse(tabs[0].json.data.start_time), 'it ends where the newer one on its project began');
    assert.deepEqual(await runningOf(ana), [tabs[1].json.data.id]);
    await clear();

    // Several at once, as every member may by default: starting, resuming and the API pause nothing, and each keeps its own clock.
    await holdToOne(ana, false);
    screen = (await app_('GET')).json.data;
    const uno = fresh(site, Date.now() - 15 * MIN), dos = fresh(app, Date.now() - 10 * MIN);
    for (const one of [uno, dos]) assert.equal((await createTime(one, { typed: false, alone: false, label: 'Start' })).status, 'done');
    const third = await api(anas, v1.list.POST, 'POST', ours, { member_id: ana });
    assert.equal(third.status, 201, JSON.stringify(third.json));
    assert.equal(third.json.data.paused_timers, undefined, 'the API pauses nothing either');
    assert.deepEqual((await runningOf(ana)).sort(), [uno.id, dos.id, third.json.data.id].sort());
    assert.deepEqual(shown().filter(isRunning).map((one) => one.id).sort(), [uno.id, dos.id].sort());
    assert.equal((await timerWrite(dos.id, 'pause', iso(Date.now() - 5 * MIN))).status, 'done');
    assert.equal((await timerWrite(dos.id, 'resume', iso(Date.now() - 4 * MIN))).status, 'done');
    assert.equal((await runningOf(ana)).length, 3, 'Resume pauses nothing');
    assert.equal((await timerWrite(dos.id, 'stop', iso(Date.now()))).status, 'done');
    assert.deepEqual((await runningOf(ana)).sort(), [uno.id, third.json.data.id].sort(), 'Stop ends only its own');
    // A second start on the same project still finishes the first there.
    const sameProject = await app_('POST', { id: randomUUID(), project_id: site, start_time: iso(Date.now() - MIN) });
    assert.equal(sameProject.status, 201, JSON.stringify(sameProject.json));
    assert.ok((await row(uno.id)).end_time);
    assert.equal((await runningOf(ana)).length, 2);
    // Taken away while two run: neither is touched, and the next start leaves one.
    await holdToOne(ana);
    assert.equal((await runningOf(ana)).length, 2);
    const next = await app_('POST', { id: randomUUID(), project_id: app, start_time: iso(Date.now()) });
    assert.equal(next.json.data.paused_timers.length, 2, JSON.stringify(next.json));
    assert.deepEqual(await runningOf(ana), [next.json.data.id]);
    await clear();
    // Someone else starting Ana's: Ana's rule holds, not theirs.
    signedIn = LOGINS.owner;
    for (const one of [site, app]) assert.equal((await app_('POST', { id: randomUUID(), project_id: one, member_id: ana, start_time: iso(Date.now() - (one === site ? 2 : 1) * MIN) })).status, 201);
    assert.equal((await runningOf(ana)).length, 1);
    await clear();
    // Their access cannot be read just then: nothing of theirs is paused.
    const reads = globalThis.fetch;
    globalThis.fetch = async (input, init) => (String(input instanceof Request ? input.url : input).includes('/team_member_permissions') && String(input instanceof Request ? input.url : input).includes(ana)
      ? Response.json({ message: 'down', code: '57014' }, { status: 500 }) : reads(input, init));
    for (const one of [site, app]) assert.equal((await app_('POST', { id: randomUUID(), project_id: one, member_id: ana, start_time: iso(Date.now() - (one === site ? 2 : 1) * MIN) })).status, 201);
    globalThis.fetch = reads;
    assert.equal((await runningOf(ana)).length, 2);
    signedIn = LOGINS.ana;
    await clear();

    // Agents keep their rules: a timer per project and copy, never paused by another start.
    const robos = await secret(robo);
    for (const one of [site, app]) assert.equal((await api(robos, v1.list.POST, 'POST', one, { member_id: robo })).status, 201);
    assert.equal((await runningOf(robo)).length, 2);
    await clear();

    // A press that arrives late, or twice, changes nothing newer.
    const [a, b, c, d] = [30, 20, 10, 5].map((ago) => iso(Date.now() - ago * MIN));
    const steps = await app_('POST', { id: randomUUID(), project_id: site, start_time: a });
    const press = (action: string, at: string) => app_('PATCH', { id: steps.json.data.id, action, at });
    await press('pause', b);
    await press('resume', c);
    const before = (await row(steps.json.data.id)).segments;
    assert.equal((await press('pause', b)).status, 409);
    assert.deepEqual((await row(steps.json.data.id)).segments, before, 'the old Pause again leaves the running timer');
    // From before it was started again, a new press is told it still runs.
    const behind = await press('stop', iso(Date.parse(c) - MIN));
    assert.deepEqual([behind.status, /still running/.test(behind.json.error)], [409, true]);
    await press('stop', d);
    const ended = (await row(steps.json.data.id)).segments;
    for (const again of ['stop', 'pause', 'resume']) assert.equal((await press(again, iso(Date.now()))).status, 200);
    assert.deepEqual((await row(steps.json.data.id)).segments, ended);
    // An edit made from an older clock is refused.
    const stale = await app_('PATCH', { id: steps.json.data.id, end_time: iso(Date.now()), from: { start_time: a, end_time: null, segments: [{ start: a, end: null }] } });
    assert.equal(stale.status, 409, JSON.stringify(stale.json));

    // The start is refused after the Stop: the time stays, whole, and saves on retry.
    refuse = { status: 403, error: 'Project access denied' };
    const kept = fresh(site, Date.now() - 50 * MIN, { description: 'Kept' });
    const denied = start(kept);
    const stopKept = timerWrite(kept.id, 'stop', iso(Date.now() - 45 * MIN));
    assert.equal((await denied).status, 'failed');
    await stopKept;
    const waiting = unsavedTime(__outboxEntriesForTests()).get(kept.id);
    assert.match(waiting?.reason ?? '', /Project access denied/);
    assert.ok(near(getWorkedMs(shown().find((one) => one.id === kept.id)!), 5 * MIN, 1_000));
    // It outlives a reload.
    browser();
    const reloaded = unsavedTime(__outboxEntriesForTests()).get(kept.id);
    assert.ok(reloaded && shown().some((one) => one.id === kept.id), 'still here after a reload');
    refuse = null;
    assert.equal((await retry(reloaded!.key))?.status, 'done');
    assert.deepEqual([Number((await row(kept.id)).hours).toFixed(3), (await row(kept.id)).description], ['0.083', 'Kept']);
    assert.equal(unsavedTime(__outboxEntriesForTests()).size, 0);
    // Offline, everything waits and arrives with its own moments.
    __setOnlineForTests(false);
    sent = [];
    const away = fresh(site, Date.now() - 44 * MIN);
    const offline = [start(away), timerWrite(away.id, 'stop', iso(Date.now() - 41 * MIN))];
    assert.equal(sent.length, 0);
    __setOnlineForTests(true);
    await Promise.all(offline);
    assert.ok(near(Number((await row(away.id)).hours) * 60 * MIN, 3 * MIN, 1_000));

    // What new time is: the project decides, in the app and over the API; a chosen type wins.
    for (const [on, type] of [[site, 'client'], [ours, 'internal']] as const) {
      assert.equal((await app_('POST', { project_id: on, start_time: a, end_time: b })).json.data.work_type, type);
      assert.equal((await api(anas, v1.list.POST, 'POST', on, { member_id: ana, start_time: a, end_time: b })).json.data.work_type, type);
    }
    assert.equal((await app_('POST', { project_id: site, start_time: a, end_time: b, work_type: 'internal' })).json.data.work_type, 'internal');
    const types = async () => (await q('SELECT id, work_type FROM pm.project_time_entries ORDER BY id'));
    const was = await types();
    await q('UPDATE pm.projects SET bills_client=false WHERE id=$1', [site]);
    assert.deepEqual(await types(), was, 'old time keeps its type');
    assert.equal((await app_('POST', { project_id: site, start_time: a, end_time: b })).json.data.work_type, 'internal');
    await q('UPDATE pm.projects SET bills_client=true WHERE id=$1', [site]);

    // Their own approved time can be corrected, and goes back for approval.
    const worked = async (person = ana, on = site) => {
      const made = await id('INSERT INTO pm.project_time_entries(project_id,member_id,start_time,end_time,segments,hourly_rate) VALUES ($1,$2,$3,$4,$5::jsonb,100)',
        [on, person, '2026-12-10T16:00:00Z', '2026-12-10T18:00:00Z', JSON.stringify([{ start: '2026-12-10T16:00:00Z', end: '2026-12-10T18:00:00Z' }])]);
      await q("UPDATE pm.project_time_entries SET approval_status='approved', approved_by=$2, approved_at=now() WHERE id=$1", [made, olivia]);
      return made;
    };
    const longer = { start_time: '2026-12-10T15:00:00Z', end_time: '2026-12-10T18:00:00Z', segments: [{ start: '2026-12-10T15:00:00Z', end: '2026-12-10T18:00:00Z' }] };
    const mine = await worked();
    assert.equal((await app_('PATCH', { id: mine, description: 'Only words' })).status, 200);
    assert.equal((await row(mine)).approval_status, 'approved', 'words alone leave the approval');
    const corrected = await app_('PATCH', { id: mine, ...longer });
    assert.equal(corrected.status, 200, JSON.stringify(corrected.json));
    let entry = await row(mine);
    assert.deepEqual([entry.approval_status, entry.approved_by, Number(entry.hours)], ['pending', null, 3]);
    const viaApi = await worked();
    const edited = await api(anas, v1.one.PATCH, 'PATCH', site, { start_time: longer.start_time, end_time: longer.end_time }, viaApi);
    assert.equal(edited.status, 200, JSON.stringify(edited.json));
    assert.deepEqual([(await row(viaApi)).approval_status, Number((await row(viaApi)).hours)], ['pending', 3]);
    // Nobody approves people's hours here: it stays approved.
    await q('UPDATE pm.business_settings SET auto_approve_human_hours=true');
    const auto = await worked();
    assert.equal((await app_('PATCH', { id: auto, ...longer })).status, 200);
    assert.deepEqual([(await row(auto)).approval_status, Number((await row(auto)).hours)], ['approved', 3]);
    await q('UPDATE pm.business_settings SET auto_approve_human_hours=false');
    // Never someone else's.
    assert.equal((await app_('PATCH', { id: await worked(olivia), ...longer })).status, 403);

    // On an invoice, then paid out: the time is fixed, with why; the words are not.
    const billed = await worked();
    const invoice = await id("INSERT INTO pm.project_invoices(project_id,invoice_number,amount,date,status,line_items) VALUES ($1,'INV-012',200,'2026-12-11','draft',$2::jsonb)",
      [site, JSON.stringify([{ id: 'hours', item_type: 'hourly', description: 'Work', quantity: 2, rate: 100, amount: 200 }])]);
    await q("INSERT INTO pm.invoice_time_entry_allocations(invoice_id,line_item_id,time_entry_id,allocated_hours,allocated_amount) VALUES ($1,'hours',$2,2,200)", [invoice, billed]);
    for (const change of [longer, { work_type: 'internal' }]) {
      const refused = await app_('PATCH', { id: billed, ...change });
      assert.deepEqual([refused.status, refused.json.error], [409, 'On invoice INV-012. Only the description and linked tasks can change.']);
    }
    const locked = await api(anas, v1.one.PATCH, 'PATCH', site, { end_time: '2026-12-10T19:00:00Z' }, billed);
    assert.equal(locked.status, 409, JSON.stringify(locked.json));
    assert.match(locked.json.error.message, /On invoice INV-012/);
    entry = await row(billed);
    assert.deepEqual([entry.approval_status, Number(entry.hours), entry.work_type], ['approved', 2, 'client'], 'and the approval stays');
    assert.equal((await app_('PATCH', { id: billed, description: 'Words' })).status, 200);
    const list = (await app_('GET')).json.data as TimeEntry[];
    assert.equal(list.find((one) => one.id === billed)?.held?.reason, 'On invoice INV-012');
    assert.equal(list.find((one) => one.id === mine)?.held ?? null, null);

    // An agent's own rate stays when the start of an old entry moves; a person's follows the project.
    await q('INSERT INTO pm.agent_billing_settings(agent_id,hourly_rate) VALUES ($1,30)', [robo]);
    const agents = await id('INSERT INTO pm.project_time_entries(project_id,member_id,start_time,end_time,segments,hourly_rate) VALUES ($1,$2,$3,$4,$5::jsonb,30)',
      [site, robo, '2026-12-10T16:00:00Z', '2026-12-10T18:00:00Z', JSON.stringify([{ start: '2026-12-10T16:00:00Z', end: '2026-12-10T18:00:00Z' }])]);
    signedIn = LOGINS.owner;
    const rate = Number((await row(agents)).hourly_rate);
    assert.equal(rate, 30);
    assert.equal((await app_('PATCH', { id: agents, ...longer })).status, 200);
    assert.deepEqual([Number((await row(agents)).hourly_rate), Number((await row(agents)).hours)], [30, 3]);

    // Before the update that adds bills_client: hourly, on a retainer or already invoiced is client work.
    signedIn = LOGINS.ana;
    await clear();
    for (const table of ['projects', 'project_retainers', 'project_invoices']) await q(`ALTER TABLE pm.${table} DISABLE TRIGGER USER`);
    await q('ALTER TABLE pm.projects DROP COLUMN bills_client CASCADE');
    await q('DROP FUNCTION pm.default_work_type(uuid) CASCADE');
    await q("DELETE FROM pm.invoice_time_entry_allocations");
    await q("UPDATE pm.project_invoices SET status='cancelled'");
    await q("UPDATE pm.projects SET client_time_billing='included' WHERE id = ANY($1)", [[site, app, ours]]);
    const typeOn = async (project_id: string) => (await app_('POST', { id: randomUUID(), project_id, start_time: a, end_time: b })).json.data?.work_type;
    assert.deepEqual([await typeOn(site), await typeOn(app)], ['internal', 'internal'], 'nothing bills these');
    await q("UPDATE pm.projects SET client_time_billing='hourly' WHERE id=$1", [ours]);
    await q("UPDATE pm.project_invoices SET status='sent' WHERE project_id=$1", [site]);
    await q("INSERT INTO pm.project_retainers(project_id,name,start_date) VALUES ($1,'Care','2026-01-01')", [app]);
    assert.deepEqual([await typeOn(ours), await typeOn(site), await typeOn(app)], ['client', 'client', 'client']);
    console.log('Timer passed');
  } finally { await server.close(); await db.close(); }
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
