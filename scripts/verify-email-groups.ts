/**
 * Email groups (20261205200000_email_groups.sql): shared inboxes work like
 * groups, Settings > Email is by role, and hiring is its own permission.
 *
 * The migration, on schema.sql as it stood before it (cut at its banner),
 * with people and keys as an install has them, run twice:
 * - everyone who read a shared inbox before reads it after: whoever read it
 *   only by managing inboxes (an Owner, a per-member grant, a key's member
 *   on the API) becomes a member, marked added_by_migration, nobody else;
 * - role defaults: Admins manage shared inboxes, Members read the ones they
 *   are in, and neither holds sending, receiving setup or hiring; a
 *   per-member manage grant also gets receiving setup; Owners' keys that
 *   could hire keep hiring (agents.hire), keys that managed inboxes keep the
 *   relay domain (inbound_email.setup);
 * - managing alone no longer reads a shared inbox (the database rule);
 * - personal inboxes read as before, and under the workspace switch only an
 *   Owner reads them, never an Admin who now manages shared inboxes.
 *
 * The server rule, on the full schema with the service client:
 * - members read a shared inbox, people and the people in a member group;
 *   someone who manages inboxes but is not in it does not, and cannot add
 *   themselves unless they are an Owner (Add me);
 * - handlers act on its mail without inbound_email.triage; members do not;
 * - leaving a group or being removed ends it;
 * - hiring an agent needs agents.hire: an Admin who manages the team is
 *   refused until granted it, and the AI home says who can hire.
 *
 *   npm run -s test:email-groups
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { PGlite } from '@electric-sql/pglite';
import { actAs, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { createHarness } from './parity/harness';

const MIGRATION = '20261205200000_email_groups.sql';
const BANNER = `-- EMAIL GROUPS (${MIGRATION})`;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 800)}`);
}

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = {
  owner: id(1), admin: id(2), granted: id(3), max: id(4), gina: id(5), bot: id(6), lead: id(7),
  ownerAuth: id(11), adminAuth: id(12), grantedAuth: id(13), maxAuth: id(14), ginaAuth: id(15), leadAuth: id(17),
  support: id(20), billing: id(21), personal: id(22), team: id(30), leads: id(31), admins: id(32), thread: id(40), message: id(41),
};
type Who = 'owner' | 'admin' | 'granted' | 'max' | 'gina' | 'lead';
const PEOPLE: [Who, string, string, string, string][] = [
  ['owner', ids.owner, ids.ownerAuth, 'Olive', 'owner'], ['admin', ids.admin, ids.adminAuth, 'Ada', 'admin'],
  ['granted', ids.granted, ids.grantedAuth, 'Gus', 'member'], ['max', ids.max, ids.maxAuth, 'Max', 'member'],
  ['gina', ids.gina, ids.ginaAuth, 'Gina', 'member'], ['lead', ids.lead, ids.leadAuth, 'Lea', 'admin'],
];
const AUTH = Object.fromEntries(PEOPLE.map(([who, , auth]) => [who, auth])) as Record<Who, string>;

const q = async <T = Record<string, unknown>>(db: PGlite, sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;

async function asWho<T>(db: PGlite, who: Who, work: () => Promise<T>): Promise<T> {
  await db.exec('RESET ROLE');
  await db.exec('BEGIN');
  try {
    await actAs(db, AUTH[who]);
    return await work();
  } finally {
    await db.exec('ROLLBACK');
    await db.exec('RESET ROLE');
  }
}

/** The inboxes `who` reads, by the database rule every email policy uses. */
const reads = (db: PGlite, who: Who) => asWho(db, who, async () =>
  (await q<{ id: string }>(db, 'SELECT id FROM pm.inboxes WHERE pm.can_read_inbox(id) ORDER BY id')).map((r) => r.id));

/** 2.0.87's 20261206600000_task_links.sql, section 4: Admins manage shared inboxes by default. */
const grantAdminManage = (db: PGlite) => q(db, `INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES
  ('admin', 'inbound_email.manage', 'app'), ('admin', 'inbound_email.manage', 'api') ON CONFLICT DO NOTHING`);

/**
 * People, a bot, two shared inboxes and a personal one. Gus was granted
 * inbound_email.manage by name; Lea handles Billing through the Leads group;
 * Max reads Support as a member; the bot manages inboxes on the API.
 */
async function seed(db: PGlite) {
  await db.exec('RESET ROLE');
  for (const [, memberId, auth, name, role] of PEOPLE) {
    await q(db, 'INSERT INTO auth.users (id, email) VALUES ($1, $2)', [auth, `${name.toLowerCase()}@groups.example`]);
    // A database cut before a migration has no sign-up trigger: the member is added as the server does.
    if (!(await q(db, 'SELECT 1 FROM pm.team_members WHERE auth_user_id = $1', [auth])).length) {
      await q(db, "INSERT INTO pm.team_members (id, auth_user_id, name, email, role, status) VALUES ($1, $2, $3, $4, $5, 'active')",
        [memberId, auth, name, `${name.toLowerCase()}@groups.example`, role]);
      continue;
    }
    await db.exec('ALTER TABLE pm.project_members DISABLE TRIGGER sync_home_project_members');
    await q(db, 'DELETE FROM pm.project_members WHERE member_id = (SELECT id FROM pm.team_members WHERE auth_user_id = $1)', [auth]);
    await db.exec('ALTER TABLE pm.project_members ENABLE TRIGGER sync_home_project_members');
    await q(db, "UPDATE pm.team_members SET id = $2, name = $3, role = $4, status = 'active' WHERE auth_user_id = $1", [auth, memberId, name, role]);
  }
  await q(db, "INSERT INTO pm.team_members (id, name, email, role, status) VALUES ($1, 'Bolt', 'bolt@groups.example', 'agent', 'active')", [ids.bot]);
  await q(db, "UPDATE pm.business_settings SET inbound_email_domain = 'relay.groups.example'");
  await q(db, `INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES
    ($1, 'inbound_email.manage', 'app', 'allow'), ($2, 'inbound_email.manage', 'api', 'allow')`, [ids.granted, ids.bot]);
  await q(db, "INSERT INTO pm.groups (id, name, slug) VALUES ($1, 'Team', 'team'), ($2, 'Leads', 'leads')", [ids.team, ids.leads]);
  await q(db, 'INSERT INTO pm.group_members (group_id, member_id) VALUES ($1, $2), ($3, $4)', [ids.team, ids.gina, ids.leads, ids.lead]);
  await q(db, "INSERT INTO pm.inboxes (id, name, address) VALUES ($1, 'Support', 'support@groups.example'), ($2, 'Billing', 'billing@groups.example')", [ids.support, ids.billing]);
  await q(db, "INSERT INTO pm.inboxes (id, name, address, owner_member_id, created_by) VALUES ($1, 'Max', 'max@groups.example', $2, $2)", [ids.personal, ids.max]);
  await q(db, 'INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2)', [ids.support, ids.max]);
  await q(db, 'INSERT INTO pm.inbox_handlers (inbox_id, handler_group_id) VALUES ($1, $2)', [ids.billing, ids.leads]);
  // Members did not read shared inboxes by default before: Max reads Support by name.
  await q(db, "INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'inbound_email.read', 'app', 'allow')", [ids.max]);
}

// ── The migration keeps every reader ────────────────────────────────────
async function migration() {
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  const at = schema.indexOf(BANNER);
  const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8');
  const followUp = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261206600000_task_links.sql'), 'utf8');
  check('2.0.87 grants Admins inbound_email.manage on the app and the API, safe to run twice',
    /\('admin', 'inbound_email\.manage', 'app'\),\s*\('admin', 'inbound_email\.manage', 'api'\)\s*ON CONFLICT DO NOTHING;/.test(followUp));
  check('schema.sql ends with the migration under its banner, word for word', at > 0 && schema.slice(at).includes(sql.trim()));
  const db = await createFullSchemaDatabase({ schemaSql: schema.slice(0, schema.lastIndexOf('-- ====', at)) });
  try {
    await seed(db);
    const holdsRole = async (role: string, permission: string) => (await q(db, 'SELECT 1 FROM pm.role_permissions WHERE role = $1 AND permission_key = $2', [role, permission])).length > 0;
    const key = async (memberId: string, scopes: string[]) => (await q<{ id: string }>(db, `INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', md5(random()::text), $1, $2, 'scoped') RETURNING id`, [memberId, scopes]))[0].id;
    const ownerHire = await key(ids.owner, ['team.manage', 'team.read']);
    const adminTeam = await key(ids.admin, ['team.manage']);
    const botManage = await key(ids.bot, ['inbound_email.manage', 'inbound_email.read']);
    const grantedManage = await key(ids.granted, ['inbound_email.manage', 'inbound_email.read']);

    const who: Who[] = ['owner', 'admin', 'granted', 'max', 'gina', 'lead'];
    // One at a time: PGlite has one connection, and each read signs in as someone.
    const readAll = async () => { const out: Record<string, string[]> = {}; for (const w of who) out[w] = await reads(db, w); return out; };
    const before = await readAll();
    check('before: managing inboxes read every shared inbox (the Owner, and Gus by his grant)', before.owner.includes(ids.support) && before.granted.includes(ids.billing), before);

    await db.exec(sql);
    await db.exec(sql);
    check('this release grants Admins nothing: managing reads every shared inbox on the code before it', !/'admin',\s*'inbound_email\.manage'/.test(sql)
      && !await holdsRole('admin', 'inbound_email.manage'));
    // What 2.0.87's follow-up does: Admins manage shared inboxes by default.
    await grantAdminManage(db);
    await db.exec(sql);

    const after = await readAll();
    const lost = who.flatMap((w) => before[w].filter((inbox: string) => !after[w].includes(inbox)).map((inbox: string) => `${w}:${inbox}`));
    check('after: nobody lost an inbox they read', lost.length === 0, { lost, before, after });
    const flagged = await q<{ inbox_id: string; member_id: string }>(db, 'SELECT inbox_id, member_id FROM pm.inbox_access WHERE added_by_migration ORDER BY inbox_id, member_id');
    const flaggedSet = new Set(flagged.map((r) => `${r.member_id}:${r.inbox_id}`));
    check('after: the Owner, Gus (granted by name) and the bot (on the API) became members of each shared inbox, marked',
      [ids.owner, ids.granted, ids.bot].every((m) => flaggedSet.has(`${m}:${ids.support}`) && flaggedSet.has(`${m}:${ids.billing}`)), flagged);
    check('after: nobody else was added: not Max (already a member), not Lea (reads through her handler group), not an Admin, never a personal inbox',
      !flagged.some((r) => [ids.max, ids.lead, ids.admin, ids.gina].includes(r.member_id) || r.inbox_id === ids.personal), flagged);
    check('after: running it twice added nobody new, though Admins now manage inboxes', flagged.length === 6, flagged.length);
    check('after: the Admin, who manages shared inboxes now, reads none of them (managing is not reading)', !after.admin.includes(ids.support) && !after.admin.includes(ids.billing), after.admin);

    const holds = async (memberId: string, permission: string, channel = 'app') =>
      (await q<{ ok: boolean }>(db, 'SELECT pm.member_has_permission($1, $2, $3) AS ok', [memberId, permission, channel]))[0].ok;
    check('defaults: an Admin manages shared inboxes, in the app and on the API', await holds(ids.admin, 'inbound_email.manage') && await holds(ids.admin, 'inbound_email.manage', 'api'));
    check('defaults: a Member reads the shared inboxes they are in and connects their own', await holds(ids.gina, 'inbound_email.read') && await holds(ids.gina, 'inbound_email.personal'));
    check('defaults: a Member never sees sending, receiving setup or hiring', !await holds(ids.gina, 'smtp.manage') && !await holds(ids.gina, 'inbound_email.setup')
      && !await holds(ids.gina, 'agents.hire') && !await holds(ids.gina, 'inbound_email.manage'));
    check('defaults: an Admin does not get sending, receiving setup or hiring', !await holds(ids.admin, 'smtp.manage') && !await holds(ids.admin, 'inbound_email.setup') && !await holds(ids.admin, 'agents.hire'));
    check('defaults: an Owner holds receiving setup and hiring', await holds(ids.owner, 'inbound_email.setup') && await holds(ids.owner, 'agents.hire'));
    check('grants: a person granted inbound_email.manage by name keeps the relay domain (inbound_email.setup)', await holds(ids.granted, 'inbound_email.setup'));
    check('grants: an agent never gets inbound_email.setup, by name or on its key', !await holds(ids.bot, 'inbound_email.setup', 'api')
      && !(await q<{ scopes: string[] }>(db, 'SELECT scopes FROM pm.api_keys WHERE id = $1', [botManage]))[0].scopes.includes('inbound_email.setup'));
    // Once only: a default a workspace took away stays away when the file runs again.
    await q(db, "DELETE FROM pm.role_permissions WHERE role = 'member' AND permission_key = 'inbound_email.read' AND access_channel = 'app'");
    await db.exec(sql);
    check('once: running it again never gives back a default the workspace removed', !await holds(ids.gina, 'inbound_email.read'));
    await q(db, "INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES ('member', 'inbound_email.read', 'app') ON CONFLICT DO NOTHING");
    const modules = await q<{ permission_key: string; module_id: string }>(db, "SELECT permission_key, module_id FROM pm.permission_modules WHERE permission_key IN ('agents.hire', 'inbound_email.setup') ORDER BY 1");
    check('modules: agents.hire is the AI agents module\'s, inbound_email.setup the Inbox\'s', JSON.stringify(modules) === JSON.stringify([{ permission_key: 'agents.hire', module_id: 'agents' }, { permission_key: 'inbound_email.setup', module_id: 'inbox' }]), modules);
    const scopes = async (keyId: string) => (await q<{ scopes: string[] }>(db, 'SELECT scopes FROM pm.api_keys WHERE id = $1', [keyId]))[0].scopes;
    check('keys: an Owner\'s key that could hire keeps hiring (agents.hire), once', (await scopes(ownerHire)).filter((s) => s === 'agents.hire').length === 1);
    check('keys: an Admin\'s team key gains no hiring', !(await scopes(adminTeam)).includes('agents.hire'));
    check('keys: a person\'s key that managed inboxes keeps the relay domain (inbound_email.setup)', (await scopes(grantedManage)).includes('inbound_email.setup'));

    // Personal inboxes: as before, and the switch is the Owners'.
    check('personal: its owner reads it; nobody else does while the switch is off', after.max.includes(ids.personal) && !after.owner.includes(ids.personal) && !after.admin.includes(ids.personal));
    await q(db, 'UPDATE pm.business_settings SET owners_read_personal_inboxes = true');
    check('personal: with the switch on an Owner reads it, an Admin (managing shared inboxes) still does not',
      (await reads(db, 'owner')).includes(ids.personal) && !(await reads(db, 'admin')).includes(ids.personal));
    await q(db, 'UPDATE pm.business_settings SET owners_read_personal_inboxes = false');

    // Managing is not reading, in the database too: only an Owner adds themselves.
    const selfAdd = async (w: Who, memberId: string) => asWho(db, w, async () => {
      try { await q(db, 'INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2)', [ids.support, memberId]); return 'ok'; } catch (error) { return (error as Error).message; }
    });
    check('rls: an Admin who manages inboxes cannot add themselves to one', /row-level security/.test(await selfAdd('admin', ids.admin)));
    check('rls: an Admin adds someone else, an Owner adds themselves', await selfAdd('admin', ids.gina) === 'ok' && await selfAdd('owner', ids.lead) === 'ok');
    await q(db, 'INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ids.support, ids.gina]);
    const selfUpdate = await asWho(db, 'admin', async () => {
      try { await q(db, 'UPDATE pm.inbox_access SET member_id = $2 WHERE inbox_id = $1 AND member_id = $3', [ids.support, ids.admin, ids.gina]); return 'ok'; } catch (error) { return (error as Error).message; }
    });
    check('rls: nor by changing someone\'s row into their own', /row-level security/.test(selfUpdate), selfUpdate);

    // Settings: someone's personal inbox is an Owner's to see; setup data is not a reader's.
    const sees = (w: Who, sqlText: string) => asWho(db, w, async () => (await q(db, sqlText)).length);
    check('personal: an Admin managing inboxes does not see someone\'s personal inbox row; an Owner does',
      await sees('admin', `SELECT 1 FROM pm.inboxes WHERE id = '${ids.personal}'`) === 0 && await sees('owner', `SELECT 1 FROM pm.inboxes WHERE id = '${ids.personal}'`) === 1);
    const switched = await asWho(db, 'admin', async () => (await db.query('UPDATE pm.inboxes SET enabled = false WHERE id = $1', [ids.personal])).affectedRows ?? 0);
    check('personal: an Admin cannot switch it off', switched === 0, switched);
    await q(db, "INSERT INTO pm.own_domains (domain) VALUES ('groups.example') ON CONFLICT DO NOTHING");
    await q(db, "INSERT INTO pm.sender_rules (match_kind, match_value, action, source) VALUES ('domain', 'news.example', 'ignore', 'person')");
    await q(db, "INSERT INTO pm.endpoints (inbox_id, public_address) VALUES ($1, 'hello@groups.example')", [ids.support]);
    const readerSees = async (table: string, where = '') => sees('max', `SELECT 1 FROM pm.${table} ${where}`);
    check('setup data: a Member who reads shared inboxes sees no domains, sender rules or project-less addresses',
      await readerSees('own_domains') === 0 && await readerSees('sender_rules') === 0 && await readerSees('endpoints', 'WHERE project_id IS NULL') === 0);
    check('setup data: an Owner sees the project-less address', await sees('owner', 'SELECT 1 FROM pm.endpoints WHERE project_id IS NULL') > 0);
    check('setup data: whoever manages inboxes or sets up receiving sees them', await sees('admin', 'SELECT 1 FROM pm.own_domains') > 0
      && await sees('granted', 'SELECT 1 FROM pm.sender_rules') > 0);
  } finally {
    await db.close();
  }
}

// ── The server rule and the membership actions ───────────────────────────
async function service() {
  const db = await createFullSchemaDatabase();
  await seed(db);
  // As after the migration: the Owner is a member of Support.
  await q(db, 'INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2)', [ids.support, ids.owner]);
  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  try {
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    // Its own client: the API part ran first, on another server (getServiceClient keeps the first one it made).
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const inbox = await import('../src/lib/communications/inbox-service');
    const visibility = await import('../src/lib/communications/inbox-visibility');
    const members = await import('../src/lib/communications/inbox-members');
    const settings = await import('../src/lib/communications/inbox-settings-service');
    const { aiHomeState } = await import('../src/lib/ai-home');
    const { hasPermission } = await import('../src/lib/access-control');
    const svc = createPmClient(server.url, 'fake-service-key', { auth: { persistSession: false } });
    const ctxOf = async (memberId: string) => ({ service: svc, memberId, access: (await resolveMemberAccess(svc, memberId))! });
    const status = async (work: () => Promise<unknown>) => {
      try { await work(); return 0; } catch (error) { const e = error as { status?: number; statusCode?: number; reason?: string }; return e.status ?? e.statusCode ?? -1; }
    };
    // A workspace that took inbound_email.manage away from Admins: nothing of the shared inboxes opens to them.
    await q(db, `DELETE FROM pm.role_permissions WHERE role = 'admin' AND permission_key = 'inbound_email.manage'`);
    const plainAdmin = await ctxOf(ids.admin);
    check('admin: without inbound_email.manage Settings refuses them and they read nothing',
      await status(() => settings.listInboxSettings(plainAdmin)) === 403 && await status(() => members.setInboxMember(plainAdmin, ids.support, { member_id: ids.gina, role: 'member' })) === 403
      && (await inbox.readableInboxIds(plainAdmin)).length === 0);
    // The rest as after 2.0.87's follow-up, which gives Admins inbound_email.manage.
    await grantAdminManage(db);
    const [owner, admin, max, gina] = await Promise.all([ctxOf(ids.owner), ctxOf(ids.admin), ctxOf(ids.max), ctxOf(ids.gina)]);
    const readsNow = async (ctx: typeof owner) => inbox.readableInboxIds(await ctxOf(ctx.memberId));

    check('read: a member reads the shared inbox; the Owner in it does too', (await readsNow(max)).includes(ids.support) && (await readsNow(owner)).includes(ids.support));
    check('read: the Owner is not in Billing, so does not read it', !(await readsNow(owner)).includes(ids.billing));
    check('read: an Admin who manages inboxes but is in none reads none', (await readsNow(admin)).length === 0, await readsNow(admin));
    check('settings: the Admin still manages them: lists every shared inbox and creates one',
      (await settings.listInboxSettings(admin)).inboxes.length === 2
      && !!(await settings.createInbox(admin, { name: 'Sales', address: 'sales@groups.example', routing_local_part: '', routing_domain: '', handler_member_id: null, enabled: true,
        retention_days: 30, max_attachment_mb: 10, agent_readable_types: [], summary_interval_minutes: 60, filter_auto_mail: true, access_member_ids: [] })).id);
    check('settings: an Admin cannot make themselves a reader through the inbox form (403)', await status(() => settings.createInbox(admin, { name: 'Mine', address: 'mine@groups.example', routing_local_part: '', routing_domain: '',
      handler_member_id: null, enabled: true, retention_days: 30, max_attachment_mb: 10, agent_readable_types: [], summary_interval_minutes: 60, filter_auto_mail: true, access_member_ids: [ids.admin] })) === 403);

    check('members: an Admin cannot add themselves (403 self_add)', await status(() => members.setInboxMember(admin, ids.billing, { member_id: ids.admin, role: 'member' })) === 403);
    check('members: Add me is an Owner\'s alone (403 for an Admin)', await status(() => members.addMeToInbox(admin, ids.billing)) === 403);
    const joined = await members.addMeToInbox(owner, ids.billing);
    check('members: an Owner adds themselves in one click, and then reads it', joined.members.some((m) => m.id === ids.owner && m.role === 'member') && (await readsNow(owner)).includes(ids.billing));
    check('members: Billing lists its handler group as a handler', joined.members.some((m) => m.kind === 'group' && m.id === ids.leads && m.role === 'handler'), joined.members);

    await members.setInboxMember(admin, ids.billing, { group_id: ids.team, role: 'member' });
    check('groups: someone in a member group reads the inbox', (await readsNow(gina)).includes(ids.billing));
    await q(db, 'DELETE FROM pm.group_members WHERE group_id = $1 AND member_id = $2', [ids.team, ids.gina]);
    check('groups: leaving the group ends it', !(await readsNow(gina)).includes(ids.billing));
    await q(db, 'INSERT INTO pm.group_members (group_id, member_id) VALUES ($1, $2)', [ids.team, ids.gina]);
    const mine = await members.myInboxMemberships(gina);
    check('yours: Gina sees Billing among the inboxes she is in, with who else is in it and who handles it',
      mine.inboxes.some((i) => i.id === ids.billing && i.role === 'member' && i.members.some((m) => m.id === ids.leads && m.role === 'handler')), mine);
    await members.removeInboxMember(admin, ids.billing, { group_id: ids.team });
    check('groups: removing the group ends it', !(await readsNow(gina)).includes(ids.billing));

    // No way in for oneself: as a handler, or through a group one is in.
    const form = (extra: Record<string, unknown>) => ({ name: 'Ops', address: `ops-${Math.random().toString(36).slice(2, 8)}@groups.example`, routing_local_part: '', routing_domain: '',
      handler_member_id: null, enabled: true, retention_days: 30, max_attachment_mb: 10, agent_readable_types: [], summary_interval_minutes: 60, filter_auto_mail: true, access_member_ids: [], ...extra });
    check('self: an Admin cannot make themselves a handler of a new inbox (403)', await status(() => settings.createInbox(admin, form({ handlers: [{ member_id: ids.admin }] }) as never)) === 403);
    const billingNow = (await settings.listInboxSettings(owner)).inboxes.find((i) => i.id === ids.billing)!;
    const { inboxInput } = await import('../src/components/settings/email/InboxForm');
    check('self: nor of an inbox they are not in (403)', await status(() => settings.updateInbox(admin, ids.billing, { ...inboxInput(billingNow), handlers: [{ member_id: ids.admin }] } as never)) === 403);
    await q(db, "INSERT INTO pm.groups (id, name, slug) VALUES ($1, 'Admins', 'admins')", [ids.admins]);
    await q(db, 'INSERT INTO pm.group_members (group_id, member_id) VALUES ($1, $2)', [ids.admins, ids.admin]);
    check('self: an Admin cannot add a group they are in, as members (403 self_add)', await status(() => members.setInboxMember(admin, ids.billing, { group_id: ids.admins, role: 'member' })) === 403);
    check('self: nor as handlers', await status(() => members.setInboxMember(admin, ids.billing, { group_id: ids.admins, role: 'handler' })) === 403
      && await status(() => settings.updateInbox(admin, ids.billing, { ...inboxInput(billingNow), handlers: [{ group_id: ids.admins }] } as never)) === 403);
    check('self: an Owner adds a group they are in', await status(() => members.setInboxMember(owner, ids.billing, { group_id: ids.team, role: 'member' })) === 0);
    check('self: (no access came of the refused attempts)', !(await readsNow(admin)).includes(ids.billing));
    await members.removeInboxMember(owner, ids.billing, { group_id: ids.team });

    // Personal inboxes in Settings are an Owner's; the workspace's own rules are receiving setup's.
    check('personal: an Admin managing inboxes lists no personal inbox and cannot switch one (403)',
      ((await settings.listInboxSettings(admin)).personal ?? []).length === 0 && await status(() => settings.setPersonalInboxEnabled(admin, ids.personal, false)) === 403);
    check('personal: an Owner lists it', ((await settings.listInboxSettings(owner)).personal ?? []).some((p) => p.id === ids.personal));
    const rules = await import('../src/lib/communications/inbox-rules');
    const workspaceRule = { match_kind: 'domain' as const, match_value: 'promo.example', topic: null, action: 'ignore' as const };
    check('rules: an Admin without receiving setup cannot make a rule for every inbox (403)', await status(() => rules.createSenderRule(admin, workspaceRule as never)) === 403);
    check('rules: an inbox\'s own rule is theirs to make', await status(() => rules.createSenderRule(admin, { ...workspaceRule, scope: 'inbox', inbox_id: ids.support } as never)) === 0);
    // From a thread, as the Inbox's "Filter mail like this" sends it: this inbox only, for someone who manages inboxes without setup.
    await q(db, 'INSERT INTO pm.conversations (id, inbox_id) VALUES ($1, $2)', [ids.thread, ids.support]);
    await q(db, `INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id, received_at, kind, subject)
      VALUES ($1, $2, $3, 'new', 'test', 'm-groups', 'm-groups', now(), 'person', 'Hello')`, [ids.message, ids.support, ids.thread]);
    await members.setInboxMember(owner, ids.support, { member_id: ids.admin, role: 'member' });
    const adminInSupport = await ctxOf(ids.admin);
    const fromThread = await status(() => rules.createSenderRule(adminInSupport, { match_kind: 'domain', match_value: 'spam.example', topic: null, action: 'ignore', scope: 'inbox', inbox_id: ids.support, thread_id: ids.thread } as never));
    check('rules: someone who manages inboxes without setup makes a rule for this inbox from a thread', fromThread === 0, fromThread);
    check('rules: and the same rule for every inbox is refused (403)', await status(() => rules.createSenderRule(admin, { match_kind: 'domain', match_value: 'spam2.example', topic: null, action: 'ignore', thread_id: ids.thread } as never)) === 403);
    await members.removeInboxMember(owner, ids.support, { member_id: ids.admin });
    const made = await rules.createSenderRule(owner, { ...workspaceRule, match_value: 'deals.example' } as never);
    check('rules: an Owner makes one, and an Admin neither sees nor changes it', !(await rules.listSenderRules(admin)).rules.some((r) => r.id === made.rule.id)
      && await status(() => rules.updateSenderRule(admin, made.rule.id, { enabled: false } as never)) === 403
      && (await rules.listSenderRules(owner)).rules.some((r) => r.id === made.rule.id));

    // Handlers act; members read only.
    const actsOn = async (ctx: typeof max, inboxId: string) => visibility.memberTriagesInbox(svc, ctx.memberId, (await ctxOf(ctx.memberId)).access, 'app', inboxId);
    check('handlers: a member without triage reads but does not act', (await readsNow(max)).includes(ids.support) && !await actsOn(max, ids.support));
    await members.setInboxMember(admin, ids.support, { member_id: ids.max, role: 'handler' });
    check('handlers: as a handler they act on its mail', await actsOn(max, ids.support));
    await members.setInboxMember(admin, ids.support, { member_id: ids.max, role: 'member' });
    check('handlers: back to member, they read only', !await actsOn(max, ids.support) && (await readsNow(max)).includes(ids.support));
    await members.removeInboxMember(admin, ids.support, { member_id: ids.max });
    check('members: removed, they read it no longer', !(await readsNow(max)).includes(ids.support));
    const personalRefused = await status(() => members.setInboxMember(admin, ids.personal, { member_id: ids.gina, role: 'member' }));
    check('members: a personal inbox is not a group (409)', personalRefused === 409, personalRefused);
    check('personal: its owner still reads it, the Owner does not', (await readsNow(max)).includes(ids.personal) && !(await readsNow(owner)).includes(ids.personal));

    // Hiring is agents.hire.
    const { hireAgent } = await import('../src/lib/api/agent-workspace');
    const hireRefusal = async (memberId: string) => {
      const access = (await resolveMemberAccess(svc, memberId))!;
      try { await hireAgent(svc, { memberId, access, scopes: null }, { memberId, access, scopes: null } as never, { name: 'Nova' } as never, 'http://x'); return 'hired'; } catch (error) {
        return String((error as { details?: { needs?: string } }).details?.needs ?? (error as Error).message);
      }
    };
    check('hire: an Admin who manages the team is refused without agents.hire', await hireRefusal(ids.admin) === 'agents.hire');
    check('hire: an Owner passes the hiring check', await hireRefusal(ids.owner) !== 'agents.hire');
    await q(db, "INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, 'agents.hire', 'app', 'allow')", [ids.admin]);
    check('hire: granted agents.hire, the Admin passes it too', await hireRefusal(ids.admin) !== 'agents.hire');
    const adminAccess = (await resolveMemberAccess(svc, ids.admin))!;
    const home = (role: 'owner' | 'admin', hire: boolean) => aiHomeState({ role, agentsOn: true, manageAgents: true, manageTeam: true, hireAgents: hire } as never).canHire;
    check('hire: the AI home offers Hire to whoever holds agents.hire, and an Owner by default', home('admin', hasPermission(adminAccess, 'agents.hire')) && home('owner', true) && !home('admin', false)
      && aiHomeState({ role: 'owner', agentsOn: true, manageAgents: true, manageTeam: true } as never).canHire);
  } finally {
    await server.close();
    await db.close();
  }
}

// ── Over the API: hiring needs agents.hire on every path ─────────────────
async function api() {
  const h = await createHarness(check);
  try {
    const { key, call, members, q: hq } = h;
    const agents = await import('../src/app/api/v1/agents/route');
    const importRoute = await import('../src/app/api/v1/agents/import/route');
    const body = (name: string) => ({ name, email: `${name.toLowerCase()}-${Math.random().toString(36).slice(2, 8)}@agents.invalid` });
    const ownerNoHire = await key(members.owner, ['team.manage', 'team.read']);
    const ownerHire = await key(members.owner, ['team.manage', 'team.read', 'agents.hire']);
    const refused = await call(agents.POST, ownerNoHire, 'POST', '/api/v1/agents', {}, body('Nova'));
    check('api: POST /api/v1/agents refuses a key without agents.hire', refused.status === 403 && refused.json.error?.details?.needs === 'agents.hire', refused.json);
    const made = await call(agents.POST, ownerHire, 'POST', '/api/v1/agents', {}, body('Vega'));
    // Past the check it goes on to make the login (Supabase Auth, not stood in here): anything but a 403 means it was let through.
    check('api: an Owner\'s key with agents.hire passes the hiring check', made.status !== 403 && made.status !== 401, made.json);
    const doc = { format: 'pm-agent-config', version: 1, member: { name: 'Orion' } };
    const imported = await call(importRoute.POST, ownerNoHire, 'POST', '/api/v1/agents/import', {}, { document: doc, email: `orion-${Date.now()}@agents.invalid` });
    check('api: importing a new agent without agents.hire is refused, naming it', imported.status === 403 && imported.json.error?.details?.needs === 'agents.hire', imported.json);
    // An Admin granted hiring (and the team) hires too.
    await hq(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES
      ($1, 'agents.hire', 'api', 'allow'), ($1, 'team.manage', 'api', 'allow') ON CONFLICT DO NOTHING`, [members.admin]);
    const adminKey = await key(members.admin, ['team.manage', 'agents.hire']);
    const adminMade = await call(agents.POST, adminKey, 'POST', '/api/v1/agents', {}, body('Lyra'));
    check('api: an Admin granted agents.hire passes it too (an Owner-only invite no longer stops them)', adminMade.status !== 403 && adminMade.status !== 401, adminMade.json);
  } finally {
    await h.close();
  }
}

async function main() {
  await migration();
  await api();
  await service();
  if (failures.length) {
    console.error(`email groups: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`email groups: ${passed} checks passed.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
