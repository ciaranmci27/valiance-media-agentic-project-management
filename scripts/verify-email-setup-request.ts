import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function verify() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0, strictColumns: true });
  try {
    const service = createClient(server.url, 'synthetic', { db: { schema: 'pm' }, auth: { persistSession: false } }) as unknown as SupabaseClient;
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { setRelayDomain } = await import('../src/lib/communications/inbox-settings-service');
    const { emailSetupRequest, setupRequestSchema, finishEmailSetupRequests } = await import('../src/lib/communications/email-setup-request');
    const q = async <T = unknown>(sql: string, args: unknown[] = []) => {
      await db.exec('RESET ROLE');
      return (await db.query<T>(sql, args)).rows;
    };
    const owner = randomUUID(), teammate = randomUUID(), second = randomUUID(), revoked = randomUUID(), suspended = randomUUID();
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Test' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q("UPDATE pm.business_settings SET assistants_enabled=true, inbound_email_domain='relay.example.com'");
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','inbox')");
    await q(`INSERT INTO pm.team_members(id,name,email,role,status) VALUES
      ($1,'Owner','owner@example.test','owner','active'), ($2,'A','a@example.test','member','active'),
      ($3,'B','b@example.test','member','active'), ($4,'C','c@example.test','member','active'),
      ($5,'D','d@example.test','owner','suspended')`, [owner, teammate, second, revoked, suspended]);
    const ctx = async (memberId: string) => ({ service, memberId, access: (await resolveMemberAccess(service, memberId))! });
    const me = await ctx(teammate);
    const boss = await ctx(owner);
    type Notice = { link: string | null; is_read: boolean; done_at: string | null };
    const notices = (id: string) => q<Notice>('SELECT title,message,link,category,is_read,done_at FROM pm.team_member_notifications WHERE user_id=$1', [id]);
    assert.ok(!setupRequestSchema.safeParse({ source: 'assistant', link: '/unexpected' }).success);
    assert.ok(!setupRequestSchema.safeParse({ source: 'assistant', memberId: second }).success);
    for (const invalid of [
      boss, { ...me, scopes: [] }, { ...me, memberId: second },
      { ...me, access: { ...me.access, modules: ['agents' as const] } },
      { ...me, access: { ...me.access, modules: ['inbox' as const] } },
      { ...me, access: { ...me.access, app_permissions: [] } },
      { ...me, access: { ...me.access, role: 'agent' as const } },
      { ...me, access: { ...me.access, status: 'suspended' as const } },
    ]) await assert.rejects(emailSetupRequest(invalid, 'assistant', true), { status: 403 });
    await q('UPDATE pm.business_settings SET assistants_enabled=false');
    await assert.rejects(emailSetupRequest(me, 'assistant', true), { status: 403 });
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    assert.equal((await emailSetupRequest(me, 'assistant')).state, 'available');
    assert.deepEqual(await notices(owner), []);
    const clicks = await Promise.all([emailSetupRequest(me, 'assistant', true), emailSetupRequest(me, 'assistant', true)]);
    assert.ok(clicks.every(result => result.state === 'pending'));
    await q('UPDATE pm.team_member_notifications SET is_read=true WHERE user_id=$1', [owner]);
    assert.equal((await emailSetupRequest(me, 'inbox', true)).state, 'pending');
    const pending = await notices(owner);
    assert.equal(pending.length, 1);
    assert.equal(pending[0].link, '/settings/email/receiving');
    assert.ok(!JSON.stringify(pending).includes('@'));
    assert.equal(pending[0].is_read, true, 'a retry never resurfaces a read notice');
    assert.deepEqual(await notices(suspended), []);
    assert.equal((await emailSetupRequest(await ctx(second), 'inbox', true)).state, 'pending');
    assert.equal((await emailSetupRequest(await ctx(revoked), 'inbox', true)).state, 'pending');
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      VALUES ($1,'inbound_email.personal','app','deny')`, [revoked]);
    await assert.rejects(setRelayDomain(boss, 'relay.example.com'));
    assert.deepEqual(await notices(teammate), []);
    const interrupted = createClient(server.url, 'synthetic', {
      db: { schema: 'pm' }, auth: { persistSession: false },
      global: { fetch: async (url, init) => {
        if (String(url).includes('/rpc/upsert_notification') && JSON.parse(String(init?.body)).p_user_id === teammate) {
          return Response.json({ code: 'TEST_FAILED_DELIVERY' }, { status: 400 });
        }
        return fetch(url, init);
      } },
    }) as unknown as SupabaseClient;
    await q("UPDATE pm.business_settings SET inbound_email_domain='relay.test.internal' WHERE inbound_email_domain='relay.example.com'");
    await assert.rejects(finishEmailSetupRequests(interrupted), /still pending/);
    assert.equal((await notices(second))[0]?.link, '/settings/email/inbox', 'one failed notice cannot block another');
    assert.deepEqual(await notices(teammate), []);
    await setRelayDomain(boss, 'relay.test.internal');
    assert.equal((await notices(teammate))[0].link, '/ai?tab=assistant');
    assert.equal((await notices(second))[0].link, '/settings/email/inbox');
    assert.deepEqual(await notices(revoked), []);
    assert.ok((await notices(owner)).every(row => row.done_at && row.is_read));
    await q('UPDATE pm.team_member_notifications SET is_read=true WHERE user_id=$1', [teammate]);
    await setRelayDomain(boss, 'relay.test.internal');
    assert.equal((await notices(teammate)).length, 1);
    assert.equal((await emailSetupRequest(me, 'assistant', true)).state, 'configured');
    assert.equal((await notices(owner)).length, 3);
    assert.deepEqual(await q('SELECT id FROM pm.notification_deliveries'), []);
    console.log('Email setup requests, permissions, deduplication, in-app delivery and return links passed');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
