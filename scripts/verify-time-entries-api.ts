/**
 * Time over the API, through the real v1 routes on synthetic data. A
 * corrected start or end keeps the entry's breaks and its worked minutes, a
 * running timer's start can be corrected, one time alone never starts a
 * timer, and invoiced time stays locked. A personal assistant keeps its
 * person's time and nobody else's; X-Act-For keeps its narrow rule.
 *
 *   npm run -s test:time-entries
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { NextRequest } from 'next/server';
import { retimeEntry } from '../src/lib/api/time-entries';
import { getWorkedMs } from '../src/lib/time-entry-utils';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const at = (time: string, day = '2026-12-10') => `${day}T${time}:00.000Z`;
const seg = (start: string, end: string | null, day?: string) => ({ start: at(start, day), end: end && at(end, day) });
const minutes = (entry: Loose) => getWorkedMs(entry, Date.parse(at('18:00'))) / 60_000;

/** 9:00 to 17:00 with an hour's lunch and a half hour break: 6.5 hours worked. */
const day = () => ({ start_time: at('09:00'), end_time: at('17:00'), segments: [seg('09:00', '12:00'), seg('13:00', '15:00'), seg('15:30', '17:00')] });

function pureRules() {
  assert.equal(minutes(day()), 390);
  const worked = (change: Loose, before: Loose = day()) => minutes(retimeEntry(before, change, Date.parse(at('18:00'))));
  assert.equal(worked({ end_time: at('17:30') }), 420, 'a later end adds only that half hour');
  assert.equal(worked({ end_time: at('16:00') }), 330);
  assert.equal(worked({ start_time: at('08:00') }), 450);
  assert.equal(worked({ start_time: at('10:00') }), 330);
  assert.equal(worked({ start_time: at('08:30'), end_time: at('17:15') }), 435);
  assert.deepEqual(retimeEntry(day(), { start_time: at('12:30') })?.segments, [seg('13:00', '15:00'), seg('15:30', '17:00')], 'a start inside a break begins with the work after it');
  // The whole session on another day keeps its breaks, even with a new length.
  const yesterday = retimeEntry(day(), { start_time: at('09:00', '2026-12-09'), end_time: at('17:00', '2026-12-09') });
  assert.deepEqual(yesterday?.segments, [seg('09:00', '12:00', '2026-12-09'), seg('13:00', '15:00', '2026-12-09'), seg('15:30', '17:00', '2026-12-09')]);
  assert.equal(minutes(retimeEntry(day(), { start_time: at('08:00', '2026-12-09'), end_time: at('16:10', '2026-12-09') })), 400);
  // Nothing moved: nothing to write, however the time is spelled.
  assert.equal(retimeEntry(day(), { start_time: '2026-12-10T09:00:00+00:00', end_time: at('17:00') }), null);
  // Bounds that already differ from the segments are not filled in by an edit of the other end.
  assert.equal(worked({ end_time: at('17:30') }, { ...day(), start_time: at('07:00') }), 420);

  const running = { start_time: at('09:00'), end_time: null, segments: [seg('09:00', '12:00'), seg('13:00', null)] };
  const now = Date.parse(at('18:00'));
  assert.deepEqual(retimeEntry(running, { start_time: at('08:15') }, now), { start_time: at('08:15'), end_time: null, segments: [seg('08:15', '12:00'), seg('13:00', null)] });
  assert.deepEqual(retimeEntry(running, { start_time: at('14:00') }, now)?.segments, [seg('14:00', null)]);
  const paused = { start_time: at('09:00'), end_time: null, segments: [seg('09:00', '12:00')] };
  assert.deepEqual(retimeEntry(paused, { start_time: at('09:30') }, now), { start_time: at('09:30'), end_time: null, segments: [seg('09:30', '12:00')] }, 'a paused timer stays paused');
  for (const [entry, change] of [[running, { start_time: at('19:00') }], [running, { end_time: at('17:00') }], [paused, { start_time: at('12:00') }],
    [day(), { end_time: at('08:00') }], [day(), { end_time: null }], [day(), { start_time: 'soon' }]] as const) {
    assert.throws(() => retimeEntry(entry, change, now), { statusCode: 400 }, JSON.stringify(change));
  }
}

async function main() {
  pureRules();
  // Budget alerts run after the answer; there is no request scope here.
  (createRequire(__filename)('next/server') as { after: (work: () => unknown) => void }).after = () => undefined;
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query<Loose>(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => (await q(sql + ' RETURNING id', args))[0].id as string;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true, auto_approve_human_hours=false');
    await q('UPDATE pm.workspace_modules SET enabled=true');
    const member = (name: string, role: string, person: string | null = null) =>
      id("INSERT INTO pm.team_members(name,email,role,delegate_of,timezone) VALUES ($1,$2,$3,$4,'America/Phoenix')", [name, `${name.toLowerCase()}@example.test`, role, person]);
    const olivia = await member('Olivia', 'owner');
    const pat = await member('Pat', 'admin'), sam = await member('Sam', 'member');
    const helper = await member('Helper', 'agent', pat), company = await member('Company', 'agent');
    const project = await id("INSERT INTO pm.projects(name,time_tracking_enabled,hourly_tracking,hourly_rate) VALUES ('Shared',true,true,100)");
    for (const who of [sam, company]) await q('INSERT INTO pm.project_members(project_id,member_id) VALUES ($1,$2)', [project, who]);
    await q("INSERT INTO pm.team_member_hourly_rates(member_id,hourly_rate,effective_at) VALUES ($1,40,'2020-01-01'),($2,40,'2020-01-01')", [pat, sam]);
    await q("INSERT INTO pm.agent_billing_settings(agent_id,may_bill,all_projects,hourly_rate) VALUES ($1,true,true,75) ON CONFLICT (agent_id) DO UPDATE SET may_bill=true, all_projects=true, hourly_rate=75", [company]);
    const issue = async (who: string, extra: string[] = []) => {
      const scopes = ['projects.read', 'projects.read_all', 'time.manage_own', ...extra];
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      for (const scope of scopes) {
        await q("INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect) VALUES ($1,$2,'api','allow') ON CONFLICT DO NOTHING", [who, scope]);
      }
      await q("INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions) VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')", [sha(secret), who, scopes]);
      return secret;
    };
    const owner = await issue(olivia, ['time.manage_all', 'time.read_all']), agent = await issue(company, ['agents.act_for']);
    // Its person may manage everyone's time, and so does its key.
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect) VALUES ($1,'time.manage_all','api','allow') ON CONFLICT DO NOTHING`, [pat]);
    const assistant = await issue(helper, ['time.manage_all']);
    const token = 'pd_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await q("INSERT INTO pm.delegation_tokens(token_hash,agent_id,principal_id,minted_via,expires_at) VALUES ($1,$2,$3,'session',now()+interval '15 minutes')", [sha(token), company, pat]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches) VALUES ($1,$2,'{"read_time":true,"track_time":true}')`, [helper, pat]);

    const base = '../src/app/api/v1/projects/[id]/time-entries';
    const routes: Record<string, Loose> = {
      '': await import(`${base}/route`), one: await import(`${base}/[entryId]/route`),
      stop: await import(`${base}/[entryId]/stop/route`), pause: await import(`${base}/[entryId]/pause/route`), resume: await import(`${base}/[entryId]/resume/route`),
    };
    const call = async (secret: string, method: string, body?: object, entry = '', step = '', actFor?: string) => {
      const [route, query] = entry.startsWith('?') ? [routes[''], entry] : [routes[step || (entry && 'one')], ''];
      const path = `/api/v1/projects/${project}/time-entries` + (query || (entry && '/' + entry) + (step && '/' + step));
      const response: Response = await route[method](new NextRequest('http://localhost' + path, {
        method, headers: { 'x-api-key': secret, 'content-type': 'application/json', ...(actFor && { 'x-act-for': actFor }) }, ...(body && { body: JSON.stringify(body) }),
      }), { params: Promise.resolve({ id: project, entryId: entry }) });
      return { status: response.status, json: await response.json() as Loose };
    };
    const seed = (who: string, entry: Loose = day()) => id(`INSERT INTO pm.project_time_entries(project_id,member_id,start_time,end_time,segments,hourly_rate,work_type)
      VALUES ($1,$2,$3,$4,$5::jsonb,100,'client')`, [project, who, entry.start_time, entry.end_time, JSON.stringify(entry.segments)]);
    const row = async (entry: string) => (await q('SELECT *, pm.time_entry_worked_hours(segments,start_time,end_time)::float AS hours FROM pm.project_time_entries WHERE id=$1', [entry]))[0];

    // What an invoice bills: the database's own worked hours after each edit.
    const breaks = await seed(sam);
    assert.equal((await row(breaks)).hours, 6.5);
    const later = await call(owner, 'PATCH', { end_time: at('17:30') }, breaks);
    assert.equal(later.status, 200, JSON.stringify(later.json));
    assert.equal((await row(breaks)).hours, 7);
    assert.equal((await call(owner, 'PATCH', { start_time: at('08:30') }, breaks)).status, 200);
    assert.equal((await row(breaks)).hours, 7.5);
    assert.equal((await row(breaks)).segments.length, 3);

    // An agent with its own rate keeps it when its times are corrected.
    const own = await seed(company);
    await q('UPDATE pm.project_time_entries SET hourly_rate=75 WHERE id=$1', [own]);
    assert.equal((await call(agent, 'PATCH', { start_time: at('08:00') }, own)).status, 200);
    assert.equal(Number((await row(own)).hourly_rate), 75);

    // On an invoice: times are refused as before, with the reason; notes and unchanged times pass.
    const billed = await seed(olivia);
    const invoice = await id("INSERT INTO pm.project_invoices(project_id,invoice_number,amount,date,status,line_items) VALUES ($1,'T-1',650,'2026-12-11','draft',$2::jsonb)",
      [project, JSON.stringify([{ id: 'hours', item_type: 'hourly', description: 'Work', quantity: 6.5, rate: 100, amount: 650 }])]);
    await q('INSERT INTO pm.invoice_time_entry_allocations(invoice_id,line_item_id,time_entry_id,allocated_hours,allocated_amount) VALUES ($1,\'hours\',$2,6.5,650)', [invoice, billed]);
    const before = await row(billed);
    for (const change of [{ end_time: at('17:30') }, { start_time: at('08:00') }]) {
      const refused = await call(owner, 'PATCH', change, billed);
      assert.equal(refused.status, 409, JSON.stringify(refused.json));
      assert.match(refused.json.error.message, /locked/);
    }
    assert.equal((await call(owner, 'PATCH', { start_time: at('09:00'), end_time: at('17:00'), description: 'Notes' }, billed)).status, 200);
    const after = await row(billed);
    assert.deepEqual([after.hours, after.segments, after.hourly_rate, after.description], [before.hours, before.segments, before.hourly_rate, 'Notes']);

    // One time alone is refused and starts nothing. A plain start still works.
    for (const part of [{ start_time: at('09:00') }, { end_time: at('09:00') }, { start_time: at('09:00'), end_time: null }]) {
      const alone = await call(agent, 'POST', { member_id: company, ...part });
      assert.equal(alone.status, 400, JSON.stringify(alone.json));
      assert.equal(alone.json.error.details.reason, 'time_range_incomplete');
    }
    assert.equal((await q('SELECT 1 FROM pm.project_time_entries WHERE end_time IS NULL')).length, 0);
    const live = await call(agent, 'POST', { member_id: company });
    assert.equal(live.status, 201, JSON.stringify(live.json));
    assert.equal(live.json.data.end_time, null);
    const earlier = new Date(Date.now() - 3_600_000).toISOString();
    const corrected = await call(agent, 'PATCH', { start_time: earlier }, live.json.data.id);
    assert.equal(corrected.status, 200, JSON.stringify(corrected.json));
    assert.deepEqual([Date.parse(corrected.json.data.start_time), corrected.json.data.end_time, corrected.json.data.segments], [Date.parse(earlier), null, [{ start: earlier, end: null }]]);
    // Stopped between the read and the write: the correction must not start it again.
    const run = db.query.bind(db) as Loose;
    let stopped = false;
    (db as Loose).query = async (sql: string, ...rest: unknown[]) => {
      if (!stopped && /UPDATE\s+\S*project_time_entries/i.test(sql)) {
        stopped = true;
        await run('UPDATE pm.project_time_entries SET end_time=now(), segments=$2::jsonb WHERE id=$1', [live.json.data.id, JSON.stringify([{ start: earlier, end: new Date().toISOString() }])]);
      }
      return run(sql, ...rest);
    };
    const raced = await call(agent, 'PATCH', { start_time: new Date(Date.now() - 7_200_000).toISOString() }, live.json.data.id);
    (db as Loose).query = run;
    assert.ok(stopped);
    assert.equal(raced.status, 409, JSON.stringify(raced.json));
    assert.equal(raced.json.error.details.reason, 'entry_changed');
    assert.ok((await row(live.json.data.id)).end_time, 'the timer stays stopped');
    assert.ok(Math.abs((await row(live.json.data.id)).hours - 1) < 0.01);

    // A personal assistant: its person's time, in its person's zone.
    const timer = await call(assistant, 'POST', { member_id: helper });
    assert.equal(timer.status, 201, JSON.stringify(timer.json));
    assert.equal(timer.json.data.member_id, pat, 'the timer is the person\'s');
    const logged = await call(assistant, 'POST', { member_id: helper, start_time: '2026-12-08T09:00:00', end_time: '2026-12-08T10:00:00' });
    assert.equal(logged.json.data?.member_id, pat, JSON.stringify(logged.json));
    assert.equal(Date.parse(logged.json.data.start_time), Date.parse('2026-12-08T16:00:00Z'));
    for (const step of ['pause', 'resume', 'stop']) assert.equal((await call(assistant, 'POST', step === 'pause' ? {} : undefined, timer.json.data.id, step)).status, 200, step);
    const pats = await seed(pat);
    assert.equal((await call(assistant, 'PATCH', { end_time: at('17:30') }, pats)).status, 200);
    assert.equal((await row(pats)).hours, 7);
    const legacy = await seed(helper);
    assert.equal((await call(assistant, 'PATCH', { description: 'Mine' }, legacy)).status, 200, 'time already under its own name stays reachable');
    const ids = (answer: Loose) => answer.json.data.map((entry: Loose) => entry.id);
    const mine = ids(await call(assistant, 'GET', undefined, '?limit=100'));
    assert.ok(mine.includes(pats) && mine.includes(legacy) && !mine.includes(breaks));
    // Never anyone else's, whatever its person may do.
    const others = await seed(sam);
    for (const [method, body, step] of [['PATCH', { description: 'x' }, ''], ['PATCH', { end_time: at('18:00') }, '']] as const) {
      assert.equal((await call(assistant, method, body, others, step)).status, 404);
    }
    const sams = await call(owner, 'POST', { member_id: sam });
    for (const step of ['pause', 'stop']) assert.equal((await call(assistant, 'POST', step === 'pause' ? {} : undefined, sams.json.data.id, step)).status, 404);
    for (const refused of [await call(assistant, 'POST', { member_id: sam }), await call(assistant, 'PATCH', { member_id: sam }, pats)]) {
      assert.equal(refused.status, 403, JSON.stringify(refused.json));
    }
    assert.equal((await row(pats)).member_id, pat);

    // Only acting for Pat, a company agent's time stays its own.
    const loaned = await call(agent, 'POST', { member_id: pat, start_time: at('07:00'), end_time: at('08:00') }, '', '', token);
    assert.equal(loaned.status, 201, JSON.stringify(loaned.json));
    assert.equal(loaned.json.data.member_id, company);
    assert.equal((await call(agent, 'PATCH', { description: 'x' }, pats, '', token)).status, 404);
    console.log('Time entries passed');
  } finally { await server.close(); await db.close(); }
}

main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
