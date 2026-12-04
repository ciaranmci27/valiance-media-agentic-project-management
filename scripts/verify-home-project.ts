/**
 * The home project (20261204000000_home_project.sql, Settings > Workspace > Projects):
 *
 * - One per workspace, made by the migration and on a fresh install, and by
 *   the setting when it starts using it; never made by hand, never a second.
 * - Its name follows the workspace's brand name until an Owner renames it.
 * - Internal only: time on it is internal, it takes no invoice, portal,
 *   primary client or client mail mapping; it never goes to Trash, is never
 *   archived or completed, and no project becomes it or stops being it.
 * - Only an Owner changes the setting (Projects + home, Projects only).
 * - Projects only hides it from lists (the server read), never deletes it.
 * - Triage: a message nothing maps elsewhere may touch it (guessed); a
 *   message mapped to a client project never does; Projects only closes it.
 * - The migration re-runs safely on the previous release's schema and gives
 *   the same home project.
 *
 * Runs on PGlite over the whole real schema. Nothing touches a live database.
 *
 *   npm run -s test:home-project
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { actAs, createFullSchemaDatabase, schemaAt, schemaBeforeMigration } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import {
  homeOnlyProject, homeOnlyScope, homeProjectFirst, projectsInMode, projectsModeConfirm, projectsModeConsequence, projectsModeLabel,
  projectsModeToast, SELECTABLE_PROJECTS_MODES,
} from '../src/lib/home-project';
import { computeFinanceData } from '../src/lib/finance/summary';
import { decideItem } from '../src/lib/communications/triage-policy';

const MIGRATION = '20261204000000_home_project.sql';
const MIGRATION_SQL = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8');

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}
function same(label: string, actual: unknown, expected: unknown) {
  check(label, JSON.stringify(actual) === JSON.stringify(expected), { actual, expected });
}

type Row = Record<string, unknown>;
const rows = async (db: PGlite, sql: string, params: unknown[] = []) => (await db.query<Row>(sql, params)).rows;
const one = async (db: PGlite, sql: string, params: unknown[] = []) => (await rows(db, sql, params))[0];
async function fails(db: PGlite, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await db.exec('SAVEPOINT attempt');
    await db.query(sql, params);
    await db.exec('RELEASE SAVEPOINT attempt');
    return '';
  } catch (error) {
    await db.exec('ROLLBACK TO SAVEPOINT attempt');
    return (error as Error).message;
  }
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const OWNER_AUTH = '00000000-0000-0000-0000-0000000000d1';
const ADMIN_AUTH = '00000000-0000-0000-0000-0000000000d2';
const ids = { client: id(10), inbox: id(20), endpoint: id(21), personalInbox: id(22), contact: id(30), group: id(40) };
let next = 100;

const homeOf = async (db: PGlite) => (await one(db, 'SELECT id, name, status, description FROM pm.projects WHERE is_home')) as { id: string; name: string; status: string } | undefined;

async function people(db: PGlite) {
  await db.exec('RESET ROLE');
  await db.query('INSERT INTO auth.users (id, email) VALUES ($1, $2), ($3, $4) ON CONFLICT DO NOTHING',
    [OWNER_AUTH, 'owner@home.example', ADMIN_AUTH, 'admin@home.example']);
  await db.query("UPDATE pm.team_members SET role = 'owner', status = 'active' WHERE auth_user_id = $1", [OWNER_AUTH]);
  await db.query("UPDATE pm.team_members SET role = 'admin', status = 'active' WHERE auth_user_id = $1", [ADMIN_AUTH]);
}

async function database(db: PGlite) {
  await people(db);
  await db.exec('BEGIN');
  const count = await one(db, 'SELECT count(*)::int AS n FROM pm.projects WHERE is_home');
  same('fresh install: exactly one home project', count.n, 1);
  const home = await homeOf(db);
  check('fresh install: named after the workspace (no brand name yet: core\'s default)', home?.name === 'Workspace' && home?.status === 'active', home);
  same('fresh install: the setting defaults to Projects + home', (await one(db, 'SELECT projects_mode AS m FROM pm.business_settings')).m, 'projects_and_home');
  const homeId = home!.id;

  // Never by hand, never a second, never becomes or stops being it.
  { const msg = await fails(db, "INSERT INTO pm.projects (name, is_home) VALUES ('Fake home', true)"); check('a project made by hand cannot be the home project', msg.includes('HOME_PROJECT'), msg); }
  const [client] = await rows(db, "INSERT INTO pm.projects (id, name) VALUES ($1, 'Acme') RETURNING id", [ids.client]);
  { const msg = await fails(db, 'UPDATE pm.projects SET is_home = true WHERE id = $1', [client.id]); check('a client project cannot become the home project', msg.includes('HOME_PROJECT'), msg); }
  { const msg = await fails(db, 'UPDATE pm.projects SET is_home = false WHERE id = $1', [homeId]); check('the home project cannot stop being it', msg.includes('HOME_PROJECT'), msg); }
  same('ensure_home_project answers the same project again', (await one(db, 'SELECT pm.ensure_home_project() AS id')).id, homeId);

  // The name follows the brand until renamed.
  await db.exec("UPDATE pm.workspace_brand SET name = 'Valiance Media'");
  same('brand: the home project takes the workspace name', (await homeOf(db))?.name, 'Valiance Media');
  await db.exec("UPDATE pm.workspace_brand SET name = 'Valiance'");
  same('brand: and follows it again', (await homeOf(db))?.name, 'Valiance');
  same('brand: a client project keeps its own name', (await one(db, 'SELECT name FROM pm.projects WHERE id = $1', [client.id])).name, 'Acme');
  await db.query("UPDATE pm.projects SET name = 'HQ' WHERE id = $1", [homeId]);
  await db.exec("UPDATE pm.workspace_brand SET name = 'Valiance Media LLC'");
  same('brand: renamed by an Owner, it keeps the new name', (await homeOf(db))?.name, 'HQ');
  await db.query("UPDATE pm.projects SET name = 'Valiance Media LLC' WHERE id = $1", [homeId]);
  await db.exec('UPDATE pm.workspace_brand SET name = NULL');
  same('brand: named back to the workspace name, it follows again (a cleared name is core\'s default)', (await homeOf(db))?.name, 'Workspace');

  // Internal only.
  const [member] = await rows(db, "SELECT id FROM pm.team_members WHERE auth_user_id = $1", [OWNER_AUTH]);
  const [entry] = await rows(db, `INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, work_type)
    VALUES ($1, $2, now() - interval '1 hour', now(), 'client') RETURNING work_type`, [homeId, member.id]);
  same('time: an entry on the home project is internal, whatever was sent', entry.work_type, 'internal');
  const [clientEntry] = await rows(db, `INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, work_type)
    VALUES ($1, $2, now() - interval '1 hour', now(), 'client') RETURNING id, work_type`, [client.id, member.id]);
  same('time: a client project keeps client time', clientEntry.work_type, 'client');
  await db.query('UPDATE pm.project_time_entries SET project_id = $1 WHERE id = $2', [homeId, clientEntry.id]);
  same('time: an entry moved onto the home project becomes internal', (await one(db, 'SELECT work_type FROM pm.project_time_entries WHERE id = $1', [clientEntry.id])).work_type, 'internal');
  { const msg = await fails(db, "INSERT INTO pm.project_invoices (project_id, invoice_number, amount, date) VALUES ($1, 'H-1', 10, '2026-12-01')", [homeId]); check('invoice: the home project takes none', msg.includes('takes no invoices'), msg); }
  { const msg = await fails(db, "INSERT INTO pm.project_invoices (project_id, invoice_number, amount, date) VALUES ($1, 'A-1', 10, '2026-12-01')", [client.id]); check('invoice: a client project still does', msg === '', msg); }
  { const msg = await fails(db, "INSERT INTO pm.portal_settings (project_id, enabled, token) VALUES ($1, true, 'home-token')", [homeId]); check('portal: the home project has none switched on', msg.includes('no client portal'), msg); }
  { const msg = await fails(db, "INSERT INTO pm.portal_settings (project_id, enabled, token) VALUES ($1, false, 'home-token-off')", [homeId]); check('portal: an off row is allowed (nothing reaches it)', msg === '', msg); }
  { const msg = await fails(db, 'UPDATE pm.portal_settings SET enabled = true WHERE project_id = $1', [homeId]); check('portal: and cannot be switched on later', msg.includes('no client portal'), msg); }
  await db.query("INSERT INTO pm.contacts (id, name) VALUES ($1, 'Dana Client')", [ids.contact]);
  { const msg = await fails(db, 'INSERT INTO pm.project_contacts (project_id, contact_id, is_primary_client) VALUES ($1, $2, true)', [homeId, ids.contact]); check('client: the home project has no primary client', msg.includes('no client'), msg); }
  { const msg = await fails(db, "INSERT INTO pm.client_domains (project_id, domain) VALUES ($1, 'acme.example')", [homeId]); check('client: no client domain maps to it', msg.includes('client mail'), msg); }
  { const msg = await fails(db, "INSERT INTO pm.client_addresses (project_id, address) VALUES ($1, 'dana@acme.example')", [homeId]); check('client: no client address maps to it', msg.includes('client mail'), msg); }

  // Never Trash, archive or completed.
  await actAs(db, OWNER_AUTH);
  const trash = await fails(db, "SELECT pm.soft_delete_record('projects', $1)", [homeId]);
  check('trash: even an Owner cannot move the home project to Trash, and is told how to hide it', trash.includes('cannot go to Trash') && trash.includes('Projects only'), trash);
  await actAs(db, null);
  { const msg = await fails(db, 'UPDATE pm.projects SET archived_at = now() WHERE id = $1', [homeId]); check('archive: refused', msg.includes('stays active'), msg); }
  { const msg = await fails(db, "UPDATE pm.projects SET status = 'completed' WHERE id = $1", [homeId]); check('completed: refused', msg.includes('stays active'), msg); }
  { const msg = await fails(db, 'UPDATE pm.projects SET archived_at = now() WHERE id = $1', [client.id]); check('archive: a client project still archives', msg === '', msg); }
  await db.query('UPDATE pm.projects SET archived_at = NULL WHERE id = $1', [client.id]);

  // Only an Owner changes the setting.
  // An Admin who manages the rest of the business settings (settings.manage) still may not change this one.
  await db.query("INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) SELECT id, 'settings.manage', 'app', 'allow' FROM pm.team_members WHERE auth_user_id = $1", [ADMIN_AUTH]);
  await actAs(db, ADMIN_AUTH);
  const adminTry = await fails(db, "UPDATE pm.business_settings SET projects_mode = 'projects_only'");
  await actAs(db, null);
  check('setting: an Admin with settings.manage cannot change it', adminTry.includes('Only an Owner')
    && (await one(db, 'SELECT projects_mode AS m FROM pm.business_settings')).m === 'projects_and_home', adminTry);
  await actAs(db, OWNER_AUTH);
  { const msg = await fails(db, "UPDATE pm.business_settings SET projects_mode = 'projects_only'"); check('setting: an Owner can', msg === '', msg); }
  await actAs(db, null);
  { const msg = await fails(db, "UPDATE pm.business_settings SET projects_mode = 'everything'"); check('setting: an unknown mode is refused', msg !== '', msg); }
  same('projects only: the home project is kept, not deleted', (await homeOf(db))?.id, homeId);
  const [homeTask] = await rows(db, "INSERT INTO pm.tasks (project_id, title) VALUES ($1, 'Call the accountant') RETURNING id", [homeId]);
  await actAs(db, OWNER_AUTH);
  const seenHidden = await one(db, 'SELECT (SELECT count(*)::int FROM pm.projects WHERE id = $1) AS p, (SELECT count(*)::int FROM pm.tasks WHERE id = $2) AS t, (SELECT count(*)::int FROM pm.projects WHERE id = $3) AS c', [homeId, homeTask.id, client.id]);
  check('projects only: signed in, the home project and its tasks are hidden; client projects are not', seenHidden.p === 0 && seenHidden.t === 0 && seenHidden.c === 1, seenHidden);
  await actAs(db, null);
  same('projects only: its task is kept', (await one(db, 'SELECT count(*)::int AS n FROM pm.tasks WHERE id = $1 AND deleted_at IS NULL', [homeTask.id])).n, 1);
  await db.exec("UPDATE pm.business_settings SET projects_mode = 'projects_and_home'");
  await actAs(db, OWNER_AUTH);
  const seenBack = await one(db, 'SELECT (SELECT count(*)::int FROM pm.projects WHERE id = $1) AS p, (SELECT count(*)::int FROM pm.tasks WHERE id = $2) AS t', [homeId, homeTask.id]);
  check('switched back: the home project and its tasks come back', seenBack.p === 1 && seenBack.t === 1, seenBack);
  await actAs(db, null);
  await db.exec("UPDATE pm.business_settings SET projects_mode = 'projects_only'");
  await db.exec('COMMIT');
  return { homeId, clientId: client.id as string, memberId: member.id as string };
}

/**
 * Who opens the home project: every active person but a guest, and agents
 * that handle a shared inbox (directly or through a handler group); a guest,
 * an agent handling no inbox or only a personal one, and a suspended person
 * do not, unless added by hand.
 */
async function membership(db: PGlite, homeId: string) {
  await db.exec('RESET ROLE');
  await db.exec('BEGIN');
  const member = async (name: string, role: string) =>
    (await one(db, "INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id", [name, `${name.toLowerCase()}@home.example`, role])).id as string;
  const on = async (memberId: string) => (await one(db, 'SELECT count(*)::int AS n FROM pm.project_members WHERE project_id = $1 AND member_id = $2', [homeId, memberId])).n === 1;
  const person = await member('Pia', 'member');
  const guest = await member('Gus', 'guest');
  const idle = await member('Idle', 'agent');
  const triage = await member('Sorter', 'agent');
  const grouped = await member('Grouped', 'agent');
  const personalBot = await member('Mybot', 'agent');
  check('access: an active person can open the home project', await on(person));
  check('access: a guest cannot', !(await on(guest)));
  check('access: an agent that handles no inbox cannot', !(await on(idle)));
  const sharedInbox = id(next++);
  await db.query("INSERT INTO pm.inboxes (id, name, address) VALUES ($1, 'Support', 'support@home.example')", [sharedInbox]);
  await db.query('INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id) VALUES ($1, $2)', [sharedInbox, triage]);
  check('access: an agent that handles a shared inbox can', await on(triage));
  await db.query("INSERT INTO pm.groups (id, name, slug) VALUES ($1, 'Bots', 'bots')", [ids.group]);
  await db.query('INSERT INTO pm.group_members (group_id, member_id) VALUES ($1, $2)', [ids.group, grouped]);
  await db.query('INSERT INTO pm.inbox_handlers (inbox_id, handler_group_id) VALUES ($1, $2)', [sharedInbox, ids.group]);
  check('access: an agent in a group that handles a shared inbox can', await on(grouped));
  const [owner] = await rows(db, "SELECT id FROM pm.team_members WHERE auth_user_id = $1", [OWNER_AUTH]);
  const mine = id(next++);
  await db.query("INSERT INTO pm.inboxes (id, name, address, owner_member_id) VALUES ($1, 'Owner mail', 'owner.home@home.example', $2)", [mine, owner.id]);
  await db.query('INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id) VALUES ($1, $2)', [mine, personalBot]);
  check('access: an agent that handles only a personal inbox cannot', !(await on(personalBot)));
  await db.query('DELETE FROM pm.inbox_handlers WHERE inbox_id = $1 AND handler_member_id = $2', [sharedInbox, triage]);
  check('access: an agent taken off the inbox loses it', !(await on(triage)));
  await db.query("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [person]);
  check('access: a suspended person loses it', !(await on(person)));
  await db.query("UPDATE pm.team_members SET status = 'active' WHERE id = $1", [person]);
  check('access: and gets it back', await on(person));
  await db.query('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [homeId, guest]);
  await db.query("UPDATE pm.team_members SET name = 'Pia P.', status = 'active' WHERE id = $1", [person]);
  await db.query('DELETE FROM pm.project_members WHERE project_id = $1 AND member_id = $2', [homeId, person]);
  check('access: a person taken off by hand comes back (the rule decides)', await on(person));
  const resync = await fails(db, 'SELECT pm.sync_home_project_members()');
  check('access: a guest added by hand stays, as on any project', resync === '' && await on(guest), resync);
  await db.exec('COMMIT');
}

/** The server read: the setting, and what lists hide. */
async function serverRead(db: PGlite, homeId: string) {
  await db.exec('RESET ROLE');
  const server = await startFakePostgrest(db, { strictColumns: true });
  const { createClient } = await import('@supabase/supabase-js');
  const service = createClient(server.url, 'fake-service-key', { auth: { persistSession: false }, db: { schema: 'pm' } }) as unknown as SupabaseClient;
  const { readProjectsMode, setProjectsMode, hiddenHomeProjectId } = await import('../src/lib/api/home-project');
  try {
    const hidden = await readProjectsMode(service);
    check('read: Projects only, the home project named and not in use', hidden.ready && hidden.mode === 'projects_only' && !hidden.home_in_use && hidden.home_project?.id === homeId, hidden);
    same('read: lists hide the home project while Projects only', await hiddenHomeProjectId(service), homeId);
    const shown = await setProjectsMode(service, 'projects_and_home');
    check('write: Projects + home shows it again, the same project', shown.home_in_use && shown.home_project?.id === homeId, shown);
    same('read: lists hide nothing while it is in use', await hiddenHomeProjectId(service), null);
    const only = await setProjectsMode(service, 'home_only');
    check('write: <name> only keeps the home project in use, the same project', only.mode === 'home_only' && only.home_in_use && only.home_project?.id === homeId, only);
    same('read: <name> only hides the home project nowhere', await hiddenHomeProjectId(service), null);
    await setProjectsMode(service, 'projects_and_home');
  } finally {
    await server.close();
  }
}

/** A conversation with one message; returns both ids. */
async function message(db: PGlite, fields: { candidates?: string[]; endpoint?: boolean; filedOn?: string; inbox?: string } = {}) {
  const inbox = fields.inbox ?? ids.inbox;
  const conversation = id(next++);
  await db.query('INSERT INTO pm.conversations (id, inbox_id) VALUES ($1, $2)', [conversation, inbox]);
  const messageId = id(next++);
  await db.query(`INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, kind)
    VALUES ($1, $2, $3, 'new', 'test', $4, $4, now(), 'person')`, [messageId, inbox, conversation, `m-${messageId}`]);
  for (const project of fields.candidates ?? []) {
    await db.query("INSERT INTO pm.message_candidates (message_id, project_id, reason) VALUES ($1, $2, 'domain')", [messageId, project]);
  }
  if (fields.endpoint) await db.query('INSERT INTO pm.message_endpoints (message_id, endpoint_id) VALUES ($1, $2)', [messageId, ids.endpoint]);
  if (fields.filedOn) await db.query("INSERT INTO pm.conversation_projects (conversation_id, project_id, source) VALUES ($1, $2, 'person')", [conversation, fields.filedOn]);
  return messageId;
}
const scope = async (db: PGlite, messageId: string, project: string) =>
  (await one(db, 'SELECT pm.scope_source($1, $2) AS s', [messageId, project])).s as string | null;
const view = async (db: PGlite, messageId: string) => (await one(db, 'SELECT pm.message_scope($1) AS s', [messageId])).s as Row;

async function triageScope(db: PGlite, homeId: string, clientId: string) {
  await db.exec('RESET ROLE');
  await db.exec(`
    UPDATE pm.business_settings SET inbound_email_domain = 'relay.example.test';
    INSERT INTO pm.inboxes (id, name, address) VALUES ('${ids.inbox}', 'Hello', 'hello@agency.example');
    INSERT INTO pm.endpoints (id, project_id, inbox_id, public_address) VALUES ('${ids.endpoint}', '${clientId}', '${ids.inbox}', 'hi@acme.example');
  `);
  await actAs(db, null);
  await db.exec('BEGIN');
  const stranger = await message(db);
  same('triage: a message nothing maps may touch the home project, as guessed', await scope(db, stranger, homeId), 'guessed');
  same('triage: and still no client project', await scope(db, stranger, clientId), null);
  const strangerView = await view(db, stranger);
  check('triage: the agent reads the home project in its scope (basis home, home_project_id)',
    JSON.stringify(strangerView.bases) === '["home"]' && strangerView.home_project_id === homeId
    && JSON.stringify((strangerView.projects as Row[]).map((row) => [row.project_id, row.source])) === JSON.stringify([[homeId, 'guessed']]), strangerView);

  // A personal inbox's mail never falls back to the home project: its work would be seen by the whole team.
  const [owner] = await rows(db, "SELECT id FROM pm.team_members WHERE auth_user_id = $1", [OWNER_AUTH]);
  await db.query("INSERT INTO pm.inboxes (id, name, address, owner_member_id) VALUES ($1, 'Mine', 'owner.mail@agency.example', $2)", [ids.personalInbox, owner.id]);
  const personal = await message(db, { inbox: ids.personalInbox });
  same('privacy: personal inbox mail nothing maps does not touch the home project', await scope(db, personal, homeId), null);
  const personalView = await view(db, personal);
  check('privacy: and its scope offers no home project', personalView.home_project_id === null && !(personalView.bases as string[]).includes('home'), personalView);

  const mapped = await message(db, { candidates: [clientId] });
  same('triage: a client\'s mapped email never reaches the home project', await scope(db, mapped, homeId), null);
  same('triage: it goes to the client project', await scope(db, mapped, clientId), 'mapped');
  const mappedView = await view(db, mapped);
  check('triage: and the home project is not in its scope', mappedView.home_project_id === null && !(mappedView.bases as string[]).includes('home'), mappedView);
  same('triage: mail through a client project address never reaches it', await scope(db, await message(db, { endpoint: true }), homeId), null);
  same('triage: a conversation filed on a client project never reaches it', await scope(db, await message(db, { filedOn: clientId }), homeId), null);
  same('triage: a conversation already filed on the home project keeps it', await scope(db, await message(db, { filedOn: homeId }), homeId), 'person');

  // The policy: the home project, in scope, is a suggestion like any other; out of scope it waits as before.
  const item = { type: 'create_task', intent: 'new_work', addressee: 'owner', confidence: 'sure', hasProject: true } as const;
  const client = { speaker: 'client', trust: 'trusted', delivery: 'direct', addressedToAgent: true, suspicious: false, autoApply: true } as const;
  same('policy: work on the home project from its fallback scope applies with Apply automatically on',
    decideItem(client, { ...item, projectSource: 'guessed', projectStatus: 'active' }).decision, 'apply');
  same('policy: work on the home project out of scope waits', decideItem(client, { ...item, projectSource: null, projectStatus: 'active' }).decision, 'propose');
  same('policy: a stranger\'s work on the home project still waits for a person',
    decideItem({ ...client, speaker: 'stranger', trust: 'unknown' }, { ...item, projectSource: 'guessed', projectStatus: 'active' }).decision, 'propose');

  await db.exec('RESET ROLE');
  await db.exec("UPDATE pm.business_settings SET projects_mode = 'projects_only'");
  await actAs(db, null);
  const hidden = await message(db);
  same('triage: with Projects only, an unmapped message touches nothing again', await scope(db, hidden, homeId), null);
  const hiddenView = await view(db, hidden);
  check('triage: and its scope is empty', JSON.stringify([hiddenView.bases, hiddenView.projects, hiddenView.home_project_id]) === '[[],[],null]', hiddenView);
  await db.exec('RESET ROLE');
  await db.exec("UPDATE pm.business_settings SET projects_mode = 'projects_and_home'");
  await db.exec('COMMIT');
}

/**
 * Leads: the lead's work on the home project (tasks linked to mail from its
 * address, reminders set from that mail) is listed and moves to the project
 * the lead became; another lead's work and client work stay. Only someone
 * who can open the home project sees or moves it, a key moves reminders only
 * with reminders.manage_own, and long lists survive a row cap.
 */
async function leadMove(db: PGlite, homeId: string, clientId: string, memberId: string) {
  await db.exec('RESET ROLE');
  const [lead] = await rows(db, "INSERT INTO pm.leads (name, email) VALUES ('Pat Prospect', 'Pat@Prospect.example') RETURNING id");
  const [other] = await rows(db, "INSERT INTO pm.leads (name, email) VALUES ('Other lead', 'other@else.example') RETURNING id");
  const mail = async (from: string) => {
    const conversation = id(next++);
    await db.query('INSERT INTO pm.conversations (id, inbox_id) VALUES ($1, $2)', [conversation, ids.inbox]);
    const messageId = id(next++);
    await db.query(`INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, kind)
      VALUES ($1, $2, $3, 'new', 'test', $4, $4, now(), 'person')`, [messageId, ids.inbox, conversation, `m-${messageId}`]);
    await db.query("INSERT INTO pm.participants (message_id, kind, address) VALUES ($1, 'from', $2)", [messageId, from]);
    return messageId;
  };
  const fromLead = await mail('pat@prospect.example');
  const fromOther = await mail('other@else.example');
  const task = async (project: string, title: string, message: string, status = 'todo') => {
    const [row] = await rows(db, 'INSERT INTO pm.tasks (project_id, title, status, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [project, title, status, memberId]);
    await db.query("INSERT INTO pm.task_links (message_id, task_id, relation) VALUES ($1, $2, 'created')", [message, row.id]);
    return row.id as string;
  };
  const followUp = await task(homeId, 'Send Pat the proposal', fromLead);
  await task(homeId, 'Already sent', fromLead, 'done');
  const othersTask = await task(homeId, 'Other lead follow-up', fromOther);
  const [reminder] = await rows(db, "INSERT INTO pm.reminders (title, owner_id, project_id, source_message_id) VALUES ('Chase Pat', $1, $2, $3) RETURNING id", [memberId, homeId, fromLead]);

  // Another lead whose only work is two reminders: one the Owner set, one Pia set.
  const [robin] = await rows(db, "INSERT INTO pm.leads (name, email) VALUES ('Robin Lead', 'robin@lead.example') RETURNING id");
  const fromRobin = await mail('robin@lead.example');
  const memberByEmail = async (email: string) => (await one(db, 'SELECT id FROM pm.team_members WHERE email = $1', [email])).id as string;
  const pia = await memberByEmail('pia@home.example');
  const idle = await memberByEmail('idle@home.example');
  await db.query('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [clientId, pia]);
  const [ownersReminder] = await rows(db, "INSERT INTO pm.reminders (title, owner_id, created_by, project_id, source_message_id) VALUES ('Owner chases Robin', $1, $1, $2, $3) RETURNING id", [memberId, homeId, fromRobin]);
  const [piasReminder] = await rows(db, "INSERT INTO pm.reminders (title, owner_id, created_by, project_id, source_message_id) VALUES ('Pia chases Robin', $1, $1, $2, $3) RETURNING id", [pia, homeId, fromRobin]);

  // A lead with a long thread: its task hangs on the thread's last message.
  const [many] = await rows(db, "INSERT INTO pm.leads (name, email) VALUES ('Many Mails', 'many@mails.example') RETURNING id");
  const longThread = id(next++);
  await db.query('INSERT INTO pm.conversations (id, inbox_id) VALUES ($1, $2)', [longThread, ids.inbox]);
  let lastInThread = '';
  for (let n = 0; n < 5; n++) {
    lastInThread = id(next++);
    await db.query(`INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, kind)
      VALUES ($1, $2, $3, 'new', 'test', $4, $4, now(), 'person')`, [lastInThread, ids.inbox, longThread, `m-${lastInThread}`]);
    if (n === 0) await db.query("INSERT INTO pm.participants (message_id, kind, address) VALUES ($1, 'from', 'many@mails.example')", [lastInThread]);
  }
  const manyTask = await task(homeId, 'Answer the long thread', lastInThread);

  const server = await startFakePostgrest(db);
  // A server that answers at most two rows per read, as db-max-rows would with a long list.
  const capped = await startFakePostgrest(db, { maxRows: 2 });
  const { createClient } = await import('@supabase/supabase-js');
  const client = (url: string) => createClient(url, 'fake-service-key', { auth: { persistSession: false }, db: { schema: 'pm' } }) as unknown as SupabaseClient;
  const service = client(server.url);
  const { leadHomeItems, moveLeadHomeItems } = await import('../src/lib/api/lead-home-items');
  const { resolveMemberAccess } = await import('../src/lib/api/access');
  const refusal = async (run: () => Promise<unknown>) => {
    try { await run(); return null; } catch (error) { return error as { statusCode?: number; details?: { reason?: string } }; }
  };
  try {
    const access = (await resolveMemberAccess(service, memberId))!;
    const owner = { access, channel: 'app' as const };
    const items = await leadHomeItems(service, lead.id as string, owner);
    check('lead: lists its open task and reminder on the home project, not its done task or another lead\'s',
      items.home_project?.id === homeId && JSON.stringify(items.tasks.map((t) => t.id)) === JSON.stringify([followUp])
      && JSON.stringify(items.reminders.map((r) => r.id)) === JSON.stringify([reminder.id]), items);

    // Permissions: the read uses the service role, so who may see it is checked in code.
    const idleAccess = (await resolveMemberAccess(service, idle))!;
    const unseen = await leadHomeItems(service, lead.id as string, { access: idleAccess, channel: 'app' });
    check('lead: someone who cannot open the home project is shown none of its work',
      unseen.home_project === null && unseen.tasks.length === 0 && unseen.reminders.length === 0, unseen);
    const idleMove = await refusal(() => moveLeadHomeItems({ db: service, access: idleAccess, memberId: idle, channel: 'app' }, lead.id as string, clientId));
    check('lead: and cannot move it (403, no home access)', idleMove?.statusCode === 403 && idleMove.details?.reason === 'no_home_access', idleMove);
    same('lead: nothing moved for them', (await one(db, 'SELECT project_id AS p FROM pm.tasks WHERE id = $1', [followUp])).p, homeId);

    // Over the API the titles need the same rights as GET /tasks and GET /reminders, on the key too.
    const leadsOnly = await leadHomeItems(service, lead.id as string, { access, channel: 'api', scopes: ['leads.read'] });
    check('lead: a key with leads.read alone sees the home project but no task or reminder titles',
      leadsOnly.home_project?.id === homeId && leadsOnly.tasks.length === 0 && leadsOnly.reminders.length === 0, leadsOnly);
    const fullKey = await leadHomeItems(service, lead.id as string, { access, channel: 'api', scopes: ['leads.read', 'tasks.read', 'reminders.manage_own'] });
    check('lead: a key with tasks.read and reminders.manage_own sees them',
      fullKey.tasks.length === 1 && fullKey.reminders.length === 1, fullKey);

    // Over the API, reminders move only with reminders.manage_own on the key (and its member).
    const piaAccess = (await resolveMemberAccess(service, pia))!;
    const keyMove = (scopes: string[]) => moveLeadHomeItems({ db: service, access: piaAccess, memberId: pia, channel: 'api', scopes }, robin.id as string, clientId);
    const noScope = await keyMove(['leads.manage', 'projects.read']);
    check('lead: a key without reminders.manage_own moves no reminder; they are listed as stayed',
      noScope.moved_reminders.length === 0 && JSON.stringify(noScope.skipped_reminders.map((r) => r.reminder_id).sort()) === JSON.stringify([ownersReminder.id, piasReminder.id].sort()), noScope);
    same('lead: they are still on the home project', (await rows(db, 'SELECT DISTINCT project_id AS p FROM pm.reminders WHERE id = ANY($1)', [[ownersReminder.id, piasReminder.id]])).map((r) => r.p), [homeId]);
    const withScope = await keyMove(['leads.manage', 'projects.read', 'reminders.manage_own']);
    same('lead: with it, both move (shared reminders move for anyone who opens both projects)', withScope.moved_reminders.sort(), [ownersReminder.id, piasReminder.id].sort());

    // Long lists: read in chunks and pages, so a row cap never drops the lead's work.
    const longRead = await leadHomeItems(client(capped.url), many.id as string, owner);
    same('lead: a task on a long thread\'s last message is found past the server\'s row cap', longRead.tasks.map((t) => t.id), [manyTask]);

    const moved = await moveLeadHomeItems({ db: service, access, memberId, channel: 'app' }, lead.id as string, clientId);
    check('lead: moves them to the project it became', JSON.stringify([moved.moved_tasks, moved.moved_reminders, moved.skipped, moved.skipped_reminders]) === JSON.stringify([[followUp], [reminder.id], [], []]), moved);
    const after = await one(db, `SELECT (SELECT project_id FROM pm.tasks WHERE id = $1) AS t, (SELECT project_id FROM pm.reminders WHERE id = $2) AS r,
      (SELECT project_id FROM pm.tasks WHERE id = $3) AS o`, [followUp, reminder.id, othersTask]);
    check('lead: they are on the new project; the other lead\'s work stays home', after.t === clientId && after.r === clientId && after.o === homeId, after);
    same('lead: another lead has nothing of this one\'s', (await leadHomeItems(service, other.id as string, owner)).tasks.map((t) => t.id), [othersTask]);
  } finally {
    await server.close();
    await capped.close();
  }
}

function schemaBefore(): string {
  try {
    return schemaBeforeMigration(MIGRATION);
  } catch {
    return schemaAt('HEAD');
  }
}

async function upgrade() {
  const db = await createFullSchemaDatabase({ schemaSql: schemaBefore() });
  await db.exec('RESET ROLE');
  await db.exec("UPDATE pm.workspace_brand SET name = 'Northwind'");
  await db.exec("INSERT INTO pm.projects (name) VALUES ('Existing client')");
  await db.exec(MIGRATION_SQL);
  await db.exec(MIGRATION_SQL);
  const homes = await rows(db, 'SELECT name, status FROM pm.projects WHERE is_home');
  same('upgrade: an existing workspace gets one home project, named after it, re-run safe', homes, [{ name: 'Northwind', status: 'active' }]);
  same('upgrade: existing projects are not home', (await one(db, "SELECT is_home FROM pm.projects WHERE name = 'Existing client'")).is_home, false);
  same('upgrade: existing workspaces use it (the default)', (await one(db, 'SELECT projects_mode AS m FROM pm.business_settings')).m, 'projects_and_home');
  // The previous release's code makes projects without naming is_home.
  await db.exec('BEGIN');
  { const msg = await fails(db, "INSERT INTO pm.projects (name, description) VALUES ('Made by 2.0.61', '')"); check('upgrade: the previous release\'s project create still works', msg === '', msg); }

  // A workspace that hid it and then shows it again gets the same one; one that never had it gets it made.
  await db.exec("UPDATE pm.business_settings SET projects_mode = 'projects_only'");
  const before = (await one(db, 'SELECT id FROM pm.projects WHERE is_home')).id;
  await db.exec("UPDATE pm.business_settings SET projects_mode = 'projects_and_home'");
  same('setting: switching back shows the same home project', (await one(db, 'SELECT id FROM pm.projects WHERE is_home')).id, before);
  await db.exec('COMMIT');
  await db.close();
}

/**
 * <name> only hides projects from lists, pickers and navigation, never from
 * money or reporting. Read in source, so a new screen cannot quietly mix the
 * two: reporting files never touch the store's scoped lists, and the scoped
 * screens never build a list from every project.
 */
function sourceRules() {
  const src = (path: string) => readFileSync(join(__dirname, '..', 'src', path), 'utf8');
  // Money, time and reporting stay whole: every project, every task.
  const whole = [
    'app/(protected)/finances/page.tsx', 'app/(protected)/finances/billing/page.tsx',
    'components/finances/PayrollPanel.tsx', 'components/finances/EmployeeEarningsDashboard.tsx',
    'components/time/TimesheetView.tsx', 'components/agent/analytics/AgentAnalytics.tsx',
    'components/agent/runs/RunFeed.tsx', 'lib/finance/summary.ts', 'lib/agent-analytics-model.ts',
  ];
  for (const file of whole) {
    const text = src(file);
    check(`whole: ${file} never reads visibleProjects`, !/\bvisibleProjects\b/.test(text));
    // The store's `tasks` is scoped; reporting reads allTasks (`allTasks: tasks` is fine).
    check(`whole: ${file} never reads the scoped tasks from the store`, !/\{[^}]*(?<!:\s*)\btasks\b[^}]*\}\s*=\s*useApp\(\)/.test(text));
  }
  // Lists and pickers on these screens offer only what shows.
  const scoped: [string, RegExp][] = [
    ['app/(protected)/dashboard/page.tsx', /\bprojects\.slice\(|\$\{projects\.length\} total/],
    ['app/(protected)/notifications/page.tsx', /\[\.\.\.projects\]/],
  ];
  for (const [file, list] of scoped) check(`scoped: ${file} builds its lists from visibleProjects`, !list.test(src(file)));
  // A task opened from a hidden project (a run feed in Home project only)
  // finds its parent, subtasks, blockers and project siblings: the task
  // panel and its subtask menu look them up in allTasks, never the scoped tasks.
  const panel = src('components/tasks/TaskDetailPanel.tsx');
  check('task panel: never reads the scoped tasks from the store', !/\{[^}]*(?<!:\s*)\btasks\b[^}]*\}\s*=\s*useApp\(\)/.test(panel)
    && !/(?<![\w.])tasks\s*\.\s*(find|filter|some)\(/.test(panel) && panel.includes('tasks: allTasks'));
  const subtaskMenu = src('components/tasks/MakeSubtaskDialog.tsx').split('export function useSubtaskMenuActions')[1] ?? '';
  check('task panel: the subtask menu finds the parent in allTasks', subtaskMenu.includes('allTasks.find(') && !/(?<![\w.])tasks\.find\(/.test(subtaskMenu));
}

function words() {
  // The labels name the concept, never the project (named after the company, "Projects + Acme" read like the company).
  same('words: Projects + home project', projectsModeLabel('projects_and_home'), 'Projects + home project');
  same('words: Projects only', projectsModeLabel('projects_only'), 'Projects only');
  same('words: the hide consequence names the home project', projectsModeConsequence('projects_only', 'Acme'), 'Your home project, Acme, will be hidden, not deleted. It and its tasks come back when you switch back.');
  same('words: Home project only', projectsModeLabel('home_only'), 'Home project only');
  same('choices: Settings offers all three, the default first', [...SELECTABLE_PROJECTS_MODES], ['projects_and_home', 'projects_only', 'home_only']);
  same('words: <name> only warns what it hides', projectsModeConsequence('home_only', 'Acme'),
    'Only your home project, Acme, will show. Your other projects are hidden, not deleted, and come back when you switch back.');
  same('words: showing everything again asks nothing', projectsModeConsequence('projects_and_home', 'Acme'), null);
  same('words: the confirm for <name> only', projectsModeConfirm('home_only', 'Acme'), { title: 'Show only Acme?', action: 'Show only Acme' });
  same('words: the confirm for Projects only', projectsModeConfirm('projects_only', 'Acme'), { title: 'Hide Acme?', action: 'Hide Acme' });
  same('toast: to Home project only', projectsModeToast('projects_and_home', 'home_only', 'Acme'), 'Only your home project, Acme, shows now');
  same('toast: back from Home project only says what returns', projectsModeToast('home_only', 'projects_and_home', 'Acme'), 'Your projects show again, with your home project, Acme, first');
  same('toast: from Home project only to Projects only', projectsModeToast('home_only', 'projects_only', 'Acme'), 'Your projects show again. Your home project, Acme, is hidden');
  same('toast: hiding it', projectsModeToast('projects_and_home', 'projects_only', 'Acme'), 'Your home project, Acme, is hidden');
  same('toast: showing it', projectsModeToast('projects_only', 'projects_and_home', 'Acme'), 'Your home project, Acme, shows first in Projects');
  const view = (mode: 'projects_only' | 'projects_and_home' | 'home_only', ready = true) => ({ ready, mode, home_in_use: mode !== 'projects_only', home_project: { id: 'h', name: 'Acme' } });
  same('scope: <name> only names the home project', homeOnlyProject(view('home_only')), { id: 'h', name: 'Acme' });
  same('scope: the other modes hide no project', [homeOnlyProject(view('projects_and_home')), homeOnlyProject(view('projects_only')), homeOnlyProject(null)], [null, null, null]);
  same('scope: before the migration nothing is hidden', homeOnlyProject(view('home_only', false)), null);
  same('scope: no home project, nothing hidden', homeOnlyProject({ ...view('home_only'), home_project: null }), null);
  const projects = [{ id: 'a' }, { id: 'h' }, { id: 'b' }];
  same('pickers: <name> only offers the home project alone', projectsInMode(projects, 'h').map((p) => p.id), ['h']);
  same('pickers: otherwise every project', projectsInMode(projects, null).map((p) => p.id), ['a', 'h', 'b']);
  // Money never half-filtered: <name> only hides projects from lists, never from totals.
  {
    const all = [{ id: 'h', name: 'Acme', is_home: true }, { id: 'p1', name: 'Client' }];
    const tasks = [{ id: 't1', project_id: 'h' }, { id: 't2', project_id: 'p1' }];
    const shown = homeOnlyScope({ projects: all, tasks }, null);
    const homeOnly = homeOnlyScope({ projects: all, tasks }, 'h');
    same('scope: lists and pickers offer the home project alone', homeOnly.visibleProjects.map((p) => p.id), ['h']);
    same('scope: task lists hold the home project\'s tasks alone', homeOnly.tasks.map((t) => t.id), ['t1']);
    same('scope: money and lookups keep every project', homeOnly.projects.map((p) => p.id), ['h', 'p1']);
    const finance = (projects: typeof all) => {
      const data = computeFinanceData({
        projects: projects as never,
        invoices: [{
          id: 'i1', project_id: 'p1', invoice_number: 'INV-1', amount: 1200, status: 'paid', invoice_type: 'fixed',
          date: '2026-11-10', due_date: '2026-11-20', paid_date: '2026-11-12', line_items: [], deleted_at: null,
        }] as never,
        timeEntries: [], team: [], rateByProject: new Map(), now: Date.parse('2026-12-05T12:00:00Z'), timezone: 'UTC',
        range: { startKey: '2026-11-01', endKey: '2026-11-30' },
      });
      return { earned: data.earned, received: data.received, invoiced: data.invoiced, rows: data.projectBreakdown.map((r) => `${r.id}:${r.name}:${r.invoiced}`) };
    };
    const before = finance(shown.projects);
    check('finance: the fixture has money on the client project', before.invoiced === 1200, before);
    same('finance: the summary is identical with and without <name> only', finance(homeOnly.projects), before);
  }
  same('order: the home project comes first, the rest keep their order',
    homeProjectFirst([{ id: 'a' }, { id: 'h', is_home: true }, { id: 'b' }]).map((p) => p.id), ['h', 'a', 'b']);
}

async function main() {
  sourceRules();
  words();
  const db = await createFullSchemaDatabase();
  try {
    const { homeId, clientId, memberId } = await database(db);
    await membership(db, homeId);
    await serverRead(db, homeId);
    await triageScope(db, homeId, clientId);
    await leadMove(db, homeId, clientId, memberId);
  } finally {
    await db.close();
  }
  await upgrade();
  if (failures.length) {
    console.error(`home project: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`home project: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
