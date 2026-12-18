/** Real service RPC against an isolated workspace. No notification delivery workers. */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import type { AccessContext } from '../src/lib/access-control';

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  try {
    const service = createClient(server.url, 'synthetic', { db: { schema: 'pm' }, auth: { persistSession: false } }) as unknown as SupabaseClient;
    const { serverHandoff, handoffAction } = await import('../src/lib/api/server-handoff');
    const member = async (role: AccessContext['role']): Promise<AccessContext> => {
      const id = randomUUID();
      await db.query('INSERT INTO pm.team_members (id, name, email, role) VALUES ($1,$2,$3,$2)', [id, role, id + '@example.test']);
      return { member_id: id, role, status: 'active', app_permissions: [], api_permissions: [], project_ids: [], modules: ['agents'] };
    };
    await db.query("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='agents'");
    const owner = await member('owner'), tech = await member('member'), other = await member('admin'), guest = await member('guest');
    const secondOwner = await member('owner');
    const invite = { action: 'invite' as const, technician: tech.member_id };
    const run = (person: AccessContext, body: Parameters<typeof serverHandoff>[2]) => serverHandoff(service, person, body);
    assert.equal(handoffAction.safeParse({ ...invite, key: 'no' }).success, false);
    assert.equal(handoffAction.safeParse({ action: 'ready', id: 'bad' }).success, false);
    await assert.rejects(run(other, invite));
    await assert.rejects(run({ ...owner, modules: [] }, invite));
    await assert.rejects(run({ ...owner, status: 'suspended' }, invite));
    await assert.rejects(run(owner, { ...invite, technician: guest.member_id }));
    await assert.rejects(run(owner, { ...invite, technician: owner.member_id }));
    assert.equal((await run(owner, { action: 'current' })).state, 'none');
    const first = await run(owner, invite);
    assert.equal(first.state, 'pending');
    await assert.rejects(run(owner, invite));
    const id = first.id!;
    const view = { action: 'view' as const, id };
    const ready = { action: 'ready' as const, id };
    await assert.rejects(run(other, view));
    await assert.rejects(run(secondOwner, { action: 'revoke', id }));
    await assert.rejects(run(other, ready));
    await assert.rejects(run({ ...tech, principal_id: owner.member_id }, ready));
    await assert.rejects(run({ ...tech, modules: [] }, ready));
    await db.query("UPDATE pm.team_members SET status='suspended' WHERE id=$1", [tech.member_id]);
    await assert.rejects(run(tech, ready));
    await db.query("UPDATE pm.team_members SET status='active' WHERE id=$1", [tech.member_id]);
    await assert.rejects(run(tech, { action: 'revoke', id }));
    const presented = await run(tech, view);
    assert.deepEqual(Object.keys(presented).sort(), ['expires_at', 'state']);
    const window = Date.parse(presented.expires_at!) - Date.now();
    assert.ok(window > 23 * 3600_000 && window <= 24 * 3600_000);
    const notice = await db.query('SELECT link FROM pm.team_member_notifications WHERE user_id=$1', [tech.member_id]);
    assert.deepEqual(notice.rows, [{ link: '/ai/server-preparation?id=' + id }]);
    await run(owner, { action: 'revoke', id });
    await assert.rejects(run(tech, ready));
    await assert.rejects(run(tech, view));
    const second = await run(owner, invite);
    await db.query("UPDATE pm.ai_server_handoffs SET expires_at=now()-interval '1 second' WHERE id=$1", [second.id]);
    await assert.rejects(run(tech, { action: 'ready', id: second.id! }));
    assert.equal((await run(owner, { action: 'current' })).state, 'expired');
    const third = await run(owner, invite);
    const report = { action: 'ready' as const, id: third.id! };
    await db.query("UPDATE pm.team_members SET role='member' WHERE id=$1", [owner.member_id]);
    await assert.rejects(run(tech, report));
    await db.query("UPDATE pm.team_members SET role='owner' WHERE id=$1", [owner.member_id]);
    assert.equal((await run(tech, report)).state, 'ready');
    await assert.rejects(run(tech, report));
    assert.equal((await run(owner, { action: 'current' })).state, 'ready');
    assert.deepEqual((await db.query('SELECT link FROM pm.team_member_notifications WHERE user_id=$1', [owner.member_id])).rows, [{ link: '/ai?tab=setup#ai-server' }]);
    assert.equal((await db.query('SELECT id FROM pm.api_keys')).rows.length, 0);
    assert.deepEqual((await db.query("SELECT has_table_privilege('authenticated', 'pm.ai_server_handoffs', 'SELECT') AS can_read, has_function_privilege('authenticated', 'pm.ai_server_handoff(uuid,text,uuid,uuid)', 'EXECUTE') AS can_report")).rows, [{ can_read: false, can_report: false }]);
    console.log('Server handoff: scoped notice, role, expiry, revocation, one-time report and credential isolation passed.');
  } finally {
    await server.close();
    await db.close();
  }
}
void main().catch((error) => { console.error(error); process.exitCode = 1; });
