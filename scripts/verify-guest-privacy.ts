/**
 * Guest privacy (20261206300000_guest_privacy.sql): a Guest (a client) sees
 * only the people on their own projects, and of them only a name, a
 * picture, whether it is a person or an agent, and whether they are active.
 * Never an email, title, time zone, role or anyone else. Over the real
 * routes and services, a fake PostgREST over PGlite with the full schema:
 *
 * - The session team directory, GET /api/v1/team-members (and one member),
 *   GET /api/v1/agents and its tree (refused),
 *   the MCP list_team, a member's profile (session, v1 and MCP
 *   get_member_profile) and chat references, each for a guest even when an
 *   Owner granted them team.read on the API.
 * - In the database: pm.get_team_directory() for a guest returns only
 *   co-members, people as 'member'; staff still read everyone.
 * - Staff still read the whole team with emails.
 * - The migration runs twice on the schema before it and schema.sql holds it.
 * - The sidebar and My Tasks: no Team or AI Agents entry for a guest, their
 *   own assistant still reachable, and no agent words in their empty state.
 *
 *   npm run -s test:guest-privacy
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { actAs, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { diffSnapshots, pmSnapshot } from './lib/pm-catalog';

const MIGRATION = '20261206300000_guest_privacy.sql';
const MIGRATION_PATH = join(__dirname, '..', 'supabase', 'migrations', MIGRATION);
const SCHEMA_SQL = readFileSync(SCHEMA_PATH, 'utf8').replace(/\r\n/g, '\n');
const SECTION = `-- GUEST PRIVACY (${MIGRATION})`;
const APP = 'https://pm.example.com';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose };

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LOGINS = {
  owner: { id: id(801), email: 'olivia@agency.example' },
  maya: { id: id(802), email: 'maya@agency.example' },
  casey: { id: id(803), email: 'casey@client.example' },
};
let signedIn = LOGINS.owner;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

function authStandIn() {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    if (url.pathname === '/auth/v1/user' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, created_at: '2026-12-04T00:00:00Z' }));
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
      const user = { id: signedIn.id, email: signedIn.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-12-04T00:00:00Z' };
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

/** Fields a guest may read about someone else. */
const GUEST_FIELDS = new Set(['id', 'name', 'avatar', 'role', 'status']);
const extraFields = (row: Loose) => Object.keys(row ?? {}).filter((key) => !GUEST_FIELDS.has(key));

// ── Pure ─────────────────────────────────────────────────────────────────

async function pureChecks() {
  const home = await import('../src/lib/ai-home') as Loose;
  const aiNavEntry: Loose = home.aiNavEntry ?? (() => ({ label: 'missing' }));
  const base = { agentsOn: true, assistantsOn: true, manageAgents: false };
  check('sidebar: a member gets the AI Agents entry', aiNavEntry({ ...base, role: 'member' }, { hasAssistant: false, assistantLabel: null })?.label === 'AI Agents');
  check('sidebar: a guest with no assistant gets no AI entry', aiNavEntry({ ...base, role: 'guest' }, { hasAssistant: false, assistantLabel: null }) === null);
  const guestEntry = aiNavEntry({ ...base, role: 'guest' }, { hasAssistant: true, assistantLabel: 'Assistant' });
  check('sidebar: a guest an Owner gave an assistant reaches it, named for it, never "agents"',
    !!guestEntry && guestEntry.label === 'Your assistant' && !/agent/i.test(guestEntry.label), guestEntry);
  check('sidebar: nothing while the AI agents module is off', aiNavEntry({ ...base, agentsOn: false, role: 'member' }, { hasAssistant: true, assistantLabel: null }) === null);

  const sidebar = readFileSync(join(__dirname, '..', 'src', 'components', 'layout', 'Sidebar.tsx'), 'utf8');
  check('sidebar: the Team entry is not for guests', /access\?\.role !== 'guest' && \(hasPermission\(access, 'team\.read'\)/.test(sidebar));
  const myTasks = readFileSync(join(__dirname, '..', 'src', 'app', '(protected)', 'my-tasks', 'page.tsx'), 'utf8');
  const clearStates = [...myTasks.matchAll(/title="(?:Nothing needs you right now|Nothing to review)"\s+description="([^"]+)"/g)];
  check('my tasks: the all-clear is guest-safe and an empty review section stays hidden',
    clearStates.length === 1 && clearStates.every(([, text]) => !/agent/i.test(text))
      && /review\.length > 0 && band\(\{\s+id: 'ready-for-review'/.test(myTasks));
  const teamPage = readFileSync(join(__dirname, '..', 'src', 'app', '(protected)', 'team', 'page.tsx'), 'utf8');
  check('team page: a guest is sent to their projects instead of a team list', /access\?\.role === 'guest'/.test(teamPage));
}

// ── The migration ────────────────────────────────────────────────────────

async function migrationChecks() {
  if (!existsSync(MIGRATION_PATH)) {
    check('migration: the file exists', false);
    return;
  }
  const migration = readFileSync(MIGRATION_PATH, 'utf8').replace(/\r\n/g, '\n');
  check('no em dashes in the migration', !migration.includes(String.fromCharCode(0x2014)));
  check('migration: no role_permissions row changes', !/role_permissions/i.test(migration.replace(/^--.*$/gm, '')));
  const at = SCHEMA_SQL.indexOf(SECTION);
  const banner = SCHEMA_SQL.lastIndexOf('\n-- ====', at);
  // Sections sit in migration order (AGENTS.md): only later migrations' sections may follow this one.
  const MIGRATIONS_DIR = join(__dirname, '..', 'supabase', 'migrations');
  const later = readdirSync(MIGRATIONS_DIR).filter((file) => file.endsWith('.sql') && file > MIGRATION).sort();
  const following = [...SCHEMA_SQL.slice(at + SECTION.length).matchAll(/\n-- [A-Z][A-Z0-9 ]+ \((\d{14}_[a-z0-9_]+\.sql)\)/g)].map((m) => m[1]);
  check('schema.sql: the section is there, followed only by later migrations', at > 0 && banner > 0 && following.every((file) => later.includes(file)), following);
  const body = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION')).trim();
  check('schema.sql: the section mirrors the migration body', body.length > 300 && SCHEMA_SQL.slice(at).includes(body));

  const old = await createFullSchemaDatabase({ schemaSql: SCHEMA_SQL.slice(0, banner) });
  try {
    await old.exec(migration);
    await old.exec(migration);
    // Then every migration after it, in order, as an install would.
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

// ── Seed ─────────────────────────────────────────────────────────────────

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  const member = async (name: string, role: string, extra: { login?: { id: string; email: string }; title?: string } = {}) => {
    const email = extra.login?.email ?? `${name.toLowerCase()}@agency.example`;
    const memberId = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role, title, avatar, timezone) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [name, email, role, extra.title ?? null, `https://img.example/${name.toLowerCase()}.png`, 'Europe/Dublin']))[0].id;
    if (extra.login) {
      await q('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [extra.login.id, extra.login.email]);
      await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [extra.login.id, memberId]);
    }
    return memberId;
  };
  // Members are added here, never by the test database's sign-up trigger.
  await q('ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created');
  const owner = await member('Olivia', 'owner', { login: LOGINS.owner });
  const maya = await member('Maya', 'member', { login: LOGINS.maya, title: 'Contract developer' });
  const nora = await member('Nora', 'member', { title: 'Finance lead' });
  const casey = await member('Casey', 'guest', { login: LOGINS.casey });
  const bot = await member('Builder', 'agent');
  const shared = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Client site', 'active') RETURNING id"))[0].id;
  const internal = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Internal books', 'active') RETURNING id"))[0].id;
  for (const m of [owner, maya, casey, bot]) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [shared, m]);
  for (const m of [maya, nora]) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [internal, m]);
  // An Owner went further than the default and gave Casey team.read on the API too.
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'team.read', 'api', 'allow')`, [casey]);
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'team.read', 'api', 'allow')`, [maya]);
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, created_by, scopes, permissions)
      VALUES ('Seed key', 'pk_live', $1, $2, $2, $3, 'scoped')`, [sha(secret), memberId, scopes]);
    return secret;
  };
  // Casey's own assistant (an Owner gave her one) and a company agent that may act for people.
  const assistant = (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ('Casey assistant', 'casey-assistant@agents.example', 'agent', $1) RETURNING id", [casey]))[0].id;
  const relay = await member('Relay', 'agent');
  const allowApi = (memberId: string, keys: string[]) => q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
    SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, keys]);
  await allowApi(assistant, ['team.read', 'projects.read', 'tasks.read']);
  await allowApi(relay, ['team.read', 'projects.read', 'projects.read_all', 'tasks.read', 'agents.act_for']);
  const token = `pd_${randomUUID().replace(/-/g, '')}`;
  await q("INSERT INTO pm.delegation_tokens (token_hash, agent_id, principal_id, minted_via, expires_at) VALUES ($1, $2, $3, 'session', now() + interval '15 minutes')", [sha(token), relay, casey]);

  // Groups and agent ownership: internal structure a guest never reads.
  const ops = (await q<{ id: string }>("INSERT INTO pm.groups (name, slug) VALUES ('Ops', 'ops') RETURNING id"))[0].id;
  const circle = (await q<{ id: string }>("INSERT INTO pm.groups (name, slug) VALUES ('Client circle', 'client-circle') RETURNING id"))[0].id;
  await q("INSERT INTO pm.group_members (group_id, member_id, role) VALUES ($1, $3, 'member'), ($1, $4, 'member'), ($2, $5, 'member'), ($2, $4, 'lead')", [ops, circle, maya, nora, casey]);
  await q('INSERT INTO pm.agent_owners (agent_id, member_id) VALUES ($1, $2)', [bot, maya]);
  await q('INSERT INTO pm.agent_owner_groups (agent_id, group_id) VALUES ($1, $2)', [bot, ops]);
  await q("INSERT INTO pm.agent_audience (agent_id, kind, ref) VALUES ($1, 'role', 'member')", [bot]);

  const keys = {
    casey: await key(casey, ['team.read', 'projects.read', 'tasks.read']),
    maya: await key(maya, ['team.read', 'tasks.read', 'projects.read']),
    assistant: await key(assistant, ['team.read', 'projects.read', 'tasks.read']),
    relay: await key(relay, ['team.read', 'projects.read', 'projects.read_all', 'tasks.read', 'agents.act_for']),
  };
  return { q, owner, maya, nora, casey, bot, shared, internal, assistant, relay, token, ops, circle, keys };
}

// ── Main ─────────────────────────────────────────────────────────────────

async function main() {
  await pureChecks();
  await migrationChecks();

  const db = await createFullSchemaDatabase();
  const s = await seed(db);

  // In the database: what a signed-in browser reads directly.
  await actAs(db, LOGINS.casey.id);
  const caseyDirectory = (await db.query<Loose>('SELECT * FROM pm.get_team_directory()')).rows;
  await actAs(db, LOGINS.maya.id);
  const mayaDirectory = (await db.query<Loose>('SELECT * FROM pm.get_team_directory()')).rows;
  await actAs(db, LOGINS.casey.id);
  const caseyRows = (await db.query<Loose>('SELECT id FROM pm.team_members')).rows;
  await actAs(db, null);
  const names = (rows: Loose[]) => rows.map((row) => row.name).sort().join(',');
  check('db: a guest\'s directory holds only the people on their projects and themselves', names(caseyDirectory) === 'Builder,Casey,Maya,Olivia', caseyDirectory);
  check('db: a guest reads a co-member as a person, never their role', caseyDirectory.find((row) => row.name === 'Olivia')?.role === 'member'
    && caseyDirectory.find((row) => row.name === 'Builder')?.role === 'agent', caseyDirectory);
  check('db: staff still read everyone, roles included', names(mayaDirectory) === 'Builder,Casey,Casey assistant,Maya,Nora,Olivia,Relay'
    && mayaDirectory.find((row) => row.name === 'Olivia')?.role === 'owner', mayaDirectory);
  check('db: a guest reads only their own team_members row directly', caseyRows.length === 1 && caseyRows[0].id === s.casey, caseyRows);

  // The internal structure tables, straight from the database with each one's own sign-in.
  const TABLES = ['agent_owners', 'groups', 'group_members', 'agent_owner_groups', 'agent_audience'];
  const counts = async (login: { id: string }) => {
    await actAs(db, login.id);
    const out: Record<string, number> = {};
    for (const table of TABLES) out[table] = Number((await db.query<Loose>(`SELECT count(*)::int AS n FROM pm.${table}`)).rows[0].n);
    await actAs(db, null);
    return out;
  };
  const caseySees = await counts(LOGINS.casey);
  // Her one owner row is her own assistant's (the self arm, unchanged).
  check('db: a guest reads no agent owners but her own, no owner groups or audiences', caseySees.agent_owners === 1 && caseySees.agent_owner_groups === 0 && caseySees.agent_audience === 0, caseySees);
  check('db: a guest reads only the groups they are in, and only their own membership', caseySees.groups === 1 && caseySees.group_members === 1, caseySees);
  const mayaSees = await counts(LOGINS.maya);
  check('db: staff read every group, membership, owner and audience as before',
    JSON.stringify(mayaSees) === JSON.stringify({ agent_owners: 2, groups: 2, group_members: 4, agent_owner_groups: 1, agent_audience: 1 }), mayaSees);

  const server = await startFakePostgrest(db, { handle: authStandIn() });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: APP,
  });
  installSession(server.url);
  try {
    const directoryRoute = await import('../src/app/api/workspace/team-directory/route');
    const profileRoute = await import('../src/app/api/workspace/team-members/[id]/profile/route');
    const v1List = await import('../src/app/api/v1/team-members/route');
    const v1One = await import('../src/app/api/v1/team-members/[id]/route');
    const v1Profile = await import('../src/app/api/v1/team-members/[id]/profile/route');
    const v1Agents = await import('../src/app/api/v1/agents/route');
    const v1Tree = await import('../src/app/api/v1/agents/tree/route');
    const v1GroupMembers = await import('../src/app/api/v1/groups/[id]/members/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { listAppChatRefs } = await import('../src/lib/chat/app');
    const service = getServiceClient();

    const json = async (response: Response): Promise<Answer> => ({ status: response.status, body: await response.json().catch(() => null) });
    const v1 = async (handler: (request: NextRequest, context: never) => Promise<Response>, path: string, params: Record<string, string>, apiKey: string, actFor?: string) =>
      json(await handler(new NextRequest(`${APP}${path}`, { method: 'GET', headers: { 'x-api-key': apiKey, ...(actFor ? { 'x-act-for': actFor } : {}) } }), { params: Promise.resolve(params) } as never));
    const session = async (handler: (request: Request, context: never) => Promise<Response>, path: string, params: Record<string, string> = {}) =>
      json(await handler(new Request(`${APP}${path}`, { method: 'GET', headers: { origin: APP } }), { params: Promise.resolve(params) } as never));
    const runTool = async (apiKey: string, memberId: string, name: string, args: Record<string, unknown>) => {
      const tool = PM_TOOLS.find((t) => t.name === name)!;
      return outcomeResult(await tool.run(tool.input.parse(args) as Record<string, unknown>, routeCaller({ key: apiKey, origin: APP }), { memberId }), tool.write) as Loose;
    };
    const others = (rows: Loose[]) => (rows ?? []).filter((row: Loose) => row.id !== s.casey);

    // ── Session: the team directory ─────────────────────────────────────
    signedIn = LOGINS.casey;
    const directory = await session(directoryRoute.GET as never, '/api/workspace/team-directory');
    const people: Loose[] = directory.body?.data ?? [];
    check('session: a guest sees a co-member by name', people.some((row) => row.id === s.maya && row.name === 'Maya' && row.avatar), directory);
    check('session: a guest never sees someone off their projects', !people.some((row) => row.id === s.nora), people.map((row) => row.name));
    check('session: a guest reads others as name, picture and kind only (no email, title, role, reach)',
      others(people).every((row) => extraFields(row).length === 0) && people.find((row) => row.id === s.owner)?.role === 'member', others(people));
    check('session: a guest still reads their own row', people.some((row) => row.id === s.casey && row.email === LOGINS.casey.email), people);
    const profile = await session(profileRoute.GET as never, `/api/workspace/team-members/${s.owner}/profile`, { id: s.owner });
    check('session profile: a co-member (the Owner) shows with no email, title or role', profile.status === 200 && profile.body?.data?.member?.email === undefined
      && profile.body?.data?.member?.title === undefined && profile.body?.data?.member?.role === 'member', profile);
    const noraProfile = await session(profileRoute.GET as never, `/api/workspace/team-members/${s.nora}/profile`, { id: s.nora });
    check('session profile: someone off their projects is not found', noraProfile.status === 404, noraProfile);

    signedIn = LOGINS.maya;
    const staff = await session(directoryRoute.GET as never, '/api/workspace/team-directory');
    check('session: staff still read the whole team with emails', (staff.body?.data ?? []).length === 7
      && staff.body.data.find((row: Loose) => row.id === s.nora)?.email === 'nora@agency.example', staff);

    // ── v1 ──────────────────────────────────────────────────────────────
    const list = await v1(v1List.GET as never, '/api/v1/team-members', {}, s.keys.casey);
    const listed: Loose[] = list.body?.data ?? [];
    check('v1: a guest key lists co-members', list.status === 200 && listed.some((row) => row.id === s.maya), list);
    check('v1: a guest key never lists someone off their projects', !listed.some((row) => row.id === s.nora), listed.map((row) => row.name));
    check('v1: a guest key never reads another member\'s email', others(listed).every((row) => row.email === undefined && extraFields(row).length === 0), others(listed));
    check('v1: the total counts only what a guest may see', list.body?.meta?.total === listed.length || list.body?.pagination?.total === listed.length, list.body);
    const searched = await v1(v1List.GET as never, '/api/v1/team-members?search=nora', {}, s.keys.casey);
    check('v1: searching by an outsider\'s email or name finds nothing', (searched.body?.data ?? []).length === 0, searched);
    const one = await v1(v1One.GET as never, `/api/v1/team-members/${s.maya}`, { id: s.maya }, s.keys.casey);
    check('v1: one co-member, without email', one.status === 200 && one.body?.data?.email === undefined && one.body?.data?.name === 'Maya', one);
    const hidden = await v1(v1One.GET as never, `/api/v1/team-members/${s.nora}`, { id: s.nora }, s.keys.casey);
    check('v1: someone off their projects is not found', hidden.status === 404, hidden);
    const v1Prof = await v1(v1Profile.GET as never, `/api/v1/team-members/${s.owner}/profile`, { id: s.owner }, s.keys.casey);
    check('v1 profile: no email or role for a co-member', v1Prof.status === 200 && v1Prof.body?.data?.member?.email === undefined && v1Prof.body?.data?.member?.role === 'member', v1Prof);
    const staffList = await v1(v1List.GET as never, '/api/v1/team-members', {}, s.keys.maya);
    check('v1: staff keys still list everyone with emails', (staffList.body?.data ?? []).length === 7
      && staffList.body.data.find((row: Loose) => row.id === s.nora)?.email === 'nora@agency.example', staffList);

    const agents = await v1(v1Agents.GET as never, '/api/v1/agents', {}, s.keys.casey);
    const tree = await v1(v1Tree.GET as never, '/api/v1/agents/tree', {}, s.keys.casey);
    check('v1: a guest key never lists the company\'s agents', agents.status === 403 && tree.status === 403, [agents, tree]);
    const staffAgents = await v1(v1Agents.GET as never, '/api/v1/agents', {}, s.keys.maya);
    check('v1: staff keys still list the agents', staffAgents.status === 200 && (staffAgents.body?.data ?? []).some((row: Loose) => row.id === s.bot), staffAgents);

    // ── Agents acting for a guest ───────────────────────────────────────
    const held = await v1(v1Profile.GET as never, `/api/v1/team-members/${s.maya}/profile`, { id: s.maya }, s.keys.assistant);
    check('an assistant on hold cannot read even a co-member profile',
      held.status === 403 && held.body?.error?.details?.reason === 'assistant_action_unavailable', held);
    await s.q('UPDATE pm.business_settings SET assistants_enabled = true');
    const colleague = await v1(v1Profile.GET as never, `/api/v1/team-members/${s.maya}/profile`, { id: s.maya }, s.keys.assistant);
    check('a guest assistant sees the shared profile without private details',
      colleague.status === 200 && colleague.body?.data?.member?.name === 'Maya'
      && colleague.body?.data?.member?.email === undefined && colleague.body?.data?.member?.title === undefined, colleague);
    // This existing assistant already has an owner's scoped team grant. Stock support alone cannot opt Casey in.
    await s.q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime)
      SELECT id,team_member_id,$2,'{team.read,projects.read,tasks.read}','stock' FROM pm.api_keys WHERE team_member_id=$1`, [s.assistant, s.casey]);
    const off = await v1(v1List.GET as never, '/api/v1/team-members', {}, s.keys.assistant);
    check('v1: team lookup defaults off for the guest assistant', off.status === 403
      && off.body?.error?.details?.reason === 'assistant_switch_off' && off.body.error.details.switch === 'read_team', off);
    const offTool = (await runTool(s.keys.assistant, s.assistant, 'list_team', {})).structuredContent;
    check('mcp: a disabled team lookup returns a refusal, not an empty directory', offTool?.ok === false && offTool.status === 403
      && offTool.error?.reason === 'assistant_switch_off' && offTool.error.switch === 'read_team' && !offTool.data, offTool);
    const caseyAccess = (await resolveMemberAccess(service, s.casey))!;
    const { updateMyAssistant } = await import('../src/lib/api/assistant');
    await updateMyAssistant(service, s.casey, caseyAccess, { switches: { read_team: true } });

    for (const [who, apiKey, actFor] of [['her own assistant', s.keys.assistant, undefined], ['an agent acting for her (X-Act-For)', s.keys.relay, s.token]] as const) {
      const acting = await v1(v1List.GET as never, '/api/v1/team-members', {}, apiKey, actFor);
      const rows: Loose[] = acting.body?.data ?? [];
      check(`v1 for a guest, ${who}: co-members only, without emails`, acting.status === 200 && rows.some((row) => row.id === s.maya)
        && !rows.some((row) => row.id === s.nora) && rows.filter((row) => row.id !== s.assistant && row.id !== s.relay).every((row) => row.email === undefined), acting);
      const outsider = await v1(v1One.GET as never, `/api/v1/team-members/${s.nora}`, { id: s.nora }, apiKey, actFor);
      check(`v1 for a guest, ${who}: someone off her projects is not found`, outsider.status === 404, outsider);
      const prof = await v1(v1Profile.GET as never, `/api/v1/team-members/${s.nora}/profile`, { id: s.nora }, apiKey, actFor);
      check(`v1 profile for a guest, ${who}: someone off her projects is not found`, prof.status === 404, prof);
      const actingAgents = await v1(v1Agents.GET as never, '/api/v1/agents', {}, apiKey, actFor);
      const actingTree = await v1(v1Tree.GET as never, '/api/v1/agents/tree', {}, apiKey, actFor);
      check(`v1 for a guest, ${who}: the company's agents are refused`, actingAgents.status === 403 && actingTree.status === 403, [actingAgents.status, actingTree.status]);
    }
    const assistantTool = await runTool(s.keys.assistant, s.assistant, 'list_team', {});
    const assistantRows: Loose[] = assistantTool?.structuredContent?.data ?? [];
    check('mcp: opted-in guest assistant sees co-members without emails', assistantTool?.structuredContent?.ok === true
      && assistantRows.some(row => row.id === s.maya) && !assistantRows.some(row => row.id === s.nora)
      && assistantRows.filter(row => row.id !== s.assistant).every(row => row.email === undefined && extraFields(row).length === 0), assistantTool);

    // ── A group a guest is in ───────────────────────────────────────────
    const circle = await v1(v1GroupMembers.GET as never, `/api/v1/groups/${s.circle}/members`, { id: s.circle }, s.keys.casey);
    const nora = (circle.body?.data ?? []).find((row: Loose) => row.member_id === s.nora);
    check('v1 group members: a guest reads the group\'s people without title or role', circle.status === 200 && !!nora && nora.title === null && nora.team_role === 'member', circle);
    const staffCircle = await v1(v1GroupMembers.GET as never, `/api/v1/groups/${s.circle}/members`, { id: s.circle }, s.keys.maya);
    check('v1 group members: staff still read titles', (staffCircle.body?.data ?? []).find((row: Loose) => row.member_id === s.nora)?.title === 'Finance lead', staffCircle);

    // ── MCP ─────────────────────────────────────────────────────────────
    const tool = await runTool(s.keys.casey, s.casey, 'list_team', {});
    const toolRows: Loose[] = tool?.structuredContent?.data ?? [];
    check('mcp list_team: a guest sees co-members only, without emails', !tool?.isError && toolRows.some((row) => row.id === s.maya)
      && !toolRows.some((row) => row.id === s.nora) && others(toolRows).every((row) => row.email === undefined), tool);
    const toolProfile = await runTool(s.keys.casey, s.casey, 'get_member_profile', { team_member_id: s.nora });
    check('mcp get_member_profile: someone off their projects is not found', JSON.stringify(toolProfile ?? {}).includes('404') || /not found/i.test(JSON.stringify(toolProfile ?? {})), toolProfile);

    // ── Chat references ─────────────────────────────────────────────────
    const refs = await listAppChatRefs(service, { id: s.casey, access: caseyAccess, channel: 'app' }, { q: 'a' });
    const refPeople = refs.results.filter((r) => r.kind === 'person');
    check('chat refs: a guest finds co-members only, with no title or role', refPeople.some((r) => r.id === s.maya)
      && !refPeople.some((r) => r.id === s.nora) && refPeople.every((r) => r.meta === null), refPeople);
    const byId = await listAppChatRefs(service, { id: s.casey, access: caseyAccess, channel: 'app' }, { ids: s.nora });
    check('chat refs: a guest cannot open someone off their projects by id', byId.results.length === 0, byId);
    const mayaAccess = (await resolveMemberAccess(service, s.maya))!;
    const staffRefs = await listAppChatRefs(service, { id: s.maya, access: mayaAccess, channel: 'app' }, { q: 'Nora' });
    check('chat refs: staff still find anyone, with their title', staffRefs.results.some((r) => r.id === s.nora && r.meta === 'Finance lead'), staffRefs);
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`Guest privacy: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`Guest privacy: ${passed} checks passed.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
