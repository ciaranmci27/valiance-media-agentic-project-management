/**
 * How a project bills, in the database (20261225200000_project_billing.sql),
 * on the real schema:
 * - the backfill bills the right projects and gives sent invoices the rate they
 *   had, with no total, updated_at, activity, webhook or notice changed;
 * - what turns bills_client on by itself, and who may change it;
 * - an invoice keeps its tax rate, turns overdue, and is sent again when its
 *   due date moves later;
 * - the jobs and the forecast draft only for active, billed projects, and never
 *   back-bill;
 * - hours approved late bill once, and SQL and the browser offer the same hours;
 * - a retainer never bills a day twice, whatever its start date becomes;
 * - a failed draft rings once, and so does a timer left running.
 *
 *   npm run -s test:project-billing
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { billedHourlyPool, buildPartialUnpaidHoursLineItemByAmount, buildUnpaidHoursLineItem, heldRangesFromInvoices } from '../src/lib/invoice-utils';
import { defaultWorkType } from '../src/lib/project-billing';
import type { Project, ProjectInvoice } from '../src/lib/types';
import { actAs, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';

process.env.TZ = 'UTC';
const FILE = '20261225200000_project_billing.sql';
const MIGRATION = readFileSync(join(__dirname, '..', 'supabase', 'migrations', FILE), 'utf8');

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail).slice(0, 1500)}`);
}
const same = (label: string, got: unknown, want: unknown) => {
  try { assert.deepEqual(got, want); check(label, true); } catch { check(label, false, { got, want }); }
};

const service = async (db: PGlite) => {
  await db.exec('RESET ROLE; SET search_path = pm, public, extensions');
  await db.query(`SELECT set_config('request.jwt.claims', '{"role":"service_role"}', false),
    set_config('request.jwt.claim.role', 'service_role', false), set_config('request.jwt.claim.sub', '', false)`);
};
const queries = (db: PGlite) => async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
const fails = async (run: Promise<unknown>) => run.then(() => '', (error: Error) => error.message);

async function backfill() {
  // The schema as it was before this change.
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  const section = schema.indexOf(`-- PROJECT BILLING (${FILE})`);
  assert.ok(section > 0, 'schema.sql has the section');
  const db = await createFullSchemaDatabase({ schemaSql: schema.slice(0, section) });
  await service(db);
  const q = queries(db);
  const project = async (name: string, fields: Record<string, unknown> = {}) => {
    const row = { id: randomUUID(), name, ...fields } as Record<string, unknown>;
    const keys = Object.keys(row);
    await q(`INSERT INTO projects(${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
    return row.id as string;
  };
  await q("INSERT INTO webhook_endpoints(name, url, secret, events) VALUES ('All', 'https://example.test/hook', 'whsec_x', ARRAY['invoice.paid','invoice.updated','invoice.deleted','invoice.payment_recorded','invoice.payment_removed'])");
  await q("INSERT INTO team_members(name, email, role) VALUES ('Owner', 'o@example.test', 'owner')");
  const [{ home }] = await q<{ home: string }>('SELECT ensure_home_project() home');
  await q("UPDATE projects SET client_time_billing = 'hourly' WHERE id = $1", [home]);
  const hourly = await project('Hourly', { client_time_billing: 'hourly' });
  const included = await project('Included');
  const retained = await project('Retained');
  const trashedRetainer = await project('Retainer in Trash');
  for (const id of [retained, trashedRetainer]) {
    await q("INSERT INTO project_retainers(project_id, name, start_date) VALUES ($1, 'R', '2026-01-01')", [id]);
  }
  await q('UPDATE project_retainers SET deleted_at = now() WHERE project_id = $1', [trashedRetainer]);
  const taxed = await project('Taxed', { tax_rate: 7.25 });
  const cancelledOnly = await project('Cancelled only', { tax_rate: 5 });
  let n = 0;
  const invoice = (projectId: string, status: string) => q(`INSERT INTO project_invoices(project_id, invoice_number, amount, status, date, due_date, paid_date)
    VALUES ($1, $2, 199.99, $3, '2026-02-01', '2026-02-15', $4)`, [projectId, `B-${++n}`, status, status === 'paid' ? '2026-02-10' : null]);
  for (const status of ['draft', 'sent', 'overdue', 'paid', 'cancelled']) await invoice(taxed, status);
  await invoice(cancelledOnly, 'cancelled');
  await invoice(hourly, 'paid');

  const totals = () => q('SELECT i.invoice_number, invoice_total(i) total, i.status, i.updated_at FROM project_invoices i ORDER BY i.invoice_number');
  const noise = async () => (await q<Record<string, unknown>>(`SELECT (SELECT count(*) FROM webhook_events) events, (SELECT count(*) FROM activities) activities,
    (SELECT count(*) FROM team_member_notifications) notices, (SELECT max(updated_at) FROM projects) edited`))[0];
  const before = { totals: await totals(), noise: await noise() };
  await db.exec(`BEGIN; ${MIGRATION}; COMMIT;`);
  same('backfill: no invoice total, status or updated_at changes', await totals(), before.totals);
  same('backfill: no webhook, activity, notice or project edit', await noise(), before.noise);
  const bills = async () => Object.fromEntries((await q<{ id: string; bills_client: boolean }>('SELECT id, bills_client FROM projects')).map((row) => [row.id, row.bills_client]));
  same('backfill: hourly, a live retainer or a live invoice bills the client, home never', await bills(),
    { [home]: false, [hourly]: true, [included]: false, [retained]: true, [trashedRetainer]: false, [taxed]: true, [cancelledOnly]: false });
  same('backfill: every invoice past draft gets its project rate, 0 without one',
    (await q<{ status: string; tax_rate: string | null }>('SELECT status, tax_rate FROM project_invoices WHERE project_id = $1 ORDER BY invoice_number', [taxed])).map((row) => [row.status, row.tax_rate]),
    [['draft', null], ['sent', '7.25'], ['overdue', '7.25'], ['paid', '7.25'], ['cancelled', '7.25']]);
  same('backfill: 0 on a project with no rate', (await q('SELECT tax_rate FROM project_invoices WHERE project_id = $1', [hourly])), [{ tax_rate: '0.00' }]);
  await q('UPDATE projects SET bills_client = false WHERE id = $1', [hourly]);
  await db.exec(`BEGIN; ${MIGRATION}; COMMIT;`);
  check('backfill: a second run keeps a choice made since', !(await bills())[hourly]);
  check('backfill: the guard triggers are on again', (await q<{ n: number }>("SELECT count(*)::int n FROM pg_trigger WHERE NOT tgisinternal AND tgenabled = 'D'"))[0].n === 0);
  await db.close();
}

async function main() {
  await backfill();

  const db = await createFullSchemaDatabase();
  await service(db);
  const q = queries(db);
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q('INSERT INTO auth.users(id, email) VALUES ($1, $2)', [user, `${user}@example.test`]);
    const [{ id }] = await q<{ id: string }>("UPDATE team_members SET name = $2, role = $3, timezone = 'UTC' WHERE auth_user_id = $1 RETURNING id", [user, name, role]);
    return { id, user };
  };
  const owner = await member('Olive', 'owner');
  const admin = await member('Ada', 'admin');
  const plain = await member('Mo', 'member');
  const agent = await member('Bot', 'agent');

  const project = async (name: string, fields: Record<string, unknown> = {}) => {
    const row = { id: randomUUID(), name, ...fields } as Record<string, unknown>;
    const keys = Object.keys(row);
    await q(`INSERT INTO projects(${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
    return row.id as string;
  };
  const hourly = (name: string) => project(name, { client_time_billing: 'hourly', time_tracking_enabled: true });
  const set = (id: string, sql: string) => q(`UPDATE projects SET ${sql} WHERE id = $1`, [id]);
  const billed = async (id: string) => (await q<{ b: boolean }>('SELECT bills_client b FROM projects WHERE id = $1', [id]))[0].b;
  const retainer = async (projectId: string, fields: Record<string, unknown>) =>
    (await q<{ id: string }>('SELECT (save_project_retainer(NULL, $1::jsonb)).id', [JSON.stringify({ project_id: projectId, name: 'Care', billing_timing: 'advance', amount: 3000, ...fields })]))[0].id;
  const work = async (projectId: string, startIso: string, hours: number, approval = 'approved', rate = 100) => {
    const id = randomUUID();
    const end = new Date(Date.parse(startIso) + hours * 3600_000).toISOString();
    await q(`INSERT INTO project_time_entries(id, project_id, member_id, start_time, end_time, segments, hourly_rate) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7)`,
      [id, projectId, owner.id, startIso, end, JSON.stringify([{ start: startIso, end }]), rate]);
    if (approval !== 'approved') await q('UPDATE project_time_entries SET approval_status = $2 WHERE id = $1', [id, approval]);
    return id;
  };
  const plan = (projectId: string, settings: Record<string, unknown>) => q('SELECT save_project_billing_plan($1, $2::jsonb)', [projectId, JSON.stringify(settings)]);
  const runJobs = async (asOf: string) => {
    await q('SELECT generate_retainer_drafts($1::date)', [asOf]);
    await q('SELECT generate_billing_drafts($1::date)', [asOf]);
  };
  interface Inv { id: string; invoice_number: string; status: string; amount: string; tax_rate: string | null; due_date: string; line_items: { id: string; amount: number; item_type: string; service_start_date: string | null; service_end_date: string | null }[] }
  const invoices = (projectId: string) => q<Inv>('SELECT * FROM project_invoices WHERE project_id = $1 AND deleted_at IS NULL ORDER BY invoice_number', [projectId]);
  const drafted = async (projectId: string) => (await invoices(projectId)).map((row) => [row.status, Number(row.amount)]);
  const total = async (id: string) => Number((await q<{ t: string }>('SELECT invoice_total(i) t FROM project_invoices i WHERE id = $1', [id]))[0].t);
  let numbers = 0;
  const invoice = async (projectId: string, fields: Record<string, unknown> = {}) => {
    const row = { id: randomUUID(), project_id: projectId, invoice_number: `X-${++numbers}`, amount: 100, status: 'draft', invoice_type: 'fixed', date: '2026-11-01', ...fields } as Record<string, unknown>;
    const keys = Object.keys(row);
    await q(`INSERT INTO project_invoices(${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, Object.values(row));
    return row.id as string;
  };
  const status = async (id: string) => (await q<{ s: string }>('SELECT status s FROM project_invoices WHERE id = $1', [id]))[0].s;

  // -- What turns billing on -----------------------------------------------
  {
    const p = await project('Quiet');
    check('on: a plain project is internal', !(await billed(p)));
    await set(p, "client_time_billing = 'hourly'");
    check('on: hourly billing turns it on', await billed(p));
    await set(p, 'bills_client = false');
    await set(p, "name = 'Renamed', client_time_billing = 'hourly'");
    check('on: saving hourly again, unchanged, leaves it off', !(await billed(p)));
    await set(p, "client_time_billing = 'included'");
    await set(p, "client_time_billing = 'hourly', bills_client = false");
    check('on: a write that says false wins', !(await billed(p)));
    await set(p, "client_time_billing = 'included'");
    await set(p, 'fixed_price = 5000');
    check('on: a fixed price turns it on', await billed(p));
    await set(p, 'bills_client = false');
    await set(p, 'fixed_price = NULL');
    check('on: clearing the price does not', !(await billed(p)));
    check('on: created hourly', await billed(await hourly('New hourly')));
    check('on: created with a price', await billed(await project('New priced', { fixed_price: 10 })));
    check('on: created hourly, saying false', !(await billed(await project('New off', { client_time_billing: 'hourly', bills_client: false }))));
    check('on: a price below 0 is refused', /fixed_price/.test(await fails(project('Negative', { fixed_price: -1 }))));
    const r = await project('Retained');
    const rid = await retainer(r, { start_date: '2026-11-01' });
    check('on: adding a retainer turns it on', await billed(r));
    await set(r, 'bills_client = false');
    await q("SELECT save_project_retainer($1, '{\"name\":\"Care plus\"}'::jsonb)", [rid]);
    check('on: editing a retainer does not', !(await billed(r)));

    const [{ home }] = await q<{ home: string }>('SELECT ensure_home_project() home');
    await set(home, "client_time_billing = 'hourly', fixed_price = 1");
    check('home: never billed, however it is written', !(await billed(home)));
    check('home: asking is refused', /HOME_PROJECT/.test(await fails(set(home, 'bills_client = true'))));

    const starts = async (name: string, fields: Record<string, unknown>) => project(name, { client_time_billing: 'hourly', time_tracking_enabled: true, default_work_type: 'internal', ...fields });
    for (const [id, name] of [[r, 'off'], [await hourly('Work type'), 'hourly'], [home, 'home'], [await starts('Starts internal', {}), 'its own choice'], [await starts('Off, own choice', { bills_client: false, default_work_type: 'client' }), 'off with a choice']] as const) {
      const [row] = await q<Project>('SELECT * FROM projects WHERE id = $1', [id]);
      const [{ t }] = await q<{ t: 'client' | 'internal' }>('SELECT default_work_type($1) t', [id]);
      check(`work type: the database and the app agree (${name})`, t === defaultWorkType(row) && t === (name === 'hourly' ? 'client' : 'internal'), t);
    }
    same('work type: an unknown project is internal', await q('SELECT default_work_type($1) t', [randomUUID()]), [{ t: 'internal' }]);

    // Who may change it: billing.manage, or adding a retainer with invoices.manage.
    const guarded = await project('Guarded');
    await q("INSERT INTO team_member_permissions(member_id, permission_key, access_channel, effect) VALUES ($1, 'billing.manage', 'app', 'deny'), ($1, 'invoices.manage', 'app', 'allow'), ($1, 'projects.read_all', 'app', 'allow')", [admin.id]);
    const asAdmin = async (sql: string, params: unknown[] = []) => {
      await actAs(db, admin.user);
      await db.exec('RESET ROLE; SET search_path = pm, public, extensions');
      const message = await fails(db.query(sql, params));
      await service(db);
      return message;
    };
    check('guard: bills_client needs billing.manage', /Billing permission/.test(await asAdmin('UPDATE pm.projects SET bills_client = true WHERE id = $1', [guarded])));
    check('guard: fixed_price needs billing.manage', /Billing permission/.test(await asAdmin('UPDATE pm.projects SET fixed_price = 9 WHERE id = $1', [guarded])));
    check('guard: what new time starts as needs billing.manage', /Billing permission/.test(await asAdmin("UPDATE pm.projects SET default_work_type = 'internal' WHERE id = $1", [guarded]))
      && /Billing permission/.test(await asAdmin("INSERT INTO pm.projects(name, default_work_type) VALUES ('Nope', 'internal')")));
    check('guard: it is one of the two', /check constraint/.test(await fails(q("UPDATE projects SET default_work_type = 'free' WHERE id = $1", [guarded]))));
    check('guard: so does creating with them', /Billing permission/.test(await asAdmin("INSERT INTO pm.projects(name, fixed_price) VALUES ('Nope', 5)")));
    check('guard: a plain create still works', (await asAdmin("INSERT INTO pm.projects(name) VALUES ('Plain')")) === '');
    const added = await asAdmin('SELECT pm.save_project_retainer(NULL, $1::jsonb)', [JSON.stringify({ project_id: guarded, name: 'R', start_date: '2027-06-01', amount: 10 })]);
    check('guard: someone who manages invoices adds a retainer, and it bills', added === '' && await billed(guarded), added);
    check('guard: that lets nothing else through', /Billing permission/.test(await asAdmin('UPDATE pm.projects SET bills_client = false WHERE id = $1', [guarded])));
    await q('DELETE FROM team_member_permissions WHERE member_id = $1', [admin.id]);
  }

  // -- An invoice keeps its tax rate ----------------------------------------
  {
    const p = await project('Taxed', { tax_rate: 10 });
    const id = await invoice(p);
    check('tax: a draft follows its project', await total(id) === 110);
    await set(p, 'tax_rate = 20');
    check('tax: still, when the rate changes', await total(id) === 120);
    await q("UPDATE project_invoices SET status = 'sent' WHERE id = $1", [id]);
    await set(p, 'tax_rate = 5');
    check('tax: sent, it keeps the rate it was sent with', await total(id) === 120);
    await q('UPDATE project_invoices SET tax_rate = 0 WHERE id = $1', [id]);
    check('tax: nobody rewrites it', await total(id) === 120);
    await q("SELECT record_invoice_payment($1, '{\"amount\":120,\"paid_date\":\"2026-11-05\"}'::jsonb)", [id]);
    check('tax: paid in full at that rate', await status(id) === 'paid' && await total(id) === 120);
    const again = await invoice(p, { status: 'sent' });
    check('tax: created sent, it has the rate of that day', await total(again) === 105);
    await q("UPDATE project_invoices SET status = 'draft' WHERE id = $1", [again]);
    await set(p, 'tax_rate = NULL');
    same('tax: back to draft, it follows again', (await invoices(p)).filter((row) => row.id === again).map((row) => row.tax_rate), [null]);
    check('tax: at no rate', await total(again) === 100);
    await q("UPDATE project_invoices SET status = 'sent' WHERE id = $1", [again]);
    await set(p, 'tax_rate = 10');
    check('tax: sent without a rate stays without', await total(again) === 100);
  }

  // -- Overdue -----------------------------------------------------------------
  {
    const p = await project('Late payer');
    const day = async (offset: number) => (await q<{ d: string }>("SELECT to_char(workspace_today() + $1::int, 'YYYY-MM-DD') d", [offset]))[0].d;
    const due = (offset: number, fields: Record<string, unknown> = {}) => day(offset).then((date) => invoice(p, { status: 'sent', due_date: date, ...fields }));
    const past = await due(-1), today = await due(0), draft = await due(-9, { status: 'draft' }), free = await due(-9, { amount: 0 }), undated = await invoice(p, { status: 'sent' });
    const part = await due(-3);
    await q("SELECT record_invoice_payment($1, '{\"amount\":40,\"paid_date\":\"2026-11-05\"}'::jsonb)", [part]);
    const trashed = await due(-9);
    await q("UPDATE project_invoices SET deleted_at = now() WHERE id = $1", [trashed]);
    const events = async () => (await q<{ n: number }>('SELECT count(*)::int n FROM webhook_events'))[0].n;
    const eventsBefore = await events();
    await q('SELECT mark_overdue_invoices()');
    same('overdue: only a sent invoice past its day with something left to pay',
      await Promise.all([past, today, draft, free, undated, part, trashed].map(status)), ['overdue', 'sent', 'draft', 'sent', 'sent', 'overdue', 'sent']);
    check('overdue: announced as a person setting it is, no paid or updated event', await events() === eventsBefore);
    same('overdue: a second run changes nothing', await q('SELECT mark_overdue_invoices() n'), [{ n: 0 }]);
    await q('UPDATE project_invoices SET due_date = $2 WHERE id = $1', [past, await day(-2)]);
    check('overdue: another past date keeps it', await status(past) === 'overdue');
    await q("UPDATE project_invoices SET due_date = $2, status = 'overdue' WHERE id = $1", [past, await day(7)]);
    check('overdue: a later due date sends it again', await status(past) === 'sent');
    await q('SELECT mark_overdue_invoices()');
    check('overdue: and the job leaves it', await status(past) === 'sent');
    // The day is the workspace's, not UTC's.
    await q("UPDATE team_members SET timezone = 'Pacific/Kiritimati' WHERE id = $1", [owner.id]);
    const [{ ahead }] = await q<{ ahead: string }>("SELECT to_char(workspace_today() - 1, 'YYYY-MM-DD') ahead");
    const there = await invoice(p, { status: 'sent', due_date: ahead });
    await q("UPDATE team_members SET timezone = 'Pacific/Niue' WHERE id = $1", [owner.id]);
    await q('SELECT mark_overdue_invoices()');
    check('overdue: not yet, where the workspace is still on that day', await status(there) === 'sent');
    await q("UPDATE team_members SET timezone = 'Pacific/Kiritimati' WHERE id = $1", [owner.id]);
    await q('SELECT mark_overdue_invoices()');
    check('overdue: once its day is over there', await status(there) === 'overdue');
    await q("UPDATE team_members SET timezone = 'UTC' WHERE id = $1", [owner.id]);
  }

  // -- Who the jobs draft for ----------------------------------------------
  {
    // To 45 days from today: the next 1st of a month is always in it.
    const forecast = async (id: string, preview: Record<string, unknown> | null = null) =>
      (await q<{ f: { date: string; status: string; sources: string }[] }>("SELECT billing_forecast_internal($1, '2026-11-01', workspace_today() + 45, $2::jsonb) f", [id, preview && JSON.stringify(preview)]))[0].f;
    const upcoming = async (id: string, preview: Record<string, unknown> | null = null) => (await forecast(id, preview)).filter((item) => item.status === 'upcoming').length;
    const make = async (name: string) => {
      const id = await hourly(name);
      await plan(id, { hours_trigger: 'days_of_month', days_of_month: [1], starts_on: '2026-10-20', combine_with_retainer: false });
      await retainer(id, { start_date: '2026-11-01', lead_days: 0 });
      await work(id, '2026-10-21T15:00:00Z', 3);
      return id;
    };
    const active = await make('Active'), completed = await make('Completed'), archived = await make('Archived'), off = await make('Not billed'), included = await make('Hours included');
    await set(completed, "status = 'completed'");
    await set(archived, "status = 'archived'");
    await set(off, 'bills_client = false');
    await set(included, "client_time_billing = 'included'");
    same('forecast: nothing upcoming where the jobs draft nothing',
      await Promise.all([active, completed, archived, off, included].map((id) => upcoming(id).then(Boolean))), [true, false, false, false, true]);
    check('forecast: no hours on a project whose hours are included', (await forecast(included)).every((item) => item.sources === 'retainer'));
    check('forecast: a preview follows the settings being edited', await upcoming(off, { bills_client: true }) > 0 && await upcoming(active, { bills_client: false }) === 0
      && (await forecast(included, { client_time_billing: 'hourly' })).some((item) => item.sources === 'hours'));
    await runJobs('2026-11-01');
    same('jobs: an active billed project gets its retainer and its hours', (await drafted(active)).sort((a, b) => Number(a[1]) - Number(b[1])), [['draft', 300], ['draft', 3000]]);
    for (const [name, id] of [['completed', completed], ['archived', archived], ['not billed', off]] as const) same(`jobs: nothing for a ${name} project`, await drafted(id), []);
    same('jobs: only the retainer when hours are included', await drafted(included), [['draft', 3000]]);

    // Coming back never back-bills, and a person can still bill the month.
    await runJobs('2026-12-01');
    await set(completed, "status = 'active'");
    await set(off, 'bills_client = true');
    await q("UPDATE project_billing_plans SET hours_trigger = 'manual' WHERE project_id = ANY($1)", [[completed, off]]);
    await runJobs('2026-12-02');
    same('jobs: reopened, it does not draft the months it missed', [await drafted(completed), await drafted(off)], [[], []]);
    const offered = await q<{ period_start: string; skipped: boolean }>("SELECT to_char(period_start, 'YYYY-MM-DD') period_start, skipped FROM retainer_due_periods($1)", [completed]);
    same('jobs: the missed months are offered as skipped', offered.filter((row) => row.period_start < '2026-12-31'), [{ period_start: '2026-11-01', skipped: true }, { period_start: '2026-12-01', skipped: true }]);
    await set(completed, "status = 'completed'");
    const [{ r }] = await q<{ r: string }>('SELECT id r FROM project_retainers WHERE project_id = $1', [completed]);
    await q("SELECT generate_retainer_period($1, '2026-11-01')", [r]);
    same('jobs: billing one period by hand works on a completed project', await drafted(completed), [['draft', 3000]]);
    await runJobs('2027-01-01');
    check('jobs: an active one goes on', (await drafted(active)).length > 2);
    const earned = (await q<{ e: { project_id: string; kind: string }[] }>("SELECT billing_earned_work('2026-10-01', '2026-11-30') e"))[0].e;
    check('earned work: none scheduled where nothing will be drafted', !earned.some((row) => row.project_id === archived && row.kind === 'scheduled'), earned);
    await set(off, 'bills_client = false');
    const after = (await q<{ e: { project_id: string }[] }>("SELECT billing_earned_work('2026-10-01', '2026-11-30') e"))[0].e;
    check('earned work: no hours on a project that is not billed', earned.some((row) => row.project_id === off) && !after.some((row) => row.project_id === off));
    // Hourly billing switched back on waits for its next date, never drafting at once for one that passed.
    const back = await hourly('Hourly again');
    await plan(back, { hours_trigger: 'days_of_month', days_of_month: [1], starts_on: '2026-10-20' });
    await set(back, "client_time_billing = 'included'");
    await work(back, '2026-10-21T15:00:00Z', 3);
    await set(back, "client_time_billing = 'hourly'");
    const [{ today, next }] = await q<{ today: string; next: string }>("SELECT workspace_today()::text today, (date_trunc('month', workspace_today()) + interval '1 month')::date::text next");
    if (!today.endsWith('-01')) {
      await runJobs(today);
      same('jobs: hourly again, nothing is drafted for a date that passed', await drafted(back), []);
    }
    await runJobs(next);
    same('jobs: its next date drafts', await drafted(back), [['draft', 300]]);
  }

  // -- The forecast is what the job then drafts ------------------------------
  {
    interface Ahead { date: string; status: string; estimated: number; lines: { note: string | null }[] }
    const [{ today, end }] = await q<{ today: string; end: string }>("SELECT workspace_today()::text today, (workspace_today() + 90)::text end");
    const at = (days: number) => new Date(Date.parse(`${today}T10:00:00Z`) + days * 86_400_000).toISOString();
    const ahead = async (id: string) => (await q<{ f: Ahead[] }>('SELECT billing_forecast_internal($1, $2, $3) f', [id, today, end]))[0].f;
    const weeks = { hours_trigger: 'every_weeks', every_weeks: 2, weeks_anchor: today };
    const blocks = { hours_trigger: 'fixed_blocks', trigger_amount: 1000 }, reaches = { hours_trigger: 'reaches_amount', trigger_amount: 1000 };
    const amount = { cap_mode: 'amount', cap_value: 500 }, hours = { cap_mode: 'hours', cap_value: 5 };
    // $2,400 unbilled, in sessions at two rates. A second draft limited to hours is priced at their average, so there they are at one.
    const cases: [string, Record<string, unknown>, number[], number?][] = [
      ['every 2 weeks', weeks, [2400]], ['every 2 weeks, up to $500', { ...weeks, ...amount }, [500]], ['every 2 weeks, up to 5 hours', { ...weeks, ...hours }, [500]],
      ['every 2 weeks, not under $5,000', { ...weeks, min_amount: 5000 }, []], ['every 2 weeks, not under $2,400', { ...weeks, min_amount: 2400 }, [2400]],
      ['blocks of $1,000', blocks, [1000, 1000]], ['blocks of $3,000', { ...blocks, trigger_amount: 3000 }, []], ['blocks, all of it old', blocks, [1000, 1000], -120],
      ['at $1,000', reaches, [2400]], ['at $1,000, up to $500', { ...reaches, ...amount }, [500, 500, 500]], ['at $1,000, up to 5 hours', { ...reaches, ...hours }, [500, 500, 500]],
      ['at $1,000, all of it old', reaches, [2400], -120], ['at $1,000, ended', { ...reaches, ends_on: at(-1).slice(0, 10) }, []], ['at $1,000, starting later', { ...reaches, starts_on: at(5).slice(0, 10) }, []],
    ];
    for (const [name, settings, expected, from = -10] of cases) {
      const id = await hourly(`Ahead: ${name}`);
      await plan(id, { starts_on: at(-200).slice(0, 10), ...settings });
      await work(id, at(from), 8); await work(id, at(from + 1), 8); await (settings.cap_mode === 'hours' && settings.trigger_amount ? work(id, at(from + 2), 8) : work(id, at(from + 2), 4, 'approved', 200));
      const promised = (await ahead(id)).filter((item) => item.date === today && item.status === 'upcoming').map((item) => Number(item.estimated));
      for (let hour = 0; hour < 6; hour++) await q('SELECT generate_billing_drafts($1::date)', [today]);
      same(`ahead: ${name}: the job drafts it`, (await drafted(id)).map((row) => row[1]), expected);
      same(`ahead: ${name}: the forecast says so first`, promised, expected);
    }
    const next = async (name: string, settings: Record<string, unknown>) => {
      const id = await hourly(`Ahead: ${name}`);
      await plan(id, { starts_on: at(-200).slice(0, 10), ...settings });
      await work(id, at(-9), 9); await work(id, at(-8), 9);
      return ahead(id);
    };
    // $1,800 in 90 days is $20 a day.
    const rolled = await next('rolls over', { ...weeks, ...amount });
    same('ahead: what a limit leaves goes on the next drafts', rolled.slice(0, 6).map((item) => Number(item.estimated)), [500, 500, 500, 500, 500, 500]);
    check('ahead: and it says what was left', /\$1,300/.test(rolled[1].lines[0].note ?? ''), rolled[1]);
    same('ahead: once that is used up, only the pace', (await next('runs out', { ...weeks, cap_mode: 'amount', cap_value: 1700 })).slice(0, 3).map((item) => Number(item.estimated)), [1700, 380, 280]);
    const wait = await next('under the minimum', { ...weeks, min_amount: 2000 });
    same('ahead: too small says so, and the hours wait for the next', wait.slice(0, 2).map((item) => [item.status, Number(item.estimated)]), [['below_minimum', 1800], ['upcoming', 2080]]);
    same('ahead: blocks come as the pace fills them', (await next('fills', blocks)).slice(0, 3).map((item) => item.date), [today, at(10).slice(0, 10), at(60).slice(0, 10)]);
    same('ahead: none after the last day', (await next('ends', { ...blocks, ends_on: at(12).slice(0, 10) })).map((item) => item.date), [today, at(10).slice(0, 10)]);

    // $1,200 in 90 days is $13.33 a day, a pace with no exact decimals: the next block fills on day 60 to the hour.
    const thirds = async (name: string, last: number) => {
      const id = await hourly(`Ahead: ${name}`);
      await plan(id, { starts_on: at(-200).slice(0, 10), ...blocks, ends_on: at(last).slice(0, 10) });
      await work(id, at(-9), 6); await work(id, at(-8), 6);
      return (await ahead(id)).map((item) => item.date);
    };
    same('ahead: a draft due exactly on the last day is listed', await thirds('last day', 60), [today, at(60).slice(0, 10)]);
    same('ahead: one due the day after it is not', await thirds('day after', 59), [today]);

    // A date that passed while drafts were paused is drafted first after a resume, for the hours before it.
    const day = (days: number) => at(days).slice(0, 10);
    const firsts = (list: Ahead[], count: number) => list.slice(0, count).map((item) => [item.date, item.status, Number(item.estimated)]);
    const seen = async (id: string, edits: Record<string, unknown> | null) => (await q<{ f: Ahead[] }>('SELECT billing_forecast_internal($1, $2, $3, $4::jsonb) f', [id, today, end, edits && JSON.stringify(edits)]))[0].f;
    const passed = async (name: string, settings: Record<string, unknown>) => {
      const id = await hourly(`Ahead: ${name}`);
      await plan(id, { ...weeks, weeks_anchor: day(-5), starts_on: day(-60), paused: true, ...settings });
      await work(id, at(-9), 6); await work(id, at(-3), 3);
      return id;
    };
    // Set days are 1 to 28 (or the last), so near the end of a month an earlier one stands in.
    const back = [5, 6, 7, 8].find((days) => Number(day(-days).slice(8)) <= 28)!;
    for (const [name, settings, amount, status = 'upcoming'] of [
      ['every 2 weeks', {}, 600], ['a set day', { hours_trigger: 'days_of_month', days_of_month: [Number(day(-back).slice(8))] }, 600], ['every 2 weeks, up to $400', { cap_mode: 'amount', cap_value: 400 }, 400],
      ['every 2 weeks, not under $700', { min_amount: 700 }, 600, 'below_minimum'],
    ] as [string, Record<string, unknown>, number, string?][]) {
      const id = await passed(`resume, ${name}`, settings);
      const rows = await q<{ v: Record<string, unknown> }>('SELECT to_jsonb(p) v FROM project_billing_plans p WHERE project_id = $1', [id]);
      check(`resume: ${name}: nothing is owed while it is paused`, (await seen(id, null)).every((item) => item.date >= today && item.status === 'paused'));
      const shown = await seen(id, { ...rows[0].v, paused: false });
      same(`resume: ${name}: the window shows the date that passed first`, firsts(shown, 1), [[day('days_of_month' in settings ? -back : -5), status, amount]]);
      await plan(id, { paused: false });
      const saved = await seen(id, null);
      const eastern = (await q<{ f: Ahead[] }>('SELECT billing_forecast_internal($1, $2, $3) f', [id, day(1), end]))[0].f;
      same(`resume: ${name}: also where it is already tomorrow`, firsts(eastern, 1), firsts(saved, 1));
      same(`resume: ${name}: and so once it is saved`, firsts(saved, 3), firsts(shown, 3));
      // $900 in 90 days is $10 a day: what the first draft leaves, and the days until the next.
      const until = (Date.parse(saved[1].date) - Date.parse(today)) / 86_400_000;
      const left = 900 - (status === 'upcoming' ? amount : 0) + 10 * until;
      same(`resume: ${name}: the next holds only the rest`, Number(saved[1].estimated), 'cap_value' in settings ? 400 : left);
      for (let hour = 0; hour < 3; hour++) await q('SELECT generate_billing_drafts($1::date)', [today]);
      same(`resume: ${name}: the job drafts just that`, (await drafted(id)).map((row) => row[1]), status === 'upcoming' ? [amount] : []);
      check(`resume: ${name}: and then it is no longer ahead`, (await seen(id, null)).every((item) => item.date > today));
    }
    const early = await passed('resume, nothing before it', { weeks_anchor: day(-10) });
    await plan(early, { paused: false });
    check('resume: no draft for a date with no hours before it', (await ahead(early))[0].date === day(4) && /9\.00 h unbilled/.test((await ahead(early))[0].lines[0].note ?? ''), (await ahead(early))[0]);
    // Another trigger starts today, in the window as in the save, whatever start date the window sends along.
    const other = await passed('another trigger', { paused: false, hours_trigger: 'reaches_amount', trigger_amount: 5000 });
    const [{ v: whole }] = await q<{ v: Record<string, unknown> }>('SELECT to_jsonb(p) v FROM project_billing_plans p WHERE project_id = $1', [other]);
    const switched = await seen(other, { ...whole, hours_trigger: 'every_weeks' });
    await plan(other, { hours_trigger: 'every_weeks' });
    check('resume: another trigger never drafts a date that passed', switched[0].date > today && JSON.stringify(switched) === JSON.stringify(await ahead(other)), switched[0]);
    const again = await passed('hours again', { paused: false });
    await set(again, "client_time_billing = 'included'");
    const returned = await seen(again, { client_time_billing: 'hourly' });
    await set(again, "client_time_billing = 'hourly'");
    check('resume: nor do hours that are billed again', returned[0].date > today && JSON.stringify(returned) === JSON.stringify(await ahead(again)), returned[0]);
    // Someone whose own day is one ahead of the workspace's asks from tomorrow: what is made today is still ahead.
    for (const [name, id] of [['an amount', await passed('amount, tomorrow', { ...reaches, trigger_amount: 100, paused: false })],
      ['a paused date', await passed('paused, tomorrow', { weeks_anchor: today })]] as const) {
      same(`ahead: ${name}: the same where it is already tomorrow`, (await q('SELECT billing_forecast_internal($1, $2, $3) f', [id, day(1), end]))[0], (await q('SELECT billing_forecast_internal($1, $2, $3) f', [id, today, end]))[0]);
    }
    // A half-typed form may send anything: it must answer.
    check('ahead: every 0 weeks answers as every week', (await seen(other, { every_weeks: 0 })).length > 5);
    check('ahead: no days picked shows no dates', (await seen(other, { hours_trigger: 'days_of_month', days_of_month: null })).length === 0);

    // A fee that started before today: the months owed are on one draft, today.
    const fee = await project('Ahead: a fee from before');
    await retainer(fee, { start_date: `${day(-70).slice(0, 7)}-01`, amount: 1000, lead_days: 0 });
    const owedNow = (await seen(fee, null)).filter((item) => item.date === today) as unknown as { exact: number; lines: unknown[] }[];
    const eastern = (await q<{ f: Ahead[] }>('SELECT billing_forecast_internal($1, $2, $3) f', [fee, day(1), end]))[0].f;
    check('fee: also where it is already tomorrow', eastern[0]?.date === today, eastern[0]);
    await q('SELECT generate_retainer_drafts($1::date)', [today]);
    same('fee: what is owed is one draft today, as the job makes it', owedNow.map((item) => Number(item.exact)), (await drafted(fee)).map((row) => row[1]));
    check('fee: it holds each month', (owedNow[0]?.lines.length ?? 0) >= 2, owedNow);
  }

  // -- Hours approved late ----------------------------------------------------
  const markPaid = async (projectId: string) => {
    await q("UPDATE project_invoices SET status = 'sent' WHERE project_id = $1 AND status = 'draft'", [projectId]);
    await q("UPDATE project_invoices SET status = 'paid', paid_date = '2026-11-05' WHERE project_id = $1 AND status = 'sent'", [projectId]);
  };
  const allocated = async (projectId: string) => q<{ id: string; h: string }>(`SELECT a.time_entry_id id, sum(a.allocated_hours)::text h
    FROM invoice_time_entry_allocations a JOIN project_invoices i ON i.id = a.invoice_id WHERE i.project_id = $1 GROUP BY 1`, [projectId]);
  {
    const p = await hourly('Late approval');
    await plan(p, { hours_trigger: 'days_of_month', days_of_month: [1, 16], starts_on: '2026-10-20' });
    const early = await work(p, '2026-10-22T15:00:00Z', 5, 'pending');
    const later = await work(p, '2026-10-25T15:00:00Z', 5);
    await runJobs('2026-11-01');
    await markPaid(p);
    await q("UPDATE project_time_entries SET approval_status = 'approved' WHERE id = $1", [early]);
    await runJobs('2026-11-16');
    same('late hours: drafted next to the paid invoice', await drafted(p), [['paid', 500], ['draft', 500]]);
    same('late hours: each session is billed exactly once', Object.fromEntries((await allocated(p)).map((row) => [row.id, Number(row.h)])), { [early]: 5, [later]: 5 });
    await markPaid(p);
    check('late hours: nothing is left to bill', (await q<{ d: unknown }>('SELECT invoice_hours_draft_internal($1) d', [p]))[0].d === null);
    check('late hours: no failed run', (await q("SELECT 1 FROM project_billing_runs WHERE project_id = $1 AND outcome = 'failed'", [p])).length === 0);

    // A paid amount no session backs still pays for the oldest hours nobody holds.
    const mixed = await hourly('Typed over');
    const held = await work(mixed, '2026-10-01T10:00:00Z', 3);
    await work(mixed, '2026-10-02T10:00:00Z', 4);
    const line = (id: string, amount: number) => JSON.stringify([{ id, position: 0, item_type: 'hourly', amount, description: 'Hours' }]);
    await q('SELECT save_project_invoice_with_allocations(NULL, $1::jsonb, $2::jsonb)', [
      JSON.stringify({ project_id: mixed, invoice_number: 'M-1', amount: 300, status: 'paid', invoice_type: 'hourly', date: '2026-10-05', line_items: JSON.parse(line('a', 300)) }),
      JSON.stringify([{ line_item_id: 'a', time_entry_id: held, start_offset_hours: 0, allocated_hours: 3, allocated_amount: 300 }])]);
    await invoice(mixed, { amount: 150, status: 'paid', invoice_type: 'hourly', line_items: line('b', 150) });
    const left = (await q<{ d: { amount: number; allocations: { start_offset_hours: number }[] } }>('SELECT invoice_hours_draft_internal($1) d', [mixed]))[0].d;
    check('late hours: a typed amount is credited after the held session, not on it', Number(left.amount) === 250 && Number(left.allocations[0].start_offset_hours) === 1.5, left);
  }

  // Rounding dust: what is left of a session an invoice holds is billed when
  // under 0.001 h. A real leftover, and a short session nobody holds, bill.
  for (const [name, worked, held, left] of [
    ['0.0001 h left', 5, 4.9999, 0], ['0.25 h left', 5, 4.75, 0.25], ['a session of 0.0009 h nobody holds', 0.0009, 0, 0.0009],
  ] as const) {
    const p = await hourly(`Dust ${name}`);
    await plan(p, { hours_trigger: 'days_of_month', days_of_month: [1], starts_on: '2026-10-20' });
    const session = await work(p, '2026-10-22T15:00:00Z', worked);
    if (held) {
      const amount = Math.round(held * 10_000) / 100;
      await q('SELECT save_project_invoice_with_allocations(NULL, $1::jsonb, $2::jsonb)', [
        JSON.stringify({ project_id: p, invoice_number: 'D-1', amount, status: 'sent', invoice_type: 'hourly', date: '2026-10-23', line_items: [{ id: 'h', position: 0, item_type: 'hourly', amount, description: '' }] }),
        JSON.stringify([{ line_item_id: 'h', time_entry_id: session, start_offset_hours: 0, allocated_hours: held, allocated_amount: amount }])]);
    }
    const [{ hours }] = await q<{ hours: string }>('SELECT COALESCE(sum(hours), 0) hours FROM invoice_unbilled_slices($1)', [p]);
    const app = buildUnpaidHoursLineItem([{ id: session, start_time: '2026-10-22T15:00:00Z', end_time: '2026-10-22T20:00:00Z', hours: worked, hourly_rate: 100 }],
      0, 0, undefined, new Map(held ? [[session, [[0, held] as const]]] : []));
    check(`dust: ${name}, the database offers ${left}`, Math.abs(Number(hours) - left) < 1e-6, hours);
    check(`dust: ${name}, the browser offers ${left}`, Math.abs((app?.hours ?? 0) - left) < 1e-6, app);
    await runJobs('2026-11-01');
    same(`dust: ${name}, the job drafts it or nothing`, (await drafted(p)).filter(([status]) => status === 'draft'), left ? [['draft', Math.round(left * 10_000) / 100]] : []);
  }

  // The browser and the database offer the same hours, whatever was paid,
  // held, typed over or approved late.
  {
    let seed = 7;
    const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    for (let round = 1; round <= 25; round++) {
      const p = await hourly(`Random ${round}`);
      const ids: string[] = [];
      for (let i = 0; i < 6; i++) ids.push(await work(p, new Date(Date.UTC(2026, 8, 1 + i * 2, 9)).toISOString(), Math.round((0.5 + rand() * 6) * 100) / 100, rand() < 0.4 ? 'pending' : 'approved', rand() < 0.6 ? 100 : 87.5));
      const app = async () => {
        const entries = (await q<{ id: string; start_time: Date; end_time: Date; hours: string; hourly_rate: string }>(`SELECT id, start_time, end_time, hourly_rate,
          time_entry_worked_hours(segments, start_time, end_time) hours FROM project_time_entries WHERE project_id = $1 AND approval_status = 'approved'`, [p]))
          .map((row) => ({ id: row.id, start_time: row.start_time.toISOString(), end_time: row.end_time.toISOString(), hours: Number(row.hours), hourly_rate: Number(row.hourly_rate) }));
        const list = (await q<ProjectInvoice & { alloc: ProjectInvoice['time_allocations'] }>(`SELECT i.*, i.amount::float8 amount,
          (SELECT COALESCE(jsonb_agg(to_jsonb(a)), '[]') FROM invoice_time_entry_allocations a WHERE a.invoice_id = i.id) alloc FROM project_invoices i WHERE project_id = $1`, [p]))
          .map((row) => ({ ...row, time_allocations: row.alloc })) as ProjectInvoice[];
        return { entries, pool: billedHourlyPool(list), held: heldRangesFromInvoices(list) };
      };
      const compare = async (label: string) => {
        const { entries, pool, held } = await app();
        const ts = buildUnpaidHoursLineItem(entries, pool, 0, undefined, held);
        const [{ d }] = await q<{ d: { amount: number; allocations: { time_entry_id: string; start_offset_hours: number; allocated_hours: number; allocated_amount: number }[] } | null }>('SELECT invoice_hours_draft_internal($1) d', [p]);
        // Half-cent ties may round either way on one session; the line's total may not.
        const near = (x: unknown, y: unknown, by: number) => Math.abs(Number(x) - Number(y)) <= by;
        const [mine, theirs] = [ts?.allocations ?? [], d?.allocations ?? []];
        check(label, near(ts?.amount ?? 0, d?.amount ?? 0, 0.001) && mine.length === theirs.length && mine.every((a, i) => a.time_entry_id === theirs[i].time_entry_id
          && near(a.start_offset_hours, theirs[i].start_offset_hours, 1e-5) && near(a.allocated_hours, theirs[i].allocated_hours, 1e-5)
          && near(a.allocated_amount, theirs[i].allocated_amount, 0.011)), { ts, sql: d });
        return Boolean(d);
      };
      await compare(`parity ${round}: to start`);
      // Bill some of it, pay or keep it, type one over, then approve the rest.
      for (let i = 0; i < 2; i++) {
        const { entries, pool, held } = await app();
        const target = Math.round((60 + rand() * 500) * 100) / 100;
        const draft = buildPartialUnpaidHoursLineItemByAmount(entries, pool, 0, target, undefined, held);
        if (!draft) continue;
        await q('SELECT save_project_invoice_with_allocations(NULL, $1::jsonb, $2::jsonb)', [
          JSON.stringify({ project_id: p, invoice_number: `R-${i}`, amount: draft.amount, status: rand() < 0.6 ? 'paid' : 'sent', invoice_type: 'hourly', date: '2026-10-01', line_items: [{ id: 'h', position: 0, item_type: 'hourly', amount: draft.amount, description: '' }] }),
          JSON.stringify(draft.allocations.map((a) => ({ ...a, line_item_id: 'h' })))]);
      }
      if (rand() < 0.5) {
        const amount = Math.round(rand() * 200 * 100) / 100 + 1;
        await invoice(p, { amount, status: rand() < 0.5 ? 'paid' : 'draft', invoice_type: 'hourly', line_items: JSON.stringify([{ id: 't', position: 0, item_type: 'hourly', amount, description: '' }]) });
      }
      await q("UPDATE project_time_entries SET approval_status = 'approved' WHERE id = ANY($1)", [ids]);
      let more = await compare(`parity ${round}: after late approvals`);
      // Draft until nothing is left: every dollar is billed once.
      for (let i = 0; more && i < 5; i++) {
        await q("SELECT place_hours_draft($1, invoice_hours_draft_internal($1), '2026-11-01', false)", [p]);
        more = await compare(`parity ${round}: draft ${i + 1}`);
      }
      const [{ worked, billed: money }] = await q<{ worked: string; billed: string }>(`SELECT
        (SELECT sum(time_entry_worked_hours(segments, start_time, end_time) * hourly_rate) FROM project_time_entries WHERE project_id = $1) worked,
        (SELECT sum(amount) FROM project_invoices WHERE project_id = $1) billed`, [p]);
      check(`parity ${round}: billed what was worked, to the cent or two`, !more && Math.abs(Number(worked) - Number(money)) < 0.05, { worked, money });
    }
  }

  // -- A draft that fails rings once --------------------------------------------
  {
    const bells = (id: string, title: string) => q<{ user_id: string; link: string; message: string; cleared_at: string | null }>(
      'SELECT user_id, link, message, cleared_at FROM team_member_notifications WHERE title = $2 AND entity_id = $1', [id, title]);
    await q("INSERT INTO team_member_permissions(member_id, permission_key, access_channel, effect) VALUES ($1, 'invoices.manage', 'app', 'allow'), ($2, 'invoices.read', 'app', 'allow')", [admin.id, plain.id]);
    const p = await hourly('Broken Co');
    await plan(p, { hours_trigger: 'days_of_month', days_of_month: [1], starts_on: '2026-10-20' });
    await work(p, '2026-10-25T15:00:00Z', 2);
    await db.exec(`CREATE FUNCTION pm.test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.project_id::text = current_setting('test.broken', true) THEN RAISE EXCEPTION '%', current_setting('test.reason'); END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_refuse BEFORE INSERT ON pm.project_invoices FOR EACH ROW EXECUTE FUNCTION pm.test_refuse();`);
    await q("SELECT set_config('test.broken', $1, false), set_config('test.reason', 'numbers ran out', false)", [p]);
    await runJobs('2026-11-01');
    const rung = await bells(p, 'Invoice draft failed');
    same('failure: rings the people who manage invoices, once each', rung.map((row) => row.user_id).sort(), [owner.id, admin.id].sort());
    check('failure: names the project and opens its Billing tab', rung.every((row) => row.message.includes('Broken Co') && row.message.includes('numbers ran out') && row.link === `/projects/${p}?tab=billing`), rung);
    await q('UPDATE team_member_notifications SET is_read = true WHERE entity_id = $1', [p]);
    await runJobs('2026-11-01');
    await runJobs('2026-11-02');
    check('failure: the hourly job stays quiet about the same one', (await bells(p, 'Invoice draft failed')).length === 2);
    await q("SELECT set_config('test.reason', 'something new', false)");
    await runJobs('2026-11-02');
    check('failure: a different one rings', (await bells(p, 'Invoice draft failed')).length === 4);
    await q("SELECT set_config('test.broken', '', false)");
    await runJobs('2026-11-02');
    check('failure: drafted once fixed, and the bell is answered', (await drafted(p)).length === 1 && (await bells(p, 'Invoice draft failed')).every((row) => row.cleared_at !== null));

    const r = await project('Broken retainer');
    await retainer(r, { start_date: '2026-11-01', lead_days: 0 });
    await q("SELECT set_config('test.broken', $1, false)", [r]);
    await runJobs('2026-11-01');
    await q('UPDATE team_member_notifications SET is_read = true WHERE entity_id = $1', [r]);
    await runJobs('2026-11-01');
    check('failure: a retainer rings once too', (await bells(r, 'Retainer draft failed')).length === 2);
    await q("SELECT set_config('test.broken', '', false)");
    await db.exec('DROP TRIGGER test_refuse ON pm.project_invoices; DROP FUNCTION pm.test_refuse()');
  }

  // -- A retainer bills a day once ----------------------------------------------
  {
    const days = async (projectId: string) => {
      const out: string[] = [];
      for (const row of (await invoices(projectId)).filter((i) => i.status !== 'cancelled')) for (const line of row.line_items) {
        for (let d = Date.parse(line.service_start_date!); d <= Date.parse(line.service_end_date!); d += 86_400_000) out.push(new Date(d).toISOString().slice(0, 10));
      }
      return out;
    };
    const once = async (label: string, projectId: string) => { const list = await days(projectId); check(label, new Set(list).size === list.length, list.length); };
    const move = (id: string, fields: Record<string, unknown>) => q('SELECT save_project_retainer($1, $2::jsonb)', [id, JSON.stringify(fields)]);
    const start = async (name: string, from: string) => {
      const p = await project(name);
      const id = await retainer(p, { start_date: from, lead_days: 0 });
      await runJobs('2026-11-20');
      return { p, id };
    };
    const later = await start('Moved later', '2026-11-01');
    await move(later.id, { start_date: '2026-11-15' });
    await runJobs('2026-11-20');
    check('retainer: a later start does not bill the month again', (await invoices(later.p)).length === 1);
    await markPaid(later.p);
    check('retainer: the invoice can still be sent and paid', (await drafted(later.p))[0][0] === 'paid');
    check('retainer: nor by hand', /already on an invoice/.test(await fails(q("SELECT generate_retainer_period($1, '2026-11-15')", [later.id]))));
    const byHand = (from: string, to: string, projectId: string, id: string) => invoice(projectId, { amount: 100, invoice_type: 'recurring',
      line_items: JSON.stringify([{ id: randomUUID(), position: 0, item_type: 'recurring', amount: 100, description: 'Care', service_start_date: from, service_end_date: to, retainer_id: id }]) });
    check('retainer: nor as a line on another invoice', /already on another invoice/.test(await fails(byHand('2026-11-15', '2026-11-30', later.p, later.id))));
    const shown = (await q<{ f: { status: string; exact: number }[] }>("SELECT billing_forecast_internal($1, '2026-11-01', '2026-11-30') f", [later.p]))[0].f;
    check('retainer: the forecast shows the invoice, at its amount', shown.length === 1 && shown[0].status === 'paid' && Number(shown[0].exact) === 3000, shown);
    const early = await start('Moved earlier', '2026-11-15');
    same('retainer: a part month is prorated', await drafted(early.p), [['draft', 1600]]);
    await move(early.id, { start_date: '2026-10-01' });
    await runJobs('2026-11-20');
    await once('retainer: an earlier start bills no day twice', early.p);
    check('retainer: and bills the months before', (await days(early.p)).includes('2026-10-01'));

    // A line edited to run into December leaves December's other days.
    const long = await start('Runs over', '2026-11-01');
    await q("UPDATE project_invoices SET line_items = jsonb_set(line_items, '{0,service_end_date}', '\"2026-12-10\"') WHERE project_id = $1", [long.p]);
    await runJobs('2026-12-20');
    await once('retainer: a period edited past its month bills no day twice', long.p);
    same('retainer: the rest of the month is prorated', (await drafted(long.p))[1], ['draft', Math.round(3000 * 21 / 31 * 100) / 100]);
    await runJobs('2026-12-20');
    check('retainer: once', (await invoices(long.p)).length === 2);

    // Cancelled, the days are free again for a person to bill.
    await q("UPDATE project_invoices SET status = 'cancelled' WHERE project_id = $1", [early.p]);
    await q("SELECT generate_retainer_period($1, '2026-11-01')", [early.id]);
    check('retainer: a cancelled invoice frees its month', (await invoices(early.p)).some((row) => row.status === 'draft'));
  }

  // -- A timer left running -------------------------------------------------------
  {
    const p = await project('Long day');
    const now = Date.now();
    const ago = (hours: number) => new Date(now - hours * 3600_000).toISOString();
    const timer = async (who: string, segments: { start: string; end: string | null }[]) => {
      const id = randomUUID();
      await q('INSERT INTO project_time_entries(id, project_id, member_id, start_time, segments) VALUES ($1, $2, $3, $4, $5::jsonb)', [id, p, who, segments[0].start, JSON.stringify(segments)]);
      return id;
    };
    const rung = () => q<{ user_id: string; message: string; link: string }>("SELECT user_id, message, link FROM team_member_notifications WHERE entity_type = 'time_entry'");
    await timer(owner.id, [{ start: ago(8.1), end: null }]);
    await timer(admin.id, [{ start: ago(12), end: ago(6) }, { start: ago(5), end: null }]);
    await timer(plain.id, [{ start: ago(12), end: ago(3) }]);
    await timer(agent.id, [{ start: ago(20), end: null }]);
    await q('SELECT notify_long_timers()');
    same('timer: one bell, to whoever ran 8 hours without a pause', await rung(),
      [{ user_id: owner.id, message: 'Your timer on Long day has been running for 8 hours.', link: `/projects/${p}?tab=time` }]);
    await q('UPDATE team_member_notifications SET is_read = true');
    await q('SELECT notify_long_timers()');
    check('timer: once per timer', (await rung()).length === 1);
    await q("SELECT notify_long_timers(now() + interval '4 hours')");
    same('timer: a pause starts the 8 hours again', (await rung()).map((row) => row.user_id).sort(), [owner.id, admin.id].sort());
    same('jobs: scheduled', (await q<{ jobname: string; schedule: string }>("SELECT jobname, schedule FROM cron.job WHERE jobname IN ('pm-overdue-invoices', 'pm-long-timers') ORDER BY 1")).length, 0);
  }

  await db.close();
  if (failures.length) {
    console.error(`project billing: ${passed} passed, ${failures.length} failed`);
    for (const failure of failures) console.error(`FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`project billing: all ${passed} checks passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
