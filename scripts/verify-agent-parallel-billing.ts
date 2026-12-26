/**
 * Agents running several copies at once, billed honestly
 * (20261204100000_agent_parallel_billing.sql), through the real v1 routes
 * (withApi, supabase-js, a fake PostgREST over PGlite) and MCP:
 * - The migration mirrors schema.sql word for word, upgrades cleanly, and
 *   starts each agent's copies at once at the most copies it ran at once.
 * - Copies at once: a new copy's run start or claim past the limit is 409
 *   copies_limit_reached; the same copy, or work naming no copy, is not.
 *   Only a person who manages the agent changes it.
 * - Per-copy timers: two copies on one project each keep their own entry.
 * - Agent billing: may_bill, its own rate and its projects shape new time.
 * - Invoices: one line per task, grouped by project, with "N copies worked
 *   in parallel"; hours equal the stored entries.
 *
 *   npm run -s test:agent-parallel-billing
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { applyMigrationsFrom, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';
import { buildInvoiceTaskLines, mostAtOnce, type TaskLineEntry } from '../src/lib/invoice-task-lines';
import { withInvoiceTaskContext } from '../src/lib/api/invoice-task-lines';
import { wouldExceedCopies } from '../src/lib/api/agent-copies';
import { getWorkedHours } from '../src/lib/time-entry-utils';
import type { TimeEntry } from '../src/lib/types';

const MIGRATION = '20261204100000_agent_parallel_billing.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const BANNER = `\n-- ============================================================\n-- PARALLEL COPIES AND BILLING OF AGENTS (${MIGRATION})\n-- ============================================================\n`;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };

const AT = (hhmm: string) => `2026-11-20T${hhmm}:00.000Z`;

async function migrationChecks() {
  const at = SCHEMA_SQL.indexOf(BANNER);
  const next = SCHEMA_SQL.indexOf('\n-- ============================================================\n-- ', at + BANNER.length);
  check('schema.sql: its section is the migration, word for word', at > 0 && SCHEMA_SQL.slice(at + BANNER.length, next < 0 ? undefined : next) === MIGRATION_SQL);
  check('migration: no em or en dash', !MIGRATION_SQL.includes(String.fromCharCode(0x2013)) && !MIGRATION_SQL.includes(String.fromCharCode(0x2014)));

  const prior = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, at) });
  await prior.exec('RESET ROLE');
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await prior.query<T>(sql, params)).rows;
  const member = async (name: string, role: string) => (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, `${name.toLowerCase()}@example.com`, role]))[0].id;
  const alexa = await member('Alexa', 'agent');
  const solo = await member('Solo', 'agent');
  const timer = await member('Timer', 'agent');
  const person = await member('Pat', 'member');
  const project = async (name: string) => (await q<{ id: string }>('INSERT INTO pm.projects (name, time_tracking_enabled) VALUES ($1, true) RETURNING id', [name]))[0].id;
  const p1 = await project('One');
  const p2 = await project('Two');
  const run = (agent: string, instance: string | null, start: string, end: string | null) =>
    q(`INSERT INTO pm.agent_runs (agent_id, instance_id, status, started_at, finished_at, updated_at)
      VALUES ($1, $2, $3, $4::timestamptz, $5::timestamptz, coalesce($5::timestamptz, $4::timestamptz))`, [agent, instance, end ? 'succeeded' : 'running', AT(start), end ? AT(end) : null]);
  // Alexa: three copies at once at 10:50 (w1 twice in a row is one copy).
  await run(alexa, 'w1', '10:00', '10:40');
  await run(alexa, 'w1', '10:40', '11:30');
  await run(alexa, 'w2', '10:30', '11:10');
  await run(alexa, 'w3', '10:45', '12:00');
  await run(alexa, 'w2', '13:00', '13:30');
  // Solo: one run after another, never two at once; one ends exactly when the next starts.
  await run(solo, null, '09:00', '10:00');
  await run(solo, null, '10:00', '11:00');
  // Timer: two overlapping time entries on two projects.
  const entry = (m: string, p: string, start: string, end: string) =>
    q(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, segments) VALUES ($1, $2, $3::timestamptz, $4::timestamptz, jsonb_build_array(jsonb_build_object('start', $3::text, 'end', $4::text)))`, [p, m, AT(start), AT(end)]);
  await entry(timer, p1, '09:00', '11:00');
  await entry(timer, p2, '10:00', '12:00');
  // Hung: a run never finished (last update 10:30) counts until two hours
  // later, as the live count does, so it overlaps w2's run at 11:00.
  const hung = await member('Hung', 'agent');
  await q(`INSERT INTO pm.agent_runs (agent_id, instance_id, status, started_at, finished_at, updated_at) VALUES ($1, 'w1', 'running', $2::timestamptz, null, $3::timestamptz)`, [hung, AT('10:00'), AT('10:30')]);
  await run(hung, 'w2', '11:00', '11:30');
  // Conv: an entry converted at x1.5 (worked 09:00-10:00, billed to 10:30),
  // then one from 10:00: one at a time by the time worked.
  const conv = await member('Conv', 'agent');
  await q(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, segments, billing_converted_at, raw_time_snapshot)
    VALUES ($1, $2, $3::timestamptz, $4::timestamptz, jsonb_build_array(jsonb_build_object('start', $3::text, 'end', $4::text)), now(),
      jsonb_build_object('version', 1, 'start_time', $3::text, 'end_time', $5::text, 'segments', jsonb_build_array(jsonb_build_object('start', $3::text, 'end', $5::text)), 'worked_ms', 3600000, 'captured_at', $5::text))`,
    [p1, conv, AT('09:00'), AT('10:30'), AT('10:00')]);
  await entry(conv, p2, '10:00', '11:00');
  // Who keeps billing: any client work in the last 180 days, whatever the
  // rate, or a pay rate above zero.
  const recent = (m: string, p: string, daysAgo: number, workType: string, rate: number) =>
    q(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, segments, work_type, hourly_rate)
      VALUES ($1, $2, now() - make_interval(days => $3), now() - make_interval(days => $3) + interval '1 hour', '[]'::jsonb, $4, $5)`, [p, m, daysAgo, workType, rate]);
  await recent(alexa, p2, 5, 'client', 100);
  const retainer = await member('Retainer', 'agent');
  await recent(retainer, p1, 30, 'client', 0);
  const paid = await member('Paid', 'agent');
  await q(`INSERT INTO pm.team_member_hourly_rates (member_id, hourly_rate, effective_at) VALUES ($1, 25, now() - interval '1 year')`, [paid]);
  const quiet = await member('Quiet', 'agent');
  await recent(quiet, p1, 2, 'internal', 100);
  const old = await member('Old', 'agent');
  await recent(old, p1, 200, 'client', 100);
  // A person's overlapping entries change nothing.
  await entry(person, p1, '09:00', '11:00');
  await entry(person, p2, '10:00', '12:00');

  await q(`INSERT INTO pm.project_invoices (project_id, invoice_number, amount, status, invoice_type, date, line_items)
    VALUES ($1, 'INV-OLD', 0, 'draft', 'fixed', '2026-11-01', '[]'::jsonb)`, [p1]);
  await applyMigrationsFrom(prior, MIGRATION);
  const oldInvoice = (await q<{ show_task_lines: boolean | null }>(`SELECT show_task_lines FROM pm.project_invoices WHERE invoice_number = 'INV-OLD'`))[0];
  check('invoices: one made before the update has no Work by task (null, as before)', oldInvoice?.show_task_lines === null, oldInvoice);
  const limits = new Map((await q<{ id: string; agent_max_copies: number }>('SELECT id, agent_max_copies FROM pm.team_members')).map((r) => [r.id, r.agent_max_copies]));
  check('seed: an agent that ran 3 copies at once starts at 3', limits.get(alexa) === 3, limits.get(alexa));
  check('seed: an agent that never ran two at once starts at 1', limits.get(solo) === 1, limits.get(solo));
  check('seed: overlapping time entries count as copies (2)', limits.get(timer) === 2, limits.get(timer));
  check('seed: a person keeps the default', limits.get(person) === 1, limits.get(person));
  check('seed: a run never finished counts until two hours after its last update (2)', limits.get(hung) === 2, limits.get(hung));
  check('seed: a converted entry counts by the time worked, not its billed slot (1)', limits.get(conv) === 1, limits.get(conv));
  const billing = new Map((await q<{ agent_id: string; may_bill: boolean; all_projects: boolean }>('SELECT agent_id, may_bill, all_projects FROM pm.agent_billing_settings')).map((r) => [r.agent_id, r]));
  check('seed: an agent that bills today keeps billing every project', billing.get(alexa)?.may_bill === true && billing.get(alexa)?.all_projects === true, [...billing.values()]);
  check('seed: client work in the last 180 days at no rate (retainer, fixed price) keeps billing', billing.get(retainer)?.may_bill === true, [...billing.values()]);
  check('seed: a pay rate above zero keeps billing', billing.get(paid)?.may_bill === true, [...billing.values()]);
  check('seed: no client work in 180 days (internal only, older, none) starts with billing off', !billing.has(quiet) && !billing.has(old) && !billing.has(solo) && !billing.has(person), [...billing.values()]);

  // Safe to run twice: what a person set since stays.
  await q('UPDATE pm.team_members SET agent_max_copies = 1 WHERE id = $1', [alexa]);
  await q('UPDATE pm.agent_billing_settings SET may_bill = false WHERE agent_id = $1', [retainer]);
  const later = await member('Later', 'agent');
  await q(`INSERT INTO pm.team_member_hourly_rates (member_id, hourly_rate, effective_at) VALUES ($1, 40, now())`, [later]);
  await prior.exec(MIGRATION_SQL);
  const again = (await q<{ agent_max_copies: number }>('SELECT agent_max_copies FROM pm.team_members WHERE id = $1', [alexa]))[0];
  check('migration: a second run keeps a lowered copies limit', again.agent_max_copies === 1, again);
  const rerunBilling = new Map((await q<{ agent_id: string; may_bill: boolean }>('SELECT agent_id, may_bill FROM pm.agent_billing_settings')).map((r) => [r.agent_id, r]));
  check('migration: a second run turns no billing back on (turned off, or a new agent)', rerunBilling.get(retainer)?.may_bill === false && !rerunBilling.has(later), [...rerunBilling.values()]);

  // Work by task: invoices made before the update stay as they were; new ones are on.
  const invoiceIds = await q<{ id: string; show_task_lines: boolean | null }>(`INSERT INTO pm.project_invoices (project_id, invoice_number, amount, status, invoice_type, date, line_items)
    VALUES ($1, 'INV-NEW', 0, 'draft', 'fixed', '2026-11-21', '[]'::jsonb) RETURNING id, show_task_lines`, [p1]);
  check('invoices: a new invoice shows Work by task by default', invoiceIds[0]?.show_task_lines === true, invoiceIds);

  // What 2.0.59 writes still works: a timer with no copy, and a second one refused as before.
  await q(`INSERT INTO pm.project_time_entries (project_id, member_id, segments) VALUES ($1, $2, jsonb_build_array(jsonb_build_object('start', now()::text, 'end', null)))`, [p1, solo]);
  let refused = false;
  try {
    await q(`INSERT INTO pm.project_time_entries (project_id, member_id, segments) VALUES ($1, $2, '[]'::jsonb)`, [p1, solo]);
  } catch {
    refused = true;
  }
  check('upgrade: the previous code\'s second running timer on a project is still refused', refused);

  const fresh = await createFullSchemaDatabase();
  const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(prior));
  check('upgrade: the migration, run on the schema before it, matches schema.sql', diff.length === 0, diff.slice(0, 10));
  const grants = (await fresh.query<Loose>(`SELECT p.proname AS name, has_function_privilege('anon', p.oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth
    FROM pg_proc p WHERE p.pronamespace = 'pm'::regnamespace AND p.proname IN ('agent_copies_state', 'reserve_agent_copy', 'apply_agent_billing_settings')`)).rows;
  check('grants: the new functions are server only', grants.length === 3 && grants.every((g) => !g.anon && !g.auth), grants);
  await prior.close();
  await fresh.close();
}

function pureChecks() {
  const state = { max_copies: 2, live_copies: 2, copies: [{ instance_id: 'w1', running_runs: 1, live_claims: 0, running_timers: 0 }, { instance_id: 'w2', running_runs: 0, live_claims: 1, running_timers: 0 }] };
  check('limit: a third copy past 2 is refused', wouldExceedCopies(state, 'w3'));
  check('limit: a copy already working is not', !wouldExceedCopies(state, 'w1'));
  check('limit: work naming no copy never is', !wouldExceedCopies(state, null));

  const e = (id: string, member: string, start: string, end: string, tasks: string[], segments?: Array<[string, string]>, instance: string | null = null): TimeEntry => ({
    id, project_id: 'p', member_id: member, start_time: AT(start), end_time: AT(end),
    segments: (segments ?? [[start, end]]).map(([s, f]) => ({ start: AT(s), end: AT(f) })),
    description: '', task_ids: tasks, created_at: AT(start), updated_at: AT(end), instance_id: instance,
  });
  // Two entries that touch end to start did not run at once; a pause leaves a gap.
  check('overlap: back to back is one at a time', mostAtOnce([e('a', 'm', '10:00', '11:00', [], undefined, 'w1'), e('b', 'm', '11:00', '12:00', [], undefined, 'w2')]) === 1);
  check('overlap: a paused gap is not work', mostAtOnce([
    e('a', 'm', '10:00', '12:00', [], [['10:00', '10:30'], ['11:30', '12:00']], 'w1'), e('b', 'm', '10:40', '11:20', [], undefined, 'w2'),
  ]) === 1);

  // Converted at x1.5: worked 10:00-11:00 and 11:00-12:00, billed slots to 11:30 and 12:30.
  const converted = (id: string, instance: string, start: string, end: string, billedEnd: string): TaskLineEntry => ({
    ...e(id, 'agent', start, billedEnd, ['t'], undefined, instance),
    billing_converted_at: AT(billedEnd),
    raw_time_snapshot: { version: 1, start_time: AT(start), end_time: AT(end), segments: [{ start: AT(start), end: AT(end) }], worked_ms: 3_600_000, captured_at: AT(billedEnd) },
  });
  const lineFor = (entries: TaskLineEntry[], tasks = [{ id: 't', title: 'Checkout' }]) => buildInvoiceTaskLines({
    allocations: entries.map((entry) => ({ time_entry_id: entry.id, allocated_hours: 1, allocated_amount: 100 })),
    entries, tasks, projects: [{ id: 'p', name: 'P' }], fallbackProjectId: 'p',
  })[0]?.lines[0];
  const sequential = lineFor([converted('a', 'w1', '10:00', '11:00', '11:30'), converted('b', 'w2', '11:00', '12:00', '12:30')]);
  check('note: one agent at x1.5 working one hour then the next is not "in parallel" (worked time, not billed slots)', sequential?.note === null && sequential?.parallel_copies === 1, sequential);
  const person = lineFor([e('a', 'pat', '09:00', '11:00', ['t']), e('b', 'pat', '10:00', '12:00', ['t'])]);
  check('note: a person\'s overlapping manual entries are never copies', person?.note === null, person);
  const unnamed = lineFor([e('a', 'agent', '09:00', '11:00', ['t']), e('b', 'agent', '10:00', '12:00', ['t'], undefined, 'w1')]);
  check('note: an agent entry naming no copy is not a copy', unnamed?.note === null, unnamed);
  const twoCopies = lineFor([e('a', 'agent', '09:00', '11:00', ['t'], undefined, 'w1'), e('b', 'agent', '10:00', '12:00', ['t'], undefined, 'w2')]);
  check('note: two copies overlapping say "2 copies worked in parallel"', twoCopies?.note === '2 copies worked in parallel', twoCopies);
  const removed = lineFor([e('a', 'agent', '09:00', '10:00', ['t'])], [{ id: 't', title: 'Secret launch', deleted_at: AT('12:00') } as never]);
  check('lines: a task in Trash is "Removed task", never its title', removed?.title === 'Removed task', removed);
}

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  // Billing fields are set as the server would (service role), not as a signed-in member.
  await db.exec('RESET ROLE');
  await db.query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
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
  const alexa = await member('Alexa', 'agent');
  const nova = await member('Nova', 'agent');
  const project = async (name: string, rate: number) => (await q<{ id: string }>('INSERT INTO pm.projects (name, time_tracking_enabled, hourly_tracking, hourly_rate, bills_client) VALUES ($1, true, true, $2, true) RETURNING id', [name, rate]))[0].id;
  const beta = await project('Beta', 100);
  const gamma = await project('Gamma', 80);
  for (const p of [beta, gamma]) for (const m of [alexa, nova]) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [p, m]);
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions) VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`,
      [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const agentScopes = ['tasks.read', 'tasks.manage_assigned', 'agent_activity.write', 'projects.read', 'time.manage_own', 'team.read'];
  const keys = {
    alexa: await key(alexa, agentScopes),
    // An agent with billing.manage still never sets its own billing.
    nova: await key(nova, [...agentScopes, 'billing.manage', 'team.manage']),
    owner: await key(owner, ['team.read', 'team.manage', 'agents.manage', 'billing.manage', 'invoices.read', 'tasks.read', 'projects.read', 'time.read_all', 'time.manage_own']),
  };
  const task = async (title: string, projectId: string) => {
    const id = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, status) VALUES ($1, $2, 'todo') RETURNING id", [projectId, title]))[0].id;
    await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [id, alexa]);
    return id;
  };
  return { q, owner, alexa, nova, beta, gamma, keys, task };
}

async function main() {
  await migrationChecks();
  pureChecks();

  const db = await createFullSchemaDatabase();
  const s = await seed(db);
  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const runsRoute = await import('../src/app/api/v1/agents/runs/route');
    const agentRoute = await import('../src/app/api/v1/agents/[id]/route');
    const billingRoute = await import('../src/app/api/v1/agents/[id]/billing/route');
    const claimRoute = await import('../src/app/api/v1/tasks/[id]/claim/route');
    const entriesRoute = await import('../src/app/api/v1/projects/[id]/time-entries/route');
    const pauseRoute = await import('../src/app/api/v1/projects/[id]/time-entries/[entryId]/pause/route');
    const resumeRoute = await import('../src/app/api/v1/projects/[id]/time-entries/[entryId]/resume/route');
    const invoiceRoute = await import('../src/app/api/v1/projects/[id]/invoices/[invoiceId]/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');
    const { buildInvoiceData } = await import('../src/lib/invoice-pdf/buildInvoiceData');
    const { DEFAULT_BRAND } = await import('../src/lib/brand/defaults');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, params: Record<string, string>, apiKey: string, body?: unknown): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json() };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const runTool = async (apiKey: string, memberId: string, name: string, args: Record<string, unknown>) => {
      const tool = PM_TOOLS.find((x) => x.name === name);
      if (!tool) throw new Error(`no tool ${name}`);
      return outcomeResult(await tool.run(tool.input.parse(args) as Record<string, unknown>, routeCaller({ key: apiKey, origin: 'http://localhost' }), { memberId }), tool.write).structuredContent as Loose;
    };
    const startRun = (body: unknown) => call(runsRoute.POST, 'POST', '/api/v1/agents/runs', {}, s.keys.alexa, body);
    const claim = (taskId: string, body: unknown) => call(claimRoute.POST, 'POST', `/api/v1/tasks/${taskId}/claim`, { id: taskId }, s.keys.alexa, body);
    const patchAgent = (apiKey: string, body: unknown) => call(agentRoute.PATCH, 'PATCH', `/api/v1/agents/${s.alexa}`, { id: s.alexa }, apiKey, body);

    // ── Copies at once ───────────────────────────────────────────────────
    const toTwo = await patchAgent(s.keys.owner, { max_copies: 2 });
    check('copies: a person who manages it sets max_copies', toTwo.status === 200 && toTwo.body.data.agent.max_copies === 2, toTwo.body);
    const selfSet = await patchAgent(s.keys.alexa, { max_copies: 50 });
    check('copies: an agent never sets its own (403 people_only)', selfSet.status === 403 && reason(selfSet) === 'people_only', selfSet.body);
    const novaSets = await call(agentRoute.PATCH, 'PATCH', `/api/v1/agents/${s.alexa}`, { id: s.alexa }, s.keys.nova, { max_copies: 50 });
    check('copies: nor another agent, even with team.manage (403 people_only)', novaSets.status === 403 && reason(novaSets) === 'people_only', novaSets.body);
    const w1 = await startRun({ title: 'Checkout', instance_id: 'w1' });
    const w2 = await startRun({ title: 'Docs', instance_id: 'w2' });
    check('copies: two copies start runs', w1.status === 201 && w2.status === 201, [w1.body, w2.body]);
    const w3 = await startRun({ title: 'Third', instance_id: 'w3' });
    check('copies: a third copy past 2 is refused (409 copies_limit_reached, with the limit and the copies)', w3.status === 409 && reason(w3) === 'copies_limit_reached'
      && w3.body.error.details.max_copies === 2 && w3.body.error.details.live_copies === 2 && /Copies at once/.test(w3.body.error.message), w3.body);
    const w1Again = await startRun({ title: 'Checkout part 2', instance_id: 'w1' });
    check('copies: a copy already working starts another run', w1Again.status === 201, w1Again.body);
    const unnamed = await startRun({ title: 'No copy named' });
    check('copies: a run naming no copy is the agent itself, never refused', unnamed.status === 201, unnamed.body);
    const checkout = await s.task('Checkout redesign', s.beta);
    const docs = await s.task('Docs', s.beta);
    const claimW3 = await claim(checkout, { instance_id: 'w3' });
    check('copies: a third copy\'s claim is refused too', claimW3.status === 409 && reason(claimW3) === 'copies_limit_reached', claimW3.body);
    const claimW2 = await claim(checkout, { instance_id: 'w2' });
    check('copies: a working copy claims', claimW2.status === 200, claimW2.body);
    const detail = await call(agentRoute.GET, 'GET', `/api/v1/agents/${s.alexa}`, { id: s.alexa }, s.keys.owner);
    const w2Copy = detail.body.data?.copies?.copies?.find((c: Loose) => c.instance_id === 'w2');
    check('copies: the agent shows its copies and what each holds', detail.body.data?.copies?.live_copies === 2 && w2Copy?.running_runs === 1 && w2Copy?.live_claims === 1, detail.body.data?.copies);
    await s.q("UPDATE pm.agent_runs SET status = 'succeeded', finished_at = now() WHERE instance_id = 'w2'");
    await call(claimRoute.DELETE, 'DELETE', `/api/v1/tasks/${checkout}/claim`, { id: checkout }, s.keys.alexa);
    const w3Later = await claim(docs, { instance_id: 'w3' });
    check('copies: once a copy finishes, a new one may claim', w3Later.status === 200, w3Later.body);
    const viaMcp = await runTool(s.keys.owner, s.owner, 'update_agent', { agent_id: s.alexa, max_copies: 3 });
    check('copies: MCP update_agent sets max_copies', viaMcp?.data?.agent?.max_copies === 3, viaMcp);

    // ── Per-copy timers ──────────────────────────────────────────────────
    const startTimer = (body: Record<string, unknown>) => call(entriesRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries`, { id: s.beta }, s.keys.alexa, { member_id: s.alexa, ...body });
    const t1 = await startTimer({ instance_id: 'w1', task_ids: [checkout] });
    const t2 = await startTimer({ instance_id: 'w2', task_ids: [checkout] });
    check('timers: two copies on one project each keep their own entry', t1.status === 201 && t2.status === 201 && t1.body.data.id !== t2.body.data.id
      && t1.body.data.instance_id === 'w1' && t2.body.data.instance_id === 'w2', [t1.body, t2.body]);
    const t1Again = await startTimer({ instance_id: 'w1' });
    check('timers: one running timer per copy (400 timer_running)', t1Again.status === 400 && reason(t1Again) === 'timer_running', t1Again.body);
    const plain = await startTimer({});
    const plainAgain = await startTimer({});
    check('timers: with no copy named, one per project as before', plain.status === 201 && plain.body.data.instance_id === null && plainAgain.status === 400, [plain.body, plainAgain.body]);
    // Paused (stopping runs the budget emails, which need a live request): one copy's timer, not the other's.
    const stopped = await call(pauseRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries/${t1.body.data.id}/pause`, { id: s.beta, entryId: t1.body.data.id }, s.keys.alexa);
    const running = await call(entriesRoute.GET, 'GET', `/api/v1/projects/${s.beta}/time-entries?instance_id=w2`, { id: s.beta }, s.keys.alexa);
    check('timers: pausing one copy\'s leaves the other running; instance_id filters', stopped.status === 200 && stopped.body.data.segments.at(-1).end !== null
      && running.body.data?.length === 1 && running.body.data[0].id === t2.body.data.id, running.body);
    // Copies at once count running timers too (limit 3: w1 runs, w3 claims, w2 times).
    const w4 = await startTimer({ instance_id: 'w4' });
    check('timers: a new copy\'s timer past the limit is refused (409 copies_limit_reached)', w4.status === 409 && reason(w4) === 'copies_limit_reached'
      && /start a timer/.test(w4.body.error.message), w4.body);
    await call(pauseRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries/${t2.body.data.id}/pause`, { id: s.beta, entryId: t2.body.data.id }, s.keys.alexa);
    const w4After = await startTimer({ instance_id: 'w4' });
    check('timers: a paused copy holds no place: once w2 pauses, w4 starts', w4After.status === 201, w4After.body);
    const resumeW2 = await call(resumeRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries/${t2.body.data.id}/resume`, { id: s.beta, entryId: t2.body.data.id }, s.keys.alexa);
    check('timers: resuming a copy\'s timer past the limit is refused too', resumeW2.status === 409 && reason(resumeW2) === 'copies_limit_reached', resumeW2.body);
    const personCopy = await call(entriesRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries`, { id: s.beta }, s.keys.owner, { member_id: s.owner, instance_id: 'w1' });
    check('timers: a person\'s timer never names a copy (422 instance_id_agents_only)', personCopy.status === 422 && reason(personCopy) === 'instance_id_agents_only', personCopy.body);
    // The check and the hold are one locked step: a copy let in counts at once,
    // before its run, claim or timer exists, so a second new copy is refused.
    await s.q('UPDATE pm.team_members SET agent_max_copies = 1 WHERE id = $1', [s.nova]);
    const reserve = async (copy: string) => (await s.q<Loose>('SELECT pm.reserve_agent_copy($1, $2) AS r', [s.nova, copy]))[0].r;
    const firstIn = await reserve('n1');
    const secondIn = await reserve('n2');
    const sameAgain = await reserve('n1');
    check('copies: two new copies at once: the first is let in and holds its place, the second is refused', firstIn.allowed === true && secondIn.allowed === false
      && secondIn.live_copies === 1 && sameAgain.allowed === true, { firstIn, secondIn, sameAgain });
    await s.q('DELETE FROM pm.agent_copy_reservations WHERE agent_id = $1', [s.nova]);
    const mcpTimer = await runTool(s.keys.alexa, s.alexa, 'timer', { action: 'start', project_id: s.gamma, instance_id: 'w3' });
    check('timers: MCP timer start takes instance_id', mcpTimer?.data?.instance_id === 'w3', mcpTimer);

    // ── Agent billing ────────────────────────────────────────────────────
    const billingPath = `/api/v1/agents/${s.alexa}/billing`;
    const before = await call(billingRoute.GET, 'GET', billingPath, { id: s.alexa }, s.keys.owner);
    check('billing: a new agent starts with billing off', before.status === 200 && before.body.data.may_bill === false
      && before.body.data.hourly_rate === null && before.body.data.projects === 'all' && before.body.data.agent_projects.length === 2, before.body);
    // Off, its time is internal whatever writes it: a timer it starts, or a change to client work later.
    const offTimer = (await s.q<Loose>('SELECT work_type FROM pm.project_time_entries WHERE id = $1', [t2.body.data.id]))[0];
    await s.q("UPDATE pm.project_time_entries SET work_type = 'client' WHERE id = $1", [t2.body.data.id]);
    const stillOff = (await s.q<Loose>('SELECT work_type FROM pm.project_time_entries WHERE id = $1', [t2.body.data.id]))[0];
    check('billing: off, its entries are internal, and a change to client work is refused by the database', offTimer?.work_type === 'internal' && stillOff?.work_type === 'internal', { offTimer, stillOff });
    const ownSet = await call(billingRoute.PUT, 'PUT', `/api/v1/agents/${s.nova}/billing`, { id: s.nova }, s.keys.nova, { hourly_rate: 999 });
    check('billing: an agent never sets its own (403 people_only)', ownSet.status === 403 && reason(ownSet) === 'people_only', ownSet.body);
    const otherSet = await call(billingRoute.PUT, 'PUT', billingPath, { id: s.alexa }, s.keys.nova, { may_bill: true });
    check('billing: nor another agent\'s, even with billing.manage (403 people_only)', otherSet.status === 403 && reason(otherSet) === 'people_only', otherSet.body);
    const novaReads = await call(billingRoute.GET, 'GET', billingPath, { id: s.alexa }, s.keys.nova);
    check('billing: an agent with billing.manage still reads another agent\'s', novaReads.status === 200, novaReads.body);
    const mcpByAgent = await runTool(s.keys.nova, s.nova, 'set_agent_billing', { agent_id: s.alexa, may_bill: true });
    check('billing: MCP set_agent_billing refuses an agent key (people_only)', JSON.stringify(mcpByAgent).includes('people_only'), mcpByAgent);
    const noPerm = await call(billingRoute.GET, 'GET', billingPath, { id: s.alexa }, s.keys.alexa);
    check('billing: needs billing.manage', noPerm.status === 403, noPerm.body);
    const set = await call(billingRoute.PUT, 'PUT', billingPath, { id: s.alexa }, s.keys.owner, { may_bill: true, hourly_rate: 150, projects: 'selected', project_ids: [s.beta], billing_multiplier: 1.5 });
    check('billing: its own rate, chosen projects and multiplier are saved', set.status === 200 && set.body.data.hourly_rate === 150 && set.body.data.projects === 'selected'
      && set.body.data.project_ids.join() === s.beta && set.body.data.billing_multiplier === 1.5, set.body);
    const log = (projectId: string) => call(entriesRoute.POST, 'POST', `/api/v1/projects/${projectId}/time-entries`, { id: projectId }, s.keys.alexa,
      { member_id: s.alexa, start_time: AT('15:00'), end_time: AT('16:00'), instance_id: 'w1' });
    const onBeta = await log(s.beta);
    const onGamma = await log(s.gamma);
    const rows = new Map((await s.q<Loose>('SELECT id, hourly_rate, work_type FROM pm.project_time_entries WHERE id = ANY($1)', [[onBeta.body.data.id, onGamma.body.data.id]])).map((r) => [r.id, r]));
    const betaRow = rows.get(onBeta.body.data.id);
    const gammaRow = rows.get(onGamma.body.data.id);
    check('billing: new time on a chosen project bills at its own rate', Number(betaRow?.hourly_rate) === 150 && betaRow?.work_type === 'client', betaRow);
    check('billing: new time elsewhere is internal, never invoiced', gammaRow?.work_type === 'internal', gammaRow);
    // A new rate is for new time: editing a stored entry's times or kind never rewrites its rate.
    await call(billingRoute.PUT, 'PUT', billingPath, { id: s.alexa }, s.keys.owner, { hourly_rate: 175 });
    await s.q("UPDATE pm.project_time_entries SET start_time = start_time - interval '5 minutes' WHERE id = $1", [onBeta.body.data.id]);
    await s.q("UPDATE pm.project_time_entries SET work_type = 'internal' WHERE id = $1", [onBeta.body.data.id]);
    await s.q("UPDATE pm.project_time_entries SET work_type = 'client' WHERE id = $1", [onBeta.body.data.id]);
    const edited = (await s.q<Loose>('SELECT hourly_rate, work_type FROM pm.project_time_entries WHERE id = $1', [onBeta.body.data.id]))[0];
    check('billing: an edit of a stored entry\'s start or kind keeps its rate (150, not the new 175)', Number(edited?.hourly_rate) === 150 && edited?.work_type === 'client', edited);
    await call(billingRoute.PUT, 'PUT', billingPath, { id: s.alexa }, s.keys.owner, { hourly_rate: 150 });
    await call(billingRoute.PUT, 'PUT', billingPath, { id: s.alexa }, s.keys.owner, { may_bill: false });
    const offBeta = await call(entriesRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries`, { id: s.beta }, s.keys.alexa, { member_id: s.alexa, start_time: AT('17:00'), end_time: AT('17:30') });
    const offRow = (await s.q<Loose>('SELECT work_type FROM pm.project_time_entries WHERE id = $1', [offBeta.body.data.id]))[0];
    const keptRow = (await s.q<Loose>('SELECT hourly_rate, work_type FROM pm.project_time_entries WHERE id = $1', [onBeta.body.data.id]))[0];
    check('billing: may_bill off records new time as internal; logged time keeps its rate and kind', offRow?.work_type === 'internal'
      && Number(keptRow?.hourly_rate) === 150 && keptRow?.work_type === 'client', { offRow, keptRow });
    const mcpBilling = await runTool(s.keys.owner, s.owner, 'get_agent_billing', { agent_id: s.alexa });
    check('billing: MCP get_agent_billing reads it', mcpBilling?.data?.may_bill === false, mcpBilling);
    const mcpSet = await runTool(s.keys.owner, s.owner, 'set_agent_billing', { agent_id: s.alexa, may_bill: true, projects: 'all', hourly_rate: null });
    check('billing: MCP set_agent_billing changes it', mcpSet?.data?.may_bill === true && mcpSet?.data?.projects === 'all' && mcpSet?.data?.hourly_rate === null, mcpSet);
    // The home project is never billed: never offered, never accepted, and its time stays internal for an agent that may bill.
    const home = (await s.q<{ id: string }>('SELECT pm.ensure_home_project() AS id'))[0].id;
    await s.q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [home, s.alexa]);
    const withHome = await call(billingRoute.GET, 'GET', billingPath, { id: s.alexa }, s.keys.owner);
    check('billing: the home project is never offered as a project the agent bills', withHome.status === 200
      && !withHome.body.data.agent_projects.some((p: Loose) => p.id === home) && withHome.body.data.agent_projects.some((p: Loose) => p.id === s.beta), withHome.body.data?.agent_projects);
    const pickHome = await call(billingRoute.PUT, 'PUT', billingPath, { id: s.alexa }, s.keys.owner, { projects: 'selected', project_ids: [s.beta, home] });
    check('billing: choosing the home project is refused (422 home_project)', pickHome.status === 422 && reason(pickHome) === 'home_project', pickHome.body);
    const homeEntry = (await s.q<Loose>("INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, work_type) VALUES ($1, $2, $3, $4, 'client') RETURNING work_type", [home, s.alexa, AT('18:00'), AT('18:30')]))[0];
    check('billing: an agent that may bill still logs home project time as internal', homeEntry?.work_type === 'internal', homeEntry);

    // ── Invoices: one line per task, hours equal the stored entries ──────
    // Each copy logs its own entry through the API: each snapshots the agent's
    // billing multiplier (1.5, set above), and approval converts it to worked
    // time times 1.5, as one slot from its real start.
    const logged = async (instance: string, start: string, end: string, tasks: string[]) => {
      const answer = await call(entriesRoute.POST, 'POST', `/api/v1/projects/${s.beta}/time-entries`, { id: s.beta }, s.keys.alexa,
        { member_id: s.alexa, start_time: AT(start), end_time: AT(end), instance_id: instance, task_ids: tasks });
      if (answer.status !== 201) throw new Error(`log failed: ${JSON.stringify(answer.body)}`);
      return answer.body.data.id as string;
    };
    // Three copies on Checkout redesign at once; one copy on Docs; a bit of work on no task.
    const ids = [
      await logged('w1', '08:00', '09:45', [checkout]),
      await logged('w2', '08:30', '09:30', [checkout]),
      await logged('w3', '08:45', '09:30', [checkout]),
      await logged('w1', '11:00', '12:00', [docs]),
      await logged('w2', '12:00', '12:20', []),
    ];
    const snapshots = await s.q<Loose>('SELECT billing_multiplier, work_type, hourly_rate FROM pm.project_time_entries WHERE id = ANY($1)', [ids]);
    check('multiplier: every copy\'s entry snapshots the agent\'s multiplier and bills at the project\'s rate', snapshots.length === 5
      && snapshots.every((r) => Number(r.billing_multiplier) === 1.5 && r.work_type === 'client' && Number(r.hourly_rate) === 100), snapshots);
    for (const id of ids) {
      await s.q("UPDATE pm.project_time_entries SET approval_status = 'approved', approved_at = now() WHERE id = $1", [id]);
      await s.q('SELECT pm.apply_agent_billing_conversion($1)', [id]);
    }
    const stored = (await s.q<Loose>('SELECT * FROM pm.project_time_entries WHERE id = ANY($1)', [ids])).map((e) => ({
      ...e, start_time: new Date(e.start_time).toISOString(), end_time: new Date(e.end_time).toISOString(), hourly_rate: Number(e.hourly_rate),
    })) as TimeEntry[];
    const storedHours = stored.reduce((sum, e) => sum + getWorkedHours(e), 0);
    check('multiplier: approval bills worked time times 1.5 (4.8333 h worked, 7.25 h billed)', stored.every((e) => !!e.billing_converted_at) && Math.abs(storedHours - 7.25) < 1e-6, { storedHours });
    const lineId = 'line-hours';
    const allocs = stored.map((e) => ({ id: e.id, hours: getWorkedHours(e), cents: Math.round(getWorkedHours(e) * 100 * 100) }));
    const lineAmount = allocs.reduce((sum, a) => sum + a.cents, 0) / 100;
    const invoiceId = (await s.q<{ id: string }>(`INSERT INTO pm.project_invoices (project_id, invoice_number, amount, status, invoice_type, date, line_items)
      VALUES ($1, 'INV-100', $2, 'draft', 'hourly', '2026-11-21', $3) RETURNING id`, [s.beta, lineAmount,
      JSON.stringify([{ id: lineId, position: 0, item_type: 'hourly', amount: lineAmount, description: 'Hours', service_start_date: '2026-11-20', service_end_date: '2026-11-20', recurrence_frequency: null }])]))[0].id;
    for (const a of allocs) {
      await s.q('INSERT INTO pm.invoice_time_entry_allocations (invoice_id, line_item_id, time_entry_id, allocated_hours, allocated_amount) VALUES ($1, $2, $3, $4, $5)',
        [invoiceId, lineId, a.id, a.hours, a.cents / 100]);
    }
    const invoice = await call(invoiceRoute.GET, 'GET', `/api/v1/projects/${s.beta}/invoices/${invoiceId}`, { id: s.beta, invoiceId }, s.keys.owner);
    const groups = invoice.body.data?.task_lines as Loose[] | undefined;
    const lines = groups?.flatMap((g) => g.lines) ?? [];
    const lineHours = lines.reduce((sum: number, l: Loose) => sum + l.hours, 0);
    const lineCents = lines.reduce((sum: number, l: Loose) => sum + Math.round(l.amount * 100), 0);
    check('invoice: one line per task, grouped by project, Other work last', groups?.length === 1 && groups[0].project_name === 'Beta'
      && lines.map((l: Loose) => l.title).join('|') === 'Checkout redesign|Docs|Other work', groups);
    check('invoice: the task three copies worked on at once says so', lines[0]?.note === '3 copies worked in parallel' && lines[0]?.parallel_copies === 3
      && lines[1]?.note === null && lines[2]?.note === null, lines);
    check('invoice: Checkout carries every copy\'s billed hours ((1.75 + 1 + 0.75) x 1.5)', Math.abs(lines[0]?.hours - 5.25) < 1e-6, lines[0]);
    check('invoice: hours on the lines equal the stored entries\' billed time (7.25)', Math.abs(lineHours - storedHours) < 1e-6, { lineHours, storedHours });
    check('invoice: amounts on the lines equal the hourly line to the cent', lineCents === Math.round(lineAmount * 100), { lineCents, lineAmount });

    // The PDF reads the same lines from the same allocations.
    const invoiceRow = { ...(await s.q<Loose>('SELECT * FROM pm.project_invoices WHERE id = $1', [invoiceId]))[0] };
    invoiceRow.time_allocations = (await s.q<Loose>('SELECT * FROM pm.invoice_time_entry_allocations WHERE invoice_id = $1', [invoiceId]))
      .map((a) => ({ ...a, allocated_hours: Number(a.allocated_hours), allocated_amount: Number(a.allocated_amount), start_offset_hours: Number(a.start_offset_hours) }));
    invoiceRow.amount = Number(invoiceRow.amount);
    const links = await s.q<{ time_entry_id: string; task_id: string }>('SELECT time_entry_id, task_id FROM pm.time_entry_tasks WHERE time_entry_id = ANY($1)', [ids]);
    const pdf = buildInvoiceData({
      invoice: invoiceRow, project: { id: s.beta, name: 'Beta', hourly_tracking: true, hourly_rate: 100 } as Loose, primaryContact: undefined, businessSettings: null, senderName: '',
      brand: DEFAULT_BRAND, timeEntries: stored.map((e) => ({ ...e, task_ids: links.filter((l) => l.time_entry_id === e.id).map((l) => l.task_id) })),
      tasks: [{ id: checkout, title: 'Checkout redesign' }, { id: docs, title: 'Docs' }], region: { currency: 'USD', locale: 'en-US' },
    });
    const pdfLines = pdf.taskLines.flatMap((g) => g.lines);
    const pdfHours = pdfLines.reduce((sum, l) => sum + l.hours, 0);
    check('pdf: Work by task is on by default and its hours equal the hourly line\'s', pdf.options.showTaskLines === true
      && Math.abs(pdfHours - Number(pdf.lineItems[0].quantity)) < 1e-6 && pdfLines[0]?.note === '3 copies worked in parallel', { pdfHours, q: pdf.lineItems[0]?.quantity, pdfLines });

    const pastPdf = buildInvoiceData({
      invoice: { ...invoiceRow, show_task_lines: null }, project: { id: s.beta, name: 'Beta', hourly_tracking: true, hourly_rate: 100 } as Loose, primaryContact: undefined, businessSettings: null, senderName: '',
      brand: DEFAULT_BRAND, timeEntries: stored, tasks: [], region: { currency: 'USD', locale: 'en-US' },
    });
    const pastOn = buildInvoiceData({
      invoice: { ...invoiceRow, show_task_lines: null }, project: { id: s.beta, name: 'Beta', hourly_tracking: true, hourly_rate: 100 } as Loose, primaryContact: undefined, businessSettings: null, senderName: '',
      options: { showTaskLines: true }, brand: DEFAULT_BRAND, timeEntries: stored, tasks: [], region: { currency: 'USD', locale: 'en-US' },
    });
    const newOff = buildInvoiceData({
      invoice: invoiceRow, project: { id: s.beta, name: 'Beta', hourly_tracking: true, hourly_rate: 100 } as Loose, primaryContact: undefined, businessSettings: null, senderName: '',
      options: { showTaskLines: false }, brand: DEFAULT_BRAND, timeEntries: stored, tasks: [], region: { currency: 'USD', locale: 'en-US' },
    });
    check('pdf: an invoice made before Work by task shows none unless the project turns it on; a new one follows the project too',
      pastPdf.options.showTaskLines === false && pastOn.options.showTaskLines === true && newOff.options.showTaskLines === false,
      [pastPdf.options.showTaskLines, pastOn.options.showTaskLines, newOff.options.showTaskLines]);

    // A task in Trash is named "Removed task" on the invoice, never by its title.
    await s.q('UPDATE pm.tasks SET deleted_at = now() WHERE id = $1', [docs]);
    const afterTrash = await call(invoiceRoute.GET, 'GET', `/api/v1/projects/${s.beta}/invoices/${invoiceId}`, { id: s.beta, invoiceId }, s.keys.owner);
    const trashedTitles = (afterTrash.body.data?.task_lines as Loose[] | undefined)?.flatMap((g) => g.lines.map((l: Loose) => l.title)) ?? [];
    check('invoice: a task in Trash reads "Removed task"', trashedTitles.join('|') === 'Checkout redesign|Removed task|Other work', afterTrash.body.data?.task_lines);

    // The portal and emails read task lines for the billed entries only, and a failed read leaves them out.
    const portalEntries = stored.map((entry) => ({ ...entry, task_ids: undefined, instance_id: undefined }));
    const scoped = await withInvoiceTaskContext(getServiceClient(), portalEntries as TimeEntry[], [{ time_allocations: [{ time_entry_id: ids[0] }] }]);
    const scopedFirst = scoped.entries.find((entry) => entry.id === ids[0]);
    const scopedOther = scoped.entries.find((entry) => entry.id === ids[3]);
    check('portal: only the invoices\' billed entries get task links and copies', scopedFirst?.task_ids?.join() === checkout && scopedFirst?.instance_id === 'w1'
      && scopedOther?.task_ids === undefined && scoped.tasks.map((t) => t.title).join() === 'Checkout redesign', { scopedFirst, scopedOther, tasks: scoped.tasks });
    const failing = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: { code: '42703', message: 'column instance_id does not exist' } }) }) }) };
    const quietError = console.error;
    console.error = () => {};
    const degraded = await withInvoiceTaskContext(failing as Loose, portalEntries as TimeEntry[], [{ time_allocations: [{ time_entry_id: ids[0] }] }]).finally(() => { console.error = quietError; });
    check('portal: a failed task-lines read leaves the entries as they are and no task lines, never an error', degraded.entries === (portalEntries as unknown) && degraded.tasks.length === 0, degraded.tasks);

    // Pure: an allocation whose entry is unknown still counts (Other work), so nothing goes missing.
    const orphan = buildInvoiceTaskLines({ allocations: [{ time_entry_id: 'gone', allocated_hours: 2, allocated_amount: 200 }], entries: [], tasks: [], projects: [], fallbackProjectId: 'p' });
    check('lines: an allocation without its entry is still billed, as Other work', orphan[0]?.lines[0]?.hours === 2 && orphan[0].lines[0].title === 'Other work', orphan);

    // ── Builder tools on the real routes: start, the day's timer, worked_until, hand-off ──
    // A time entry PATCH queues its budget alerts with after(), which needs a
    // live request: held here and dropped (emails are not what this checks).
    const nextServer = createRequire(__filename)('next/server') as { after: (work: () => unknown) => void };
    const realAfter = nextServer.after;
    nextServer.after = () => {};
    const delta = (await s.q<{ id: string }>("INSERT INTO pm.projects (name, time_tracking_enabled, hourly_tracking, hourly_rate) VALUES ('Delta', true, true, 100) RETURNING id"))[0].id;
    await s.q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [delta, s.alexa]);
    const specced = async (title: string, projectId = delta) => {
      const id = await s.task(title, projectId);
      await s.q("UPDATE pm.tasks SET ai_readiness = 'ai_ready', description = $2 WHERE id = $1", [id, `Build ${title}.`]);
      await s.q('INSERT INTO pm.task_acceptance_criteria (task_id, criterion, sort_order) VALUES ($1, $2, 0)', [id, `${title} works`]);
      return id;
    };
    const taskState = async (id: string) => (await s.q<Loose>('SELECT status, claimed_by FROM pm.tasks WHERE id = $1', [id]))[0];
    const noSpec = await s.task('No spec', delta);
    const gated = await runTool(s.keys.alexa, s.alexa, 'start_task', { task_id: noSpec });
    const noSpecAfter = await taskState(noSpec);
    check('start_task: a task with no spec is 422 spec_gate_failed and stays as it was (todo, unclaimed)', gated?.status === 422 && gated?.error?.reason === 'spec_gate_failed'
      && gated?.error?.problems?.length === 3 && noSpecAfter.status === 'todo' && noSpecAfter.claimed_by === null, { gated, noSpecAfter });
    const cart = await specced('Cart');
    const startedCart = await runTool(s.keys.alexa, s.alexa, 'start_task', { task_id: cart });
    const cartAfter = await taskState(cart);
    check('start_task: claims the task and moves it to in_progress', startedCart?.ok === true && cartAfter.status === 'in_progress' && cartAfter.claimed_by === s.alexa, { startedCart, cartAfter });

    const firstTimer = await runTool(s.keys.alexa, s.alexa, 'task_timer', { action: 'start', task_id: cart });
    const dayEntry = firstTimer?.data?.entry?.id as string;
    check('task_timer: the first start of the day makes an entry linked to the task', firstTimer?.ok === true && firstTimer.data.joined === false && !!dayEntry, firstTimer);
    // It has run for two hours.
    await s.q(`UPDATE pm.project_time_entries SET start_time = now() - interval '2 hours',
      segments = jsonb_build_array(jsonb_build_object('start', to_char((now() - interval '2 hours') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'end', null)) WHERE id = $1`, [dayEntry]);
    const segmentsOf = async (id: string) => (await s.q<Loose>('SELECT segments, start_time, end_time, work_type, hourly_rate, billing_multiplier FROM pm.project_time_entries WHERE id = $1', [id]))[0];
    const runningRow = await segmentsOf(dayEntry);
    const iso = (ms: number) => new Date(ms).toISOString();
    const segStart = new Date(runningRow.segments[0].start).getTime();
    for (const [label, at] of [['before the running segment started', iso(segStart - 60_000)], ['in the future', iso(Date.now() + 3_600_000)]] as const) {
      const out = await runTool(s.keys.alexa, s.alexa, 'timer', { action: 'pause', project_id: delta, entry_id: dayEntry, worked_until: at });
      const still = await segmentsOf(dayEntry);
      check(`worked_until ${label} is refused and the timer keeps running unchanged`, out?.ok === false && out?.status === 400 && still.segments.at(-1).end === null
        && JSON.stringify(still.segments) === JSON.stringify(runningRow.segments), { out, still: still.segments });
    }
    const workedUntil = iso(segStart + 3_600_000);
    const paused = await runTool(s.keys.alexa, s.alexa, 'timer', { action: 'pause', project_id: delta, entry_id: dayEntry, worked_until: workedUntil.replace('Z', '+00:00') });
    const pausedRow = await segmentsOf(dayEntry);
    const billedMs = new Date(pausedRow.segments[0].end).getTime() - new Date(pausedRow.segments[0].start).getTime();
    check('worked_until: the pause ends the segment exactly then: one hour billed of the two the timer ran', paused?.ok === true && pausedRow.segments[0].end === workedUntil && billedMs === 3_600_000
      && pausedRow.end_time === null, { paused, segments: pausedRow.segments });

    const receipt = await specced('Receipt');
    await runTool(s.keys.alexa, s.alexa, 'start_task', { task_id: receipt });
    const joined = await runTool(s.keys.alexa, s.alexa, 'task_timer', { action: 'start', task_id: receipt });
    const deltaEntries = await s.q<Loose>('SELECT id, segments FROM pm.project_time_entries WHERE project_id = $1 AND member_id = $2 AND deleted_at IS NULL', [delta, s.alexa]);
    const dayLinks = (await s.q<{ task_id: string }>('SELECT task_id FROM pm.time_entry_tasks WHERE time_entry_id = $1', [dayEntry])).map((r) => r.task_id).sort();
    check('task_timer: the next task joins the day\'s entry: resumed, both tasks linked, no second entry', joined?.ok === true && joined.data.joined === true && joined.data.resumed === true
      && joined.data.entry?.id === dayEntry && deltaEntries.length === 1 && deltaEntries[0].segments.length === 2 && deltaEntries[0].segments[1].end === null
      && JSON.stringify(dayLinks) === JSON.stringify([cart, receipt].sort()), { joined, deltaEntries, dayLinks });

    const beforeUpdate = await segmentsOf(dayEntry);
    const updated = await runTool(s.keys.alexa, s.alexa, 'timer', { action: 'update', project_id: delta, entry_id: dayEntry, description: 'Cart and receipt' });
    const afterUpdate = await segmentsOf(dayEntry);
    const description = (await s.q<Loose>('SELECT description FROM pm.project_time_entries WHERE id = $1', [dayEntry]))[0].description;
    const keep = (row: Loose) => JSON.stringify([row.segments, row.start_time, row.end_time, row.work_type, row.hourly_rate, row.billing_multiplier]);
    check('timer update: the description changes; segments, times, work type and rate stay exactly as they were', updated?.ok === true && description === 'Cart and receipt'
      && keep(afterUpdate) === keep(beforeUpdate), { updated, beforeUpdate, afterUpdate });

    const commentsOf = async (id: string) => s.q<Loose>('SELECT text FROM pm.task_comments WHERE task_id = $1 AND deleted_at IS NULL', [id]);
    const early = await runTool(s.keys.alexa, s.alexa, 'hand_off_task', { task_id: cart, pr_url: 'https://github.com/o/r/pull/9' });
    check('hand_off_task: an unmet criterion is 422 criteria_unmet; still in_progress, no comment', early?.status === 422 && early?.error?.reason === 'criteria_unmet'
      && JSON.stringify(early?.error?.unmet) === JSON.stringify(['Cart works']) && (await taskState(cart)).status === 'in_progress' && (await commentsOf(cart)).length === 0, early);
    await s.q('UPDATE pm.task_acceptance_criteria SET satisfied = true WHERE task_id = $1', [cart]);
    const handed = await runTool(s.keys.alexa, s.alexa, 'hand_off_task', { task_id: cart, pr_url: 'https://github.com/o/r/pull/9', note: 'Cart done.' });
    const cartComments = await commentsOf(cart);
    check('hand_off_task: comments with the PR link, then in_review', handed?.ok === true && (await taskState(cart)).status === 'in_review'
      && cartComments.length === 1 && cartComments[0].text.includes('PR: https://github.com/o/r/pull/9') && cartComments[0].text.includes('Cart done.'), { handed, cartComments });
    const twice = await runTool(s.keys.alexa, s.alexa, 'hand_off_task', { task_id: cart, pr_url: 'https://github.com/o/r/pull/9', note: 'Cart done.' });
    check('hand_off_task: a second hand-off is 422 invalid_status and posts nothing', twice?.error?.reason === 'invalid_status' && (await commentsOf(cart)).length === 1, twice);
    const backToWork = await runTool(s.keys.alexa, s.alexa, 'start_task', { task_id: cart });
    check('start_task: in_review does not go back to work without a reentry_reason', backToWork?.error?.reason === 'spec_gate_failed' && (await taskState(cart)).status === 'in_review', backToWork);

    // A day's entry left paused on an earlier day is closed at its pause, and today's is new.
    const epsilon = (await s.q<{ id: string }>("INSERT INTO pm.projects (name, time_tracking_enabled, hourly_tracking, hourly_rate) VALUES ('Epsilon', true, true, 100) RETURNING id"))[0].id;
    await s.q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [epsilon, s.alexa]);
    const lamp = await specced('Lamp', epsilon);
    await s.q("UPDATE pm.tasks SET status = 'in_progress' WHERE id = $1", [lamp]);
    const oldStart = iso(Date.now() - 2 * 86_400_000);
    const oldEnd = iso(Date.now() - 2 * 86_400_000 + 3_600_000);
    const oldEntry = (await s.q<{ id: string }>(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, segments)
      VALUES ($1, $2, $3::timestamptz, jsonb_build_array(jsonb_build_object('start', $3::text, 'end', $4::text))) RETURNING id`, [epsilon, s.alexa, oldStart, oldEnd]))[0].id;
    const nextDay = await runTool(s.keys.alexa, s.alexa, 'task_timer', { action: 'start', task_id: lamp });
    const oldRow = (await s.q<Loose>('SELECT end_time FROM pm.project_time_entries WHERE id = $1', [oldEntry]))[0];
    check('task_timer: an entry paused on an earlier day is closed at its pause, and a new entry is made', nextDay?.ok === true && nextDay.data.closed_entry_id === oldEntry
      && nextDay.data.joined === false && nextDay.data.entry?.id !== oldEntry && new Date(oldRow.end_time).toISOString() === oldEnd, { nextDay, oldRow });

    nextServer.after = realAfter;

    // ── MCP and docs ─────────────────────────────────────────────────────
    const names = new Set(PM_TOOLS.map((tool) => tool.name));
    check('mcp: the billing tools are there', names.has('get_agent_billing') && names.has('set_agent_billing'));
    const claimTool = PM_TOOLS.find((t) => t.name === 'claim_task');
    check('mcp: claim_task takes instance_id', !!claimTool && claimTool.input.safeParse({ task_id: checkout, instance_id: 'w1' }).success);
    const docsData = readFileSync(join(__dirname, '..', 'src', 'app', 'api', 'docs', 'docs-data.ts'), 'utf8');
    check('docs: the billing routes and copies_limit_reached are documented', docsData.includes("path: '/api/v1/agents/:id/billing'") && docsData.includes('copies_limit_reached') && docsData.includes("name: 'max_copies'"));
  } finally {
    await server.close();
    await db.close();
  }

  console.log(`agent parallel billing: ${passed} passed, ${failures.length} failed`);
  if (failures.length) {
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
