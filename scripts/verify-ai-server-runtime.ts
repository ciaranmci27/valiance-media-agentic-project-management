/**
 * The AI server runtime (20261205100000_ai_server_runtime.sql, lib/api/ai-server.ts):
 *
 * - The migration is schema.sql's last section, word for word, upgrades
 *   the schema before it to the same database, runs twice, and keeps every
 *   key and agent as it was (flags off).
 * - The AI server key: made only by an Owner, carrying exactly
 *   agents.host, assistants.provision and the agent templates' scopes,
 *   never an admin power; it serves every assistant and runtime agent.
 * - Through the real v1 routes (withApi over a fake PostgREST on PGlite):
 *   it lists and collects keys for assistants and runtime-hosted company
 *   agents only; a hand-hosted company agent is never listed (404); a
 *   second collect is 409 key_exists, rotate works (both doors), rotating
 *   with no key is 409 no_key; retired and paused agents are flagged and
 *   a retired one is refused; its host feed covers runtime agents.
 * - The heartbeat is stored and read back (REST and MCP); only the AI
 *   server key sends one. Its model and model_hold are stored and read
 *   back; a new model, or a new hold, tells the Owners once, however often
 *   it is repeated (20261212500000_runtime_model.sql).
 * - An agent's own model (runtime_model): an Owner sets it for an agent
 *   the AI server runs, the agents list carries it as model, null clears
 *   it; before the migration the list, the beat and the PATCH still answer.
 * - The agents.host-alone rule still holds for every ordinary host key,
 *   even one that also carries assistants.provision; the AI server key
 *   reaches nothing else and never acts for anyone.
 * - Hiring with runtime_hosted stores it (refused with create_key), and
 *   the database keeps it to company agents.
 * - X-Act-For on the MCP HTTP request: a valid pass works, a forged,
 *   expired or another agent's pass is refused.
 * - The generated compose.yml and .env carry the key, the address and the
 *   provider and no other secret.
 *
 *   npm run -s test:ai-server-runtime
 */
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { PGlite } from '@electric-sql/pglite';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { applyMigrationsFrom, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';
import { settle } from './lib/after-work';

const MIGRATION = '20261205100000_ai_server_runtime.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const BANNER = `\n-- ============================================================\n-- AI SERVER RUNTIME (${MIGRATION})\n-- ============================================================\n`;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };

const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function migrationChecks() {
  const at = SCHEMA_SQL.indexOf(BANNER);
  const next = SCHEMA_SQL.indexOf('\n-- ============================================================\n-- ', at + BANNER.length);
  // Found by its banner: later migrations add their own sections after it.
  check('schema.sql: its section is the migration, word for word', at > 0 && SCHEMA_SQL.slice(at + BANNER.length, next < 0 ? undefined : next).trim() === MIGRATION_SQL.trim());
  check('migration: no em or en dash', !MIGRATION_SQL.includes(String.fromCharCode(0x2013)) && !MIGRATION_SQL.includes(String.fromCharCode(0x2014)));
  const old = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, at) });
  await old.exec('RESET ROLE');
  const owner = (await old.query<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Old', 'old@example.com', 'owner') RETURNING id")).rows[0].id;
  const agent = (await old.query<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Bot', 'bot@example.com', 'agent') RETURNING id")).rows[0].id;
  const key = (await old.query<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
    VALUES ('Server', 'pk_live', 'h', $1, ARRAY['agents.host'], 'scoped') RETURNING id`, [owner])).rows[0].id;
  await applyMigrationsFrom(old, MIGRATION);
  await applyMigrationsFrom(old, MIGRATION);
  const keyRow = (await old.query<Loose>('SELECT ai_server, host_all_runtime_agents FROM pm.api_keys WHERE id = $1', [key])).rows[0];
  const agentRow = (await old.query<Loose>('SELECT runtime_hosted, runtime_key_scopes FROM pm.team_members WHERE id = $1', [agent])).rows[0];
  check('upgrade: keys and agents keep what they did (flags off), and it runs twice', keyRow.ai_server === false && keyRow.host_all_runtime_agents === false
    && agentRow.runtime_hosted === false && agentRow.runtime_key_scopes === null, { keyRow, agentRow });
  const fresh = await createFullSchemaDatabase();
  const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(old));
  check('upgrade: the migration, run on the schema before it, matches schema.sql', diff.length === 0, diff.slice(0, 10));
  await old.close();
  await fresh.close();
}

const MODEL_MIGRATION = '20261212500000_runtime_model.sql';
const MODEL_MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MODEL_MIGRATION), 'utf8').replace(/\r\n/g, '\n');
const MODEL_BANNER = `\n-- ============================================================\n-- AI SERVER MODEL (${MODEL_MIGRATION})\n-- ============================================================\n`;

async function modelMigrationChecks() {
  const at = SCHEMA_SQL.indexOf(MODEL_BANNER);
  const next = SCHEMA_SQL.indexOf('\n-- ============================================================\n-- ', at + MODEL_BANNER.length);
  check('model migration: schema.sql holds it word for word', at > 0 && SCHEMA_SQL.slice(at + MODEL_BANNER.length, next < 0 ? undefined : next).trim() === MODEL_MIGRATION_SQL.trim());
  check('model migration: no em or en dash', !MODEL_MIGRATION_SQL.includes(String.fromCharCode(0x2013)) && !MODEL_MIGRATION_SQL.includes(String.fromCharCode(0x2014)));
  const old = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, at) });
  await old.exec('RESET ROLE');
  const agent = (await old.query<{ id: string }>("INSERT INTO pm.team_members (name, email, role) VALUES ('Bot', 'bot@example.com', 'agent') RETURNING id")).rows[0].id;
  await applyMigrationsFrom(old, MODEL_MIGRATION);
  const kept = (await old.query<Loose>('SELECT runtime_model FROM pm.team_members WHERE id = $1', [agent])).rows[0];
  check('model migration: every agent follows the AI server (runtime_model null), and it runs twice', kept?.runtime_model === null, kept);
  let refused = '';
  try { await old.query("UPDATE pm.team_members SET runtime_model = 'gpt 5; drop' WHERE id = $1", [agent]); } catch (error) { refused = String(error); }
  await old.query("UPDATE pm.team_members SET runtime_model = 'openai/gpt-5.5:latest' WHERE id = $1", [agent]);
  check('model migration: runtime_model takes only a model id', /team_members_runtime_model_check/.test(refused), refused);
  const fresh = await createFullSchemaDatabase();
  const diff = diffSnapshots(await pmSnapshot(fresh), await pmSnapshot(old));
  check('model migration: run on the schema before it, it matches schema.sql', diff.length === 0, diff.slice(0, 10));
  await old.close();
  await fresh.close();
}

/** Supabase Auth as hiring uses it: a login made for a new agent. */
function authStandIn(db: PGlite) {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname !== '/auth/v1/admin/users' || request.method !== 'POST') return false;
    const text = await new Promise<string>((resolve) => {
      let raw = '';
      request.on('data', (chunk) => (raw += chunk));
      request.on('end', () => resolve(raw));
    });
    const body = JSON.parse(text || '{}');
    const id = randomUUID();
    await db.exec('RESET ROLE');
    await db.query('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [id, String(body.email).toLowerCase()]);
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ id, aud: 'authenticated', role: 'authenticated', email: body.email, user_metadata: body.user_metadata ?? {}, app_metadata: {}, created_at: '2026-12-04T00:00:00Z' }));
    return true;
  };
}

async function main() {
  await migrationChecks();
  await modelMigrationChecks();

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
  const admin = await member('Adam', 'admin');
  const morgan = await member('Morgan', 'member');
  const agentRow = async (name: string, extra: { delegateOf?: string; runtime?: boolean; template?: string } = {}) =>
    (await q<{ id: string }>(`INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template, runtime_hosted, agent_template_key)
      VALUES ($1, $2, 'agent', $3, $4, $5, $6) RETURNING id`, [name, `${name.toLowerCase()}@example.com`, extra.delegateOf ?? null, extra.delegateOf ? 'personal-assistant' : null,
      extra.runtime ?? false, extra.template ?? null]))[0].id;
  const keyRows = new Map<string, string>();
  const key = async (memberId: string, scopes: string[], extra = '', maker: string | null = null, ageDays = 0) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    const id = (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, created_by_key_id, created_at)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped', $4, now() - make_interval(days => $5)) RETURNING id`, [sha(secret), memberId, scopes, maker, ageDays]))[0].id;
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    if (extra) await q(`UPDATE pm.api_keys SET ${extra} WHERE id = $1`, [id]);
    keyRows.set(secret, id);
    return secret;
  };
  await q('UPDATE pm.business_settings SET assistants_enabled = true');

  // strictColumns: a column the table lacks answers 42703, as PostgREST does (the pre-migration checks rely on it).
  const handle = authStandIn(db);
  let requests = 0;
  let roleReads = 0;
  let moduleReads = 0;
  const server = await startFakePostgrest(db, { handle: (request, response, url) => {
    requests++;
    if (url.pathname.endsWith('/role_permissions') && url.searchParams.get('role') === 'eq.agent') roleReads++;
    if (url.pathname.endsWith('/workspace_modules')) moduleReads++;
    return handle(request, response, url);
  }, strictColumns: true });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
  try {
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { makeAiServerKey } = await import('../src/lib/api/ai-server');
    const { AGENT_TEMPLATES } = await import('../src/lib/agent-templates');
    const { AI_SERVER_KEY_NEVER, RUNTIME_PROVIDERS, liveChecks, runtimeComposeFile, runtimeEnvFile, runtimeCommands } = await import('../src/lib/ai-server');
    const { accessAllows } = await import('../src/lib/api/access');
    const { API_ENDPOINT_PERMISSION_SET } = await import('../src/lib/access-control');
    const service = createPmClient(server.url, 'fake-service-key');

    const agentsRoute = await import('../src/app/api/v1/ai-server/agents/route');
    const keyRoute = await import('../src/app/api/v1/ai-server/agents/[id]/key/route');
    const rotateRoute = await import('../src/app/api/v1/ai-server/agents/[id]/key/rotate/route');
    const heartbeatRoute = await import('../src/app/api/v1/ai-server/heartbeat/route');
    const statusRoute = await import('../src/app/api/v1/ai-server/status/route');
    const assistantsRoute = await import('../src/app/api/v1/assistants/route');
    const tasksRoute = await import('../src/app/api/v1/tasks/route');
    const eventsRoute = await import('../src/app/api/v1/events/route');
    const msgClaim = await import('../src/app/api/v1/chat/messages/[id]/claim/route');
    const hireRoute = await import('../src/app/api/v1/agents/hire/route');
    const mcpRoute = await import('../src/app/api/mcp/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, params: Record<string, string>, apiKey: string, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never);
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;

    // ── The key ─────────────────────────────────────────────────────────
    const ownerAccess = (await resolveMemberAccess(service, owner))!;
    const adminAccess = (await resolveMemberAccess(service, admin))!;
    let refused: Loose = null;
    try { await makeAiServerKey(service, adminAccess, admin); } catch (error) { refused = error; }
    check('key: an Admin cannot make the AI server key (owner_only)', (refused as Loose)?.details?.reason === 'owner_only', refused);
    const made = await makeAiServerKey(service, ownerAccess, owner);
    const never = new Set<string>(AI_SERVER_KEY_NEVER);
    const expected = [...new Set(['agents.host', 'assistants.provision', ...AGENT_TEMPLATES.flatMap((t) => t.scopes ?? [])])]
      .filter((s) => !never.has(s) && API_ENDPOINT_PERMISSION_SET.has(s as never) && accessAllows(ownerAccess, s as never, 'api')).sort();
    check('key: it carries exactly agents.host, assistants.provision and the templates\' scopes the Owner holds', JSON.stringify(made.scopes) === JSON.stringify(expected), { got: made.scopes, expected });
    check('key: never an admin power', made.scopes.every((s) => !never.has(s)) && !made.scopes.includes('api_keys.manage_all'), made.scopes);
    const stored = (await q<Loose>('SELECT ai_server, host_all_assistants, host_all_runtime_agents, expires_at, created_by_key_id FROM pm.api_keys WHERE id = $1', [made.key.id]))[0];
    check('key: marked as the AI server key, serving every assistant and runtime agent, no end date', stored.ai_server === true && stored.host_all_assistants === true
      && stored.host_all_runtime_agents === true && stored.expires_at === null, stored);
    const ai = made.secret;
    const aiId = made.key.id as string;

    // ── Agents ──────────────────────────────────────────────────────────
    const template = AGENT_TEMPLATES.find((t) => t.key !== 'personal-assistant' && (t.scopes ?? []).length > 0)!;
    const assistant = await agentRow('Ashley', { delegateOf: morgan });
    const runner = await agentRow('Rita', { runtime: true, template: template.key });
    const handHosted = await agentRow('Hank', { template: template.key });
    const retiree = await agentRow('Remy', { runtime: true, template: template.key });
    const pausedOne = await agentRow('Paula', { runtime: true, template: template.key });
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT m, key, 'api', 'allow' FROM unnest($1::uuid[]) AS m, unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [[runner, retiree, pausedOne, handHosted], template.scopes]);
    await q("SELECT set_config('pm.agent_retire', $1, false)", [retiree]);
    await q("UPDATE pm.team_members SET retired_at = now(), status = 'suspended' WHERE id = $1", [retiree]);
    await q("SELECT set_config('pm.agent_retire', '', false)");
    await q('UPDATE pm.team_members SET agent_paused_at = now() WHERE id = $1', [pausedOne]);

    const list = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const ids = (list.body?.data ?? []).map((a: Loose) => a.id) as string[];
    const byId = new Map((list.body?.data ?? []).map((a: Loose) => [a.id, a]));
    check('list: assistants and runtime-hosted company agents, never a hand-hosted one', list.status === 200 && ids.includes(assistant) && ids.includes(runner) && !ids.includes(handHosted), list.body);
    check('list: kind, name, paused, retired, needs_key and expires_at on each row', (byId.get(assistant) as Loose)?.kind === 'personal' && (byId.get(runner) as Loose)?.kind === 'company'
      && (byId.get(runner) as Loose)?.needs_key === true && 'expires_at' in ((byId.get(runner) as Loose) ?? {}) && (byId.get(runner) as Loose)?.paused === false, list.body);
    check('list: a retired agent says retired and needs no key', (byId.get(retiree) as Loose)?.retired === true && (byId.get(retiree) as Loose)?.needs_key === false, byId.get(retiree));
    check('list: a paused agent says paused', (byId.get(pausedOne) as Loose)?.paused === true, byId.get(pausedOne));
    const needing = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents?needs_key=true', {}, ai);
    check('list: needs_key=true leaves out the retired', needing.status === 200 && !needing.body.data.some((a: Loose) => a.id === retiree) && needing.body.data.some((a: Loose) => a.id === runner), needing.body);

    const collect = (id: string, body?: unknown) => call(keyRoute.POST, 'POST', `/api/v1/ai-server/agents/${id}/key`, { id }, ai, body);
    const first = await collect(runner);
    check('collect: a runtime company agent\'s key, once, with its template\'s scopes and the secret', first.status === 201 && typeof first.body.data.secret === 'string'
      && Array.isArray(first.body.data.left_out) && template.scopes.every((s) => first.body.data.key.scopes.includes(s)), first.body);
    const keyRow = (await q<Loose>('SELECT created_by_key_id, team_member_id FROM pm.api_keys WHERE id = $1', [first.body?.data?.key?.id]))[0];
    check('collect: the key records the AI server key', keyRow?.created_by_key_id === aiId && keyRow?.team_member_id === runner, keyRow);
    const second = await collect(runner);
    check('collect: a second collect is 409 key_exists', second.status === 409 && reason(second) === 'key_exists', second.body);
    const rotated = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${runner}/key/rotate`, { id: runner }, ai, { overlap_hours: 0 });
    check('rotate: the rotate route replaces it, the old key ends at once with overlap 0', rotated.status === 201 && rotated.body.data.replaced_key_id === first.body?.data?.key?.id
      && typeof rotated.body.data.secret === 'string' && new Date(rotated.body.data.old_key_expires_at).getTime() <= Date.now() + 1000, rotated.body);
    const viaBody = await collect(runner, { rotate: true });
    check('rotate: rotate: true on the key route does the same', viaBody.status === 201 && viaBody.body.data.replaced_key_id === rotated.body?.data?.key?.id, viaBody.body);
    const afterRotate = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const runnerAfter = afterRotate.body.data.find((a: Loose) => a.id === runner);
    const successor = (await q<Loose>('SELECT expires_at FROM pm.api_keys WHERE id = $1', [viaBody.body?.data?.key?.id]))[0];
    const inOverlap = (await q<Loose>('SELECT expires_at FROM pm.api_keys WHERE id = $1', [rotated.body?.data?.key?.id]))[0];
    check('rotate: during the overlap, expires_at is the successor\'s, never the replaced key\'s', !!runnerAfter && inOverlap?.expires_at !== null
      && (runnerAfter.expires_at === null ? successor?.expires_at === null : new Date(runnerAfter.expires_at).getTime() === new Date(successor?.expires_at).getTime())
      && new Date(runnerAfter.expires_at ?? 0).getTime() !== new Date(inOverlap?.expires_at).getTime(), { runnerAfter, successor, inOverlap });
    // A newer independent key must never become the server's renewal target.
    const pair = await agentRow('Pair', { runtime: true });
    const issuedId = keyRows.get(await key(pair, ['tasks.read'], "expires_at = now() + interval '5 days'", aiId))!;
    const separateId = keyRows.get(await key(pair, ['projects.read'], "expires_at = now() + interval '10 days'"))!;
    const pairRoster = (await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai)).body.data.find((a: Loose) => a.id === pair);
    const pairExpiry = (await q<Loose>('SELECT expires_at FROM pm.api_keys WHERE id = $1', [issuedId]))[0].expires_at;
    check('list: expiry belongs to the server connection even with a newer independent key', new Date(pairRoster.expires_at).getTime() === new Date(pairExpiry).getTime());
    const pairRotate = await collect(pair, { rotate: true });
    const pairNext = await collect(pair, { rotate: true });
    check('rotate: the server renews its own connection, following the successor through overlap',
      pairRotate.status === 201 && pairRotate.body.data.replaced_key_id === issuedId && pairNext.status === 201
      && pairNext.body.data.replaced_key_id === pairRotate.body.data.key.id && pairNext.body.data.key.scopes.join() === 'tasks.read'
      && !(await q('SELECT id FROM pm.api_keys WHERE rotated_from = $1', [separateId])).length);
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE team_member_id = $1 AND created_by_key_id = $2', [pair, aiId]);
    const manualTakeover = await collect(pair, { rotate: true });
    check('rotate: losing the server key never transfers a remaining independent one', manualTakeover.status === 409 && reason(manualTakeover) === 'manual_connection'
      && !(await q('SELECT id FROM pm.api_keys WHERE rotated_from = $1', [separateId])).length);
    await key(pair, ['tasks.read'], '', aiId);
    await key(pair, ['projects.read'], '', aiId);
    const ambiguous = await collect(pair, { rotate: true });
    check('rotate: ambiguous server lineages are refused', ambiguous.status === 409 && reason(ambiguous) === 'multiple_live_keys');
    const reform = await agentRow('Reform', { runtime: true });
    await q('UPDATE pm.team_members SET runtime_key_scopes = $2 WHERE id = $1', [reform, ['tasks.read', 'projects.read']]);
    const replacedKey = keyRows.get(await key(reform, ['tasks.read', 'projects.read'], '', aiId))!;
    const latest = (await collect(reform, { rotate: true })).body.data.key.id;
    await q('UPDATE pm.api_keys SET scopes = $2 WHERE id = $1', [latest, ['tasks.read']]);
    await q('UPDATE pm.api_keys SET scopes = $2 WHERE id = $1', [replacedKey, ['projects.read']]);
    await q("UPDATE pm.api_keys SET expires_at = now() - interval '1 minute' WHERE team_member_id = $1", [reform]);
    const renewed = await collect(reform);
    check('collect: once the overlap expires only the successor’s narrowed scopes are collected',
      renewed.status === 201 && renewed.body.data.key.scopes.join() === 'tasks.read');
    // Before the scope trigger, runtime_key_scopes could retain an older,
    // wider set after the current key had been narrowed. Never rely on it alone.
    const past = async (name: string, issuer: string | null) => {
      const id = await agentRow(name, { runtime: true });
      await q('UPDATE pm.team_members SET runtime_key_scopes = $2 WHERE id = $1', [id, ['tasks.read', 'projects.read']]);
      await key(id, ['tasks.read'], "expires_at = now() - interval '1 day'", issuer, 5);
      await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
        VALUES ($1, 'projects.read', 'api', 'allow') ON CONFLICT DO NOTHING`, [id]);
      return id;
    };
    const historical = await past('Historical', aiId);
    const recovered = await collect(historical);
    check('collect: an older narrow key bounds the wider stored runtime scopes after expiry', recovered.status === 201
      && recovered.body.data.key.scopes.join() === 'tasks.read' && recovered.body.data.left_out.includes('projects.read'));
    await q("UPDATE pm.api_keys SET expires_at = now() - interval '1 second' WHERE team_member_id = $1", [historical]);
    const repeated = await collect(historical);
    check('collect: a second expiry still honours the last connection', repeated.status === 201 && repeated.body.data.key.scopes.join() === 'tasks.read');
    const unbound = await past('Unbound', null);
    const unadopted = await collect(unbound);
    check('collect: an unadopted manual key ending does not authorize the server', unadopted.status === 409 && reason(unadopted) === 'manual_connection');
    const otherServer = keyRows.get(await key(owner, ['agents.host'], 'ai_server = true'))!;
    const otherHistory = await past('OtherHost', otherServer);
    const foreign = await collect(otherHistory);
    check('collect: a competing server cannot claim an expired credential', foreign.status === 409 && reason(foreign) === 'manual_connection');
    const competing = await past('Competing', aiId);
    await key(competing, ['projects.read'], "expires_at = now() - interval '1 hour'", otherServer, 2);
    const ambiguousHistory = await collect(competing);
    check('collect: overlapping expired server keys require Owner review', ambiguousHistory.status === 409 && reason(ambiguousHistory) === 'multiple_key_histories');
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [otherServer]);
    const fixedRunner = await agentRow('Fiona', { runtime: true, template: template.key });
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [fixedRunner, template.scopes]);
    await q('UPDATE pm.team_members SET runtime_key_scopes = $2 WHERE id = $1', [fixedRunner, [template.scopes[0]]]);
    const widened = await collect(fixedRunner, { scopes: template.scopes });
    check('collect: a company agent\'s scopes cannot be widened from the body (company_key_fixed)', widened.status === 422 && reason(widened) === 'company_key_fixed', widened.body);
    const renamed = await collect(fixedRunner, { name: 'Mine', read_only: true });
    check('collect: nor its name or read_only', renamed.status === 422 && reason(renamed) === 'company_key_fixed', renamed.body);
    const exact = await collect(fixedRunner);
    check('collect: it carries exactly its runtime_key_scopes', exact.status === 201 && JSON.stringify(exact.body.data.key.scopes) === JSON.stringify([template.scopes[0]]), exact.body);
    const racer = await agentRow('Rory', { runtime: true, template: template.key });
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [racer, template.scopes]);
    const race = await Promise.all([collect(racer), collect(racer), collect(racer)]);
    const racerKeys = await q('SELECT id FROM pm.api_keys WHERE team_member_id = $1 AND revoked_at IS NULL', [racer]);
    check('collect: three at once make one live key; the rest are 409', racerKeys.length === 1 && race.filter((r) => r.status === 201).length === 1
      && race.filter((r) => r.status === 409 && ['collect_in_progress', 'key_exists'].includes(reason(r))).length === 2, { race: race.map((r) => [r.status, reason(r)]), keys: racerKeys.length });
    const noKey = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${pausedOne}/key/rotate`, { id: pausedOne }, ai);
    check('rotate: with no key is 409 no_key', noKey.status === 409 && reason(noKey) === 'no_key', noKey.body);
    const hand = await collect(handHosted);
    check('collect: a hand-hosted company agent is 404', hand.status === 404, hand.body);
    const retired = await collect(retiree);
    check('collect: a retired agent is refused (agent_retired)', retired.status === 422 && reason(retired) === 'agent_retired', retired.body);
    const personal = await collect(assistant);
    check('collect: an assistant\'s key by the assistant rules', personal.status === 201 && typeof personal.body.data.secret === 'string', personal.body);
    const relisted = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const runnerRow = relisted.body.data.find((a: Loose) => a.id === runner);
    check('list: a collected agent no longer needs a key and lists its live keys', runnerRow?.needs_key === false && runnerRow?.keys.length >= 1, runnerRow);

    // Company agents only: with all_assistants off, an assistant another host runs is never listed, collected or taken over.
    await q('UPDATE pm.api_keys SET host_all_assistants = false WHERE id = $1', [aiId]);
    const companyOnly = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const companyIds = (companyOnly.body.data ?? []).map((a: Loose) => a.id);
    check('company only: the list leaves out assistants and keeps runtime company agents', companyOnly.status === 200 && !companyIds.includes(assistant) && companyIds.includes(runner), companyOnly.body);
    const liveBefore = await q<Loose>('SELECT id FROM pm.api_keys WHERE team_member_id = $1 AND revoked_at IS NULL', [assistant]);
    const assistantTakeover = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${assistant}/key/rotate`, { id: assistant }, ai, { overlap_hours: 0 });
    const assistantTakeoverByBody = await collect(assistant, { rotate: true, overlap_hours: 0 });
    const liveAfter = await q<Loose>('SELECT id FROM pm.api_keys WHERE team_member_id = $1 AND revoked_at IS NULL', [assistant]);
    check('company only: an assistant\'s live key is never rotated away (404), by either route', assistantTakeover.status === 404 && assistantTakeoverByBody.status === 404
      && liveBefore.length >= 1 && JSON.stringify(liveAfter) === JSON.stringify(liveBefore), { assistantTakeover: assistantTakeover.body, assistantTakeoverByBody: assistantTakeoverByBody.body, liveBefore, liveAfter });
    const runnerStill = await collect(runner);
    check('company only: a runtime company agent is still served (409 key_exists, not 404)', runnerStill.status === 409 && reason(runnerStill) === 'key_exists', runnerStill.body);
    await q('UPDATE pm.api_keys SET host_all_runtime_agents = false WHERE id = $1', [aiId]);
    // An assistant ticked on the key by name is served, as the feed and leases serve it.
    await q('UPDATE pm.api_keys SET host_agent_ids = $2 WHERE id = $1', [aiId, [assistant]]);
    const ticked = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const tickedCollect = await collect(assistant);
    check('company only: an assistant ticked by name is listed and served (409 key_exists, not 404)', ticked.status === 200 && ticked.body.data.some((a: Loose) => a.id === assistant)
      && tickedCollect.status === 409 && reason(tickedCollect) === 'key_exists', { ticked: ticked.body, tickedCollect: tickedCollect.body });
    // Never take over a personal installation. An overlapping manual key
    // disqualifies rotation even when the newest key was server-collected.
    const [collected] = await q<Loose>('SELECT id, scopes FROM pm.api_keys WHERE team_member_id = $1 AND revoked_at IS NULL ORDER BY created_at DESC LIMIT 1', [assistant]);
    const personalRoster = async () => (await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai)).body.data.find((a: Loose) => a.id === assistant);
    const managedRoster = await personalRoster();
    check('assistant: managed, no routine overrides', managedRoster.key_management === 'managed' && managedRoster.assistant_routines?.length === 0);
    await q("INSERT INTO pm.assistant_preferences (agent_id,routine_person_id,routines) SELECT id,delegate_of,$2::jsonb FROM pm.team_members WHERE id = $1 ON CONFLICT (agent_id) DO UPDATE SET routine_person_id=EXCLUDED.routine_person_id,routines=EXCLUDED.routines",
      [assistant, JSON.stringify([{ id: 'triage', enabled: false }])]);
    const stoppedRoutine = await personalRoster();
    check('assistant: stopped override survives, revision changes', stoppedRoutine.assistant_routines?.[0]?.enabled === false && stoppedRoutine.profile_revision !== managedRoster.profile_revision);
    const [manualKey] = await q<Loose>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, created_at, expires_at)
      VALUES ('Manual','pk_live',$1,$2,$3,'scoped',now()-interval '1 day',now()+interval '1 hour') RETURNING id`, [sha(randomUUID()), assistant, collected.scopes]);
    check('assistant: a manual key in overlap protects the connection', (await personalRoster()).key_management === 'manual' && (await collect(assistant, { rotate: true })).status === 409);
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [collected.id]);
    const assistantMove = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${assistant}/key/rotate`, { id: assistant }, ai, { overlap_hours: 0 });
    check('assistant: a hand-made key cannot be taken over', assistantMove.status === 409 && reason(assistantMove) === 'manual_connection', assistantMove.body);
    await q("UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1", [manualKey.id]);
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, created_at, expires_at)
      VALUES ('Expired','pk_live',$1,$2,$3,'scoped',now(),now()-interval '1 minute')`, [sha(randomUUID()), assistant, collected.scopes]);
    check('assistant: expiry does not authorize replacement', !(await personalRoster()).needs_key && (await collect(assistant)).status === 409);
    await q("UPDATE pm.api_keys SET host_agent_ids = '{}' WHERE id = $1", [aiId]);
    const noCompany = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    check('company off too: nothing is listed', noCompany.status === 200 && noCompany.body.data.length === 0, noCompany.body);
    await q('UPDATE pm.api_keys SET host_all_assistants = true, host_all_runtime_agents = true WHERE id = $1', [aiId]);

    await settle();
    const audit = await q("SELECT 1 FROM pm.api_audit_log WHERE endpoint = $1", [`/api/v1/ai-server/agents/${runner}/key`]);
    check('collect: audited', audit.length >= 1, audit);

    // ── The agents.host-alone rule ──────────────────────────────────────
    const plainHost = await key(owner, ['agents.host', 'assistants.provision']);
    const plainList = await call(assistantsRoute.GET, 'GET', '/api/v1/assistants', {}, plainHost);
    check('host-alone: an ordinary host key with assistants.provision is still 403 host_key_only on /assistants', plainList.status === 403 && reason(plainList) === 'host_key_only', plainList.body);
    const plainAi = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, plainHost);
    check('host-alone: ... and on /ai-server/agents', plainAi.status === 403 && reason(plainAi) === 'host_key_only', plainAi.body);
    const provisioner = await key(owner, ['assistants.provision']);
    const notAi = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, provisioner);
    check('ai-server routes: any other key is 403 ai_server_key_only', notAi.status === 403 && reason(notAi) === 'ai_server_key_only', notAi.body);
    const aiAssistants = await call(assistantsRoute.GET, 'GET', '/api/v1/assistants', {}, ai);
    check('ai key: never the other assistants.provision routes (GET /assistants is 403 host_key_only)', aiAssistants.status === 403 && reason(aiAssistants) === 'host_key_only', aiAssistants.body);
    const provisionRoute = await import('../src/app/api/v1/assistants/provision/route');
    const forPersonRoute = await import('../src/app/api/v1/assistants/for-person/route');
    const setupsRoute = await import('../src/app/api/v1/assistant-setups/route');
    const setupRoute = await import('../src/app/api/v1/assistant-setups/[id]/route');
    const assistantKeyRoute = await import('../src/app/api/v1/assistants/[id]/key/route');
    const keyRotateRoute = await import('../src/app/api/v1/api-keys/[id]/rotate/route');
    const anyId = randomUUID();
    const refusedRoutes: [string, Answer][] = [
      ['POST /assistants/provision', await call(provisionRoute.POST, 'POST', '/api/v1/assistants/provision', {}, ai, { dry_run: true })],
      ['POST /assistants/for-person', await call(forPersonRoute.POST, 'POST', '/api/v1/assistants/for-person', {}, ai, { person_id: morgan })],
      ['GET /assistant-setups', await call(setupsRoute.GET, 'GET', '/api/v1/assistant-setups', {}, ai)],
      ['POST /assistant-setups', await call(setupsRoute.POST, 'POST', '/api/v1/assistant-setups', {}, ai, { match_role: 'member' })],
      ['PATCH /assistant-setups/:id', await call(setupRoute.PATCH, 'PATCH', `/api/v1/assistant-setups/${anyId}`, { id: anyId }, ai, { enabled: false })],
      ['DELETE /assistant-setups/:id', await call(setupRoute.DELETE, 'DELETE', `/api/v1/assistant-setups/${anyId}`, { id: anyId }, ai)],
      ['POST /assistants/:id/key', await call(assistantKeyRoute.POST, 'POST', `/api/v1/assistants/${assistant}/key`, { id: assistant }, ai)],
      ['POST /api-keys/:id/rotate', await call(keyRotateRoute.POST, 'POST', `/api/v1/api-keys/${aiId}/rotate`, { id: aiId }, ai)],
    ];
    check('ai key: provision, for-person, setups, assistants/:id/key and api-keys rotate all answer 403 host_key_only',
      refusedRoutes.every(([, a]) => a.status === 403 && reason(a) === 'host_key_only'), refusedRoutes.map(([n, a]) => [n, a.status, reason(a)]));
    const aiTasks = await call(tasksRoute.GET, 'GET', '/api/v1/tasks', {}, ai);
    check('ai key: never reaches anything else (tasks are 403 host_key_only)', aiTasks.status === 403 && reason(aiTasks) === 'host_key_only', aiTasks.body);
    const aiStatus = await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ai);
    check('ai key: cannot read the Owner\'s status route either', aiStatus.status === 403 && reason(aiStatus) === 'host_key_only', aiStatus.body);
    const aiActFor = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai, undefined, { 'x-act-for': 'pd_x' });
    check('ai key: never acts for anyone (X-Act-For refused)', aiActFor.status === 401 || aiActFor.status === 403, aiActFor.body);

    // ── The host feed ───────────────────────────────────────────────────
    const connection = (await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, external_workspace_id, display_name, credentials, kind) VALUES ('slack', 'T1', 'Acme', 'pm1:x', 'company') RETURNING id"))[0].id;
    let n = 0;
    const message = async (agent: string) => (await q<{ id: string }>(`INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, external_message_id, is_direct, agent_id, member_id, text, is_request)
      VALUES ($1, 'inbound', 'pending', $2, $3, true, $4, $5, 'hello', true) RETURNING id`, [connection, `D${++n}`, `m${n}`, agent, morgan]))[0].id;
    const cursor = (await call(eventsRoute.GET, 'GET', '/api/v1/events', {}, ai)).body.meta?.next_cursor as string;
    const runnerMsg = await message(runner);
    const handMsg = await message(handHosted);
    const feed = await call(eventsRoute.GET, 'GET', `/api/v1/events?since=${encodeURIComponent(cursor)}`, {}, ai);
    const feedIds = (feed.body.data ?? []).map((e: Loose) => e.subject.id) as string[];
    check('feed: a runtime agent\'s chat reaches the AI server; a hand-hosted one\'s does not', feed.status === 200 && feedIds.includes(runnerMsg) && !feedIds.includes(handMsg), feed.body);
    const leased = await call(msgClaim.POST, 'POST', `/api/v1/chat/messages/${runnerMsg}/claim`, { id: runnerMsg }, ai, { agent_id: runner, instance_id: 'w1' });
    check('feed: the AI server leases it in the runtime agent\'s name', leased.status === 200 && leased.body.data.claim?.agent_id === runner, leased.body);
    const handLease = await call(msgClaim.POST, 'POST', `/api/v1/chat/messages/${handMsg}/claim`, { id: handMsg }, ai, { agent_id: handHosted, instance_id: 'w1' });
    check('feed: never a hand-hosted agent\'s (agent_not_bound)', handLease.status === 403 && reason(handLease) === 'agent_not_bound', handLease.body);

    // ── Heartbeat ───────────────────────────────────────────────────────
    const beat = { version: '2.0.78', provider: 'codex', provider_ready: true, feed_connected: true, agents_hosted: 3, chat_workers: 3, errors: [] };
    const sent = await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, beat);
    check('heartbeat: stored', sent.status === 200 && sent.body.data.agents_hosted === 3 && sent.body.data.provider_ready === true, sent.body);
    const plainBeat = await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, plainHost, beat);
    check('heartbeat: an ordinary host key cannot send one', plainBeat.status === 403 && reason(plainBeat) === 'ai_server_key_only', plainBeat.body);
    const badBeat = await call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, { ...beat, secret: 'x' });
    check('heartbeat: unknown fields are refused', badBeat.status === 422 || badBeat.status === 400, badBeat.body);
    // agents.hire: an Owner's key with team.manage gains it (20261205200000_email_groups.sql).
    const ownerKey = await key(owner, ['api_keys.manage_all', 'team.manage', 'agents.hire', 'agents.manage', 'team.read']);
    const status = await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ownerKey);
    check('status: an Owner reads the heartbeat, the agents and what was collected', status.status === 200 && status.body.data.heartbeat?.version === '2.0.78'
      && status.body.data.keys.some((k: Loose) => k.id === aiId && k.heartbeat?.chat_workers === 3) && status.body.data.collected >= 2
      && status.body.data.agents.company >= 2 && typeof status.body.data.app_version === 'string', status.body);
    check('updates: the host gets the live PM version and support for linked updates',
      sent.body.data.app_version === status.body.data.app_version && sent.body.data.linked_updates === true);
    const statusRoster = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents?limit=100', {}, ai);
    const running = statusRoster.body.data.filter((row: Loose) => !row.retired);
    const counts = status.body.data.agents;
    check('status: the counts match the full roster, excluding retired agents', counts.total === running.length
      && counts.assistants === running.filter((row: Loose) => row.kind === 'personal').length
      && counts.company === running.filter((row: Loose) => row.kind === 'company').length
      && counts.needs_key === running.filter((row: Loose) => row.needs_key).length, counts);
    const checks = liveChecks(status.body.data, 'codex');
    check('status: connection alone does not prove an assistant replied', !checks.some((c) => c.key === 'typing' && c.state === 'done'));
    check('status: the live check turns green from it', checks.filter((c) => !c.optional).every((c) => c.state === 'done' || c.key === 'keys'), checks);
    const adminKey = await key(admin, ['api_keys.manage_all']);
    const adminStatus = await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, adminKey);
    check('status: only an Owner', adminStatus.status === 403, adminStatus.body);
    const tool = PM_TOOLS.find((t) => t.name === 'get_ai_server_status')!;
    const viaMcp = outcomeResult(await tool.run(tool.input.parse({}) as Record<string, unknown>, routeCaller({ key: ownerKey, origin: 'http://localhost' }), { memberId: owner }), tool.write).structuredContent as Loose;
    check('mcp: get_ai_server_status reads the same', viaMcp?.data?.heartbeat?.version === '2.0.78', viaMcp);

    // ── The model it runs ───────────────────────────────────────────────
    const beatModel = (extra: Record<string, unknown>) => call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, { ...beat, ...extra });
    const notices = (kind: 'model' | 'hold') => q<Loose>('SELECT user_id, title, message, category, link, is_read FROM pm.team_member_notifications WHERE entity_type = $1 AND entity_id = $2 ORDER BY created_at',
      ['ai_server', `${aiId}:${kind}`]);
    const capacity = { limit: 4, target: 1, running: 2, queued: 5, oldest_wait_seconds: 17, skipped_late: 7, interrupted: 3, pressure: 'memory' };
    const readCapacity = async () => (await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ownerKey)).body.data.heartbeat.capacity;
    const ownerState = async () => (await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ownerKey)).body.data.heartbeat.update_state;
    for (const update_state of ['linked', 'updating', 'failed', 'waiting']) {
      const report = await beatModel({ update_state });
      check('updates: only the Owner reads the current state, even without workload data',
        report.status === 200 && !('update_state' in report.body.data) && await ownerState() === update_state);
    }
    check('updates: refuse arbitrary instructions', [400, 422].includes((await beatModel({ update_state: 'install' })).status));
    const withCapacity = await beatModel({ capacity, update_state: 'linked' });
    check('capacity: accepted without echoing to the server key', withCapacity.status === 200 && !('capacity' in withCapacity.body.data), withCapacity.body);
    for (const invalid of [null, {}, ...[{ limit: 33 }, { limit: 0 }, { target: 5 }, { running: 5 }, { queued: -1 },
      { oldest_wait_seconds: 1.5 }, { skipped_late: 2147483648 }, { interrupted: '1' }, { pressure: 'unknown' },
      { payload: 'extra' }].map((patch) => ({ ...capacity, ...patch }))]) {
      const bad = await beatModel({ capacity: invalid });
      check('capacity: rejects invalid aggregates', [400, 422].includes(bad.status), invalid);
    }
    const saved = await readCapacity();
    check('capacity: the Owner sees the last valid sample while running exceeds target',
      !!saved && Object.entries(capacity).every(([key, value]) => saved[key] === value), saved);
    await q("UPDATE pm.ai_server_heartbeats SET reported_at = reported_at + interval '1 second' WHERE api_key_id = $1", [aiId]);
    check('capacity: a newer heartbeat from an older app invalidates the previous sample', await readCapacity() === null && await ownerState() === null);
    await beatModel({ capacity });
    await beatModel({});
    check('capacity: older runtimes clear the sample', await readCapacity() === null && await ownerState() === null);
    await q('ALTER TABLE pm.ai_server_heartbeats RENAME COLUMN capacity TO capacity_pending');
    try {
      const prior = await beatModel({ capacity });
      check('capacity: older schema still accepts a beat', prior.status === 200 && await readCapacity() === null, prior.body);
    } finally {
      await q('ALTER TABLE pm.ai_server_heartbeats RENAME COLUMN capacity_pending TO capacity');
    }

    const firstModel = await beatModel({ model: 'gpt-5.4' });
    check('model: the beat stores and answers its model, no hold', firstModel.status === 200 && firstModel.body.data.model === 'gpt-5.4' && firstModel.body.data.model_hold === null, firstModel.body);
    check('model: the first model a server reports tells nobody', (await notices('model')).length === 0, await notices('model'));
    const movedOn = await beatModel({ model: 'gpt-5.5' });
    const movedNotices = await notices('model');
    check('model: a new model tells each active Owner once, in the app', movedOn.status === 200 && movedNotices.length === 1 && movedNotices[0].user_id === owner
      && movedNotices[0].title === 'The AI server moved to gpt-5.5 (was gpt-5.4).' && movedNotices[0].category === 'agent_activity' && movedNotices[0].link === '/ai?tab=setup#ai-server', movedNotices);
    await q('UPDATE pm.team_member_notifications SET is_read = true WHERE entity_id = $1', [`${aiId}:model`]);
    await beatModel({ model: 'gpt-5.5' });
    await beatModel({ model: 'gpt-5.5' });
    check('model: repeated beats on the same model never tell anyone again', (await notices('model')).length === 1, await notices('model'));
    const held = await beatModel({ model: 'gpt-5.5', model_hold: { model: 'gpt-5.6', reason: 'price', detail: 'Priced above the ceiling' } });
    check('model: the beat stores and answers its hold', held.status === 200 && held.body.data.model_hold?.model === 'gpt-5.6' && held.body.data.model_hold?.reason === 'price'
      && held.body.data.model_hold?.detail === 'Priced above the ceiling', held.body);
    const holdNotices = await notices('hold');
    check('model: a new hold tells each active Owner once, in plain words', holdNotices.length === 1 && holdNotices[0].user_id === owner
      && holdNotices[0].title === 'The AI server is holding gpt-5.6: above the price ceiling' && holdNotices[0].message === 'Priced above the ceiling', holdNotices);
    await q('UPDATE pm.team_member_notifications SET is_read = true WHERE entity_id = $1', [`${aiId}:hold`]);
    await beatModel({ model: 'gpt-5.5', model_hold: { model: 'gpt-5.6', reason: 'price', detail: 'Still priced above it' } });
    check('model: the same hold again tells nobody', (await notices('hold')).length === 1, await notices('hold'));
    await beatModel({ model: 'gpt-5.5', model_hold: { model: 'gpt-5.6', reason: 'smoke' } });
    const smokeNotices = await notices('hold');
    check('model: a hold for another reason tells them once more', smokeNotices.length === 2 && smokeNotices[1].title === "The AI server is holding gpt-5.6: failed its test on the runtime's login"
      && smokeNotices[1].message === 'It stays on gpt-5.5.', smokeNotices);
    // An unreadable model list names no newer model (the runtime sends the one it runs): never "holding" it.
    await beatModel({ model: 'gpt-5.5', model_hold: { model: 'gpt-5.5', reason: 'catalog', detail: 'unreadable since 2026-12-11' } });
    const catalogNotices = await notices('hold');
    const { modelHoldLine } = await import('../src/lib/ai-server');
    check('model: an unreadable model list says it cannot check, never that it holds the model it runs', catalogNotices.at(-1)?.title === "The AI server cannot check for a newer model: the provider's model list is unreadable"
      && modelHoldLine({ model: 'gpt-5.5', reason: 'catalog', detail: null }) === "Cannot check for a newer model: the provider's model list is unreadable."
      && modelHoldLine({ model: 'gpt-5.6', reason: 'price', detail: null }) === 'Not moving to gpt-5.6 yet: above the price ceiling.', catalogNotices);
    await beatModel({ model: 'gpt-5.5', model_hold: { model: 'gpt-5.6', reason: 'smoke' } });
    const badHold = await beatModel({ model: 'gpt-5.5', model_hold: { model: 'gpt-5.6', reason: 'mood' } });
    check('model: a hold with an unknown reason is refused', badHold.status === 422 || badHold.status === 400, badHold.body);
    const statusModel = await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ownerKey);
    check('model: the Owner reads the model and the hold on the status', statusModel.body?.data?.heartbeat?.model === 'gpt-5.5' && statusModel.body?.data?.heartbeat?.model_hold?.reason === 'smoke', statusModel.body);
    // Before 20261212500000 the columns are missing: the beat is kept without them, and nobody is told.
    await q('ALTER TABLE pm.ai_server_heartbeats RENAME COLUMN model TO model_pending');
    await q('ALTER TABLE pm.ai_server_heartbeats RENAME COLUMN model_hold TO model_hold_pending');
    try {
      const oldBeat = await beatModel({ model: 'gpt-6', model_hold: { model: 'gpt-6.1', reason: 'catalog' } });
      check('model, before the migration: the beat still lands, without the model', oldBeat.status === 200 && oldBeat.body.data.agents_hosted === 3 && oldBeat.body.data.model === null, oldBeat.body);
    } finally {
      await q('ALTER TABLE pm.ai_server_heartbeats RENAME COLUMN model_pending TO model');
      await q('ALTER TABLE pm.ai_server_heartbeats RENAME COLUMN model_hold_pending TO model_hold');
    }
    check('model, before the migration: nobody is told', (await notices('model')).length === 1 && (await notices('hold')).length === 2);
    // Back to a beat that says nothing of the model, as the rest of this run sends.
    await beatModel({});

    // ── Hiring ──────────────────────────────────────────────────────────
    const hired = await call(hireRoute.POST, 'POST', '/api/v1/agents/hire', {}, ownerKey, { name: 'Nova', template_key: template.key, runtime_hosted: true });
    const novaId = hired.body?.data?.agent?.id;
    const nova = novaId ? (await q<Loose>('SELECT runtime_hosted FROM pm.team_members WHERE id = $1', [novaId]))[0] : null;
    check('hire: runtime_hosted is stored, no key made', hired.status === 201 && hired.body.data.runtime_hosted === true && !hired.body.data.key && nova?.runtime_hosted === true, hired.body);
    const both = await call(hireRoute.POST, 'POST', '/api/v1/agents/hire', {}, ownerKey, { name: 'Nell', runtime_hosted: true, create_key: true, scopes: ['tasks.read'] });
    check('hire: runtime_hosted with create_key is refused', both.status === 422 && reason(both) === 'runtime_hosted_key', both.body);
    const listedNova = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents?needs_key=true', {}, ai);
    check('hire: the new runtime agent is listed for its key at once', listedNova.body.data.some((a: Loose) => a.id === novaId), listedNova.body);
    // ── Moving an existing agent onto or off the AI server ─────────────
    const agentRoute = await import('../src/app/api/v1/agents/[id]/route');
    const patch = (id: string, apiKey: string, body: unknown) => call(agentRoute.PATCH, 'PATCH', `/api/v1/agents/${id}`, { id }, apiKey, body);
    // Revoking a hosted worker ends its secret, not its assignment. The
    // same server can replace it, even after moving off and back on.
    const reissue = await agentRow('Reissue', { runtime: true });
    await q('UPDATE pm.team_members SET runtime_key_scopes = $2 WHERE id = $1', [reissue, ['tasks.read', 'projects.read']]);
    const oldWorker = keyRows.get(await key(reissue, ['tasks.read'], 'revoked_at = now()', aiId))!;
    const sameIssuer = await collect(reissue);
    check('revoke: the same server collects a fresh credential within the original scope', sameIssuer.status === 201
      && sameIssuer.body.data.key.id !== oldWorker && sameIssuer.body.data.key.scopes.join() === 'tasks.read');
    const undoAgent = await agentRow('Undo', { runtime: true });
    await key(undoAgent, ['tasks.read'], '', aiId);
    const stop = await patch(undoAgent, ownerKey, { runtime_hosted: false });
    const stopped = await collect(undoAgent);
    const restart = await patch(undoAgent, ownerKey, { runtime_hosted: true });
    const restarted = await collect(undoAgent);
    check('move: Undo lets the same server recollect its last scoped key', stop.status === 200 && stopped.status === 404
      && restart.status === 200 && restarted.status === 201 && restarted.body.data.key.scopes.join() === 'tasks.read');

    const recoveryGuidance = (answer: Answer) => ['Settings tab', 'scoped key', 'app', 'back on'].every(word => answer.body?.error?.message?.includes(word));
    check('collect: an unauthorized manual key includes Owner recovery steps', recoveryGuidance(unadopted));
    for (const ending of ['expired', 'revoked']) {
      const ended = await agentRow('Hand' + ending, {});
      await key(ended, ['tasks.read'], ending === 'expired' ? "expires_at = now() - interval '1 day'" : 'revoked_at = now()', null, 2);
      const profile = await call(agentRoute.GET, 'GET', `/api/v1/agents/${ended}`, { id: ended }, ownerKey);
      const rejected = await patch(ended, ownerKey, { runtime_hosted: true });
      check('move: disabled switch explains recovery for ' + ending + ' manual keys', profile.status === 200
        && !!profile.body.data.host_move_blocked && profile.body.data.host_move_blocked === rejected.body.error?.message);
      const [kept] = await q<Loose>('SELECT runtime_hosted, runtime_takeover_key_id FROM pm.team_members WHERE id = $1', [ended]);
      check('move: a ' + ending + ' manual key cannot leave an unusable hosted assignment', rejected.status === 409
        && reason(rejected) === 'manual_connection' && recoveryGuidance(rejected) && !kept.runtime_hosted && !kept.runtime_takeover_key_id);
      const fresh = keyRows.get(await key(ended, ['projects.read']))!;
      const retried = await patch(ended, ownerKey, { runtime_hosted: true });
      const completed = await collect(ended, { rotate: true });
      check('move: an Owner can recover from a ' + ending + ' manual key with one new scoped key', retried.status === 200
        && completed.status === 201 && completed.body.data.replaced_key_id === fresh && completed.body.data.key.scopes.join() === 'projects.read');
    }
    for (const state of ['paused', 'disabled', 'full']) {
      const blocked = await past('Ended' + state, aiId);
      if (state === 'full') await q('ALTER TABLE pm.api_keys DISABLE TRIGGER guard_agent_key_format');
      try {
        await q(`UPDATE pm.api_keys SET ${state === 'full' ? "permissions = 'full'" : state + '_at = now()'} WHERE team_member_id = $1`, [blocked]);
      } finally {
        if (state === 'full') await q('ALTER TABLE pm.api_keys ENABLE TRIGGER guard_agent_key_format');
      }
      const failed = await collect(blocked);
      check('collect: ended ' + state + ' key gives actionable Owner recovery steps', failed.status === 409
        && reason(failed) === 'key_not_transferable' && recoveryGuidance(failed));
      await patch(blocked, ownerKey, { runtime_hosted: false });
      const retry = await patch(blocked, ownerKey, { runtime_hosted: true });
      check('move: ended ' + state + ' key must be resolved before hosting', retry.status === 409
        && reason(retry) === 'key_not_transferable' && recoveryGuidance(retry));
    }
    const multi = await agentRow('Multi', {});
    await key(multi, ['tasks.read']);
    await key(multi, ['projects.read']);
    const attempt = await patch(multi, ownerKey, { runtime_hosted: true });
    const [stillManual] = await q<Loose>('SELECT runtime_hosted, runtime_key_scopes FROM pm.team_members WHERE id = $1', [multi]);
    check('move: refuses to guess which independent key to transfer before changing hosting', attempt.status === 409 && reason(attempt) === 'multiple_live_keys'
      && !stillManual.runtime_hosted && stillManual.runtime_key_scopes === null);
    const external = await agentRow('External', {});
    await key(external, ['tasks.read'], '', keyRows.get(ownerKey));
    const externalMove = await patch(external, ownerKey, { runtime_hosted: true });
    check('move: a separate issuer gets actionable guidance, never a retry loop', externalMove.status === 409 && reason(externalMove) === 'external_key_issuer'
      && externalMove.body.error.message.includes('separate connection') && !externalMove.body.error.message.includes('can move'));
    const bound = await agentRow('Bound', {});
    await key(bound, ['tasks.read']);
    const authorized = await patch(bound, ownerKey, { runtime_hosted: true });
    await q("UPDATE pm.api_keys SET expires_at = now() - interval '1 minute' WHERE team_member_id = $1", [bound]);
    const handover = await collect(bound);
    check('collect: an explicit handover still works when the exact key expires before the server arrives', authorized.status === 200
      && handover.status === 201 && handover.body.data.key.scopes.join() === 'tasks.read');
    const contested = await agentRow('Contested', {});
    await key(contested, ['tasks.read'], '', null, 3);
    await patch(contested, ownerKey, { runtime_hosted: true });
    await key(contested, ['projects.read'], '', aiId, 2);
    await q("UPDATE pm.api_keys SET expires_at = now() - interval '1 day' WHERE team_member_id = $1", [contested]);
    const collision = await collect(contested);
    check('collect: a bound takeover with an independent server history stops for review', collision.status === 409 && reason(collision) === 'multiple_key_histories');
    const handKey = await key(handHosted, ['tasks.read']);
    const handKeyId = keyRows.get(handKey)!;
    const adminManager = await key(admin, ['team.manage', 'team.read']);
    const byAdmin = await patch(handHosted, adminManager, { runtime_hosted: true });
    check('move: only an Owner moves an agent onto the AI server (owner_only)', byAdmin.status === 403 && reason(byAdmin) === 'owner_only', byAdmin.body);
    const onto = await patch(handHosted, ownerKey, { runtime_hosted: true });
    check('move: an Owner moves a hand-hosted agent onto the AI server', onto.status === 200 && onto.body.data.agent.runtime_hosted === true, onto.body);
    const movedList = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const handRow = (movedList.body.data ?? []).find((a: Loose) => a.id === handHosted);
    const handKeyLive = (await q<Loose>('SELECT revoked_at FROM pm.api_keys WHERE id = $1', [handKeyId]))[0];
    check('move: it is listed now, and its hand-made key keeps working until the Owner revokes it', !!handRow && handRow.keys.some((k: Loose) => k.id === handKeyId) && handKeyLive.revoked_at === null, { handRow, handKeyLive });
    const [recorded] = await q<Loose>('SELECT runtime_takeover_key_id FROM pm.team_members WHERE id = $1', [handHosted]);
    check('move: an Owner handover binds exactly one existing key', recorded.runtime_takeover_key_id === handKeyId);
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [handKeyId]);
    const unrelated = keyRows.get(await key(handHosted, ['tasks.read']))!;
    const drifted = await collect(handHosted, { rotate: true });
    check('move: a replacement manual key cannot inherit the earlier consent', drifted.status === 409 && reason(drifted) === 'manual_connection'
      && !(await q('SELECT id FROM pm.api_keys WHERE rotated_from = $1', [unrelated])).length);
    // An agent whose live key carries more than the AI server key: moving it widens the AI server key, so the runtime's takeover rotate works.
    const wade = await agentRow('Wade', {});
    const aiScopesBefore = new Set<string>((await q<Loose>('SELECT scopes FROM pm.api_keys WHERE id = $1', [aiId]))[0].scopes);
    const neverScopes = new Set<string>(AI_SERVER_KEY_NEVER);
    const extra = [...API_ENDPOINT_PERMISSION_SET].filter((s) => !aiScopesBefore.has(s) && !neverScopes.has(s) && accessAllows(ownerAccess, s as never, 'api')).sort().slice(0, 2);
    const wadeKey = await key(wade, ['tasks.read', ...extra]);
    const wadeKeyId = keyRows.get(wadeKey)!;
    await q('UPDATE pm.api_keys SET scopes = array_append(scopes, $2) WHERE id = $1', [wadeKeyId, 'team.manage']);
    const ontoWade = await patch(wade, ownerKey, { runtime_hosted: true });
    const aiScopesAfter = (await q<Loose>('SELECT scopes FROM pm.api_keys WHERE id = $1', [aiId]))[0].scopes as string[];
    const [wadeRow] = await q<Loose>('SELECT runtime_key_scopes FROM pm.team_members WHERE id = $1', [wade]);
    check('move: the AI server key gains the moved agent\'s scopes, never an admin power, and its runtime_key_scopes are its key\'s', ontoWade.status === 200 && extra.length === 2
      && extra.every((s) => aiScopesAfter.includes(s)) && !aiScopesAfter.includes('team.manage') && [...aiScopesBefore].every((s) => aiScopesAfter.includes(s))
      && JSON.stringify(wadeRow.runtime_key_scopes) === JSON.stringify(['tasks.read', ...extra, 'team.manage'].sort()), { extra, aiScopesAfter, wadeRow, ontoWade: ontoWade.body });
    await q('UPDATE pm.api_keys SET scopes = array_remove(scopes, $2) WHERE id = $1', [wadeKeyId, 'team.manage']);
    const takeOver = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${wade}/key/rotate`, { id: wade }, ai, { overlap_hours: 0 });
    check('move: the runtime takes over its live key with every scope it had', takeOver.status === 201 && takeOver.body.data.replaced_key_id === wadeKeyId
      && ['tasks.read', ...extra].every((s) => (takeOver.body.data.key?.scopes ?? []).includes(s)), takeOver.body);
    const [takenRow] = await q<Loose>('SELECT created_by_key_id FROM pm.api_keys WHERE id = $1', [takeOver.body.data?.key?.id]);
    check('move: the taken-over key is the AI server key\'s now (created_by_key_id)', takenRow?.created_by_key_id === aiId, takenRow);
    // Moved off, given a broader hand-made key, moved back: the stored runtime_key_scopes are not the limit.
    const offWade = await patch(wade, ownerKey, { runtime_hosted: false });
    const [takenAfterOff] = await q<Loose>('SELECT revoked_at FROM pm.api_keys WHERE id = $1', [takeOver.body.data?.key?.id]);
    check('move: moved off, the key the AI server took over is revoked', offWade.status === 200 && !!takenAfterOff?.revoked_at, takenAfterOff);
    const aiNow = new Set<string>((await q<Loose>('SELECT scopes FROM pm.api_keys WHERE id = $1', [aiId]))[0].scopes);
    const more = [...API_ENDPOINT_PERMISSION_SET].filter((s) => !aiNow.has(s) && !neverScopes.has(s) && accessAllows(ownerAccess, s as never, 'api')).sort().slice(0, 1);
    const wideKey = await key(wade, ['tasks.read', ...extra, ...more]);
    const wideKeyId = keyRows.get(wideKey)!;
    const backOn = await patch(wade, ownerKey, { runtime_hosted: true });
    const backTakeOver = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${wade}/key/rotate`, { id: wade }, ai, { overlap_hours: 0 });
    check('move: back on with a broader key than its stored scopes, the takeover still works', backOn.status === 200 && more.length === 1
      && backTakeOver.status === 201 && backTakeOver.body.data.replaced_key_id === wideKeyId && (backTakeOver.body.data.key?.scopes ?? []).includes(more[0]), backTakeOver.body);
    // A move that failed half way (the AI server key not widened) is repaired by sending runtime_hosted: true again.
    await q('UPDATE pm.api_keys SET scopes = array_remove(scopes, $2) WHERE id = $1', [aiId, more[0]]);
    const resent = await patch(wade, ownerKey, { runtime_hosted: true });
    const repaired = (await q<Loose>('SELECT scopes FROM pm.api_keys WHERE id = $1', [aiId]))[0].scopes as string[];
    check('move: sending runtime_hosted: true again restores what the AI server key needs', resent.status === 200 && repaired.includes(more[0]), repaired);
    const offAgain = await patch(handHosted, ownerKey, { runtime_hosted: false });
    const afterOff = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const offCollect = await collect(handHosted);
    check('move: turned off, the AI server no longer lists it or collects for it', offAgain.status === 200 && offAgain.body.data.agent.runtime_hosted === false
      && !afterOff.body.data.some((a: Loose) => a.id === handHosted) && offCollect.status === 404, { offAgain: offAgain.body, offCollect: offCollect.body });
    const onPersonal = await patch(assistant, ownerKey, { runtime_hosted: true });
    check('move: an assistant is never moved (it always runs on the AI server)', onPersonal.status === 422 && reason(onPersonal) === 'runtime_hosted_company_only', onPersonal.body);
    const updateTool = PM_TOOLS.find((t) => t.name === 'update_agent')!;
    const viaTool = outcomeResult(await updateTool.run(updateTool.input.parse({ agent_id: handHosted, runtime_hosted: true }) as Record<string, unknown>,
      routeCaller({ key: ownerKey, origin: 'http://localhost' }), { memberId: owner }), updateTool.write).structuredContent as Loose;
    check('mcp: update_agent moves it too', viaTool?.data?.agent?.runtime_hosted === true, viaTool);

    // ── An agent's own model ────────────────────────────────────────────
    const modelOf = async (id: string) => ((await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai)).body.data ?? []).find((a: Loose) => a.id === id);
    check('own model: the agents list carries model, null while it follows the AI server', (await modelOf(runner))?.model === null, await modelOf(runner));
    const setModel = await patch(runner, ownerKey, { runtime_model: 'gpt-5.4-mini' });
    const [runnerModel] = await q<Loose>('SELECT runtime_model FROM pm.team_members WHERE id = $1', [runner]);
    check('own model: an Owner sets it on a runtime company agent', setModel.status === 200 && setModel.body.data.agent.runtime_model === 'gpt-5.4-mini' && runnerModel.runtime_model === 'gpt-5.4-mini', setModel.body);
    check('own model: the agents list carries it', (await modelOf(runner))?.model === 'gpt-5.4-mini', await modelOf(runner));
    const ofAssistant = await patch(assistant, ownerKey, { runtime_model: 'openai/gpt-5.5:latest' });
    check('own model: an assistant may have one too', ofAssistant.status === 200 && (await modelOf(assistant))?.model === 'openai/gpt-5.5:latest', ofAssistant.body);
    const badModel = await patch(runner, ownerKey, { runtime_model: 'gpt 5; rm' });
    check('own model: a string that is not a model id is 422', badModel.status === 422, badModel.body);
    const hal = await agentRow('Hal', { template: template.key });
    const onHand = await patch(hal, ownerKey, { runtime_model: 'gpt-5.5' });
    check('own model: a hand-hosted company agent is refused (runtime_model_runtime_only)', onHand.status === 422 && reason(onHand) === 'runtime_model_runtime_only', onHand.body);
    const withMove = await patch(hal, ownerKey, { runtime_hosted: true, runtime_model: 'gpt-5.5' });
    check('own model: sent with runtime_hosted: true, it is set with the move', withMove.status === 200 && withMove.body.data.agent.runtime_model === 'gpt-5.5', withMove.body);
    const byAdminModel = await patch(runner, adminManager, { runtime_model: 'gpt-5.5' });
    check('own model: only a workspace Owner sets it (owner_only)', byAdminModel.status === 403 && reason(byAdminModel) === 'owner_only', byAdminModel.body);
    const cleared = await patch(runner, ownerKey, { runtime_model: null });
    check('own model: null clears it, so it follows the AI server', cleared.status === 200 && cleared.body.data.agent.runtime_model === null && (await modelOf(runner))?.model === null, cleared.body);
    const modelTool = outcomeResult(await updateTool.run(updateTool.input.parse({ agent_id: runner, runtime_model: 'gpt-5.5' }) as Record<string, unknown>,
      routeCaller({ key: ownerKey, origin: 'http://localhost' }), { memberId: owner }), updateTool.write).structuredContent as Loose;
    check('mcp: update_agent sets it too', modelTool?.data?.agent?.runtime_model === 'gpt-5.5', modelTool);
    await settle();
    const audited = await q<Loose>("SELECT request_body FROM pm.api_audit_log WHERE endpoint = $1 AND request_body ? 'runtime_model'", [`/api/v1/agents/${runner}`]);
    check('own model: audited', audited.length >= 2, audited);
    // Before 20261212500000 the column is missing: the list still answers (every agent follows the AI server), and setting one waits for the update.
    await q('ALTER TABLE pm.team_members RENAME COLUMN runtime_model TO runtime_model_pending');
    try {
      const oldList = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
      check('own model, before the migration: the list still answers, every model null', oldList.status === 200 && oldList.body.data.length > 0 && oldList.body.data.every((a: Loose) => a.model === null), oldList.body);
      const oldSet = await patch(runner, ownerKey, { runtime_model: 'gpt-5.5' });
      check('own model, before the migration: setting one is 503 migration_pending', oldSet.status === 503 && reason(oldSet) === 'migration_pending', oldSet.body);
    } finally {
      await q('ALTER TABLE pm.team_members RENAME COLUMN runtime_model_pending TO runtime_model');
    }
    await patch(runner, ownerKey, { runtime_model: null });

    const runnerLive = async () => (await q('SELECT id FROM pm.api_keys WHERE team_member_id = $1 AND revoked_at IS NULL AND created_by_key_id = $2', [runner, aiId])).length;
    const livesBefore = await runnerLive();
    const paused = await patch(runner, ownerKey, { paused: true });
    const livesPaused = await runnerLive();
    await patch(runner, ownerKey, { paused: false });
    check('move: pausing never revokes the keys the AI server collected', paused.status === 200 && livesBefore > 0 && livesPaused === livesBefore, { livesBefore, livesPaused });
    const runnerHand = await key(runner, ['tasks.read']);
    const runnerOff = await patch(runner, ownerKey, { runtime_hosted: false });
    const handStill = (await q<Loose>('SELECT revoked_at FROM pm.api_keys WHERE id = $1', [keyRows.get(runnerHand)]))[0];
    check('move: moving it off revokes the keys the AI server collected, not the ones made by hand', runnerOff.status === 200 && (await runnerLive()) === 0
      && handStill.revoked_at === null && (runnerOff.body.data.revoked_key_ids ?? []).length === livesBefore, { body: runnerOff.body, handStill });
    await patch(runner, ownerKey, { runtime_hosted: true });

    // ── Rotating the AI server key ──────────────────────────────────────
    const rotateAi = await call(keyRotateRoute.POST, 'POST', `/api/v1/api-keys/${aiId}/rotate`, { id: aiId }, ownerKey);
    check('ai key: never rotated (409 ai_server_key_rotate, pointing at AI > Setup)', rotateAi.status === 409 && reason(rotateAi) === 'ai_server_key_rotate' && /AI > Setup/.test(rotateAi.body.error.message), rotateAi.body);
    const rotateTool = PM_TOOLS.find((t) => t.name === 'rotate_api_key')!;
    const rotateViaMcp = outcomeResult(await rotateTool.run(rotateTool.input.parse({ key_id: aiId }) as Record<string, unknown>,
      routeCaller({ key: ownerKey, origin: 'http://localhost' }), { memberId: owner }), rotateTool.write).structuredContent as Loose;
    check('mcp: rotate_api_key refuses it the same way', rotateViaMcp?.ok === false && rotateViaMcp?.error?.reason === 'ai_server_key_rotate', rotateViaMcp);

    // ── One runtime per key ─────────────────────────────────────────────
    const beatAs = (instance: string) => call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat', {}, ai, { ...beat, instance_id: instance });
    const firstBeat = await beatModel({ instance_id: 'server-a', capacity });
    const secondBeat = await beatAs('server-b');
    check('runtime: a second instance on a live key is 409 runtime_already_connected, naming when the other was seen', firstBeat.status === 200
      && secondBeat.status === 409 && reason(secondBeat) === 'runtime_already_connected' && !!secondBeat.body.error.details.last_seen_at, secondBeat.body);
    const bCollect = await call(keyRoute.POST, 'POST', `/api/v1/ai-server/agents/${pausedOne}/key`, { id: pausedOne }, ai, undefined, { 'x-runtime-instance': 'server-b' });
    const bRotate = await call(rotateRoute.POST, 'POST', `/api/v1/ai-server/agents/${runner}/key/rotate`, { id: runner }, ai, undefined, { 'x-runtime-instance': 'server-b' });
    check('runtime: its collect and rotate get the same 409', bCollect.status === 409 && reason(bCollect) === 'runtime_already_connected'
      && bRotate.status === 409 && reason(bRotate) === 'runtime_already_connected', [bCollect.body, bRotate.body]);
    const rivalView = await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ownerKey);
    const rivalBeat = rivalView.body.data.keys.find((k: Loose) => k.id === aiId)?.heartbeat;
    check('runtime: the Owner sees the other server waiting', rivalBeat?.instance_id === 'server-a' && rivalBeat?.rival?.instance_id === 'server-b', rivalBeat);
    const moveRoute = await import('../src/app/api/v1/ai-server/keys/[id]/move-runtime/route');
    const moveByAi = await call(moveRoute.POST, 'POST', `/api/v1/ai-server/keys/${aiId}/move-runtime`, { id: aiId }, ai);
    check('runtime: the AI server key cannot move itself', moveByAi.status === 403, moveByAi.body);
    const moved = await call(moveRoute.POST, 'POST', `/api/v1/ai-server/keys/${aiId}/move-runtime`, { id: aiId }, ownerKey);
    const afterMove = (await q<Loose>('SELECT capacity FROM pm.ai_server_heartbeats WHERE api_key_id = $1', [aiId]))[0];
    check('capacity: moving a key clears the old sample immediately', afterMove.capacity === null && await readCapacity() === null && await ownerState() === null);
    const moveTool = PM_TOOLS.find((t) => t.name === 'move_ai_server_runtime')!;
    const noneWaiting = outcomeResult(await moveTool.run(moveTool.input.parse({ key_id: aiId }) as Record<string, unknown>,
      routeCaller({ key: ownerKey, origin: 'http://localhost' }), { memberId: owner }), moveTool.write).structuredContent as Loose;
    check('mcp: move_ai_server_runtime, with none waiting, is 409 no_other_runtime', noneWaiting?.ok === false && noneWaiting?.error?.reason === 'no_other_runtime', noneWaiting);
    const aAfter = await beatAs('server-a');
    const bAfter = await beatAs('server-b');
    check('runtime: Move to this server: the waiting one takes over and the old one is turned away', moved.status === 200 && moved.body.data.instance_id === 'server-b'
      && aAfter.status === 409 && reason(aAfter) === 'runtime_already_connected' && bAfter.status === 200, [moved.body, aAfter.status, bAfter.status]);
    await q("UPDATE pm.ai_server_heartbeats SET reported_at = now() - interval '10 minutes', accepted_at = now() - interval '10 minutes' WHERE api_key_id = $1", [aiId]);
    const takeover = await beatAs('server-c');
    check('runtime: once the accepted one has been quiet, another takes over on its own', takeover.status === 200, takeover.body);
    const sameAgain = await call(keyRoute.POST, 'POST', `/api/v1/ai-server/agents/${pausedOne}/key`, { id: pausedOne }, ai, undefined, { 'x-runtime-instance': 'server-c' });
    check('runtime: and its own collects go through', sameAgain.status === 201, sameAgain.body);

    // A batch can only continue health the runtime reported with each agent's own key.
    process.env.APP_ENCRYPTION_KEY = sha(randomUUID());
    const agentBeat = await import('../src/app/api/v1/agents/heartbeat/route');
    const individual = (secret: string, instance = 'server-c') => call(agentBeat.POST, 'POST', '/api/v1/agents/heartbeat', {}, secret,
      { working: false, expected_interval_seconds: 60 }, { 'x-runtime-instance': instance });
    const beatIds = await Promise.all(['Wren', 'Alex', 'Sam', 'Toby'].map((n) => agentRow(n, { runtime: true })));
    const keys = await Promise.all(beatIds.map((id) => key(id, ['tasks.read'], '', aiId)));
    // Every count below takes in the work after the answers, and none from before.
    await settle();
    const serverBeatRequests = requests;
    await beatAs('server-c');
    const replies = await Promise.all(keys.map((k) => individual(k)));
    await settle();
    const standaloneRequests = requests - serverBeatRequests;
    const rows = replies.map((r, i) => ({
      member_id: beatIds[i], receipt: r.body?.data?.batch_receipt, working: true, turn_started_at: '2026-12-01T01:00:00Z',
      expected_interval_seconds: 60, status_note: 'On the AI server',
    }));
    check('health: individually authenticated agent beats receive runtime-bound receipts', rows.every((r) => !!r.receipt));
    const batch = (agent_beats: unknown[]) => call(heartbeatRoute.POST, 'POST', '/api/v1/ai-server/heartbeat',
      {}, ai, { ...beat, instance_id: 'server-c', agent_beats });
    // Each request checks current workspace switches and agent defaults.
    // More agents still need their own overrides, project scopes and keys.
    roleReads = moduleReads = 0;
    const oneBeat = await batch(rows.slice(0, 1));
    check('updates: batched receipts also include the PM version', oneBeat.body.data.app_version === status.body.data.app_version && oneBeat.body.data.linked_updates === true);
    await settle();
    const single = { roles: roleReads, modules: moduleReads };
    roleReads = moduleReads = 0;
    const beforeBatch = requests;
    const together = await batch(rows);
    await settle();
    const batchRequests = requests - beforeBatch;
    check('health: the server confirms each agent without extra database load', together.status === 200 &&
      together.body?.data?.accepted_beats?.length === 4 && batchRequests < standaloneRequests, { batchRequests, standaloneRequests });
    check('health: extra agents share the batch workspace switches and role defaults',
      oneBeat.body?.data?.accepted_beats?.length === 1 && single.roles === 1 && roleReads === 1 &&
      moduleReads > 0 && moduleReads <= single.modules,
      { single, roleReads, moduleReads, batchRequests });
    const working = await q<Loose>('SELECT * FROM pm.agent_health WHERE member_id = ANY($1) AND turn_running', [beatIds]);
    check('health: working and started at survive the batch', working.length === 4 &&
      working.every((row) => Date.parse(row.turn_started_at) === Date.parse(rows[0].turn_started_at)));
    const duplicate = await batch([rows[0], rows[0]]);
    check('health: no duplicate beats', duplicate.status === 422 || duplicate.status === 400);
    const crossed = await batch([{ ...rows[0], receipt: rows[1].receipt }, rows[2]]);
    check('health: a receipt for someone else is ignored without losing its neighbours',
      crossed.body?.data?.accepted_beats?.join() === beatIds[2]);
    const differentRuntime = await individual(keys[0], 'server-a');
    const invalid = await batch([{ ...rows[0], receipt: differentRuntime.body?.data?.batch_receipt },
      { ...rows[1], receipt: 'unrecognized' }]);
    check('health: another runtime and a malformed receipt are ignored', invalid.body?.data?.accepted_beats?.length === 0);
    const keyIds = keys.map((k) => keyRows.get(k));
    const { seal } = await import('../src/lib/crypto/app-key');
    const expiredBeat = seal('agent-beat', JSON.stringify({ keyId: keyIds[0], until: Date.now() - 1 }),
      JSON.stringify([beatIds[0], 'server-c']));
    const oldReceipt = await batch([{ ...rows[0], receipt: expiredBeat }]);
    check('health: expired receipts require a new agent beat', oldReceipt.body?.data?.accepted_beats?.length === 0);
    await batch(rows);
    await q('UPDATE pm.api_keys SET paused_at = now() WHERE id = $1', [keyIds[0]]);
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [keyIds[1]]);
    await q('UPDATE pm.team_members SET runtime_hosted = false WHERE id = $1', [beatIds[2]]);
    await q("UPDATE pm.api_keys SET scopes = '{}' WHERE id = $1", [keyIds[3]]);
    const denied = await batch(rows.map((r) => ({ ...r, working: false, turn_started_at: undefined })));
    check('health: paused, revoked, unbound and downscoped keys can no longer beat',
      denied.status === 200 && denied.body?.data?.accepted_beats?.length === 0 &&
      (await q('SELECT * FROM pm.agent_health WHERE member_id = ANY($1) AND turn_running', [beatIds])).length === 4);
    delete process.env.APP_ENCRYPTION_KEY;

    // ── Assistants off ──────────────────────────────────────────────────
    await q('UPDATE pm.business_settings SET assistants_enabled = false');
    const offList = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    const offStatus = await call(statusRoute.GET, 'GET', '/api/v1/ai-server/status', {}, ownerKey);
    check('assistants off: the AI server lists no assistant, and the counts leave them out', offList.status === 200 && !offList.body.data.some((a: Loose) => a.kind === 'personal')
      && offList.body.data.some((a: Loose) => a.kind === 'company') && offStatus.body.data.agents.assistants === 0
      && offStatus.body.data.agents.total === offStatus.body.data.agents.company && offStatus.body.data.assistants_on === false, { list: offList.body, status: offStatus.body });
    const offAssistantCollect = await collect(assistant);
    check('assistants off: an assistant\'s key is not collected (assistants_off)', offAssistantCollect.status === 423 && reason(offAssistantCollect) === 'assistants_off', offAssistantCollect.body);
    await q('UPDATE pm.business_settings SET assistants_enabled = true');

    let dbRefused = '';
    try { await q('UPDATE pm.team_members SET runtime_hosted = true WHERE id = $1', [assistant]); } catch (error) { dbRefused = (error as Error).message; }
    check('database: only a company agent runs on the AI server', /runtime_hosted_company_only/.test(dbRefused), dbRefused);

    // ── X-Act-For over MCP ──────────────────────────────────────────────
    const chatAgent = await agentRow('Cleo');
    const chatKey = await key(chatAgent, ['notifications.manage_own', 'tasks.read', 'agents.act_for']);
    const otherAgent = await agentRow('Otto');
    const pass = async (agent: string, expires: string) => {
      const token = `pd_${randomUUID().replace(/-/g, '')}`;
      await q(`INSERT INTO pm.delegation_tokens (token_hash, agent_id, principal_id, minted_via, expires_at) VALUES ($1, $2, $3, 'session', ${expires})`, [sha(token), agent, morgan]);
      return token;
    };
    const mcp = async (actFor?: string) => {
      const response = await mcpRoute.POST(new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'x-api-key': chatKey, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(actFor === undefined ? {} : { 'x-act-for': actFor }) },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }),
      }));
      return response.status;
    };
    const valid = await mcp(await pass(chatAgent, "now() + interval '15 minutes'"));
    check('mcp act-for: a valid pass on the MCP request works', valid === 200, valid);
    const none = await mcp();
    check('mcp act-for: without one the call is the agent\'s own', none === 200, none);
    const forged = await mcp(`pd_${randomUUID().replace(/-/g, '')}`);
    check('mcp act-for: a forged pass is refused', forged === 401, forged);
    const expired = await mcp(await pass(chatAgent, "now() - interval '1 minute'"));
    check('mcp act-for: an expired pass is refused', expired === 401, expired);
    const borrowed = await mcp(await pass(otherAgent, "now() + interval '15 minutes'"));
    check('mcp act-for: another agent\'s pass is refused', borrowed === 401, borrowed);

    // ── Hiring in an AI setup session ───────────────────────────────────
    const { apiRequestContext } = await import('../src/lib/api/request-context');
    const { hireAgent, sessionCaller } = await import('../src/lib/api/agent-workspace');
    const { decideSetupConfirm } = await import('../src/lib/api/ai-setup');
    const session = (await q<{ id: string }>("INSERT INTO pm.ai_setup_sessions (member_id, kind, client_name, expires_at) VALUES ($1, 'key', 'Claude', now() + interval '1 hour') RETURNING id", [owner]))[0].id;
    const asOwner = sessionCaller(owner, ownerAccess);
    const wanted = [...template.scopes, 'chat.notify'];
    const inSession = await apiRequestContext.run({ via: 'rest', aiSetup: { sessionId: session, memberId: owner, clientName: 'Claude' } } as never,
      () => hireAgent(service, asOwner.caller, asOwner.granter, { name: 'Sage', template_key: template.key, runtime_hosted: true, scopes: wanted } as never, 'http://localhost'));
    const sage = (await q<Loose>('SELECT runtime_key_scopes FROM pm.team_members WHERE id = $1', [inSession.agent.id]))[0];
    const confirmRow = (await q<Loose>('SELECT id, agent_id, api_key_id, scopes FROM pm.ai_setup_confirms WHERE agent_id = $1', [inSession.agent.id]))[0];
    check('hire in a session: the powers that wait on the Owner stay off runtime_key_scopes and are recorded against the agent', !(sage?.runtime_key_scopes ?? []).includes('chat.notify')
      && template.scopes.every((sc) => (sage?.runtime_key_scopes ?? []).includes(sc)) && confirmRow?.api_key_id === null && JSON.stringify(confirmRow?.scopes) === JSON.stringify(['chat.notify'])
      && (inSession as Loose).needs_owner_confirm?.id === confirmRow?.id, { sage, confirmRow, waits: (inSession as Loose).needs_owner_confirm });
    if (confirmRow) await decideSetupConfirm(service, { memberId: owner, access: ownerAccess }, confirmRow.id, true);
    const sageAfter = (await q<Loose>('SELECT runtime_key_scopes FROM pm.team_members WHERE id = $1', [inSession.agent.id]))[0];
    check('hire in a session: the Owner\'s Allow adds them to runtime_key_scopes', (sageAfter?.runtime_key_scopes ?? []).includes('chat.notify'), sageAfter);
    const skyHire = await apiRequestContext.run({ via: 'rest', aiSetup: { sessionId: session, memberId: owner, clientName: 'Claude' } } as never,
      () => hireAgent(service, asOwner.caller, asOwner.granter, { name: 'Sky', template_key: template.key, runtime_hosted: true, scopes: wanted } as never, 'http://localhost'));
    const skyId = skyHire.agent.id;
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [skyId, wanted]);
    await q("UPDATE pm.api_keys SET scopes = array_append(scopes, 'chat.notify') WHERE id = $1 AND NOT ('chat.notify' = ANY(scopes))", [aiId]);
    const skyKey = await collect(skyId);
    const skyConfirm = (await q<Loose>('SELECT id FROM pm.ai_setup_confirms WHERE agent_id = $1', [skyId]))[0];
    const skyBefore = skyKey.body?.data?.key?.scopes ?? [];
    if (skyConfirm) await decideSetupConfirm(service, { memberId: owner, access: ownerAccess }, skyConfirm.id, true);
    const skyLive = (await q<Loose>('SELECT scopes FROM pm.api_keys WHERE id = $1', [skyKey.body?.data?.key?.id]))[0];
    check('hire in a session: the Owner\'s Allow after the AI server collected the key adds the powers to that live key', skyKey.status === 201 && !skyBefore.includes('chat.notify')
      && (skyLive?.scopes ?? []).includes('chat.notify'), { status: skyKey.status, skyBefore, skyLive });
    const outside = await hireAgent(service, asOwner.caller, asOwner.granter, { name: 'Sol', template_key: template.key, runtime_hosted: true } as never, 'http://localhost');
    const sol = (await q<Loose>('SELECT runtime_key_scopes FROM pm.team_members WHERE id = $1', [outside.agent.id]))[0];
    check('hire outside a session: the template\'s scopes are stored as they are, nothing waits', JSON.stringify([...(sol?.runtime_key_scopes ?? [])].sort()) === JSON.stringify([...template.scopes].sort())
      && !(outside as Loose).needs_owner_confirm, { sol, outside: (outside as Loose).needs_owner_confirm });

    // ── Replacing the AI server key ─────────────────────────────────────
    const withdrawn = await past('Withdrawn', aiId);
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE team_member_id = $1', [withdrawn]);
    const collectedBefore = await q('SELECT id FROM pm.api_keys WHERE created_by_key_id = $1 AND revoked_at IS NULL', [aiId]);
    const replaced = await makeAiServerKey(service, ownerAccess, owner, { replaceKeyId: aiId });
    const oldRow = (await q<Loose>('SELECT revoked_at FROM pm.api_keys WHERE id = $1', [aiId]))[0];
    const collectedAfter = await q('SELECT id FROM pm.api_keys WHERE created_by_key_id = $1 AND revoked_at IS NULL', [aiId]);
    check('replace: a new AI server key, the old one revoked with every key it collected', !!replaced.secret && replaced.key.id !== aiId && oldRow.revoked_at !== null
      && collectedBefore.length > 0 && collectedAfter.length === 0, { revoked: replaced.revoked_key_ids?.length, collectedBefore: collectedBefore.length });
    const recovery = await call(keyRoute.POST, 'POST', `/api/v1/ai-server/agents/${reform}/key`, { id: reform }, replaced.secret);
    check('replace: the replacement server collects the narrowed key after revocation', recovery.status === 201 && recovery.body.data.key.scopes.join() === 'tasks.read');
    const withdrawnResult = await call(keyRoute.POST, 'POST', `/api/v1/ai-server/agents/${withdrawn}/key`, { id: withdrawn }, replaced.secret);
    check('replace: credentials revoked separately stay revoked', withdrawnResult.status === 409 && reason(withdrawnResult) === 'manual_connection');
    const oldUse = await call(agentsRoute.GET, 'GET', '/api/v1/ai-server/agents', {}, ai);
    check('replace: the old key stops at once', oldUse.status === 401, oldUse.body);

    // ── The two files ───────────────────────────────────────────────────
    const { AI_PRICES } = await import('../src/lib/ai-prices');
    const base = { pmUrl: 'https://pm.example.com', key: ai };
    const compose = runtimeComposeFile({ image: 'ghcr.io/example/agent-runtime', version: '2.0.78' });
    for (const provider of ['openai', 'anthropic'] as const) {
      const { models, envKey } = RUNTIME_PROVIDERS[provider];
      const model = models[0].value;
      const providerKey = 'sk-synthetic-only';
      const input = { ...base, provider, providerKey, model };
      for (const choice of models) {
        const file = runtimeEnvFile({ ...input, model: choice.value });
        check(`files: ${provider} model is listed and exported`, AI_PRICES.some((p) => p.match === choice.value)
          && file.includes(`MODEL=${choice.value}\n`) && file.includes(`${envKey}=${providerKey}\n`)
          && file.includes(`MODEL_PROVIDER=${provider}\n`) && file.includes(`AI_SERVER_KEY=${ai}\n`)
          && file.includes('PM_URL=https://pm.example.com\n') && file.match(/_API_KEY=/g)?.length === 1);
      }
      const manual = runtimeEnvFile({ ...base, provider, model, keyOnServer: true });
      check(`files: ${provider} manual template prompts for the key`, manual.includes(`${envKey}=\n`)
        && !manual.includes('paste-your-') && runtimeCommands(provider, true)[0].includes(envKey!));
      for (const invalid of [
        { model: undefined }, { model: 'AUTO' }, { model: 'bad\nMODEL=auto' },
        { model: RUNTIME_PROVIDERS[provider === 'openai' ? 'anthropic' : 'openai'].models[0].value },
        { providerKey: '' }, { providerKey: 'paste-your-anthropic-api-key-here' },
        { providerKey: 'sk-test\nBAD=1' }, { providerKey: 'sk-${TOKEN}' }, { key: '' },
        { pmUrl: 'https://pm.example.test\nBAD=1' }, { timeZone: 'UTC\nBAD=1' },
        { backupPassphrase: 'too-short' }, { backupPassphrase: '0123456789abcdef\nBAD=1' },
      ]) {
        let rejected = false;
        try { runtimeEnvFile({ ...input, ...invalid }); } catch { rejected = true; }
        check(`files: ${provider} rejects invalid ${Object.keys(invalid)[0]}`, rejected);
      }
    }
    const codexEnv = runtimeEnvFile({ ...base, provider: 'codex' });
    check('files: ChatGPT uses auto, no API key and one login command', codexEnv.includes('MODEL=auto\n')
      && !/_API_KEY=/.test(codexEnv) && runtimeCommands('codex').includes('docker compose exec runtime runtime login'));
    check('files: compose.yml is the v1 contract with no secret in it', compose.includes('image: ghcr.io/example/agent-runtime:2.0.78') && compose.includes('env_file: .env')
      && compose.includes('runtime-data:/data') && compose.includes('restart: unless-stopped') && compose.includes('"runtime", "health"') && !compose.includes(ai), compose);

    // Replace key on a company-only key: the new key runs exactly what the old one ran.
    const companyOnlyKey = await makeAiServerKey(service, ownerAccess, owner);
    await q('UPDATE pm.api_keys SET host_all_assistants = false WHERE id = $1', [companyOnlyKey.key.id]);
    const replacement = await makeAiServerKey(service, ownerAccess, owner, { replaceKeyId: companyOnlyKey.key.id as string });
    const [kept] = await q<Loose>('SELECT host_all_assistants, host_all_runtime_agents, host_agent_ids FROM pm.api_keys WHERE id = $1', [replacement.key.id]);
    check('replace: a company-only key stays company-only (assistants are not turned back on)', kept?.host_all_assistants === false && kept?.host_all_runtime_agents === true
      && Array.isArray(kept?.host_agent_ids) && kept.host_agent_ids.length === 0, kept);
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`ai-server-runtime: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  x ${failure}`);
    process.exit(1);
  }
  console.log(`ai-server-runtime: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
