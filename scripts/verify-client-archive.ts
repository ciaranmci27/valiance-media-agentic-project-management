/**
 * One archived state per project and a primary client change that is all or
 * nothing (20261222234500_primary_client_and_archive.sql), on the real schema:
 * - status 'archived' and archived_at are set and cleared together whichever
 *   one is written, and unarchiving gives back the earlier status;
 * - the migration aligns existing rows without losing a status, a date, a
 *   person's later choice, updated_at or the activity log;
 * - saving a primary client promotes an existing link, and a refusal by the
 *   database leaves the current primary client in place.
 *
 *   npm run -s test:client-archive
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { addProjectContact, updateProjectContact } from '../src/lib/supabase/queries';
import { actAs, createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

const MIGRATION = readFileSync(join(__dirname, '..', 'supabase', 'migrations', '20261222234500_primary_client_and_archive.sql'), 'utf8');

interface ProjectRow { status: string; archived_at: Date | null; status_before_archive: string | null; updated_at: Date }

async function main() {
  const db = await createFullSchemaDatabase();
  const q = async <T = Record<string, unknown>>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  const project = async (id: string) => (await q<ProjectRow>('SELECT status, archived_at, status_before_archive, updated_at FROM pm.projects WHERE id = $1', [id]))[0];
  const make = async (name: string, status = 'active', archivedAt: string | null = null) =>
    (await q<{ id: string }>('INSERT INTO pm.projects (name, status, archived_at) VALUES ($1, $2, $3) RETURNING id', [name, status, archivedAt]))[0].id;
  const state = async (id: string) => {
    const row = await project(id);
    return [row.status, row.archived_at !== null, row.status_before_archive];
  };

  // -- Either write archives and unarchives both ---------------------------------
  const P = await make('Northwind');
  await q("UPDATE pm.projects SET status = 'completed' WHERE id = $1", [P]);
  await q('UPDATE pm.projects SET archived_at = now() WHERE id = $1', [P]);
  assert.deepEqual(await state(P), ['archived', true, 'completed'], 'the archive route archives on the screens too');
  await q("UPDATE pm.projects SET name = 'Northwind 2', status = 'archived' WHERE id = $1", [P]);
  assert.deepEqual(await state(P), ['archived', true, 'completed'], 'an unrelated save keeps it archived');
  await q('UPDATE pm.projects SET archived_at = NULL WHERE id = $1', [P]);
  assert.deepEqual(await state(P), ['completed', false, null], 'unarchiving gives back completed');
  await q("UPDATE pm.projects SET status = 'archived' WHERE id = $1", [P]);
  assert.deepEqual(await state(P), ['archived', true, 'completed'], 'archiving on a screen dates it');
  await q("UPDATE pm.projects SET status = 'active' WHERE id = $1", [P]);
  assert.deepEqual(await state(P), ['active', false, null], 'a status chosen on a screen unarchives it');
  await q("UPDATE pm.projects SET status_before_archive = 'completed' WHERE id = $1", [P]);
  assert.deepEqual(await state(P), ['active', false, null], 'the kept status is never written by hand');
  assert.deepEqual(await state(await make('Imported', 'archived')), ['archived', true, null]);
  assert.deepEqual(await state(await make('Dated', 'completed', '2026-01-01')), ['archived', true, 'completed']);
  const [{ id: home }] = await q<{ id: string }>('SELECT pm.ensure_home_project() AS id');
  await assert.rejects(q('UPDATE pm.projects SET archived_at = now() WHERE id = $1', [home]), /HOME_PROJECT/);
  assert.deepEqual(await state(home), ['active', false, null]);

  // Archiving and unarchiving are one line each in the activity feed, never an edit as well.
  const [{ id: login }] = await q<{ id: string }>("INSERT INTO auth.users (id, email) VALUES (gen_random_uuid(), 'olivia@example.test') RETURNING id");
  const [{ id: person }] = await q<{ id: string }>('SELECT id FROM pm.team_members WHERE auth_user_id = $1', [login]);
  // The API writes for a person as the service, naming them in a header.
  await actAs(db, null);
  await db.query("SELECT set_config('request.headers', $1, false)", [JSON.stringify({ 'x-actor-member-id': person })]);
  for (const change of ["status = 'archived'", "status = 'completed'", 'archived_at = now()', 'archived_at = NULL']) await db.query(`UPDATE pm.projects SET ${change} WHERE id = $1`, [P]);
  await db.query("SELECT set_config('request.headers', '', false)");
  const logged = await q<{ type: string; to: string }>("SELECT type, metadata->>'to' AS \"to\" FROM pm.activities WHERE entity_id = $1 AND user_id = $2 ORDER BY created_at, id", [P, person]);
  assert.deepEqual(logged.map(row => row.type), Array(4).fill('project.status'), JSON.stringify(logged));
  assert.deepEqual(logged.map(row => row.to).sort(), ['archived', 'archived', 'completed', 'completed']);

  // -- Existing rows ---------------------------------------------------------------
  await db.exec(`DROP TRIGGER align_project_archive ON pm.projects;
    DROP FUNCTION pm.align_project_archive();
    ALTER TABLE pm.projects DROP COLUMN status_before_archive;`);
  const apiActive = await make('API, active', 'active', '2026-05-01');
  const apiCompleted = await make('API, completed', 'completed', '2026-05-01');
  const reopened = await make('API, then reopened', 'active', '2026-05-01');
  const screen = await make('Screen, logged', 'archived');
  const screenUnlogged = await make('Screen, no log', 'archived');
  const both = await make('Both', 'archived', '2026-04-01');
  const live = await make('Live');
  const log = (id: string, from: string, to: string, at: string) => q(
    `INSERT INTO pm.activities (type, entity_type, entity_id, project_id, metadata, created_at)
     VALUES ('project.status', 'project', $1::text, $1::uuid, jsonb_build_object('from', $2::text, 'to', $3::text), $4)`, [id, from, to, at]);
  await log(apiActive, 'archived', 'active', '2026-04-20');
  await log(reopened, 'active', 'archived', '2026-05-10');
  await log(reopened, 'archived', 'active', '2026-05-20');
  await log(screen, 'completed', 'archived', '2026-03-03');
  const snapshot = async () => ({ rows: await q('SELECT id, updated_at FROM pm.projects ORDER BY id'), log: (await q('SELECT count(*)::int AS n FROM pm.activities'))[0] });
  const before = await snapshot();
  await db.exec(MIGRATION);
  assert.deepEqual(await snapshot(), before, 'aligning rows is no edit: updated_at and the activity log stay');
  const aligned = async () => Promise.all([apiActive, apiCompleted, reopened, screen, screenUnlogged, both, live].map(state));
  const expected = [
    ['archived', true, 'active'], ['archived', true, 'completed'], ['active', false, null],
    ['archived', true, 'completed'], ['archived', true, null], ['archived', true, null], ['active', false, null],
  ];
  assert.deepEqual(await aligned(), expected);
  assert.equal((await project(screen)).archived_at?.toISOString().slice(0, 10), '2026-03-03', 'dated from the activity log');
  const undated = await project(screenUnlogged);
  assert.equal(undated.archived_at?.getTime(), undated.updated_at.getTime(), 'with no log, dated from the last change');
  await db.exec(MIGRATION);
  assert.deepEqual(await aligned(), expected, 'a second run changes nothing');
  await q('UPDATE pm.projects SET archived_at = NULL WHERE id = $1', [screenUnlogged]);
  assert.deepEqual(await state(screenUnlogged), ['active', false, null], 'an unknown earlier status comes back active');

  // -- Primary client, through the code the form, the API and the tools share ------
  const contact = async (name: string) => (await q<{ id: string }>('INSERT INTO pm.contacts (name) VALUES ($1) RETURNING id', [name]))[0].id;
  const [ann, ben, cat] = [await contact('Ann'), await contact('Ben'), await contact('Cat')];
  const primary = async (id: string) => (await q<{ contact_id: string }>('SELECT contact_id FROM pm.project_contacts WHERE project_id = $1 AND is_primary_client', [id])).map(row => row.contact_id);
  const rest = await startFakePostgrest(db);
  try {
    const client = createClient(rest.url, 'service-role-test', { db: { schema: 'pm' }, auth: { persistSession: false } }) as never;
    const first = await addProjectContact(client, live, ann, 'Client', null, true);
    assert.equal(first.contact?.name, 'Ann', 'answers the link with its contact');
    const second = await addProjectContact(client, live, ben, 'Developer', 'Lead', false);
    const promoted = await addProjectContact(client, live, ben, 'Client', null, true);
    assert.equal(promoted.id, second.id, 'an existing link is promoted, not made again');
    assert.deepEqual(await primary(live), [ben]);
    await assert.rejects(addProjectContact(client, live, ann, 'Client', null, false), 'a second plain link is still refused');

    // The database refuses each of these after the current primary was let go.
    await assert.rejects(addProjectContact(client, live, '00000000-0000-4000-8000-00000000dead', 'Client', null, true));
    assert.deepEqual(await primary(live), [ben], 'a contact that is gone leaves the primary client in place');
    await q("ALTER TABLE pm.project_contacts ADD CONSTRAINT test_no_vip CHECK (role <> 'Refused')");
    await assert.rejects(updateProjectContact(client, first.id, live, { role: 'Refused', is_primary_client: true }));
    assert.deepEqual(await primary(live), [ben], 'a refused change leaves the primary client in place');
    await assert.rejects(updateProjectContact(client, second.id, screen, { is_primary_client: true }), 'a link of another project is not found');

    const changed = await updateProjectContact(client, first.id, live, { is_primary_client: true });
    assert.deepEqual([changed.role, changed.is_primary_client, await primary(live)], ['Client', true, [ann]], 'only what is sent changes');
    await updateProjectContact(client, first.id, live, { is_primary_client: false });
    assert.deepEqual(await primary(live), []);
    await addProjectContact(client, live, ann, 'Client', null, true);
  } finally {
    await rest.close();
  }

  // -- As a signed-in member: their row policies decide -----------------------------
  const USER = '00000000-0000-4000-8000-00000000c1a1';
  // The first login is the owner, the second a member.
  await q("INSERT INTO auth.users (id, email) VALUES ('00000000-0000-4000-8000-00000000c1a0', 'olive@example.com')");
  await q("INSERT INTO auth.users (id, email) VALUES ($1, 'sam@example.com')", [USER]);
  await q("UPDATE pm.team_members SET role = 'member' WHERE auth_user_id = $1", [USER]);
  const [{ id: sam }] = await q<{ id: string }>('SELECT id FROM pm.team_members WHERE auth_user_id = $1', [USER]);
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [live, sam]);
  const save = async (fields: object) => {
    await actAs(db, USER);
    return db.query('SELECT pm.save_project_contact($1, NULL, $2, $3)', [live, cat, JSON.stringify(fields)]);
  };
  const allow = (key: string, effect: string) => q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) VALUES ($1, $2, 'app', $3)
    ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = excluded.effect`, [sam, key, effect]);
  await allow('contacts.read', 'allow');
  await allow('contacts.manage', 'deny');
  await assert.rejects(save({ role: 'Client', is_primary_client: true }), /row-level security/);
  assert.deepEqual(await primary(live), [ann], 'without contacts.manage nothing changes');
  await allow('contacts.manage', 'allow');
  await save({ role: 'Client', is_primary_client: true });
  assert.deepEqual(await primary(live), [cat], 'with it the client is replaced');

  await db.close();
  console.log('client-archive: all checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
