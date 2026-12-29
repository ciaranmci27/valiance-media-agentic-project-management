/**
 * Quick search (Ctrl K): one search across tasks, projects, people, contacts
 * and email conversations that only ever finds what the person may open.
 * Over the real routes, a fake PostgREST over PGlite with the full schema:
 *
 * - The session route GET /api/workspace/search: a Member finds tasks and
 *   projects only on their own projects, no contacts without contacts.read,
 *   no conversations in an inbox they cannot read; a Member with
 *   contacts.read but not read_all finds only contacts linked to their
 *   projects; an Owner finds everything; Trash stays hidden.
 * - GET /api/v1/search with a key: the same rule, and a key without a
 *   group's scope gets nothing from that group.
 * - The MCP tool search_workspace answers what the route answers.
 * - Pure: ranking (exact, prefix, recency), patterns, keys.
 *
 *   npm run -s test:quick-search
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { demoQuickSearch } from '../src/lib/demo-quick-search';
import { startFakePostgrest } from './fake-postgrest';
import {
  flattenQuickSearch, isQuickSearchShortcut, matchRank, normalizeQuickSearch, quickSearchPattern, quickSearchTerm, rankQuickSearch, stepQuickSearch,
} from '../src/lib/quick-search';

const APP = 'https://pm.example.com';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LOGINS = {
  owner: { id: id(901), email: 'olivia@agency.example' },
  maya: { id: id(902), email: 'maya@agency.example' },
  lee: { id: id(904), email: 'lee@agency.example' },
  nora: { id: id(903), email: 'nora@agency.example' },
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
    if (request.headers.apikey === 'fake-anon-key') request.headers['x-test-user'] = signedIn.id;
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

// ── Pure ─────────────────────────────────────────────────────────────────

function pureChecks() {
  const demoTask = { title: 'Brief', project_id: 'project', parent_task_id: null, assignee_ids: [], updated_at: '' };
  const demo = demoQuickSearch('brief', {
    member_id: 'lee', role: 'member', status: 'active', app_permissions: ['projects.read', 'tasks.read_assigned'],
    api_permissions: [], project_ids: ['project'],
  }, [{ id: 'project', name: 'Work', status: 'active' }], [
    { ...demoTask, id: 'parent' },
    { ...demoTask, id: 'child', parent_task_id: 'parent', assignee_ids: ['lee'] },
    { ...demoTask, id: 'sibling', parent_task_id: 'parent' },
  ]);
  check('demo: finding a parent through a child does not expose siblings', demo.tasks.map(t => t.id).join() === 'parent,child');
  check('pure: exact beats prefix beats a word beats anywhere', matchRank('Launch', 'launch') === 0 && matchRank('Launch plan', 'launch') === 1
    && matchRank('Site launch', 'launch') === 2 && matchRank('Relaunched', 'launch') === 3);
  const rows = [
    { t: 'Relaunch the blog', at: '2026-12-04T00:00:00Z' },
    { t: 'Launch checklist', at: '2026-11-01T00:00:00Z' },
    { t: 'Launch', at: '2026-10-01T00:00:00Z' },
    { t: 'Launch day', at: '2026-12-01T00:00:00Z' },
  ];
  const ranked = rankQuickSearch(rows, 'launch', (row) => [row.t], (row) => row.at).map((row) => row.t);
  check('pure: exact first, then prefixes newest first, then the rest', ranked.join('|') === 'Launch|Launch day|Launch checklist|Relaunch the blog', ranked);
  check('pure: at most five', rankQuickSearch(Array.from({ length: 9 }, (_, i) => ({ t: `a${i}` })), 'a', (row) => [row.t], () => null).length === 5);
  check('pure: the query is trimmed and capped', normalizeQuickSearch('  a   b  ') === 'a b' && normalizeQuickSearch('x'.repeat(300)).length === 100);
  check('pure: % and _ are taken literally', quickSearchPattern('50%_off') === '%50\\%\\_off%');
  check('pure: the term drops * (a PostgREST wildcard) and the or= list characters', quickSearchTerm('a,(b)*"c"') === 'a b c');
  check('pure: only wildcards or list characters leave nothing to search', quickSearchTerm('*') === '' && quickSearchTerm(' , ( ) " ') === '');
  check('pure: Ctrl K and Cmd K open search; K alone or with Shift does not',
    isQuickSearchShortcut({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })
    && isQuickSearchShortcut({ key: 'K', ctrlKey: false, metaKey: true, altKey: false, shiftKey: false })
    && !isQuickSearchShortcut({ key: 'k', ctrlKey: false, metaKey: false, altKey: false, shiftKey: false })
    && !isQuickSearchShortcut({ key: 'k', ctrlKey: true, metaKey: false, altKey: false, shiftKey: true }));
  check('pure: arrows wrap', stepQuickSearch(-1, 3, 1) === 0 && stepQuickSearch(2, 3, 1) === 0 && stepQuickSearch(0, 3, -1) === 2 && stepQuickSearch(0, 0, 1) === -1);
  const flat = flattenQuickSearch({ tasks: [{ id: 't', title: 'T', detail: null, href: '/tasks/t' }], projects: [], people: [], contacts: [{ id: 'c', title: 'C', detail: null, href: '/contacts/c' }], emails: [] });
  check('pure: the arrow order follows the groups', flat.map((row) => row.group).join() === 'tasks,contacts', flat);
}

// ── Seed ─────────────────────────────────────────────────────────────────

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  const one = async (sql: string, params: unknown[] = []) => (await q<{ id: string }>(sql, params))[0].id;
  // Fake PostgREST loads * for embeds before choosing the columns. In
  // production the session reads only the granted name and deleted_at.
  await q('GRANT SELECT ON pm.projects TO authenticated');
  await q('ALTER TABLE auth.users DISABLE TRIGGER on_auth_user_created');
  await q('UPDATE pm.workspace_modules SET enabled = true');
  const member = async (name: string, role: string, login?: { id: string; email: string }) => {
    const memberId = await one('INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, login?.email ?? `${name.toLowerCase()}@agency.example`, role]);
    if (login) {
      await q('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [login.id, login.email]);
      await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [login.id, memberId]);
    }
    return memberId;
  };
  const owner = await member('Olivia', 'owner', LOGINS.owner);
  const maya = await member('Maya', 'member', LOGINS.maya);
  const nora = await member('Nora', 'member', LOGINS.nora);
  const lee = await member('Lee', 'member', LOGINS.lee);
  const set = async (memberId: string, key: string, effect: 'allow' | 'deny') => {
    for (const channel of ['app', 'api']) {
      await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, $2, $3, $4)
        ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = EXCLUDED.effect`, [memberId, key, channel, effect]);
    }
  };
  // Maya: her own projects only, no contacts, reads the inboxes shared with her.
  for (const key of ['tasks.read', 'projects.read', 'team.read', 'inbound_email.read']) await set(maya, key, 'allow');
  for (const key of ['projects.read_all', 'contacts.read', 'contacts.read_all', 'inbound_email.manage']) await set(maya, key, 'deny');
  // Nora: contacts, but only those on her projects.
  for (const key of ['tasks.read', 'projects.read', 'contacts.read']) await set(nora, key, 'allow');
  for (const key of ['projects.read_all', 'contacts.read_all']) await set(nora, key, 'deny');

  for (const key of ['tasks.read_assigned', 'projects.read']) await set(lee, key, 'allow');
  for (const key of ['tasks.read', 'projects.read_all']) await set(lee, key, 'deny');

  const mine = await one("INSERT INTO pm.projects (name, status) VALUES ('Launch site', 'active') RETURNING id");
  const other = await one("INSERT INTO pm.projects (name, status) VALUES ('Launch books', 'active') RETURNING id");
  const trashedProject = await one("INSERT INTO pm.projects (name, status, deleted_at) VALUES ('Launch old', 'active', now()) RETURNING id");
  for (const m of [maya, nora, lee]) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [mine, m]);
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [other, owner]);

  const task = (title: string, projectId: string, extra = '') => one(`INSERT INTO pm.tasks (title, project_id${extra ? ', deleted_at' : ''}) VALUES ($1, $2${extra ? ', now()' : ''}) RETURNING id`, [title, projectId]);
  const myTask = await task('Launch checklist', mine);
  const otherTask = await task('Launch invoices', other);
  const trashedTask = await task('Launch trashed', mine, 'trash');
  const inTrashedProject = await task('Launch archive', trashedProject);

  const parent = await task('Brief parent', mine);
  const child = await task('Brief child', mine);
  const sibling = await task('Brief sibling', mine);
  const created = await task('Brief created', mine);
  const outside = await task('Brief outside', other);
  await q('UPDATE pm.tasks SET parent_task_id = $1 WHERE id IN ($2, $3)', [parent, child, sibling]);
  await q('UPDATE pm.tasks SET created_by = $1 WHERE id IN ($2, $3)', [lee, created, outside]);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [child, lee]);
  // Visible matches must survive the candidate cap even with newer hidden rows.
  await q("INSERT INTO pm.tasks (title, project_id, updated_at) SELECT 'Brief private', $1, now() + interval '1 day' FROM generate_series(1,30)", [mine]);
  const contact = (name: string, company: string) => one('INSERT INTO pm.contacts (name, email, company) VALUES ($1, $2, $3) RETURNING id', [name, `${name.toLowerCase().replace(/ /g, '.')}@client.example`, company]);
  const myContact = await contact('Lana Launch', 'Site Co');
  const otherContact = await contact('Leo Launch', 'Books Co');
  await q('INSERT INTO pm.project_contacts (project_id, contact_id) VALUES ($1, $2), ($3, $4)', [mine, myContact, other, otherContact]);

  const inbox = (name: string, address: string) => one('INSERT INTO pm.inboxes (name, address) VALUES ($1, $2) RETURNING id', [name, address]);
  const shared = await inbox('Hello', 'hello@agency.example');
  const finance = await inbox('Finance', 'finance@agency.example');
  await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2), ($1, $3), ($4, $3) ON CONFLICT DO NOTHING', [shared, maya, owner, finance]);
  const thread = async (inboxId: string, subject: string) => {
    const threadId = await one('INSERT INTO pm.conversations (inbox_id, subject_normalized) VALUES ($1, $2) RETURNING id', [inboxId, subject.toLowerCase()]);
    await q(`INSERT INTO pm.messages (inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, subject, subject_normalized)
      VALUES ($1, $2, 'new', 'test', $3, $3, $4, $5)`, [inboxId, threadId, randomUUID(), `Re: ${subject}`, subject.toLowerCase()]);
    return threadId;
  };
  const sharedThread = await thread(shared, 'Launch date for Site');
  const financeThread = await thread(finance, 'Launch budget');

  // Maya's personal inbox, shared with a company agent and with her own assistant.
  const relay = await member('Relay', 'agent');
  const assistant = await one("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ('Maya assistant', 'maya-assistant@agents.example', 'agent', $1) RETURNING id", [maya]);
  const personal = await one('INSERT INTO pm.inboxes (name, address, owner_member_id) VALUES ($1, $2, $3) RETURNING id', ['Maya', 'maya.inbox@agency.example', maya]);
  await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2), ($1, $3), ($1, $4) ON CONFLICT DO NOTHING', [personal, maya, relay, assistant]);
  const personalThread = await thread(personal, 'Launch party invite');
  const allowApi = (memberId: string, keys: string[]) => q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
    SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, keys]);
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [mine, relay, assistant]);
  await allowApi(relay, ['tasks.read', 'projects.read', 'inbound_email.read', 'agents.act_for']);
  await allowApi(assistant, ['tasks.read', 'projects.read', 'inbound_email.read']);
  const actFor = `pd_${randomUUID().replace(/-/g, '')}`;
  await q("INSERT INTO pm.delegation_tokens (token_hash, agent_id, principal_id, minted_via, expires_at) VALUES ($1, $2, $3, 'session', now() + interval '15 minutes')", [sha(actFor), relay, maya]);

  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, created_by, scopes, permissions)
      VALUES ('Seed key', 'pk_live', $1, $2, $2, $3, 'scoped')`, [sha(secret), memberId, scopes]);
    return secret;
  };
  const ALL = ['tasks.read', 'projects.read', 'projects.read_all', 'team.read', 'contacts.read', 'contacts.read_all', 'inbound_email.read'];
  const keys = {
    owner: await key(owner, ALL),
    lee: await key(lee, ['projects.read', 'tasks.read_assigned']),
    maya: await key(maya, ['tasks.read', 'projects.read', 'team.read', 'inbound_email.read']),
    ownerTasksOnly: await key(owner, ['tasks.read']),
    relay: await key(relay, ['tasks.read', 'projects.read', 'inbound_email.read', 'agents.act_for']),
    assistant: await key(assistant, ['tasks.read', 'projects.read', 'inbound_email.read']),
  };
  return { parent, child, created, lee, owner, maya, nora, relay, assistant, mine, other, trashedProject, myTask, otherTask, trashedTask, inTrashedProject, myContact, otherContact, sharedThread, financeThread, personalThread, actFor, keys };
}

// ── Main ─────────────────────────────────────────────────────────────────

async function main() {
  pureChecks();
  const db = await createFullSchemaDatabase();
  const s = await seed(db);
  const server = await startFakePostgrest(db, { handle: authStandIn(), userHeader: 'x-test-user' });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: APP,
  });
  installSession(server.url);
  try {
    const sessionRoute = await import('../src/app/api/workspace/search/route');
    const v1Route = await import('../src/app/api/v1/search/route');
    const { PM_TOOLS } = await import('../src/lib/mcp/tools');
    const { outcomeResult, routeCaller } = await import('../src/lib/mcp/server');

    const ids = (body: Loose, group: string): string[] => (body?.data?.[group] ?? []).map((hit: Loose) => hit.id);
    const session = async (login: typeof LOGINS.owner, query: string) => {
      signedIn = login;
      const response = await sessionRoute.GET(new Request(`${APP}/api/workspace/search?q=${encodeURIComponent(query)}`, { headers: { origin: APP } }));
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    const v1 = async (apiKey: string, query: string, actFor?: string) => {
      const response = await (v1Route.GET as Loose)(new NextRequest(`${APP}/api/v1/search?q=${encodeURIComponent(query)}`, { headers: { 'x-api-key': apiKey, ...(actFor ? { 'x-act-for': actFor } : {}) } }), { params: Promise.resolve({}) });
      return { status: response.status, body: await response.json().catch(() => null) };
    };

    const limited = await session(LOGINS.lee, 'brief');
    check('session: assigned-only sees own child, its parent and created task only, before limiting',
      ids(limited.body, 'tasks').sort().join() === [s.parent, s.child, s.created].sort().join(), limited.body);
    const limitedKey = await v1(s.keys.lee, 'brief');
    check('v1: app-only assigned access does not grant key task search',
      limitedKey.status === 200 && ids(limitedKey.body, 'tasks').length === 0, limitedKey.body);

    // ── Session: Member ─────────────────────────────────────────────────
    const maya = await session(LOGINS.maya, 'launch');
    check('session: a Member gets 200', maya.status === 200, maya);
    check('session: a Member finds the task on her project', ids(maya.body, 'tasks').includes(s.myTask), maya.body);
    check('session: a Member never finds a task on a project she is not on', !ids(maya.body, 'tasks').includes(s.otherTask), maya.body);
    check('session: a Member finds only her own projects', ids(maya.body, 'projects').join() === s.mine, maya.body);
    check('session: no contacts without contacts.read', ids(maya.body, 'contacts').length === 0, maya.body);
    check('session: a Member finds conversations in the inboxes she reads, never another one',
      ids(maya.body, 'emails').sort().join() === [s.sharedThread, s.personalThread].sort().join(), maya.body);
    const hit = (maya.body?.data?.emails ?? []).find((row: Loose) => row.id === s.sharedThread);
    check('session: a conversation shows its subject as written and opens in the Inbox', hit?.title === 'Re: Launch date for Site' && hit?.href === `/inbox?thread=${s.sharedThread}` && hit?.detail === 'Hello', hit);
    const task = maya.body?.data?.tasks?.[0];
    check('session: a task names its project and opens its page', task?.detail === 'Launch site' && task?.href === `/tasks/${s.myTask}`, task);
    await db.query("INSERT INTO pm.initiatives (project_id, name) SELECT project_id, 'Harbor launch' FROM pm.tasks WHERE id = $1", [s.myTask]);
    await db.query("UPDATE pm.tasks SET initiative_id = (SELECT id FROM pm.initiatives WHERE name = 'Harbor launch') WHERE id = $1", [s.myTask]);
    const placed = (await session(LOGINS.maya, 'launch')).body?.data?.tasks?.find((row: Loose) => row.id === s.myTask);
    check('session: a task in a section names the section first', placed?.detail === 'Harbor launch · Launch site', placed);
    const people = await session(LOGINS.maya, 'nora');
    check('session: a Member with team.read finds a teammate', ids(people.body, 'people').join() === s.nora && people.body.data.people[0].href === `/team/${s.nora}`, people.body);

    const nora = await session(LOGINS.nora, 'launch');
    check('session: contacts.read without read_all finds only contacts on her projects', ids(nora.body, 'contacts').join() === s.myContact, nora.body);
    check('session: a Member with no inbox access finds no conversations', ids(nora.body, 'emails').length === 0, nora.body);

    // ── Session: Owner ──────────────────────────────────────────────────
    const owner = await session(LOGINS.owner, 'launch');
    check('session: an Owner finds every live task', ids(owner.body, 'tasks').sort().join() === [s.myTask, s.otherTask].sort().join(), owner.body);
    check('session: nothing in Trash, nor a task of a project in Trash', !ids(owner.body, 'tasks').some((t) => t === s.trashedTask || t === s.inTrashedProject)
      && !ids(owner.body, 'projects').includes(s.trashedProject), owner.body);
    check('session: an Owner finds every live project', ids(owner.body, 'projects').sort().join() === [s.mine, s.other].sort().join(), owner.body);
    check('session: an Owner finds every contact', ids(owner.body, 'contacts').sort().join() === [s.myContact, s.otherContact].sort().join(), owner.body);
    check('session: an Owner finds conversations in both inboxes', ids(owner.body, 'emails').sort().join() === [s.sharedThread, s.financeThread].sort().join(), owner.body);
    const exact = await session(LOGINS.owner, 'Launch site');
    check('session: an exact name comes first', exact.body?.data?.projects?.[0]?.id === s.mine, exact.body);
    const blank = await session(LOGINS.owner, '   ');
    check('session: an empty query answers empty groups', blank.status === 200 && Object.values(blank.body?.data ?? { x: [1] }).every((group) => (group as unknown[]).length === 0), blank.body);
    const none = (body: Loose) => ['tasks', 'projects', 'people', 'contacts', 'emails'].every((group) => ids(body, group).length === 0);
    for (const literal of ['%', '_', '*', ',', '( )', '"', '*,()"']) {
      const wild = await session(LOGINS.owner, literal);
      check(`session: ${JSON.stringify(literal)} never matches everything`, wild.status === 200 && none(wild.body), wild.body);
    }
    const star = await v1(s.keys.owner, '*');
    check('v1: q=* matches nothing', star.status === 200 && none(star.body), star.body);

    // ── v1 ──────────────────────────────────────────────────────────────
    const mayaKey = await v1(s.keys.maya, 'launch');
    check('v1: a Member key finds only her project\'s task and project', mayaKey.status === 200
      && ids(mayaKey.body, 'tasks').join() === s.myTask && ids(mayaKey.body, 'projects').join() === s.mine, mayaKey);
    check('v1: a Member key finds no contacts and only her inbox', ids(mayaKey.body, 'contacts').length === 0 && ids(mayaKey.body, 'emails').sort().join() === [s.sharedThread, s.personalThread].sort().join(), mayaKey.body);
    const ownerKey = await v1(s.keys.owner, 'launch');
    check('v1: an Owner key finds everything', ids(ownerKey.body, 'tasks').length === 2 && ids(ownerKey.body, 'contacts').length === 2 && ids(ownerKey.body, 'emails').length === 2, ownerKey.body);
    const narrow = await v1(s.keys.ownerTasksOnly, 'launch');
    check('v1: a key without a group\'s scope gets nothing from it', ids(narrow.body, 'tasks').length === 2
      && ['projects', 'people', 'contacts', 'emails'].every((group) => ids(narrow.body, group).length === 0), narrow.body);
    // Acting for someone: a company agent with X-Act-For reads no inbox (as /api/v1/inbox refuses it);
    // personal assistants use the separate, module-checked search tools.
    const relayFor = await v1(s.keys.relay, 'launch', s.actFor);
    check('v1: a company agent acting for Maya gets 200', relayFor.status === 200, relayFor);
    check('v1: a company agent acting for Maya finds no email, her personal inbox included', ids(relayFor.body, 'emails').length === 0, relayFor.body);
    check('v1: it still finds her project\'s task', ids(relayFor.body, 'tasks').join() === s.myTask, relayFor.body);
    const own = await v1(s.keys.assistant, 'launch');
    check('v1: a personal assistant cannot use mixed search to reach shared mail or other modules',
      own.status === 403 && own.body?.error?.details?.reason === 'assistant_action_unavailable'
      && !JSON.stringify(own.body).includes(s.personalThread), own.body);
    const missing = await v1(s.keys.owner, '');
    check('v1: q is required', missing.status === 400, missing);

    // ── MCP ─────────────────────────────────────────────────────────────
    const tool = PM_TOOLS.find((t) => t.name === 'search_workspace');
    check('mcp: search_workspace exists and is read only', !!tool && !tool.write);
    if (tool) {
      const limited = outcomeResult(await tool.run(tool.input.parse({ q: 'brief' }) as Record<string, unknown>, routeCaller({ key: s.keys.lee, origin: APP }), { memberId: s.lee }), tool.write) as Loose;
      check('mcp: no task results without tasks.read', JSON.stringify(limited).includes('"tasks":[]'), limited);
      const result = outcomeResult(await tool.run(tool.input.parse({ q: 'launch' }) as Record<string, unknown>, routeCaller({ key: s.keys.maya, origin: APP }), { memberId: s.maya }), tool.write) as Loose;
      const textOut = JSON.stringify(result);
      check('mcp: answers what the route answers for a Member key', textOut.includes(s.myTask) && !textOut.includes(s.otherTask) && !textOut.includes(s.financeThread), result);
      const viaMcp = outcomeResult(await tool.run(tool.input.parse({ q: 'launch' }) as Record<string, unknown>, routeCaller({ key: s.keys.relay, origin: APP, actFor: s.actFor }), { memberId: s.relay }), tool.write) as Loose;
      check('mcp: an agent acting for someone finds no email', !JSON.stringify(viaMcp).includes(s.personalThread) && JSON.stringify(viaMcp).includes(s.myTask), viaMcp);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`Quick search: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`Quick search: ${passed} checks passed.`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
