/**
 * Make a shared inbox someone's personal inbox (20261212000000_inbox_make_personal.sql):
 * a company agent becoming the Owner's assistant reads only the Owner's
 * personal inboxes, so the shared inbox only the Owner and that agent read
 * becomes the Owner's own.
 *
 * - The migration: schema.sql ends with it under its banner, and it runs
 *   twice on the schema before it.
 * - Settings: an Owner sees, per shared inbox, whose it can become and who
 *   would lose access; nobody else sees it.
 * - Converting works while only the person and their own agents read it (by
 *   name, as handlers, or through a group): the inbox is theirs, its groups
 *   give way to rows for those agents, the person keeps no row of their own,
 *   the shared-only routing (default assignee, project, decisions) is
 *   cleared, and an audit row says who did it.
 * - Refused, naming who would lose access, while another person, a group
 *   with someone else in it, or a company agent reads it; refused for an
 *   agent or a guest as the person, a personal inbox, a missing inbox; a
 *   signed-in non-Owner and a non-Owner's key are refused.
 * - The database: a person still cannot change an inbox's owner, the server
 *   cannot give a shared inbox an owner except through the function, the
 *   function refuses on its own when someone else reads it, and only the
 *   service role runs it.
 * - After: the person's personal agent reads and triages it, a company agent
 *   that triaged it as a shared inbox no longer does.
 *
 *   npm run -s test:inbox-make-personal
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { actAs, createFullSchemaDatabase, SCHEMA_PATH } from './full-schema-db';
import { createHarness, OWNER_USER } from './parity/harness';

const MIGRATION = '20261212000000_inbox_make_personal.sql';
const BANNER = `-- MAKE AN INBOX PERSONAL (${MIGRATION})`;

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 800)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read loosely in checks
type Loose = Record<string, any>;

// ── The migration ─────────────────────────────────────────────────────────
async function migration() {
  const schema = readFileSync(SCHEMA_PATH, 'utf8');
  const at = schema.indexOf(BANNER);
  const sql = readFileSync(join(__dirname, '..', 'supabase', 'migrations', MIGRATION), 'utf8');
  const body = sql.slice(sql.indexOf('-- ----'));
  check('schema.sql holds the migration under its banner, word for word', at > 0 && schema.slice(at).includes(body.trim()));
  const db = await createFullSchemaDatabase({ schemaSql: schema.slice(0, schema.lastIndexOf('-- ====', at)) });
  try {
    let error = '';
    try {
      await db.exec(sql);
      await db.exec(sql);
    } catch (e) {
      error = (e as Error).message;
    }
    check('the migration runs twice on the schema before it', error === '', error);
    const grants = (await db.query<Loose>(`SELECT has_function_privilege('authenticated', 'pm.make_inbox_personal(uuid,uuid)', 'EXECUTE') AS member,
      has_function_privilege('anon', 'pm.make_inbox_personal(uuid,uuid)', 'EXECUTE') AS anon,
      has_function_privilege('service_role', 'pm.make_inbox_personal(uuid,uuid)', 'EXECUTE') AS server`)).rows[0];
    check('only the server runs pm.make_inbox_personal', grants.member === false && grants.anon === false && grants.server === true, grants);
  } finally {
    await db.close();
  }
}

// ── Converting, refusing, and what it changes ─────────────────────────────
async function conversion() {
  const h = await createHarness(check);
  try {
    const { q, key, call, tool, members } = h;
    const route = await import('../src/app/api/v1/inbox/inboxes/[id]/make-personal/route');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const settings = await import('../src/lib/communications/inbox-settings-service');
    const visibility = await import('../src/lib/communications/inbox-visibility');
    const svc = getServiceClient();
    const ctxOf = async (memberId: string) => ({ service: svc, memberId, access: (await resolveMemberAccess(svc, memberId))! });
    const status = async (work: () => Promise<unknown>) => {
      try { await work(); return 'ok'; } catch (error) { const e = error as { status?: number; reason?: string }; return `${e.status ?? '?'} ${e.reason ?? (error as Error).message}`; }
    };

    // The Owner (Olive), an Admin (Ada), a Member (Max), a company agent (Alexa),
    // Max's assistant, and two agents that work for Olive.
    const one = async (sql: string, params: unknown[] = []) => (await q<{ id: string }>(sql, params))[0].id;
    const oliveAgent = await one("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ('Olive''s Assistant', 'olive-assistant@agents.invalid', 'agent', $1) RETURNING id", [members.owner]);
    const oliveHelper = await one("INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ('Olive''s Helper', 'olive-helper@agents.invalid', 'agent', $1) RETURNING id", [members.owner]);
    const guest = await one("INSERT INTO pm.team_members (name, email, role) VALUES ('Gail Guest', 'gail@guest.example', 'guest') RETURNING id");
    await q("UPDATE pm.business_settings SET inbound_email_domain = 'relay.personal.example'");
    const assistants = await one("INSERT INTO pm.groups (name, slug) VALUES ('Assistants', 'assistants') RETURNING id");
    const sales = await one("INSERT INTO pm.groups (name, slug) VALUES ('Sales', 'sales') RETURNING id");
    await q('INSERT INTO pm.group_members (group_id, member_id) VALUES ($1, $2), ($1, $3), ($4, $5)', [assistants, oliveHelper, members.owner, sales, members.admin]);
    const project = await one("INSERT INTO pm.projects (name, status) VALUES ('Venue', 'active') RETURNING id");
    const inbox = async (name: string, extra: Loose = {}) => {
      const id = randomUUID();
      const columns = ['id', 'name', 'address', ...Object.keys(extra)];
      const values = [id, name, `${name.toLowerCase()}@personal.example`, ...Object.values(extra)];
      await q(`INSERT INTO pm.inboxes (${columns.join(', ')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})`, values);
      return id;
    };

    // Olive's mail: Olive and her assistant read it (the assistant sorts it), her helper handles it through a group.
    const olives = await inbox('Hello', { handler_member_id: oliveAgent, default_assignee_group_id: sales, decision_group_id: sales, default_project_id: project });
    await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2)', [olives, members.owner]);
    await q('INSERT INTO pm.inbox_handlers (inbox_id, handler_group_id) VALUES ($1, $2)', [olives, assistants]);
    // Others read these.
    const team = await inbox('Team');
    await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2), ($1, $3)', [team, members.owner, members.member]);
    await q('INSERT INTO pm.inbox_group_access (inbox_id, group_id) VALUES ($1, $2)', [team, sales]);
    const bots = await inbox('Bots');
    await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2)', [bots, members.agent]);
    const empty = await inbox('Quiet');
    const maxs = await inbox('Maxes', { owner_member_id: members.member });

    const [owner, max] = await Promise.all([ctxOf(members.owner), ctxOf(members.member)]);

    // Settings shows an Owner whose it can become, and who would lose access.
    const listed = await settings.listInboxSettings(owner);
    const state = (id: string) => listed.inboxes.find((row) => row.id === id)?.make_personal;
    check('settings: Olive\'s mail can become Olive\'s, nobody losing access', state(olives)?.person_id === members.owner && state(olives)?.losing.length === 0, state(olives));
    check('settings: the Team inbox names Max and the Sales group as losing access', state(team)?.person_id === members.owner
      && JSON.stringify(state(team)?.losing.map((p) => [p.kind, p.name])) === JSON.stringify([['member', 'Max Member'], ['group', 'Sales']]), state(team));
    check('settings: an inbox only a company agent reads names that agent', state(bots)?.person_id === null
      && JSON.stringify(state(bots)?.losing.map((p) => p.name)) === JSON.stringify(['Alexa']), state(bots));
    check('settings: an inbox nobody reads can become anyone\'s', state(empty)?.person_id === null && state(empty)?.losing.length === 0, state(empty));
    await q("INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES ('admin', 'inbound_email.manage', 'app') ON CONFLICT DO NOTHING");
    const adminList = await settings.listInboxSettings(await ctxOf(members.admin));
    check('settings: an Admin who manages inboxes is not offered it', adminList.inboxes.length > 0 && adminList.inboxes.every((row) => row.make_personal === undefined));

    // Before: Olive's assistant (acting for her) does not read a shared inbox; a company agent triages any shared one.
    const reach = async (memberId: string, inboxId: string) => {
      const access = (await resolveMemberAccess(svc, memberId))!;
      return {
        reads: (await visibility.readableInboxIdsFor(svc, memberId, access, 'api')).includes(inboxId),
        triages: await visibility.memberTriagesInbox(svc, memberId, access, 'api', inboxId),
      };
    };
    const assistantBefore = await reach(oliveAgent, olives);
    const companyBefore = await reach(members.agent, olives);
    check('before: Olive\'s assistant does not read her shared inbox', !assistantBefore.reads, assistantBefore);
    check('before: a company agent triages the shared inbox', companyBefore.triages, companyBefore);

    // Refusals.
    const ownerKey = await key(members.owner, ['inbound_email.manage', 'inbound_email.read']);
    const make = (secret: string, inboxId: string, personId: string) =>
      call(route.POST, secret, 'POST', `/api/v1/inbox/inboxes/${inboxId}/make-personal`, { id: inboxId }, { person_id: personId });
    const refusedTeam = await make(ownerKey, team, members.owner);
    check('refused: another person and a group read it (409 would_lose_access, naming them)', refusedTeam.status === 409
      && refusedTeam.json.error?.details?.reason === 'would_lose_access' && /Max Member and the Sales group would lose access/.test(refusedTeam.json.error?.message ?? ''), refusedTeam.json);
    const refusedBots = await make(ownerKey, bots, members.owner);
    check('refused: a company agent reads it (409, naming it)', refusedBots.status === 409 && /Alexa would lose access/.test(refusedBots.json.error?.message ?? ''), refusedBots.json);
    const agentPerson = await make(ownerKey, empty, oliveAgent);
    check('refused: an agent as the person (422 person_is_agent)', agentPerson.status === 422 && agentPerson.json.error?.details?.reason === 'person_is_agent', agentPerson.json);
    const guestPerson = await make(ownerKey, empty, guest);
    check('refused: a guest as the person (422 person_is_guest)', guestPerson.status === 422 && guestPerson.json.error?.details?.reason === 'person_is_guest', guestPerson.json);
    const personal = await make(ownerKey, maxs, members.owner);
    check('refused: a personal inbox (409 already_personal)', personal.status === 409 && personal.json.error?.details?.reason === 'already_personal', personal.json);
    const missing = await make(ownerKey, randomUUID(), members.owner);
    check('refused: a missing inbox (404)', missing.status === 404, missing.json);
    check('refused: a signed-in Admin who manages inboxes (403 owner_only)', await status(async () => settings.makeInboxPersonal(await ctxOf(members.admin), olives, members.owner)) === '403 owner_only');
    check('refused: a signed-in Member (403)', (await status(() => settings.makeInboxPersonal(max, empty, members.member))).startsWith('403'));
    await q("INSERT INTO pm.role_permissions (role, permission_key, access_channel) VALUES ('admin', 'inbound_email.manage', 'api') ON CONFLICT DO NOTHING");
    const adminKey = await key(members.admin, ['inbound_email.manage']);
    const adminCall = await make(adminKey, olives, members.admin);
    check('refused: an Admin\'s key (403 owner_only)', adminCall.status === 403 && adminCall.json.error?.details?.reason === 'owner_only', adminCall.json);
    const agentKey = await key(members.agent, ['inbound_email.manage', 'inbound_email.read']);
    const agentCall = await make(agentKey, olives, members.owner);
    check('refused: an agent\'s key (403)', agentCall.status === 403, agentCall.json);
    const untouched = (await q<Loose>('SELECT owner_member_id FROM pm.inboxes WHERE id = ANY($1)', [[olives, team, bots, empty]])).every((row) => row.owner_member_id === null);
    check('refused: nothing became personal', untouched);

    // The database on its own.
    const sqlError = async (sql: string, params: unknown[]) => { try { await q(sql, params); return ''; } catch (e) { return (e as Error).message; } };
    check('db: the function refuses on its own when someone else reads it', (await sqlError('SELECT pm.make_inbox_personal($1, $2)', [team, members.owner])).includes('INBOX_READERS_WOULD_LOSE_ACCESS'));
    check('db: the server cannot give a shared inbox an owner directly', (await sqlError('UPDATE pm.inboxes SET owner_member_id = $2 WHERE id = $1', [olives, members.owner])).includes('only through pm.make_inbox_personal'));
    await h.db.exec('BEGIN');
    let memberError = '';
    try {
      await actAs(h.db, OWNER_USER);
      memberError = await h.db.query('UPDATE pm.inboxes SET owner_member_id = $2 WHERE id = $1', [olives, members.owner]).then(() => '', (e: Error) => e.message);
    } finally {
      // The rollback puts the session's claims back as they were.
      await h.db.exec('ROLLBACK');
      await h.db.exec('RESET ROLE');
    }
    check('db: a signed-in Owner still cannot change an inbox\'s owner', memberError.includes('never changes hands'), memberError);
    check('db: a personal inbox still changes hands on the server as before', (await sqlError('UPDATE pm.inboxes SET owner_member_id = $2 WHERE id = $1', [maxs, members.owner])) === ''
      && (await sqlError('UPDATE pm.inboxes SET owner_member_id = $2 WHERE id = $1', [maxs, members.member])) === '');

    // Converting Olive's mail.
    const made = await make(ownerKey, olives, members.owner);
    check('convert: an Owner makes it hers (200, its health)', made.status === 200 && made.json.data?.owner?.id === members.owner && made.json.data?.id === olives, made.json);
    const row = (await q<Loose>('SELECT * FROM pm.inboxes WHERE id = $1', [olives]))[0];
    check('convert: it is hers, still sorted by her assistant', row.owner_member_id === members.owner && row.handler_member_id === oliveAgent, row);
    check('convert: the shared-only routing is cleared', [row.default_assignee_member_id, row.default_assignee_group_id, row.default_project_id, row.decision_member_id, row.decision_group_id].every((v) => v === null), row);
    const readers = (await q<Loose>('SELECT member_id FROM pm.inbox_access WHERE inbox_id = $1 ORDER BY member_id', [olives])).map((r) => r.member_id);
    check('convert: her agents read it by name, she keeps no row of her own', JSON.stringify(readers) === JSON.stringify([oliveAgent, oliveHelper].sort()), readers);
    const handlers = await q<Loose>('SELECT handler_member_id, handler_group_id, is_primary FROM pm.inbox_handlers WHERE inbox_id = $1', [olives]);
    check('convert: the handler group gives way to her helper by name', handlers.every((r) => r.handler_group_id === null)
      && handlers.some((r) => r.handler_member_id === oliveHelper && !r.is_primary) && handlers.some((r) => r.handler_member_id === oliveAgent && r.is_primary), handlers);
    check('convert: no group rows are left', (await q('SELECT 1 FROM pm.inbox_group_access WHERE inbox_id = $1', [olives])).length === 0);
    const audit = (await q<Loose>("SELECT endpoint, team_member_id, after_snapshot FROM pm.api_audit_log WHERE entity_id = $1 AND entity_type = 'inbox'", [olives]))[0];
    check('convert: an audit row says who and through which door', audit?.team_member_id === members.owner && audit?.endpoint === `/api/v1/inbox/inboxes/${olives}/make-personal`
      && audit?.after_snapshot?.owner_member_id === members.owner, audit);
    const again = await make(ownerKey, olives, members.owner);
    check('convert: a second time is 409 already_personal', again.status === 409 && again.json.error?.details?.reason === 'already_personal', again.json);

    // After: her assistant reads and triages it; the company agent no longer does.
    const assistantAfter = await reach(oliveAgent, olives);
    const companyAfter = await reach(members.agent, olives);
    check('after: Olive\'s assistant reads and triages it', assistantAfter.reads && assistantAfter.triages, assistantAfter);
    check('after: the company agent neither reads nor triages it', !companyAfter.reads && !companyAfter.triages, companyAfter);
    check('after: Olive reads it as its owner', (await visibility.readableInboxIdsFor(svc, members.owner, owner.access, 'app')).includes(olives));
    const ownerList = await settings.listInboxSettings(owner);
    check('after: Settings lists it among personal inboxes, no longer shared', !ownerList.inboxes.some((i) => i.id === olives) && (ownerList.personal ?? []).some((p) => p.id === olives && p.owner?.id === members.owner));

    // Over MCP, as the same route: an inbox nobody reads becomes Max's.
    const viaTool = await tool(ownerKey, 'make_email_inbox_personal', { inbox_id: empty, person_id: members.member });
    check('mcp: make_email_inbox_personal makes it Max\'s', viaTool.listed && (await q<Loose>('SELECT owner_member_id FROM pm.inboxes WHERE id = $1', [empty]))[0]?.owner_member_id === members.member, viaTool);
    const maxView = await settings.listMyInboxes(max);
    check('mcp: Max finds it among his own inboxes', maxView.inboxes.some((i) => i.id === empty));
  } finally {
    await h.close();
  }
}

async function main() {
  await migration();
  await conversion();
  if (failures.length) {
    console.error(`inbox make personal: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`inbox make personal: ${passed} checks passed.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
