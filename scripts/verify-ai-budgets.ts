/**
 * AI budgets, slice 1: set and see budgets, told at 80% and 100%
 * (20261206700000_ai_budgets.sql, lib/ai-prices.ts, lib/ai-budgets.ts,
 * lib/api/ai-budgets.ts), on PGlite with the full schema and a fake PostgREST:
 * - The migration runs twice on the schema before it and the database then
 *   matches schema.sql; its section is there, in order, mirroring the file.
 * - Previous code reads the same: pm.agent_limit_state and
 *   pm.agent_write_gate answer exactly as before while nothing is extended;
 *   an extension this month raises a monthly cap.
 * - The permission: Admins by default, once (a re-run never gives it back
 *   after a workspace removed it), Members not, grantable to one person;
 *   its module is agents.
 * - Grants: the tables are read only for members (RLS: managers read every
 *   budget; a person reads their own standing and their assistants', never
 *   someone else's); pm.agent_spend_by_model is the server's only.
 * - Pricing: provider/ stripped, case, the longest prefix, an unknown or
 *   missing model at the dearest row, a reported cost kept as is.
 * - pm.agent_spend_by_model over 12,000 usage rows sums to pm.agent_spend.
 * - Binding: role 50 + person 40 is 40; an agent's own budget stands apart;
 *   two assistants share their person's pool; a company agent has only its
 *   own; Owners and Guests have role budgets too; a role change counts at
 *   the next report.
 * - Thresholds: 79% tells nobody, 80% tells the person once (two checks at
 *   once tell once), 100% tells the person (naming who was told) and every
 *   manager once; managers are not told at 80%; a raise clears used up.
 * - Slice 2: at 100% the agents it covers stop before a turn (status, run
 *   start, task claim, chat claim: 402 ai_budget_used_up) while a running
 *   turn still writes; waiting chat is held, new chat held with one line per
 *   budget a month, the sweep and the event feed leave it; Extend (people
 *   with the permission only), Undo never below 0, next month fresh, and a
 *   company agent's own extension lifts its limits' hard stop.
 * - Routes: v1 GET/PUT/usage/mine and the session twins; an agent's key is
 *   refused setting (403 people_only); a Member without the permission is
 *   refused; the usage report route stores the standing.
 *
 *   npm run -s test:ai-budgets
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { actAs, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';
import { AI_PRICES, HIGHEST_PRICE, HIGHEST_PRO_PRICE, normalizeModel, priceFor, priceTokens } from '../src/lib/ai-prices';
import { isAgentCategory } from '../src/lib/notifications';
import { aiBudgetMonth, budgetState, extendStep, setAiBudgetSchema, sortUsage } from '../src/lib/ai-budgets';
import { aboutUsed, budgetAmount, budgetTargetName, bindingLabel, myBudgetLine, myBudgetPill, roleBudgetLine, usageCounts, usagePill, usd, usedThisMonth } from '../src/lib/ai-budgets-ui';
import { PERMISSION_MODULE } from '../src/lib/modules/registry';
import { PERMISSIONS, API_ENDPOINT_PERMISSIONS } from '../src/lib/access-control';
import { SPECIAL_POWERS } from '../src/lib/permission-grid';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };

const MIGRATION = '20261206700000_ai_budgets.sql';
const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');
const MIGRATION_SQL = readFileSync(join(MIGRATIONS_DIR, MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const SECTION = `-- AI BUDGETS (${MIGRATION})`;
const APP = 'https://pm.example.com';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const close = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

const q = (db: PGlite) => async <T = Loose>(sql: string, params: unknown[] = []) => {
  await db.exec('RESET ROLE');
  return (await db.query<T>(sql, params)).rows;
};

// ── Pure rules ───────────────────────────────────────────────────────────

function pureChecks() {
  check('prices: provider/ is stripped and case ignored', normalizeModel(' OpenAI/GPT-5.5-Codex ') === 'gpt-5.5-codex');
  check('prices: the longest prefix wins (gpt-5.4-mini over gpt-5.4)', priceFor('gpt-5.4-mini').input === 0.75 && priceFor('gpt-5.4').input === 2.5);
  check('prices: a codex id takes its family rate', priceFor('openai/gpt-5.5-codex').match === 'gpt-5.5' && priceFor('gpt-5.4-codex').match === 'gpt-5.4');
  check('prices: a dated Claude id matches its model', priceFor('anthropic/claude-opus-4-5-20251101').match === 'claude-opus-4-5' && priceFor('claude-opus-5-5').input === 4);
  check('prices: a prefix only matches at a boundary (gpt-5.9 is unknown, not gpt-5)', !priceFor('gpt-5.9').known && priceFor('gpt-5.9').output === HIGHEST_PRICE.output);
  check('prices: an unknown or missing model is priced at the dearest row', !priceFor(null).known && priceFor('').output === Math.max(...AI_PRICES.filter((p) => !p.pro).map((p) => p.output))
    && priceFor('mystery-model').input === HIGHEST_PRICE.input);
  check('prices: every listed model is priced by its own row, never a cheaper family\'s', AI_PRICES.every((row) => priceFor(row.match).match === row.match && priceFor(`${row.match}-2026-01-01`).match === row.match),
    AI_PRICES.filter((row) => priceFor(row.match).match !== row.match).map((row) => row.match));
  check('prices: a pro id never takes its family\'s rate (gpt-5.5-pro $30/$180, gpt-5-pro $15/$120)', priceFor('gpt-5.5-pro').output === 180 && priceFor('openai/gpt-5-pro-2025-10-06').input === 15
    && priceFor('gpt-5.5-pro').match === 'gpt-5.5-pro', priceFor('gpt-5.5-pro'));
  check('prices: a pro id not listed takes the dearest pro row', !priceFor('gpt-6-pro').known && priceFor('gpt-6-pro').output === HIGHEST_PRO_PRICE.output && HIGHEST_PRO_PRICE.output >= 180);
  check('prices: Claude Opus 4 and 4.1 at $15 in, $75 out', priceFor('claude-opus-4-1-20250805').input === 15 && priceFor('claude-opus-4-20250514').output === 75 && priceFor('claude-opus-4-5').input === 5);
  check('prices: tokens priced per million (1M in + 1M out + 1M cached of gpt-5.4 is $17.75)', close(priceTokens('gpt-5.4', 1e6, 1e6, 1e6), 17.75));
  check('prices: negative counts read as 0', priceTokens('gpt-5.4', -5, 0, 0) === 0);
  check('state: 79% under, 80% near, 100% used up, no limit under', budgetState(39.5, 50) === 'under' && budgetState(40, 50) === 'near' && budgetState(50, 50) === 'used_up' && budgetState(10, 0) === 'under');
  check('extend: 25% of the base rounded to $5, at least $5', extendStep(100) === 25 && extendStep(50) === 15 && extendStep(10) === 5 && extendStep(0) === 5 && extendStep(42) === 10);
  const month = aiBudgetMonth(new Date('2026-12-31T23:59:59Z'));
  check('month: UTC calendar month', month.start.toISOString() === '2026-12-01T00:00:00.000Z' && month.end.toISOString() === '2027-01-01T00:00:00.000Z');
  check('schema: a role budget names a role, a person budget a member_id', setAiBudgetSchema.safeParse({ scope: 'role', role: 'member', monthly_usd: 50 }).success
    && !setAiBudgetSchema.safeParse({ scope: 'role', monthly_usd: 50 }).success
    && !setAiBudgetSchema.safeParse({ scope: 'family', role: 'member', member_id: id(1), monthly_usd: 50 }).success
    && setAiBudgetSchema.safeParse({ scope: 'family', member_id: id(1), monthly_usd: 40.25 }).success
    && setAiBudgetSchema.safeParse({ scope: 'member', member_id: id(1), monthly_usd: null }).success
    && !setAiBudgetSchema.safeParse({ scope: 'member', member_id: id(1), monthly_usd: 0 }).success
    && !setAiBudgetSchema.safeParse({ scope: 'member', member_id: id(1), monthly_usd: 10.001 }).success);
  check('permission: agents.budgets is listed, an API scope, a special power, module agents', PERMISSIONS.includes('agents.budgets')
    && (API_ENDPOINT_PERMISSIONS as readonly string[]).includes('agents.budgets') && SPECIAL_POWERS.includes('agents.budgets') && PERMISSION_MODULE['agents.budgets'] === 'agents');
  check('no em dashes in the migration', !MIGRATION_SQL.includes(String.fromCharCode(0x2014)));

  uiChecks();
}

/** What the screens say (AI > Budgets, Your assistant): pure wording and order. */
function uiChecks() {
  check('ui: dollars are whole from $10, cents below, used never rounds up', usd(50) === '$50' && usd(41.97) === '$41' && usd(0.4) === '$0.40' && usd(3) === '$3' && usd(1250) === '$1,250' && usd(9.999) === '$9.99');
  check('ui: amounts always say about', aboutUsed(41.2, 50) === 'about $41 of $50' && aboutUsed(49.9, 50) === 'about $49 of $50');
  const near = { used_usd: 41.2, limit_usd: 50, percent: 0.824, state: 'near' as const, period_end: '2027-01-01T00:00:00.000Z' };
  check('ui: Your assistant line, with the day the month starts again (UTC)', myBudgetLine(near) === 'About $41 of $50 used this month. It starts again on Jan 1.', myBudgetLine(near));
  check('ui: Your assistant line in another month', myBudgetLine({ ...near, period_end: '2026-12-01T00:00:00Z' }).endsWith('It starts again on Dec 1.'));
  check('ui: Your assistant pill: near is waiting with its share, used up is a problem, under is none',
    JSON.stringify(myBudgetPill(near)) === JSON.stringify({ label: '82% used', tone: 'waiting' })
    && JSON.stringify(myBudgetPill({ ...near, percent: 0.8 })) === JSON.stringify({ label: '80% used', tone: 'waiting' })
    && JSON.stringify(myBudgetPill({ ...near, percent: 1.2, state: 'used_up' })) === JSON.stringify({ label: 'Budget used up', tone: 'problem' })
    && myBudgetPill({ ...near, percent: 0.5, state: 'under' }) === null);
  check('ui: This month pill: used up, near the limit, extended, else none',
    usagePill({ state: 'used_up', extended_usd: 0 })?.label === 'Used up' && usagePill({ state: 'used_up', extended_usd: 0 })?.tone === 'problem'
    && usagePill({ state: 'near', extended_usd: 10 })?.label === 'Near the limit' && usagePill({ state: 'near', extended_usd: 0 })?.tone === 'waiting'
    && usagePill({ state: 'under', extended_usd: 10 })?.label === 'Extended' && usagePill({ state: 'under', extended_usd: 10 })?.tone === 'info'
    && usagePill({ state: 'under', extended_usd: 0 }) === null);
  check('ui: the budget that applies, in words', bindingLabel({ binding: 'role', subject: { role: 'member' } }) === 'Role: Member'
    && bindingLabel({ binding: 'role', subject: { role: 'owner' } }) === 'Role: Owner' && bindingLabel({ binding: 'family', subject: { role: 'member' } }) === 'Own budget'
    && bindingLabel({ binding: 'member', subject: { role: 'agent' } }) === 'Own budget');
  check('ui: a role budget reads per person', roleBudgetLine('member', 50) === 'Members: $50 a month each' && roleBudgetLine('guest', null) === 'No budget');
  check('ui: a person is named with their assistants, never "family"', budgetTargetName({ name: 'Dana', kind: 'person', assistants: [{ name: 'Aria' }] }) === 'Dana, with Aria'
    && budgetTargetName({ name: 'Dana', kind: 'person', assistants: [{ name: 'Aria' }, { name: 'Bo' }] }) === 'Dana, with 2 assistants'
    && budgetTargetName({ name: 'Dana', kind: 'person', assistants: [] }) === 'Dana' && budgetTargetName({ name: 'Atlas', kind: 'agent', assistants: [] }) === 'Atlas');
  check('ui: an amount names its period', budgetAmount(40, 'month') === '$40 a month' && budgetAmount(5, 'day') === '$5 a day' && budgetAmount(20, 'week') === '$20 a week');
  const row = (name: string, used: number, limit: number, extra: Loose = {}) => ({
    subject: { id: name, kind: 'person', name, role: 'member', delegate_of: null, ...extra.subject }, used_usd: used, limit_usd: limit,
    percent: used / limit, state: budgetState(used, limit), ...extra.row,
  });
  const rows = [row('Bea', 10, 50), row('Al', 45, 50), row('Cy', 60, 50), row('Ann', 10, 50), row('Dee', 40, 50)];
  check('ui: This month is worst first (used up, near, then the highest share, then by name)',
    sortUsage(rows).map((r) => r.subject.name).join() === 'Cy,Al,Dee,Ann,Bea', sortUsage(rows).map((r) => r.subject.name));
  check('ui: counts near (not used up) and used up', JSON.stringify(usageCounts(rows)) === JSON.stringify({ near: 2, usedUp: 1 }), usageCounts(rows));
  // An assistant's own budget is part of its person's pool: counted once in the total.
  const pooled = [row('Dana', 30, 50), row('Aria', 20, 25, { subject: { kind: 'agent', role: 'agent', delegate_of: 'Dana' } }), row('Atlas', 5, 10, { subject: { kind: 'agent', role: 'agent' } })];
  check('ui: used this month counts an assistant inside its person once', close(usedThisMonth(pooled), 35), usedThisMonth(pooled));
}

// ── The migration ────────────────────────────────────────────────────────

async function migrationChecks() {
  const at = SCHEMA_SQL.indexOf(SECTION);
  const banner = SCHEMA_SQL.lastIndexOf('\n-- ====', at);
  const later = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql') && file > MIGRATION).sort();
  const following = [...SCHEMA_SQL.slice(at + SECTION.length).matchAll(/\n-- [A-Z][A-Z0-9 ]+ \((\d{14}_[a-z0-9_]+\.sql)\)/g)].map((m) => m[1]);
  check('schema.sql: the section is there, followed only by later migrations', at > 0 && banner > 0 && following.every((file) => later.includes(file)), following);
  check('schema.sql: the section mirrors the migration', SCHEMA_SQL.slice(at).includes(MIGRATION_SQL.trim()));

  const old = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, banner) });
  const run = q(old);
  try {
    // An agent with a monthly budget and usage, read by the functions before the migration.
    const agent = (await run<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Bolt', 'bolt@agents.example', 'agent') RETURNING id"))[0].id;
    await run("INSERT INTO pm.agent_limits (agent_id, budget_usd, budget_period, max_concurrent_runs) VALUES ($1, 10, 'month', 3)", [agent]);
    await run("INSERT INTO pm.agent_activities (agent_id, activity_type, title, metadata) VALUES ($1, 'usage.recorded', 'Usage', '{\"cost_usd\": 12, \"input_tokens\": 100, \"output_tokens\": 50, \"model\": \"gpt-5.4\"}')", [agent]);
    const state = async () => {
      const row = (await run<{ s: Loose }>('SELECT pm.agent_limit_state($1, true) AS s', [agent]))[0].s;
      await old.exec('RESET ROLE');
      await actAs(old, null);
      const gate = (await old.query<{ g: Loose }>('SELECT pm.agent_write_gate($1, false, 60) AS g', [agent])).rows[0].g;
      await old.exec('RESET ROLE');
      return JSON.stringify({ row, gate });
    };
    const before = await state();
    await old.exec(MIGRATION_SQL);
    await old.exec(MIGRATION_SQL);
    check('previous code: agent_limit_state and agent_write_gate answer the same with nothing extended', await state() === before, { before, after: await state() });
    check('permission: Admins get agents.budgets by default (app and api), Members do not', (await run("SELECT access_channel FROM pm.role_permissions WHERE role = 'admin' AND permission_key = 'agents.budgets' ORDER BY 1")).map((r: Loose) => r.access_channel).join() === 'api,app'
      && (await run("SELECT 1 FROM pm.role_permissions WHERE role = 'member' AND permission_key = 'agents.budgets'")).length === 0);
    check('permission: its module is agents', (await run("SELECT module_id FROM pm.permission_modules WHERE permission_key = 'agents.budgets'"))[0]?.module_id === 'agents');
    await run("DELETE FROM pm.role_permissions WHERE role = 'admin' AND permission_key = 'agents.budgets'");
    await old.exec(MIGRATION_SQL);
    check('permission: a re-run never gives Admins back what the workspace removed', (await run("SELECT 1 FROM pm.role_permissions WHERE role = 'admin' AND permission_key = 'agents.budgets'")).length === 0);
    await run("INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES ('admin', 'agents.budgets', 'app'), ('admin', 'agents.budgets', 'api')");

    // An extension this month raises the monthly cap.
    await run("INSERT INTO pm.ai_budget_periods (subject_id, period_start, period_end, base_usd, extended_usd, binding) VALUES ($1, date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC', now() + interval '40 days', 10, 5, 'member')", [agent]);
    const extended = (await run<{ s: Loose }>('SELECT pm.agent_limit_state($1, false) AS s', [agent]))[0].s;
    await actAs(old, null);
    const gate = (await old.query<{ g: Loose }>('SELECT pm.agent_write_gate($1, false, 60) AS g', [agent])).rows[0].g;
    await old.exec('RESET ROLE');
    check('extended: the cap is the budget plus this month\'s extension (15), and $12 spent is under it', Number(extended.limits.budget_usd) === 15 && gate.refused === null, { extended, gate });
    await run('DELETE FROM pm.ai_budget_periods');
    await run('DELETE FROM pm.agent_activities WHERE agent_id = $1', [agent]);
    await run('DELETE FROM pm.agent_limits WHERE agent_id = $1', [agent]);

    for (const file of later) await old.exec(readFileSync(join(MIGRATIONS_DIR, file), 'utf8'));
    const fresh = await createFullSchemaDatabase();
    try {
      const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(old));
      check('migration: run twice on the schema before it, the database matches schema.sql', diff.length === 0, diff.slice(0, 10));
    } finally {
      await fresh.close();
    }
  } finally {
    await old.close();
  }
}

// ── On one database: spend, binding, thresholds, grants, routes ─────────

let signedIn = { id: '', email: '' };

function standIn() {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname === '/auth/v1/user' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, created_at: '2026-11-25T00:00:00Z' }));
      return true;
    }
    return false;
  };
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
  const nextHeaders = createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> };
  nextHeaders.cookies = async () => store;
}

/** afterResponse work runs and is awaited through `pending`. */
const pending: Promise<unknown>[] = [];
function installAfter() {
  const nextServer = createRequire(__filename)('next/server') as { after: (work: () => unknown) => void };
  nextServer.after = (work) => { pending.push(Promise.resolve().then(work).catch((error) => console.error(error))); };
}
const settle = async () => { while (pending.length) await pending.shift(); };

async function main() {
  pureChecks();
  await migrationChecks();

  const db = await createFullSchemaDatabase();
  const run = q(db);
  await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
  await run('UPDATE pm.workspace_modules SET enabled = true');

  let n = 100;
  const member = async (name: string, role: string, extra: { delegateOf?: string; login?: boolean } = {}) => {
    n++;
    const memberId = (await run<{ id: string }>('INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ($1, $2, $3, $4) RETURNING id',
      [name, `${name.toLowerCase().replace(/\W/g, '')}${n}@agency.example`, role, extra.delegateOf ?? null]))[0].id;
    let login = { id: '', email: '' };
    if (extra.login) {
      login = { id: id(n), email: `${name.toLowerCase().replace(/\W/g, '')}@login.example` };
      await run('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [login.id, login.email]);
      await run('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [login.id, memberId]);
    }
    return { id: memberId, login };
  };
  const olivia = await member('Olivia', 'owner', { login: true });
  const adam = await member('Adam', 'admin', { login: true });
  const dana = await member('Dana', 'member', { login: true });
  const ezra = await member('Ezra', 'member', { login: true });
  const gil = await member('Gil', 'guest', { login: true });
  const aria = await member('Aria', 'agent', { delegateOf: dana.id });
  const ash = await member('Ash', 'agent', { delegateOf: dana.id });
  const echo = await member('Echo', 'agent', { delegateOf: ezra.id });
  const oak = await member('Oak', 'agent', { delegateOf: olivia.id });
  await member('Gem', 'agent', { delegateOf: gil.id }); // Gil's assistant, so Gil has a standing
  const bolt = await member('Bolt', 'agent');
  await run('INSERT INTO pm.agent_owners (agent_id, member_id) VALUES ($1, $2)', [bolt.id, adam.id]);

  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await run(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await run(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const usage = async (agentId: string, extra: Record<string, unknown>) => {
    await run("INSERT INTO pm.agent_activities (agent_id, activity_type, title, metadata) VALUES ($1, 'usage.recorded', 'Usage', $2)", [agentId, JSON.stringify(extra)]);
  };
  /** $x of usage at a known cost. */
  const spend = (agentId: string, usd: number) => usage(agentId, { cost_usd: usd, input_tokens: 10, output_tokens: 10, model: 'gpt-5.4' });

  // strictColumns: a column the table lacks answers 42703 as PostgREST does, so every read and write here runs against the real schema.
  const server = await startFakePostgrest(db, { handle: standIn(), strictColumns: true });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: APP,
  });
  installSession(server.url);
  installAfter();
  const service = createClient(server.url, 'fake-service-key', { auth: { persistSession: false }, db: { schema: 'pm' } }) as unknown as SupabaseClient;
  try {
    const lib = await import('../src/lib/api/ai-budgets');
    const accessOf = (role: string) => ({ role, status: 'active' } as never);
    // Budget notices: a person's (ai_budgets, the bell) and a company agent's (agent_budget, the AI Agents home).
    const notices = async (userId: string) => run<{ title: string; message: string; link: string; category: string; agent: boolean }>(
      "SELECT title, message, link, category, pm.notification_is_agent(category) AS agent FROM pm.team_member_notifications WHERE user_id = $1 AND category IN ('ai_budgets', 'agent_budget') AND title NOT LIKE '%spent its budget%' ORDER BY created_at", [userId]);
    const allNotices = async () => Number((await run<{ c: string }>("SELECT count(*) AS c FROM pm.team_member_notifications WHERE category IN ('ai_budgets', 'agent_budget')"))[0].c);
    const period = async (subjectId: string) => (await run('SELECT * FROM pm.ai_budget_periods WHERE subject_id = $1', [subjectId]))[0] ?? null;

    // ── Spend by model equals agent_spend, over 12,000 rows ──
    await run(`INSERT INTO pm.agent_activities (agent_id, activity_type, title, metadata)
      SELECT $1, 'usage.recorded', 'Usage', jsonb_build_object(
        'cost_usd', CASE WHEN i % 3 = 0 THEN 0.01 ELSE 0 END,
        'input_tokens', 100 + i % 7, 'output_tokens', 20 + i % 5, 'cached_tokens', i % 11,
        'model', CASE WHEN i % 2 = 0 THEN 'GPT-5.4' ELSE 'claude-opus-5-5' END)
      FROM generate_series(1, 12000) AS i`, [bolt.id]);
    const { start, end } = aiBudgetMonth();
    await actAs(db, null);
    const byModel = (await db.query<Loose>('SELECT * FROM pm.agent_spend_by_model($1, $2, $3)', [start.toISOString(), end.toISOString(), [bolt.id]])).rows;
    const total = (await db.query<Loose>('SELECT * FROM pm.agent_spend($1, $2, $3)', [start.toISOString(), end.toISOString(), [bolt.id]])).rows[0];
    await db.exec('RESET ROLE');
    const sum = (field: string) => byModel.reduce((acc, row) => acc + Number(row[field]), 0);
    check('spend by model: costs sum to agent_spend over 12,000 rows', close(sum('known_usd'), Number(total.spent_usd)) && Number(total.spent_usd) === 40, { known: sum('known_usd'), total });
    check('spend by model: unpriced tokens sum to agent_spend\'s unpriced_tokens', sum('tin') + sum('tout') + sum('tcached') === Number(total.unpriced_tokens), { byModel, total });
    check('spend by model: one row per lowercased model', byModel.length === 2 && byModel.some((row) => row.model === 'gpt-5.4'), byModel);
    const used = await lib.usedByAgent(service, [bolt.id], start, end);
    const expected = byModel.reduce((acc, row) => acc + Number(row.known_usd) + priceTokens(row.model, Number(row.tin), Number(row.tout), Number(row.tcached)), 0);
    check('used: reported costs plus priced tokens', close(used.get(bolt.id) ?? -1, expected) && (used.get(bolt.id) ?? 0) > 40, { used: used.get(bolt.id), expected });
    await run("DELETE FROM pm.agent_activities WHERE agent_id = $1", [bolt.id]);

    // ── Grants ──
    await actAs(db, dana.login.id);
    let refused = '';
    try { await db.query('SELECT * FROM pm.agent_spend_by_model(now() - interval \'1 day\', now(), NULL)'); } catch (error) { refused = (error as Error).message; }
    await db.exec('RESET ROLE');
    check('grants: a member cannot call agent_spend_by_model', /permission denied/i.test(refused), refused);
    await actAs(db, adam.login.id);
    let insertRefused = '';
    try { await db.query("INSERT INTO pm.ai_budgets (scope, role, monthly_usd) VALUES ('role', 'guest', 5)"); } catch (error) { insertRefused = (error as Error).message; }
    await db.exec('RESET ROLE');
    check('grants: even a manager cannot write budgets from the browser', /permission denied/i.test(insertRefused), insertRefused);

    // ── Setting budgets through the lib (as the routes do) ──
    const as = (who: { id: string }, role: string) => ({ memberId: who.id, access: accessOf(role) });
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'role', role: 'member', monthly_usd: 50 });
    await lib.setAiBudget(service, as(olivia, 'owner'), { scope: 'family', member_id: dana.id, monthly_usd: 40 });
    let agentRefusal = '';
    try { await lib.setAiBudget(service, as(bolt, 'agent'), { scope: 'member', member_id: bolt.id, monthly_usd: 1000 }); } catch (error) { agentRefusal = (error as Loose).details?.reason; }
    check('set: an agent never sets a budget (people_only), not even its own', agentRefusal === 'people_only', agentRefusal);
    let notAgent = '';
    try { await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'member', member_id: dana.id, monthly_usd: 10 }); } catch (error) { notAgent = (error as Loose).details?.reason; }
    let notPerson = '';
    try { await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'family', member_id: aria.id, monthly_usd: 10 }); } catch (error) { notPerson = (error as Loose).details?.reason; }
    check('set: an agent budget names an agent, a person budget a person', notAgent === 'not_an_agent' && notPerson === 'not_a_person', { notAgent, notPerson });

    // ── Binding ──
    await spend(aria.id, 10);
    await spend(ash.id, 10);
    await lib.evaluateAiBudgets(service, aria.id);
    let dRow = await period(dana.id);
    check('binding: role 50 and person 40 apply; 40 binds, the two assistants share it ($20 used)', dRow?.binding === 'family' && Number(dRow.base_usd) === 40 && close(Number(dRow.used_usd), 20), dRow);
    check('binding: at 50% nobody is told', (await allNotices()) === 0);
    await lib.setAiBudget(service, as(olivia, 'owner'), { scope: 'member', member_id: aria.id, monthly_usd: 100 });
    check('binding: an assistant\'s own budget stands apart from its person\'s', (await period(aria.id))?.binding === 'member' && Number((await period(aria.id)).base_usd) === 100 && close(Number((await period(aria.id)).used_usd), 10));
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'role', role: 'admin', monthly_usd: 5 });
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'member', member_id: bolt.id, monthly_usd: 20 });
    check('binding: a company agent has only its own budget (role budgets cover people)', (await period(bolt.id))?.binding === 'member');
    // A token budget per week shares budget_period: a monthly AI budget would quietly make it monthly.
    const weekly = await member('Wren', 'agent');
    await run("INSERT INTO pm.agent_limits (agent_id, budget_tokens, budget_period) VALUES ($1, 500000, 'week')", [weekly.id]);
    let tokenPeriod: Loose = null;
    try { await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'member', member_id: weekly.id, monthly_usd: 20 }); } catch (error) { tokenPeriod = error; }
    const wren = (await run('SELECT budget_usd, budget_tokens, budget_period FROM pm.agent_limits WHERE agent_id = $1', [weekly.id]))[0];
    check('set: an agent with a weekly token budget is refused a monthly AI budget (422 token_budget_period), nothing changed',
      tokenPeriod?.statusCode === 422 && tokenPeriod?.details?.reason === 'token_budget_period' && wren.budget_period === 'week' && wren.budget_usd === null, { error: tokenPeriod?.details, wren });
    // Undo after Remove sends the removed budget's own period: a weekly one comes back weekly, its token budget untouched.
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'member', member_id: weekly.id, monthly_usd: 15, budget_period: 'week' });
    const restored = (await run('SELECT budget_usd, budget_tokens, budget_period FROM pm.agent_limits WHERE agent_id = $1', [weekly.id]))[0];
    check('set: budget_period week restores a weekly agent budget beside its weekly token budget',
      Number(restored.budget_usd) === 15 && restored.budget_period === 'week' && Number(restored.budget_tokens) === 500000, restored);
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'member', member_id: weekly.id, monthly_usd: null });
    check('set: budget_period is refused on a role or person budget',
      !setAiBudgetSchema.safeParse({ scope: 'role', role: 'member', monthly_usd: 5, budget_period: 'week' }).success
      && setAiBudgetSchema.safeParse({ scope: 'member', member_id: weekly.id, monthly_usd: 5, budget_period: 'week' }).success);
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'role', role: 'owner', monthly_usd: 30 });
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'role', role: 'guest', monthly_usd: 10 });
    check('binding: Owners and Guests have role budgets too', (await period(olivia.id))?.binding === 'role' && Number((await period(olivia.id)).base_usd) === 30
      && Number((await period(gil.id))?.base_usd) === 10, { olivia: await period(olivia.id), gil: await period(gil.id) });
    check('binding: a person without a budget that applies has no standing (Ezra is a Member: 50)', Number((await period(ezra.id))?.base_usd) === 50);
    // A role change counts at the next report.
    await run("UPDATE pm.team_members SET role = 'guest' WHERE id = $1", [ezra.id]);
    await spend(echo.id, 1);
    await lib.evaluateAiBudgets(service, echo.id);
    check('binding: a role change counts at the next report (Ezra now a Guest: 10)', Number((await period(ezra.id))?.base_usd) === 10, await period(ezra.id));
    check('binding: at 10% of the Guests\' budget nobody is told', (await notices(ezra.id)).length === 0);
    await run("UPDATE pm.team_members SET role = 'member' WHERE id = $1", [ezra.id]);
    await lib.evaluateAiBudgets(service, echo.id);

    // ── Thresholds ──
    await spend(aria.id, 11.6); // $31.60 of $40: 79%
    await lib.evaluateAiBudgets(service, aria.id);
    check('79%: nobody is told', (await notices(dana.id)).length === 0 && (await period(dana.id)).warned_at === null);
    await spend(ash.id, 0.4); // $32 of $40: 80%
    await Promise.all([lib.evaluateAiBudgets(service, aria.id), lib.evaluateAiBudgets(service, ash.id)]);
    const warned = await notices(dana.id);
    check('80%: the person is told once, even with two checks at once', warned.length === 1 && /80%/.test(warned[0].title) && /About \$32\.00 of \$40\.00/.test(warned[0].message), warned);
    check('80%: managers are not told', (await notices(adam.id)).length === 0 && (await notices(olivia.id)).filter((x) => /Dana/.test(x.title)).length === 0);
    await lib.evaluateAiBudgets(service, aria.id);
    check('80%: a later check tells nobody again', (await notices(dana.id)).length === 1);
    await spend(ash.id, 8); // $40 of $40
    await Promise.all([lib.evaluateAiBudgets(service, aria.id), lib.evaluateAiBudgets(service, ash.id)]);
    dRow = await period(dana.id);
    const danaNotices = await notices(dana.id);
    const adamNotices = (await notices(adam.id)).filter((x) => /Dana/.test(x.title));
    const oliviaNotices = (await notices(olivia.id)).filter((x) => /Dana/.test(x.title));
    check('100%: reached once, and who was told is whoever set the budget while they manage budgets (Olivia)', dRow.reached_at !== null && dRow.told_member_id === olivia.id, dRow);
    check('100%: the person reads the dead end naming who was told', danaNotices.some((x) => x.title === 'This month\'s AI budget is used up' && /Olivia has been told/.test(x.message)), danaNotices);
    check('100%: every manager is told once ("Dana\'s AI budget is used up")', adamNotices.length === 1 && oliviaNotices.length === 1
      && adamNotices[0].title === 'Dana\'s AI budget is used up' && adamNotices[0].link === `/ai?tab=budgets&subject=${dana.id}`, { adamNotices, oliviaNotices });
    await lib.evaluateAiBudgets(service, aria.id);
    check('100%: a later check tells nobody again', (await notices(adam.id)).filter((x) => /Dana/.test(x.title)).length === 1);
    // A raise brings it back under: used up clears.
    await lib.setAiBudget(service, as(olivia, 'owner'), { scope: 'family', member_id: dana.id, monthly_usd: 45 });
    check('raise: role 50 and person 45, 45 binds; under 100% reached_at clears', (await period(dana.id)).reached_at === null && Number((await period(dana.id)).base_usd) === 45, await period(dana.id));
    // Who was told: whoever set it no longer manages budgets, so the earliest Owner.
    await run("UPDATE pm.ai_budgets SET updated_by = $1 WHERE scope = 'role' AND role = 'owner'", [ezra.id]);
    await spend(oak.id, 30);
    await lib.evaluateAiBudgets(service, oak.id);
    check('told: whoever set it does not manage budgets, so the earliest active Owner', (await period(olivia.id)).told_member_id === olivia.id, await period(olivia.id));
    const oliviaOwn = await notices(olivia.id);
    check('100%: a manager whose own budget runs out is told where to extend it, not the dead end', oliviaOwn.some((x) => x.title === 'This month\'s AI budget is used up' && /Extend it on AI > Budgets\./.test(x.message)), oliviaOwn);
    // A company agent: its owners are told, and its limits' alert is claimed so they hear once.
    await spend(bolt.id, 20);
    await lib.evaluateAiBudgets(service, bolt.id);
    const boltOwner = (await notices(adam.id)).filter((x) => /Bolt/.test(x.title));
    const alerted = (await run('SELECT budget_alerted_period FROM pm.agent_limits WHERE agent_id = $1', [bolt.id]))[0]?.budget_alerted_period;
    check('company agent: its owner is told once, and its limits\' alert for the period is claimed', boltOwner.length === 1 && /Bolt's AI budget/.test(boltOwner[0].title) && !!alerted, { boltOwner, alerted });
    // Where each lands: a company agent's budget with its other agent notices (AI Agents home), a person's in their bell.
    const danaOwn = await notices(dana.id);
    const adamAboutDana = (await notices(adam.id)).filter((x) => /Dana/.test(x.title));
    check('landing: a company agent\'s budget notice is an agent notice (agent_budget), as its limits\' own', boltOwner.every((x) => x.category === 'agent_budget' && x.agent === true) && isAgentCategory('agent_budget'), boltOwner);
    check('landing: a person\'s own budget notices, and managers\' notices about a person, go to the bell', danaOwn.length > 0 && [...danaOwn, ...adamAboutDana, ...oliviaOwn].every((x) => x.category === 'ai_budgets' && x.agent === false) && !isAgentCategory('ai_budgets'),
      { danaOwn, adamAboutDana });

    // ── RLS ──
    const read = async (login: string, table: string) => {
      await actAs(db, login);
      const rows = (await db.query<Loose>(`SELECT * FROM pm.${table}`)).rows;
      await db.exec('RESET ROLE');
      return rows;
    };
    const danaSees = (await read(dana.login.id, 'ai_budget_periods')).map((row: Loose) => row.subject_id);
    check('rls: a person reads their own standing and their assistants\', never someone else\'s', danaSees.includes(dana.id) && danaSees.includes(aria.id) && !danaSees.includes(ezra.id) && !danaSees.includes(bolt.id), { danaSees, all: await run('SELECT subject_id, binding FROM pm.ai_budget_periods'), aria: aria.id, dana: dana.id });
    check('rls: a person without the permission reads no budgets', (await read(dana.login.id, 'ai_budgets')).length === 0);
    check('rls: a manager reads every budget and standing', (await read(adam.login.id, 'ai_budgets')).length >= 4 && (await read(adam.login.id, 'ai_budget_periods')).some((row: Loose) => row.subject_id === ezra.id));
    // Grantable to one person.
    await run("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.budgets', 'app', 'allow')", [ezra.id]);
    check('permission: granted to one Member, they read every budget', (await read(ezra.login.id, 'ai_budgets')).length >= 4);
    await run("DELETE FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = 'agents.budgets'", [ezra.id]);

    // ── Routes ──
    const v1Budgets = await import('../src/app/api/v1/ai-budgets/route');
    const v1Usage = await import('../src/app/api/v1/ai-budgets/usage/route');
    const v1Mine = await import('../src/app/api/v1/ai-budgets/mine/route');
    const wsBudgets = await import('../src/app/api/workspace/ai-budgets/route');
    const wsUsage = await import('../src/app/api/workspace/ai-budgets/usage/route');
    const wsMine = await import('../src/app/api/workspace/ai-budgets/mine/route');
    const activities = await import('../src/app/api/v1/agent-activities/route');
    const v1 = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string, body?: unknown): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      }), { params: Promise.resolve({}) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const session = async (handler: (request: Request) => Promise<Response>, method: string, path: string, login: { id: string; email: string }, body?: unknown): Promise<Answer> => {
      signedIn = login;
      const response = await handler(new Request(`${APP}${path}`, {
        method, headers: { 'content-type': 'application/json', origin: APP }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }));
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const keys = {
      adam: await key(adam.id, ['agents.budgets', 'tasks.read']),
      dana: await key(dana.id, ['tasks.read']),
      // A company agent with no limits of its own (Bolt's budget is used up: its writes answer 402 first).
      nova: await key((await member('Nova', 'agent')).id, ['agents.budgets', 'tasks.read']),
      aria: await key(aria.id, ['tasks.read', 'agent_activity.write']),
    };
    const listed = await v1(v1Budgets.GET, 'GET', '/api/v1/ai-budgets', keys.adam);
    await run("UPDATE pm.team_members SET avatar = 'https://pm.example.com/bolt.png' WHERE id = $1", [bolt.id]);
    const withAvatar = await v1(v1Budgets.GET, 'GET', '/api/v1/ai-budgets', keys.adam);
    check('v1 GET: an agent\'s picture is read from team_members.avatar', withAvatar.body?.data?.agents?.find((a: Loose) => a.target.id === bolt.id)?.target.avatar_url === 'https://pm.example.com/bolt.png', withAvatar.body);
    check('v1 GET: roles, people and agents', listed.status === 200 && listed.body.data.roles.some((r: Loose) => r.target.role === 'member' && r.monthly_usd === 50 && r.target.name === 'Members')
      && listed.body.data.people.some((p: Loose) => p.target.id === dana.id && p.target.assistants.length === 2) && listed.body.data.agents.some((a: Loose) => a.target.id === bolt.id), listed.body);
    const noPermission = await v1(v1Budgets.GET, 'GET', '/api/v1/ai-budgets', keys.dana);
    check('v1 GET: a key without agents.budgets is refused', noPermission.status === 403, noPermission.body);
    const agentPut = await v1(v1Budgets.PUT, 'PUT', '/api/v1/ai-budgets', keys.nova, { scope: 'member', member_id: bolt.id, monthly_usd: 1000 });
    check('v1 PUT: an agent\'s key is refused (people_only), even holding the permission', agentPut.status === 403 && reason(agentPut) === 'people_only', agentPut.body);
    const put = await v1(v1Budgets.PUT, 'PUT', '/api/v1/ai-budgets', keys.adam, { scope: 'role', role: 'guest', monthly_usd: 12 });
    check('v1 PUT: a manager sets a role budget', put.status === 200 && put.body.data.monthly_usd === 12 && put.body.data.updated_by?.id === adam.id, put.body);
    const usageAnswer = await v1(v1Usage.GET, 'GET', '/api/v1/ai-budgets/usage?state=used_up', keys.adam);
    check('v1 usage: used up only, worst first, about', usageAnswer.status === 200 && usageAnswer.body.data.length >= 1 && usageAnswer.body.data.every((r: Loose) => r.state === 'used_up' && r.about === true)
      && usageAnswer.body.meta.total === usageAnswer.body.data.length, usageAnswer.body);
    const allUsage = await v1(v1Usage.GET, 'GET', '/api/v1/ai-budgets/usage', keys.adam);
    const percents = (allUsage.body.data as Loose[]).map((r) => r.percent);
    check('v1 usage: worst first', percents.every((p, i) => i === 0 || percents[i - 1] >= p), percents);
    const bad = await v1(v1Usage.GET, 'GET', '/api/v1/ai-budgets/usage?state=over', keys.adam);
    check('v1 usage: an unknown state is 400', bad.status === 400, bad.body);
    const mineAgent = await v1(v1Mine.GET, 'GET', '/api/v1/ai-budgets/mine', keys.aria);
    check('v1 mine: an assistant reads its own and its person\'s', mineAgent.status === 200 && mineAgent.body.data.kind === 'agent'
      && mineAgent.body.data.budgets.length === 2 && mineAgent.body.data.budget?.subject.id === dana.id, mineAgent.body);
    const mineDana = await v1(v1Mine.GET, 'GET', '/api/v1/ai-budgets/mine', keys.dana);
    check('v1 mine: a person reads theirs without the permission', mineDana.status === 200 && mineDana.body.data.budget?.subject.id === dana.id && mineDana.body.data.budget.limit_usd === 45, mineDana.body);

    const wsList = await session(wsBudgets.GET, 'GET', '/api/workspace/ai-budgets', adam.login);
    check('session GET: a manager reads the budgets', wsList.status === 200 && wsList.body.data.migration_pending === false && wsList.body.data.roles.length >= 3, wsList.body);
    const wsRefused = await session(wsBudgets.GET, 'GET', '/api/workspace/ai-budgets', dana.login);
    check('session GET: a Member without the permission is refused', wsRefused.status === 403 && wsRefused.body?.error?.details?.needs === 'agents.budgets', wsRefused.body);
    const wsPutRefused = await session(wsBudgets.PUT, 'PUT', '/api/workspace/ai-budgets', dana.login, { scope: 'family', member_id: dana.id, monthly_usd: 1000 });
    check('session PUT: a Member cannot raise their own budget', wsPutRefused.status === 403, wsPutRefused.body);
    const wsPut = await session(wsBudgets.PUT, 'PUT', '/api/workspace/ai-budgets', adam.login, { scope: 'role', role: 'guest', monthly_usd: null });
    check('session PUT: removing a budget answers monthly_usd null', wsPut.status === 200 && wsPut.body.data.monthly_usd === null, wsPut.body);
    await settle();
    const trail = await run<Loose>("SELECT team_member_id, before_snapshot, after_snapshot FROM pm.api_audit_log WHERE endpoint = '/api/workspace/ai-budgets' ORDER BY timestamp DESC LIMIT 1");
    check('session PUT: audited as the v1 PUT is (who, before and after)', trail[0]?.team_member_id === adam.id && Number(trail[0]?.before_snapshot?.monthly_usd) === 12 && trail[0]?.after_snapshot?.monthly_usd === null, trail);
    check('session PUT: removing the Guests\' budget drops Gil\'s standing', (await period(gil.id)) === null);
    const wsUsageAnswer = await session(wsUsage.GET, 'GET', `/api/workspace/ai-budgets/usage?member_id=${dana.id}`, adam.login);
    check('session usage: member_id keeps the person and their assistants\' own', wsUsageAnswer.status === 200
      && wsUsageAnswer.body.data.rows.every((r: Loose) => r.subject.id === dana.id || r.subject.delegate_of === dana.id) && wsUsageAnswer.body.data.rows.length === 2, wsUsageAnswer.body);
    const wsMineAnswer = await session(wsMine.GET, 'GET', '/api/workspace/ai-budgets/mine', ezra.login);
    check('session mine: a person reads their own', wsMineAnswer.status === 200 && wsMineAnswer.body.data.budget?.subject.id === ezra.id, wsMineAnswer.body);

    // The usage report route stores the standing after it answers.
    await run('DELETE FROM pm.ai_budget_periods WHERE subject_id = $1', [ezra.id]);
    const reported = await v1(activities.POST, 'POST', '/api/v1/agent-activities', await key(echo.id, ['agent_activity.write']), {
      activity_type: 'usage.recorded',
      payload: { source_usage_id: `u-${randomUUID()}`, input_tokens: 1000000, output_tokens: 100000, model: 'gpt-5.4', cost_usd: 0, recorded_at: new Date().toISOString() },
    });
    await settle();
    check('report: a usage report stores the person\'s standing after it answers', reported.status < 300 && (await period(ezra.id)) !== null, { reported: reported.body, row: await period(ezra.id) });
    check('report: tokens with no cost are priced (about)', Number((await period(ezra.id))?.used_usd) > 1, await period(ezra.id));

    // ── Slice 2: stopped at 100%, held chat, extend ──
    const chatLib = await import('../src/lib/chat/app');
    const inboundLib = await import('../src/lib/chat/inbound');
    const { statesOf } = await import('../src/lib/api/assistant');
    const { loadAgentStatus } = await import('../src/lib/api/agent-status');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { sweepUnansweredChat } = await import('../src/lib/chat/unanswered');
    const { chatWait } = await import('../src/lib/chat/app-chat');
    const { HOLD_WORDS } = await import('../src/lib/assistant');
    const { enforceRunStart } = await import('../src/lib/api/agent-limits');
    const v1Extend = await import('../src/app/api/v1/ai-budgets/extend/route');
    const wsExtend = await import('../src/app/api/workspace/ai-budgets/extend/route');
    const runsRoute = await import('../src/app/api/v1/agents/runs/route');
    const taskClaimRoute = await import('../src/app/api/v1/tasks/[id]/claim/route');
    const chatClaimRoute = await import('../src/app/api/v1/chat/messages/[id]/claim/route');
    const eventsRoute = await import('../src/app/api/v1/events/route');
    const v1p = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string, params: Record<string, string>, body?: unknown): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: JSON.stringify(body ?? {}) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const details = (answer: Answer) => answer.body?.error?.details ?? {};
    const statusOf = async (messageId: string) => (await run<{ status: string; handled_at: string | null }>('SELECT status, handled_at FROM pm.chat_messages WHERE id = $1', [messageId]))[0];
    await run('UPDATE pm.business_settings SET assistants_enabled = true');

    const pia = await member('Pia', 'member', { login: true });
    const pax = await member('Pax', 'agent', { delegateOf: pia.id });
    const paxKey = await key(pax.id, ['tasks.read', 'tasks.manage_assigned', 'projects.read', 'agent_activity.write', 'notifications.manage_own']);
    const piaPerson = { id: pia.id, access: (await resolveMemberAccess(service, pia.id))!, channel: 'app' as const };
    const adamPerson = { id: adam.id, access: (await resolveMemberAccess(service, adam.id))!, channel: 'app' as const };
    await lib.setAiBudget(service, as(olivia, 'owner'), { scope: 'family', member_id: pia.id, monthly_usd: 10 });

    const first = await chatLib.sendAppMessage(service, piaPerson, { agent_id: pax.id, text: 'Draft the weekly note', client_id: randomUUID() });
    const working = await chatLib.sendAppMessage(service, piaPerson, { agent_id: pax.id, text: 'And the summary', client_id: randomUUID() });
    // Picked up in a turn already running: a live claim.
    await run("UPDATE pm.chat_messages SET claimed_at = now(), claim_expires_at = now() + interval '10 minutes' WHERE id = $1", [working.message.id]);
    check('before 100%: chat goes to the assistant', first.delivery === 'sent' && working.delivery === 'sent', { first, working });
    await spend(pax.id, 10);
    await lib.evaluateAiBudgets(service, pax.id);
    const firstRow = await statusOf(first.message.id);
    check('100%: chat waiting for the assistant, not picked up, is held', firstRow.status === 'unrouted' && firstRow.handled_at === null, firstRow);
    check('100%: chat a running turn holds (live claim) is left with it', (await statusOf(working.message.id)).status !== 'unrouted', await statusOf(working.message.id));

    // ── Before a turn ──
    const before = await loadAgentStatus(service, pax.id);
    check('before a turn: can_start_work false, skip_reason ai_budget_used_up, ai_budget used up (about)', before.can_start_work === false && before.skip_reason === 'ai_budget_used_up'
      && before.ai_budget?.state === 'used_up' && before.ai_budget.limit_usd === 10 && before.ai_budget.about === true && before.ai_budget.period_end === end.toISOString(), before);
    const runStart = await v1p(runsRoute.POST, 'POST', '/api/v1/agents/runs', paxKey, {}, { title: 'Weekly note' });
    check('run start: 402 ai_budget_used_up with scope, limit, used, period_end and who was told', runStart.status === 402 && reason(runStart) === 'ai_budget_used_up'
      && details(runStart).scope === 'family' && details(runStart).limit_usd === 10 && details(runStart).used_usd >= 10 && details(runStart).period_end === end.toISOString()
      && details(runStart).told?.id === olivia.id && details(runStart).told?.name === 'Olivia', runStart.body);
    const projectId = (await run<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Budget work') RETURNING id"))[0].id;
    // A personal assistant reaches what its person reaches.
    await run('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [projectId, pax.id, pia.id]);
    const taskId = (await run<{ id: string }>("INSERT INTO pm.tasks (project_id, title, status, ai_readiness) VALUES ($1, 'Weekly note', 'todo', 'ai_ready') RETURNING id", [projectId]))[0].id;
    await run('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [taskId, pax.id]);
    const taskClaim = await v1p(taskClaimRoute.POST, 'POST', `/api/v1/tasks/${taskId}/claim`, paxKey, { id: taskId }, {});
    check('task claim: 402 ai_budget_used_up, nothing claimed', taskClaim.status === 402 && reason(taskClaim) === 'ai_budget_used_up'
      && (await run('SELECT claimed_by FROM pm.tasks WHERE id = $1', [taskId]))[0].claimed_by === null, taskClaim.body);
    const chatClaim = await v1p(chatClaimRoute.POST, 'POST', `/api/v1/chat/messages/${first.message.id}/claim`, paxKey, { id: first.message.id }, {});
    check('chat claim: 402 ai_budget_used_up', chatClaim.status === 402 && reason(chatClaim) === 'ai_budget_used_up', chatClaim.body);
    const midTurn = await v1(activities.POST, 'POST', '/api/v1/agent-activities', paxKey, {
      activity_type: 'usage.recorded', payload: { source_usage_id: `u-${randomUUID()}`, input_tokens: 10, output_tokens: 10, model: 'gpt-5.4', cost_usd: 0.01, recorded_at: new Date().toISOString() },
    });
    await settle();
    check('running turn: its writes still go through (a usage report)', midTurn.status < 300, midTurn.body);

    // ── Holds and notices ──
    const held = await chatLib.sendAppMessage(service, piaPerson, { agent_id: pax.id, text: 'Are you there?', client_id: randomUUID() });
    const heldAgain = await chatLib.sendAppMessage(service, piaPerson, { agent_id: pax.id, text: 'Hello?', client_id: randomUUID() });
    check('held: a new message is held, the line names who was told', held.delivery === 'held' && heldAgain.delivery === 'held'
      && held.notice === 'This month\'s AI budget is used up. Olivia has been told.', { held, heldAgain });
    const lines = await run<{ c: string }>("SELECT count(*) AS c FROM pm.chat_messages WHERE direction = 'outbound' AND member_id = $1 AND agent_id = $2 AND text LIKE 'This month%'", [pia.id, pax.id]);
    check('held: one line per budget per month, however many messages', Number(lines[0].c) === 1, lines);
    const paxRow = (await run('SELECT * FROM pm.team_members WHERE id = $1', [pax.id]))[0];
    const paxState = (await statesOf(service, [paxRow])).get(pax.id);
    check('state: on hold, budget_used_up, with the budget that stops it', paxState?.state === 'on_hold' && paxState.reason === 'budget_used_up' && paxState.budget?.subject_id === pia.id
      && HOLD_WORDS.budget_used_up.owner === 'Budget used up.', paxState);
    const piaChats = await chatLib.listAppChats(service, piaPerson);
    const paxChat = piaChats.chats.find((c) => c.agent.id === pax.id)?.agent;
    check('app chat: the agent reads AI budget used up, with the line, no Extend for a Member, $5 one tap', paxChat?.state === 'on_hold' && paxChat.state_words === 'AI budget used up'
      && paxChat.budget?.line === 'This month\'s AI budget is used up. Olivia has been told.' && paxChat.budget.can_extend === false && paxChat.budget.extend_step_usd === 5 && paxChat.budget.subject_id === pia.id, paxChat);
    const forAdam = paxState?.budget ? chatLib.budgetWaitOf(paxState.budget, { name: 'Pax', kind: 'assistant' }, adamPerson) : null;
    const forOlivia = paxState?.budget ? chatLib.budgetWaitOf(paxState.budget, { name: 'Pax', kind: 'assistant' }, { ...adamPerson, id: olivia.id }) : null;
    check('wait: a manager may extend; who was told is left out when it is the reader', forAdam?.can_extend === true && forOlivia?.line === 'This month\'s AI budget is used up.', { forAdam, forOlivia });
    const wait = paxChat ? chatWait({ messages: [{ from: 'me', status: 'waiting', hold: 'held', at: new Date().toISOString() }], working: false, agent: paxChat, now: Date.now() }) : null;
    check('wait: under a held message, away for the budget', wait?.kind === 'away' && wait.why === 'budget', wait);

    // The unanswered sweep and the event feed leave held budget chat alone.
    await run("UPDATE pm.chat_messages SET created_at = now() - interval '10 minutes' WHERE agent_id = $1 AND direction = 'inbound'", [pax.id]);
    await sweepUnansweredChat(service);
    const afterSweep = await Promise.all([first.message.id, held.message.id].map(statusOf));
    check('sweep: held budget chat is never marked unanswered', afterSweep.every((row) => row.status === 'unrouted'), afterSweep);
    const events = await v1p(eventsRoute.GET, 'GET', '/api/v1/events?types=chat.message', paxKey, {});
    check('events: the agent polling does not release held budget chat', events.status === 200 && (await statusOf(held.message.id)).status === 'unrouted', { status: events.status, body: events.body, row: await statusOf(held.message.id) });
    check('deliverHeldChat sends nothing while the budget stops it', (await inboundLib.deliverHeldChat(service, pax.id)) === 0);

    // ── Extend ──
    const extendBody = { subject_id: pia.id, amount_usd: 5 };
    const byAgent = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.nova, extendBody);
    check('extend: an agent\'s key is refused (people_only), even holding the permission', byAgent.status === 403 && reason(byAgent) === 'people_only', byAgent.body);
    const byMemberKey = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.dana, extendBody);
    const byMember = await session(wsExtend.POST, 'POST', '/api/workspace/ai-budgets/extend', dana.login, extendBody);
    check('extend: a Member without the permission is refused (key and app)', byMemberKey.status === 403 && byMember.status === 403, { byMemberKey: byMemberKey.body, byMember: byMember.body });
    const zero = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.adam, { subject_id: pia.id, amount_usd: 0 });
    const tooMuch = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.adam, { subject_id: pia.id, amount_usd: 100000.01 });
    check('extend: 0 and past 100,000 are refused', zero.status >= 400 && zero.status < 500 && tooMuch.status >= 400 && tooMuch.status < 500, { zero: zero.body, tooMuch: tooMuch.body });
    const extended = await session(wsExtend.POST, 'POST', '/api/workspace/ai-budgets/extend', adam.login, extendBody);
    await settle();
    check('extend: +$5 this month, back under 100%, reached cleared', extended.status === 200 && extended.body.data.extended_usd === 5 && extended.body.data.limit_usd === 15
      && extended.body.data.reached_at === null && extended.body.data.state !== 'used_up' && extended.body.data.extend_step_usd === 5, extended.body);
    const released = await Promise.all([first.message.id, held.message.id, heldAgain.message.id].map(statusOf));
    check('extend: held chat goes to the assistant', released.every((row) => row.status === 'pending' || row.status === 'notified'), released);
    check('extend: the person is told "Your AI budget was extended. Pax is back."', (await notices(pia.id)).some((x) => x.message === 'Your AI budget was extended. Pax is back.'), await notices(pia.id));
    check('extend: the assistant may start work again', (await loadAgentStatus(service, pax.id)).can_start_work === true && !(await lib.aiBudgetStopOf(service, pax.id)));
    const extendTrail = await run<Loose>("SELECT team_member_id, before_snapshot, after_snapshot FROM pm.api_audit_log WHERE endpoint = '/api/workspace/ai-budgets/extend' ORDER BY timestamp DESC LIMIT 1");
    check('extend: audited (who, what was added before and after)', extendTrail[0]?.team_member_id === adam.id && Number(extendTrail[0]?.before_snapshot?.extended_usd) === 0
      && extendTrail[0]?.after_snapshot?.extended_usd === 5, extendTrail);
    // Every notice anyone has about Pia's budget, as it stands before the Undo.
    const piaNotices = async () => run<Loose>("SELECT user_id, title, message, created_at::text AS at, is_read FROM pm.team_member_notifications WHERE entity_id = $1 ORDER BY user_id, created_at", [pia.id]);
    const beforeUndo = JSON.stringify(await piaNotices());
    const undo = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.adam, { subject_id: pia.id, amount_usd: -5 });
    const belowZero = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.adam, { subject_id: pia.id, amount_usd: -5 });
    check('undo: takes it back to 0, never below (422 below_zero)', undo.status === 200 && undo.body.data.extended_usd === 0 && belowZero.status === 422 && reason(belowZero) === 'below_zero'
      && Number((await period(pia.id)).extended_usd) === 0, { undo: undo.body, belowZero: belowZero.body });
    check('undo: used up again, it stops again', !!(await lib.aiBudgetStopOf(service, pax.id)) && (await period(pia.id)).reached_at !== null);
    check('undo: used up again the same month tells nobody a second time (the person or managers)', JSON.stringify(await piaNotices()) === beforeUndo, { before: JSON.parse(beforeUndo), after: await piaNotices() });
    // Held again; then Pax is paused on its agent page: an extension sends it nothing until it is back.
    const whilePaused = await chatLib.sendAppMessage(service, piaPerson, { agent_id: pax.id, text: 'Still there?', client_id: randomUUID() });
    await run('UPDATE pm.team_members SET agent_paused_at = now() WHERE id = $1', [pax.id]);
    await lib.extendAiBudget(service, as(adam, 'admin'), { subject_id: pia.id, amount_usd: 5 });
    check('extend: an assistant paused for another reason keeps what was held', whilePaused.delivery === 'held' && (await statusOf(whilePaused.message.id)).status === 'unrouted', { whilePaused, row: await statusOf(whilePaused.message.id) });
    await run('UPDATE pm.team_members SET agent_paused_at = NULL WHERE id = $1', [pax.id]);
    await lib.extendAiBudget(service, as(adam, 'admin'), { subject_id: pia.id, amount_usd: -5 });
    const noBudget = await v1(v1Extend.POST, 'POST', '/api/v1/ai-budgets/extend', keys.adam, { subject_id: gil.id, amount_usd: 5 });
    check('extend: someone no budget applies to is 422 no_budget', noBudget.status === 422 && reason(noBudget) === 'no_budget', noBudget.body);
    await lib.extendAiBudget(service, as(adam, 'admin'), { subject_id: pia.id, amount_usd: 5 });
    // Next month starts from the monthly amount: what was added lasted this month.
    const nextMonth = new Date(end.getTime() + 24 * 3600_000);
    await lib.evaluateAiBudgetsFor(service, { personIds: [pia.id] }, nextMonth);
    const nextRow = (await run<Loose>('SELECT extended_usd, reached_at FROM pm.ai_budget_periods WHERE subject_id = $1 AND period_start = $2', [pia.id, end.toISOString()]))[0];
    check('next month: fresh, nothing added, nothing stopped', nextRow && Number(nextRow.extended_usd) === 0 && nextRow.reached_at === null
      && (await lib.aiBudgetStopsOf(service, [{ id: pax.id, delegate_of: pia.id }], nextMonth)).size === 0 && Number((await period(pia.id)).extended_usd) === 5, nextRow);
    await run('DELETE FROM pm.ai_budget_periods WHERE period_start >= $1', [end.toISOString()]);

    // ── A company agent's own budget: held the same way, and extending it lifts its limits' hard stop ──
    const cog = await member('Cog', 'agent');
    // Past its first minutes: one still starting holds chat for that reason instead.
    await run("UPDATE pm.team_members SET created_at = now() - interval '1 day' WHERE id = $1", [cog.id]);
    await run('INSERT INTO pm.agent_owners (agent_id, member_id) VALUES ($1, $2)', [cog.id, adam.id]);
    await lib.setAiBudget(service, as(adam, 'admin'), { scope: 'member', member_id: cog.id, monthly_usd: 5 });
    await spend(cog.id, 5);
    await lib.evaluateAiBudgets(service, cog.id);
    let hardStop: Loose = null;
    try { await enforceRunStart(service, cog.id); } catch (error) { hardStop = error; }
    const cogStop = await lib.aiBudgetStopOf(service, cog.id);
    check('company agent: used up, its limits\' hard stop and the budget stop both apply', hardStop?.details?.reason === 'budget_exceeded' && cogStop?.scope === 'member', { hardStop: hardStop?.details, cogStop });
    const cogRow = (await run('SELECT * FROM pm.team_members WHERE id = $1', [cog.id]))[0];
    const cogState = (await statesOf(service, [cogRow])).get(cog.id);
    const cogWords = cogStop ? await inboundLib.budgetHoldWords(service, cogStop, { agentName: 'Cog', company: true, readerId: dana.id }) : '';
    const cogManager = cogStop ? await inboundLib.budgetHoldWords(service, cogStop, { agentName: 'Cog', company: true, readerId: olivia.id, appUrl: APP }) : '';
    check('company agent: on hold for its budget, "Cog\'s AI budget for this month is used up. Adam has been told."', cogState?.reason === 'budget_used_up'
      && cogWords === 'Cog\'s AI budget for this month is used up. Adam has been told.', { cogState, cogWords });
    check('company agent: in a chat app a manager also gets where to extend it', cogManager.includes(`${APP}/ai?tab=budgets&subject=${cog.id}`) && cogManager.startsWith('Cog\'s AI budget'), cogManager);
    await lib.extendAiBudget(service, as(adam, 'admin'), { subject_id: cog.id, amount_usd: 5 });
    let afterExtend: Loose = null;
    try { await enforceRunStart(service, cog.id); } catch (error) { afterExtend = error; }
    check('company agent: extending its own budget lifts its limits\' hard stop too', afterExtend === null && !(await lib.aiBudgetStopOf(service, cog.id)), afterExtend?.details);
    // Held chat for a company agent goes first when the next message reaches it (Cog has no key, so the extension itself sent nothing).
    await run(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.act_for', 'api', 'allow')`, [cog.id]);
    const danaPerson = { id: dana.id, access: (await resolveMemberAccess(service, dana.id))!, channel: 'app' as const };
    await lib.extendAiBudget(service, as(adam, 'admin'), { subject_id: cog.id, amount_usd: -5 });
    const cogHeld = await chatLib.sendAppMessage(service, danaPerson, { agent_id: cog.id, text: 'Report please', client_id: randomUUID() });
    await lib.extendAiBudget(service, as(adam, 'admin'), { subject_id: cog.id, amount_usd: 5 });
    const cogStill = (await statusOf(cogHeld.message.id)).status;
    const cogNext = await chatLib.sendAppMessage(service, danaPerson, { agent_id: cog.id, text: 'And the numbers', client_id: randomUUID() });
    check('company agent: held while used up, sent first when the next message reaches it', cogHeld.delivery === 'held' && cogStill === 'unrouted' && cogNext.delivery === 'sent'
      && ['pending', 'notified'].includes((await statusOf(cogHeld.message.id)).status), { cogHeld: cogHeld.delivery, cogStill, cogNext: cogNext.delivery, row: await statusOf(cogHeld.message.id) });
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`ai-budgets: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`ai-budgets: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
