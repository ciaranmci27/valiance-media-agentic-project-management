/**
 * Permission gaps (20261204700000_permission_gaps.sql): everything in the app
 * reachable, safely, over the API and MCP, each behind its own permission.
 *
 * On a database from schema.sql as it stood before the migration (cut at its
 * banner), with roles, overrides and keys as an install has them, the
 * migration (run twice) keeps everyone's access under the new names:
 * initiatives.read where tasks.read was, initiatives.manage where
 * tasks.create was (each denied where the old one was denied), the new
 * scopes on the keys that reached the same calls, a connected app's key
 * included, its guard back on afterwards.
 *
 * On the full schema behind the real v1 routes and MCP server (the parity
 * harness):
 * - Initiatives: a projects-only key keeps the list and gets 403 on the log;
 *   initiatives.read reads and writes the log; creating needs
 *   initiatives.manage; projects.manage still moves one to Trash; a task
 *   brief shows its initiative to any key that reads the task, as before;
 *   initiatives.manage never opens the log.
 * - Settings > Email: a manager's read-only key keeps its reads, gains no
 *   write; Connect AI carries inbound_email.personal.
 * - Team pay (rates, adjustments, payouts), credential sharing, the personal
 *   inbox switch and moving a conversation's tasks refuse agents' keys and
 *   work for a person's; the database changes only on the allowed calls.
 * - ?scope=team|agents narrows the v1 notifications list, groups, done and
 *   mark-all-read, and the MCP tools pass it on.
 * - POST /api/v1/entity-files with notify tells the team, and needs
 *   notifications.send.
 *
 *   npm run -s test:permission-gaps
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { createHarness, type Handler, type Harness } from './parity/harness';

const MIGRATION = '20261204700000_permission_gaps.sql';
const BANNER = `-- PERMISSION GAPS (${MIGRATION})`;

let passed = 0;
const failures: string[] = [];
const check: Harness['check'] = (label, ok, detail) => {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
};
const routes = <M extends object>(module: M) => module as unknown as Record<keyof M, Handler>;

// ── The migration keeps everyone's access ─────────────────────────────
async function migrationKeepsAccess() {
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  const at = schema.indexOf(BANNER);
  check('schema.sql ends with the migration under its banner, word for word', at > 0
    && schema.slice(at).includes(readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8').trim()));
  const before = schema.slice(0, schema.lastIndexOf('-- ====', at));
  const db = await createFullSchemaDatabase({ schemaSql: before });
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  try {
    check('before: no role holds the initiative permissions', (await q("SELECT 1 FROM pm.role_permissions WHERE permission_key LIKE 'initiatives.%'")).length === 0);
    const member = async (name: string, role: string) => (await q<{ id: string }>(
      'INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, `${name.toLowerCase()}@gaps.example`, role]))[0].id;
    const reader = await member('Reader', 'guest');
    const noCreate = await member('Nocreate', 'member');
    const person = await member('Person', 'member');
    const robot = await member('Robot', 'agent');
    const hidden = await member('Hidden', 'member');
    const builder = await member('Builder', 'member');
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES
      ($1, 'tasks.read', 'api', 'allow'), ($2, 'tasks.create', 'app', 'deny'), ($2, 'tasks.create', 'api', 'deny'),
      ($3, 'inbound_email.personal', 'app', 'deny'), ($4, 'tasks.read', 'app', 'deny'), ($4, 'tasks.read', 'api', 'deny'),
      ($5, 'tasks.read', 'app', 'deny'), ($5, 'tasks.read', 'api', 'deny'), ($5, 'tasks.create', 'app', 'allow'), ($5, 'tasks.create', 'api', 'allow')`, [reader, noCreate, person, hidden, builder]);
    const key = async (memberId: string, scopes: string[], permissions = 'scoped') => (await q<{ id: string }>(
      `INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
       VALUES ('Gap key', 'pk_live', md5(random()::text), $1, $2, $3) RETURNING id`, [memberId, scopes, permissions]))[0].id;
    const projectsOnly = await key(person, ['projects.read']);
    const creator = await key(person, ['projects.read', 'tasks.read', 'tasks.create']);
    const connection = await key(person, ['projects.read', 'tasks.read', 'tasks.create'], 'connection');
    const inboxReader = await key(person, ['inbound_email.read', 'inbound_email.signal']);
    const inboxTriager = await key(person, ['inbound_email.read', 'inbound_email.triage']);
    const agentKey = await key(robot, ['projects.read', 'tasks.read', 'tasks.create']);
    const revoked = await key(person, ['tasks.read']);
    const createOnly = await key(person, ['projects.read', 'tasks.create']);
    await q('UPDATE pm.api_keys SET revoked_at = now() WHERE id = $1', [revoked]);

    const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8');
    await db.exec(sql);
    await db.exec(sql);

    const roleHolds = async (role: string, permission: string, channel: string) =>
      (await q('SELECT 1 FROM pm.role_permissions WHERE role = $1 AND permission_key = $2 AND access_channel = $3', [role, permission, channel])).length === 1;
    check('roles: whoever held tasks.read holds initiatives.read, on the same channel', await roleHolds('member', 'initiatives.read', 'app')
      && await roleHolds('member', 'initiatives.read', 'api') && await roleHolds('guest', 'initiatives.read', 'app') && await roleHolds('admin', 'initiatives.read', 'api')
      && await roleHolds('agent', 'initiatives.read', 'api'));
    check('roles: whoever held tasks.create holds initiatives.manage; a guest still does not', await roleHolds('member', 'initiatives.manage', 'app')
      && await roleHolds('admin', 'initiatives.manage', 'api') && await roleHolds('agent', 'initiatives.manage', 'api') && !await roleHolds('guest', 'initiatives.manage', 'app'));
    check('roles: inbound_email.personal is held on the API wherever it is in the app, never by agents', await roleHolds('member', 'inbound_email.personal', 'api')
      && await roleHolds('admin', 'inbound_email.personal', 'api') && !await roleHolds('agent', 'inbound_email.personal', 'api'));
    const effective = async (memberId: string, permission: string, channel: string) =>
      (await q<{ ok: boolean }>('SELECT pm.member_has_permission($1, $2, $3) AS ok', [memberId, permission, channel]))[0].ok;
    const override = async (memberId: string, permission: string, channel: string) =>
      (await q<{ effect: string }>('SELECT effect FROM pm.team_member_permissions WHERE member_id = $1 AND permission_key = $2 AND access_channel = $3', [memberId, permission, channel]))[0]?.effect ?? null;
    check('overrides: an allow of tasks.read allows initiatives.read; a deny of tasks.create denies initiatives.manage', await override(reader, 'initiatives.read', 'api') === 'allow'
      && await override(noCreate, 'initiatives.manage', 'app') === 'deny' && await override(noCreate, 'initiatives.manage', 'api') === 'deny');
    check('overrides: a deny of tasks.read denies initiatives.read on every channel, so nobody gains a read', await override(hidden, 'initiatives.read', 'app') === 'deny'
      && await override(hidden, 'initiatives.read', 'api') === 'deny' && !await effective(hidden, 'initiatives.read', 'app') && !await effective(hidden, 'initiatives.read', 'api'));
    check('overrides: tasks.read denied and tasks.create allowed: initiatives.manage, and no log (manage never opens it)', await effective(builder, 'initiatives.manage', 'app')
      && await effective(builder, 'initiatives.manage', 'api') && !await effective(builder, 'initiatives.read', 'app') && !await effective(builder, 'initiatives.read', 'api'));
    const logPolicy = (await q<{ qual: string }>("SELECT qual FROM pg_policies WHERE schemaname = 'pm' AND tablename = 'initiative_entries' AND policyname = 'initiative_entries_select'"))[0]?.qual ?? '';
    const activity = (await q<{ src: string }>("SELECT prosrc AS src FROM pg_proc WHERE proname = 'can_read_activity' AND pronamespace = 'pm'::regnamespace"))[0]?.src ?? '';
    const trash = (await q<{ src: string }>("SELECT prosrc AS src FROM pg_proc WHERE proname = 'can_trash_record' AND pronamespace = 'pm'::regnamespace"))[0]?.src ?? '';
    const entriesTrash = trash.slice(trash.indexOf("WHEN 'initiative_entries'"), trash.indexOf("WHEN 'groups'"));
    const activityEntry = activity.slice(activity.indexOf("'initiative_entry'"), activity.indexOf('ELSE', activity.indexOf("'initiative_entry'")));
    check('log: its policy, its activity and Trash of an entry read initiatives.read, never initiatives.manage', /initiatives\.read/.test(logPolicy) && !/initiatives\.manage/.test(logPolicy)
      && /initiatives\.read/.test(activityEntry) && !/initiatives\.manage/.test(activityEntry) && /initiatives\.read/.test(entriesTrash) && !/initiatives\.manage/.test(entriesTrash),
      { logPolicy, activityEntry, entriesTrash });
    check('overrides: a deny of inbound_email.personal in the app denies it on the API', await override(person, 'inbound_email.personal', 'api') === 'deny');
    check('effective: the member who may not create tasks may not manage initiatives, and still uses the log', !await effective(noCreate, 'initiatives.manage', 'app')
      && await effective(noCreate, 'initiatives.read', 'app'));
    const scopes = async (id: string) => (await q<{ scopes: string[] }>('SELECT scopes FROM pm.api_keys WHERE id = $1', [id]))[0].scopes;
    check('keys: a key that read projects but not tasks gains nothing (it keeps the initiatives list through projects.read, and no log)', JSON.stringify(await scopes(projectsOnly)) === JSON.stringify(['projects.read']));
    const creatorScopes = await scopes(creator);
    const connectionScopes = await scopes(connection);
    check('keys: a key that created tasks manages initiatives, and a person\'s reaches their own inbox', ['initiatives.read', 'initiatives.manage', 'inbound_email.personal'].every((scope) => creatorScopes.includes(scope)), creatorScopes);
    check('keys: a connected app\'s key keeps its reach under the new names: the log, initiatives, and its person\'s own inbox',
      ['initiatives.read', 'initiatives.manage', 'inbound_email.personal'].every((scope) => connectionScopes.includes(scope)), connectionScopes);
    check('keys: only a key that triaged gains inbound_email.manage; a read or signal key gains no write', (await scopes(inboxTriager)).includes('inbound_email.manage')
      && !(await scopes(inboxReader)).includes('inbound_email.manage'), { triager: await scopes(inboxTriager), reader: await scopes(inboxReader) });
    check('keys: an agent\'s key never gains inbound_email.personal', !(await scopes(agentKey)).includes('inbound_email.personal') && (await scopes(agentKey)).includes('initiatives.manage'));
    const createOnlyScopes = await scopes(createOnly);
    check('keys: a key with tasks.create but no tasks.read gains initiatives.manage and no log', createOnlyScopes.includes('initiatives.manage') && !createOnlyScopes.includes('initiatives.read'), createOnlyScopes);
    check('keys: a revoked key is left as it was', JSON.stringify(await scopes(revoked)) === JSON.stringify(['tasks.read']));
    check('keys: running it twice adds nothing twice', (await scopes(creator)).filter((s) => s === 'initiatives.read').length === 1);
    const guarded = await db.query('UPDATE pm.api_keys SET scopes = $2 WHERE id = $1', [connection, ['projects.read']]).then(() => 'changed', (error: Error) => error.message);
    check('keys: a connected app\'s key is guarded again afterwards', /connected app/.test(guarded), guarded);
  } finally {
    await db.close();
  }
}

// ── Behaviour over REST and MCP ───────────────────────────────────────
async function initiatives(h: Harness) {
  const { q, key, call, tool, members } = h;
  const list = routes(await import('../src/app/api/v1/projects/[id]/initiatives/route'));
  const one = routes(await import('../src/app/api/v1/projects/[id]/initiatives/[initiativeId]/route'));
  const entries = routes(await import('../src/app/api/v1/projects/[id]/initiatives/[initiativeId]/entries/route'));
  const taskOne = routes(await import('../src/app/api/v1/tasks/[id]/brief/route'));
  const P = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Gaps initiatives') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [P, members.member, members.agent]);
  // As a key with only projects.read is after the migration: it gained nothing.
  const projectsOnly = await key(members.member, ['projects.read']);
  const tasksOnly = await key(members.member, ['projects.read', 'tasks.read', 'tasks.create']);
  const logKey = await key(members.member, ['projects.read', 'initiatives.read']);
  const manager = await key(members.member, ['projects.read', 'initiatives.read', 'initiatives.manage']);
  const path = `/api/v1/projects/${P}/initiatives`;
  const refusedMake = await call(list.POST, logKey, 'POST', path, { id: P }, { name: 'Gaps refused' });
  check('initiatives: initiatives.read alone does not create one (403)', refusedMake.status === 403, refusedMake.json);
  const made = await call(list.POST, manager, 'POST', path, { id: P }, { name: 'Gaps launch' });
  const I = made.json.data?.id as string;
  const listed = await call(list.GET, projectsOnly, 'GET', path, { id: P });
  const got = await call(one.GET, projectsOnly, 'GET', `${path}/${I}`, { id: P, initiativeId: I });
  check('initiatives: a projects-only key keeps the list and the initiative, with the log left out', made.status === 201 && listed.status === 200
    && (listed.json.data ?? []).some((row: { id: string }) => row.id === I) && got.status === 200 && got.json.data?.recent_entries === null, { made: made.json, listed: listed.json, got: got.json });
  const noLog = await call(entries.GET, projectsOnly, 'GET', `${path}/${I}/entries`, { id: P, initiativeId: I });
  check('initiatives: a projects-only key gets 403 on the log', noLog.status === 403, noLog.json);
  const managerNoRead = await key(members.member, ['projects.read', 'initiatives.manage']);
  const manageLog = await call(entries.GET, managerNoRead, 'GET', `${path}/${I}/entries`, { id: P, initiativeId: I });
  const manageWrite = await call(entries.POST, managerNoRead, 'POST', `${path}/${I}/entries`, { id: P, initiativeId: I }, { kind: 'note', title: 'Gaps manage note' });
  check('initiatives: initiatives.manage without initiatives.read neither reads nor writes the log (403)', manageLog.status === 403 && manageWrite.status === 403, { manageLog: manageLog.json, manageWrite: manageWrite.json });
  const logged = await call(entries.POST, logKey, 'POST', `${path}/${I}/entries`, { id: P, initiativeId: I }, { kind: 'note', title: 'Gaps note' });
  const logRead = await call(entries.GET, logKey, 'GET', `${path}/${I}/entries`, { id: P, initiativeId: I });
  check('initiatives: initiatives.read reads and writes the log, without initiatives.manage (as tasks.read did)', logged.status === 201 && logRead.status === 200, { logged: logged.json, logRead: logRead.json });
  check('initiatives: nothing was made by the refused call', (await q("SELECT 1 FROM pm.initiatives WHERE name = 'Gaps refused'")).length === 0);
  const mcpRefused = await tool(tasksOnly, 'create_initiative', { project_id: P, name: 'Gaps mcp refused' });
  const mcpMade = await tool(manager, 'create_initiative', { project_id: P, name: 'Gaps mcp' });
  check('initiatives mcp: create_initiative is offered and works with initiatives.manage, not with tasks.create alone', !mcpRefused.listed && mcpRefused.result.ok !== true
    && mcpMade.listed && mcpMade.result.ok === true, { mcpRefused: mcpRefused.result, mcpMade: mcpMade.result });
  // Trash: whoever manages projects, whatever their initiatives.manage, as before.
  const projectManager = await key(members.owner, ['projects.read', 'projects.read_all', 'projects.manage']);
  const trashed = await call(one.DELETE, projectManager, 'DELETE', `${path}/${I}`, { id: P, initiativeId: I });
  check('initiatives: projects.manage moves one to Trash without initiatives.manage', trashed.status === 200, trashed.json);
  // A task brief carries its initiative for a key that holds initiatives.manage alone.
  const I2 = mcpMade.result.data?.id as string;
  const T = (await q<{ id: string }>('INSERT INTO pm.tasks (project_id, title, initiative_id) VALUES ($1, $2, $3) RETURNING id', [P, 'Gaps brief task', I2]))[0].id;
  const managerOnly = await key(members.member, ['projects.read', 'tasks.read']);
  const brief = await call(taskOne.GET, managerOnly, 'GET', `/api/v1/tasks/${T}/brief`, { id: T });
  check('task brief: it carries the task\'s initiative, as before, for a key with no initiative scope at all', brief.status === 200 && brief.json.data?.initiative?.id === I2, brief.json);
}

async function emailReads(h: Harness) {
  const { key, call, members } = h;
  const inboxes = routes(await import('../src/app/api/v1/inbox/inboxes/route'));
  const readKey = await key(members.owner, ['inbound_email.read']);
  const listed = await call(inboxes.GET, readKey, 'GET', '/api/v1/inbox/inboxes');
  const made = await call(inboxes.POST, readKey, 'POST', '/api/v1/inbox/inboxes', {}, {
    name: 'Gaps desk', address: 'desk@gaps.example', routing_local_part: '', routing_domain: '', handler_member_id: null, enabled: true, retention_days: 30,
    max_attachment_mb: 10, agent_readable_types: [], summary_interval_minutes: 60, filter_auto_mail: true, access_member_ids: [],
  });
  check('email: a manager\'s read-only key keeps reading Settings > Email and gains no write', listed.status === 200 && made.status === 403, { listed: listed.json, made: made.json });
  const { CONNECT_SCOPES } = await import('../src/lib/connect-ai');
  check('connect: a connected AI tool reaches its person\'s own inbox (inbound_email.personal)', CONNECT_SCOPES.includes('inbound_email.personal'));
}

async function payroll(h: Harness) {
  const { q, key, call, tool, toolNames, members } = h;
  const rates = routes(await import('../src/app/api/v1/payroll/rates/route'));
  const adjustments = routes(await import('../src/app/api/v1/payroll/adjustments/route'));
  const payouts = routes(await import('../src/app/api/v1/payroll/payouts/route'));
  const PAY = ['compensation.manage', 'payouts.manage'];
  const ownerKey = await key(members.owner, PAY);
  const ownerNoScope = await key(members.owner, ['tasks.read']);
  // The agent is given both on the API, so only the people-only rule stands in its way.
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
    SELECT $1, k, 'api', 'allow' FROM unnest($2::text[]) AS k ON CONFLICT DO NOTHING`, [members.agent, PAY]);
  const agentKey = await key(members.agent, PAY);

  const rateBody = { member_id: members.member, hourly_rate: 42, effective_at: '2026-01-01' };
  const agentRate = await call(rates.POST, agentKey, 'POST', '/api/v1/payroll/rates', {}, rateBody);
  check('payroll: an agent\'s key may not schedule a pay rate (403 people_only)', agentRate.status === 403 && agentRate.json.error?.details?.reason === 'people_only', agentRate.json);
  const noScope = await call(rates.POST, ownerNoScope, 'POST', '/api/v1/payroll/rates', {}, rateBody);
  check('payroll: a key without compensation.manage is refused (403 missing_key_scope)', noScope.status === 403 && noScope.json.error?.details?.reason === 'missing_key_scope', noScope.json);
  check('payroll: refused calls wrote no rate', (await q('SELECT 1 FROM pm.team_member_hourly_rates WHERE member_id = $1 AND hourly_rate = 42', [members.member])).length === 0);
  const rate = await call(rates.POST, ownerKey, 'POST', '/api/v1/payroll/rates', {}, rateBody);
  check('payroll: an Owner\'s key schedules it (201), recorded as theirs', rate.status === 201
    && (await q<{ created_by: string }>('SELECT created_by FROM pm.team_member_hourly_rates WHERE member_id = $1 AND hourly_rate = 42', [members.member]))[0]?.created_by === members.owner, rate.json);
  const ownerPaid = await call(rates.POST, ownerKey, 'POST', '/api/v1/payroll/rates', {}, { ...rateBody, member_id: members.owner });
  check('payroll: an Owner is never paid (409 not_payable)', ownerPaid.status === 409 && ownerPaid.json.error?.details?.reason === 'not_payable', ownerPaid.json);

  const bonus = await call(adjustments.POST, ownerKey, 'POST', '/api/v1/payroll/adjustments', {}, { member_id: members.member, adjustment_type: 'bonus', amount: 150, effective_date: '2026-02-01', description: 'Gaps bonus' });
  const agentBonus = await call(adjustments.POST, agentKey, 'POST', '/api/v1/payroll/adjustments', {}, { member_id: members.member, adjustment_type: 'bonus', amount: 9, effective_date: '2026-02-01' });
  check('payroll: an Owner records a bonus; an agent may not', bonus.status === 201 && bonus.json.data?.amount !== undefined && agentBonus.status === 403
    && (await q("SELECT 1 FROM pm.team_member_earning_adjustments WHERE member_id = $1 AND amount = 9", [members.member])).length === 0, { bonus: bonus.json, agentBonus: agentBonus.json });
  const adjustmentId = bonus.json.data?.id as string;
  const payout = { member_id: members.member, payment_date: '2026-02-15', amount: 150, payment_method: 'Bank transfer', allocations: [{ adjustment_id: adjustmentId, allocated_amount: 150 }] };
  const agentPayout = await call(payouts.POST, agentKey, 'POST', '/api/v1/payroll/payouts', {}, payout);
  check('payroll: an agent may not record a payout (403 people_only)', agentPayout.status === 403 && agentPayout.json.error?.details?.reason === 'people_only', agentPayout.json);
  const short = await call(payouts.POST, ownerKey, 'POST', '/api/v1/payroll/payouts', {}, { ...payout, amount: 100 });
  check('payroll: allocations that do not add up are refused (409), nothing kept', short.status === 409
    && (await q('SELECT 1 FROM pm.team_member_payouts WHERE member_id = $1', [members.member])).length === 0, short.json);
  const paid = await call(payouts.POST, ownerKey, 'POST', '/api/v1/payroll/payouts', {}, payout);
  const rows = await q<{ amount: string; created_by: string }>('SELECT amount, created_by FROM pm.team_member_payouts WHERE member_id = $1', [members.member]);
  check('payroll: an Owner records the payout with its split, as theirs', paid.status === 201 && rows.length === 1 && Number(rows[0].amount) === 150 && rows[0].created_by === members.owner, { paid: paid.json, rows });
  const agentTools = await toolNames(agentKey);
  const viaTool = await tool(ownerKey, 'add_pay_adjustment', { member_id: members.member, adjustment_type: 'deduction', amount: 5, effective_date: '2026-03-01' });
  check('payroll mcp: the pay tools are an Owner\'s, never an agent\'s', viaTool.listed && viaTool.result.ok === true
    && !['schedule_pay_rate', 'add_pay_adjustment', 'record_payout'].some((name) => agentTools.includes(name)), { viaTool: viaTool.result });
}

async function credentials(h: Harness) {
  const { q, key, call, tool, members } = h;
  const share = routes(await import('../src/app/api/v1/projects/[id]/credentials/[credentialId]/members/route'));
  const P = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Gaps vault') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [P, members.member, members.agent]);
  const C = (await q<{ id: string }>("INSERT INTO pm.project_credentials (project_id, label, encrypted_data, iv) VALUES ($1, 'Gaps login', 'sealed', 'iv') RETURNING id", [P]))[0].id;
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'credentials.manage', 'api', 'allow') ON CONFLICT DO NOTHING`, [members.agent]);
  const ownerKey = await key(members.owner, ['projects.read', 'projects.read_all', 'credentials.manage']);
  const agentKey = await key(members.agent, ['projects.read', 'credentials.manage']);
  const path = `/api/v1/projects/${P}/credentials/${C}/members`;
  const shared = async () => (await q<{ member_id: string }>('SELECT member_id FROM pm.project_credential_members WHERE credential_id = $1', [C])).map((row) => row.member_id);
  const agentShare = await call(share.PUT, agentKey, 'PUT', path, { id: P, credentialId: C }, { member_ids: [members.agent] });
  check('credentials: an agent never changes who sees a secret (403 people_only)', agentShare.status === 403 && agentShare.json.error?.details?.reason === 'people_only' && (await shared()).length === 0, agentShare.json);
  const outsider = await call(share.PUT, ownerKey, 'PUT', path, { id: P, credentialId: C }, { member_ids: [members.admin] });
  check('credentials: only the project\'s members (422 not_project_member)', outsider.status === 422 && outsider.json.error?.details?.reason === 'not_project_member' && (await shared()).length === 0, outsider.json);
  const ok = await call(share.PUT, ownerKey, 'PUT', path, { id: P, credentialId: C }, { member_ids: [members.member] });
  check('credentials: an Owner shares it, and no value is answered', ok.status === 200 && JSON.stringify(await shared()) === JSON.stringify([members.member])
    && !JSON.stringify(ok.json).includes('sealed'), ok.json);
  const cleared = await tool(ownerKey, 'share_credential', { project_id: P, credential_id: C, member_ids: [] });
  check('credentials mcp: share_credential with [] shares it with nobody', cleared.listed && cleared.result.ok === true && (await shared()).length === 0, cleared.result);
}

async function inboxMoves(h: Harness) {
  const { key, call, tool, members } = h;
  const move = routes(await import('../src/app/api/v1/inbox/threads/[threadId]/move-tasks/route'));
  const agentKey = await key(members.agent, ['inbound_email.read', 'inbound_email.triage']);
  const ownerKey = await key(members.owner, ['inbound_email.read', 'inbound_email.triage', 'projects.read_all']);
  const thread = '7a1c0000-0000-4000-8000-00000000b001';
  const body = { project_id: '7a1c0000-0000-4000-8000-00000000b002', dry_run: true };
  const agentMove = await call(move.POST, agentKey, 'POST', `/api/v1/inbox/threads/${thread}/move-tasks`, { threadId: thread }, body);
  check('inbox: an agent never moves a conversation\'s tasks (403 people_only)', agentMove.status === 403 && agentMove.json.error?.details?.reason === 'people_only', agentMove.json);
  const missing = await call(move.POST, ownerKey, 'POST', `/api/v1/inbox/threads/${thread}/move-tasks`, { threadId: thread }, body);
  check('inbox: a person\'s dry run on a conversation they cannot read is 404', missing.status === 404, missing.json);
  const viaTool = await tool(ownerKey, 'move_inbox_thread_tasks', { thread_id: thread, ...body });
  check('inbox mcp: move_inbox_thread_tasks is a person\'s tool and reaches the route', viaTool.listed && viaTool.result.status === 404, viaTool.result);
}

async function personalPolicy(h: Harness) {
  const { q, key, call, members } = h;
  const policy = routes(await import('../src/app/api/v1/inbox/personal-policy/route'));
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'inbound_email.manage', 'api', 'allow') ON CONFLICT DO NOTHING`, [members.agent]);
  const agentKey = await key(members.agent, ['inbound_email.manage']);
  const before = (await q<{ v: boolean }>('SELECT owners_read_personal_inboxes AS v FROM pm.business_settings LIMIT 1'))[0].v;
  const refused = await call(policy.PUT, agentKey, 'PUT', '/api/v1/inbox/personal-policy', {}, { owners_read_personal: !before });
  check('personal policy: an agent with inbound_email.manage is refused (403 people_only), nothing changes', refused.status === 403 && refused.json.error?.details?.reason === 'people_only'
    && (await q<{ v: boolean }>('SELECT owners_read_personal_inboxes AS v FROM pm.business_settings LIMIT 1'))[0].v === before, refused.json);
}

async function notificationScopes(h: Harness) {
  const { q, key, call, tool, members } = h;
  const list = routes(await import('../src/app/api/v1/notifications/route'));
  const groups = routes(await import('../src/app/api/v1/notifications/groups/route'));
  const done = routes(await import('../src/app/api/v1/notifications/done/route'));
  const markAll = routes(await import('../src/app/api/v1/notifications/mark-all-read/route'));
  const add = async (title: string, category: string, entity: string) => (await q<{ id: string }>(
    "INSERT INTO pm.team_member_notifications (user_id, title, message, entity_type, entity_id, category) VALUES ($1, $2, 'Gaps', 'task', $3, $4) RETURNING id",
    [members.admin, title, entity, category]))[0].id;
  const team = await add('Gaps: a comment', 'task_comments', '8b1c0000-0000-4000-8000-00000000c001');
  const agent = await add('Gaps: an agent wrote', 'agent_message', '8b1c0000-0000-4000-8000-00000000c002');
  const own = await key(members.admin, ['notifications.manage_own']);
  const ids = (rows: { id: string }[] | undefined) => (rows ?? []).map((row) => row.id);
  const all = await call(list.GET, own, 'GET', '/api/v1/notifications?view=updates');
  const teamOnly = await call(list.GET, own, 'GET', '/api/v1/notifications?view=updates&scope=team');
  const agentsOnly = await call(list.GET, own, 'GET', '/api/v1/notifications?scope=agents');
  check('notifications: left out, scope lists both, as before', ids(all.json.data).includes(team) && ids(all.json.data).includes(agent), all.json);
  check('notifications: scope=team leaves agent notices out, scope=agents keeps them alone', ids(teamOnly.json.data).includes(team) && !ids(teamOnly.json.data).includes(agent)
    && ids(agentsOnly.json.data).includes(agent) && !ids(agentsOnly.json.data).includes(team), { teamOnly: teamOnly.json, agentsOnly: agentsOnly.json });
  const bad = await call(list.GET, own, 'GET', '/api/v1/notifications?scope=everyone');
  check('notifications: any other scope is 400 invalid_scope', bad.status === 400 && bad.json.error?.details?.reason === 'invalid_scope', bad.json);
  const grouped = await call(groups.GET, own, 'GET', '/api/v1/notifications/groups?scope=agents');
  const groupIds = (grouped.json.data?.groups ?? []).map((g: { latest: { id: string } }) => g.latest.id);
  check('notifications: groups narrow to a scope', grouped.status === 200 && groupIds.includes(agent) && !groupIds.includes(team), grouped.json);
  const read = await call(markAll.POST, own, 'POST', '/api/v1/notifications/mark-all-read?scope=agents', {}, {});
  const isRead = async (id: string) => (await q<{ is_read: boolean; done_at: string | null }>('SELECT is_read, done_at FROM pm.team_member_notifications WHERE id = $1', [id]))[0];
  check('notifications: mark-all-read?scope=agents reads agent notices only', read.status === 200 && (await isRead(agent)).is_read && !(await isRead(team)).is_read, read.json);
  const finished = await call(done.POST, own, 'POST', '/api/v1/notifications/done?scope=team', {}, { all: true });
  check('notifications: done?scope=team finishes team notices only', finished.status === 200 && !!(await isRead(team)).done_at && !(await isRead(agent)).done_at, finished.json);
  const viaTool = await tool(own, 'list_notifications', { view: 'all', scope: 'agents' });
  check('notifications mcp: list_notifications passes scope on', viaTool.result.ok === true && ids(viaTool.result.data).includes(agent) && !ids(viaTool.result.data).includes(team), viaTool.result);
}

async function fileNotices(h: Harness) {
  const { q, key, call, members } = h;
  const files = routes(await import('../src/app/api/v1/entity-files/route'));
  const P = (await q<{ id: string }>("INSERT INTO pm.projects (name) VALUES ('Gaps files') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [P, members.member]);
  const quiet = await key(members.owner, ['projects.read_all', 'files.upload']);
  const loud = await key(members.owner, ['projects.read_all', 'files.upload', 'notifications.send']);
  const body = { entity_type: 'project', entity_id: P, name: 'brief.pdf', file_url: `entity-files/${P}/brief.pdf`, notify: true };
  const refused = await call(files.POST, quiet, 'POST', '/api/v1/entity-files', {}, body);
  check('files: notify without notifications.send is refused before anything is written', refused.status === 403
    && (await q("SELECT 1 FROM pm.entity_files WHERE entity_id = $1", [P])).length === 0, refused.json);
  const told = await call(files.POST, loud, 'POST', '/api/v1/entity-files', {}, body);
  const notices = await q<{ user_id: string }>("SELECT user_id FROM pm.team_member_notifications WHERE entity_id = $1 AND category = 'entity_files'", [P]);
  check('files: notify tells the people who can open it, never the uploader', told.status === 201 && told.json.data?.notified >= 1
    && notices.some((row) => row.user_id === members.member) && !notices.some((row) => row.user_id === members.owner), { told: told.json, notices });
  const silent = await call(files.POST, quiet, 'POST', '/api/v1/entity-files', {}, { ...body, name: 'quiet.pdf', notify: undefined });
  check('files: without notify nothing is announced, as before', silent.status === 201 && silent.json.data?.notified === undefined, silent.json);
}

async function main() {
  await migrationKeepsAccess();
  const harness = await createHarness(check);
  try {
    for (const [name, area] of [['initiatives', initiatives], ['payroll', payroll], ['credentials', credentials], ['inbox', inboxMoves],
      ['personal policy', personalPolicy], ['notifications', notificationScopes], ['files', fileNotices], ['email reads', emailReads]] as const) {
      try {
        await area(harness);
      } catch (error) {
        check(`${name}: ran without throwing`, false, (error as Error).stack);
      }
    }
  } finally {
    await harness.close();
  }
  if (failures.length) {
    console.error(`permission-gaps: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`permission-gaps: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
