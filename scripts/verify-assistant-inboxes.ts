import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { createHash, randomUUID } from 'node:crypto';
import { types } from '@electric-sql/pglite';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function verify() {
  const db = await createFullSchemaDatabase();
  // Keep the exact revision returned by PostgreSQL for conflict checks.
  db.parsers[types.TIMESTAMPTZ] = value => value;
  const server = await startFakePostgrest(db, { strictColumns: true });
  try {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { updateMyAssistant } = await import('../src/lib/api/assistant');
    const { memberInboxIds, memberTriageInboxIds, loadAccessibleMessage } = await import('../src/lib/communications/agent-access');
    const { draftWriter } = await import('../src/lib/communications/inbox-drafts');
    const { assistantInboxes, chooseAssistantInboxes, chooseAssistantInboxesSchema } = await import('../src/lib/api/assistant-inboxes');
    const service = getServiceClient();
    const query = async (sql: string, values: unknown[] = []) => {
      await db.exec('RESET ROLE');
      return (await db.query(sql, values)).rows;
    };
    const id = async (sql: string, values: unknown[]) => ((await query(sql + ' RETURNING id', values))[0] as { id: string }).id;
    const member = (name: string, owner?: string) => id(
      'INSERT INTO pm.team_members (name, email, role, delegate_of) VALUES ($1,$2,$3,$4)',
      [name, name + '@example.com', owner ? 'agent' : 'member', owner ?? null]);
    const inbox = (name: string, owner?: string) => id(
      'INSERT INTO pm.inboxes (name, address, owner_member_id) VALUES ($1,$2,$3)',
      [name, name + '@mail.example.com', owner ?? null]);
    await query('UPDATE pm.workspace_modules SET enabled = true');
    await query("INSERT INTO pm.business_settings (business_name) SELECT 'Test' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await query('UPDATE pm.business_settings SET assistants_enabled = true, owners_read_personal_inboxes = true');
    const me = await member('Pat'), other = await member('Kai'), agent = await member('Helper', me);
    const a = await inbox('One', me), b = await inbox('Two', me), theirs = await inbox('Other', other), team = await inbox('Team');
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    await query(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ('Test','pk_live',$1,$2,'{tasks.read,inbound_email.read,inbound_email.triage,inbound_email.signal}','scoped')`, [createHash('sha256').update(secret).digest('hex'), agent]);
    const access = (await resolveMemberAccess(service, me))!;
    const acting = (await resolveMemberAccess(service, agent))!;
    const sorting = (on: boolean) => updateMyAssistant(service, me, access, { switches: { sort_inbox: on } });
    const reach = () => memberInboxIds(service, agent, acting);
    await sorting(true);
    // An old schema or a failed grant write must not save half a change.
    const prefs = () => query('SELECT switches, updated_at FROM pm.assistant_preferences WHERE agent_id=$1', [agent]);
    const original = await prefs();
    await db.exec('ALTER FUNCTION pm.set_assistant_inboxes RENAME TO awaiting_migration');
    await assert.rejects(sorting(false), { statusCode: 503 });
    assert.deepEqual(await prefs(), original, 'missing migration left the old choice intact');
    await db.exec('ALTER FUNCTION pm.awaiting_migration RENAME TO set_assistant_inboxes');
    await db.exec('ALTER TABLE pm.inbox_handlers RENAME TO unavailable_handlers');
    await assert.rejects(sorting(false));
    await db.exec('ALTER TABLE pm.unavailable_handlers RENAME TO inbox_handlers');
    assert.deepEqual(await prefs(), original, 'a failed handler update also rolls back the preference');
    assert.deepEqual(new Set(await reach()), new Set([a,b]));
    const later = await inbox('Later', me);
    assert.deepEqual(new Set(await reach()), new Set([a, b, later]), 'legacy users retain existing automatic sharing');
    const view = () => assistantInboxes(service, me, access);
    const choose = async (ids: string[], before?: Awaited<ReturnType<typeof view>>) => chooseAssistantInboxes(service, me, access, {
      agent_id: agent, version: (before ?? await view()).version, inbox_ids: ids,
    });
    const initial = await view();
    assert.ok(initial.legacy && initial.sorting && initial.can_share && initial.owners_read_personal);
    assert.ok(!JSON.stringify(initial).includes('verification_code'));
    assert.ok(!chooseAssistantInboxesSchema.safeParse({ agent_id: agent, version: initial.version, inbox_ids: [], person_id: other }).success);
    assert.equal(initial.inboxes.length, 3);
    for (const bad of [team, theirs, randomUUID(), a]) await assert.rejects(choose([a, bad], initial), { statusCode: 403 });
    await assert.rejects(assistantInboxes(service, me, acting), { statusCode: 403 });
    await assert.rejects(assistantInboxes(service, other, access), { statusCode: 403 });
    await assert.rejects(assistantInboxes(service, me, { ...access, modules: ['agents'] }), { statusCode: 403 });
    await assert.rejects(assistantInboxes(service, me, { ...access, modules: ['inbox'] }), { statusCode: 403 });
    await assert.rejects(assistantInboxes(service, me, { ...access, app_permissions: [] }), { statusCode: 403 });
    const picked = await choose([a], initial);
    assert.ok(!picked.legacy && picked.inboxes.find(row => row.id === a)?.handler);
    await assert.rejects(choose([b], initial), { statusCode: 409 });
    await inbox('New', me);
    assert.deepEqual(await reach(), [a], 'new mailboxes stay private');
    await query('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1,$2)', [b, agent]);
    assert.deepEqual(await reach(), [a], 'a stale direct grant cannot broaden an explicit selection');
    assert.deepEqual(await memberTriageInboxIds(service, agent, acting), [a]);
    assert.equal((await draftWriter(service, access, b)).writer, null);
    await sorting(true);
    assert.deepEqual(await reach(), [a], 'a global repair must respect choices');
    await sorting(false);
    const off = await view();
    const shared = off.inboxes.find(row => row.id === a);
    assert.ok(!off.sorting && shared?.shared && !shared.handler);
    assert.equal((await draftWriter(service, access, a)).writer?.id, agent);
    await choose([a,b]);
    const thread = await id("INSERT INTO pm.conversations (inbox_id,subject_normalized,channel,last_message_at) VALUES ($1,'Notes','email',now())", [a]);
    const message = await id(`INSERT INTO pm.messages (inbox_id,thread_id,channel,status,provider,provider_email_id,internet_message_id,received_at,subject,kind)
      VALUES ($1,$2,'email','new','test',$3,$3,now(),'Notes','person')`, [a,thread,randomUUID()]);
    const draft = await id('INSERT INTO pm.reply_drafts (thread_id,message_id,requested_by) VALUES ($1,$2,$3)', [thread,message,me]);
    const unrelated = await id(`INSERT INTO pm.messages (inbox_id,thread_id,channel,status,provider,provider_email_id,internet_message_id,received_at,subject,kind)
      VALUES ($1,$2,'email','new','test',$3,$3,now(),'Private','person')`, [a,thread,randomUUID()]);
    const signal = await import('../src/app/api/v1/inbox/signal/route');
    const list = await import('../src/app/api/v1/inbound-emails/reply-drafts/route');
    const detail = await import('../src/app/api/v1/inbound-emails/[id]/route');
    const answer = await import('../src/app/api/v1/inbound-emails/reply-drafts/[id]/route');
    const call = async (route: (req: NextRequest, context: never) => Promise<Response>, path: string, id?: string, write = false) => {
      const response = await route(new NextRequest('http://localhost/api/v1/' + path, {
        method: write ? 'PUT' : 'GET', headers: { 'x-api-key': secret, 'content-type': 'application/json' },
        body: write ? JSON.stringify({ body: 'Draft' }) : undefined,
      }), { params: Promise.resolve({ id }) } as never);
      return { status: response.status, ...await response.json() };
    };
    const count = () => call(signal.GET, 'inbox/signal?handled=me');
    const waiting = () => call(list.GET, 'inbound-emails/reply-drafts?handled=me');
    const source = (id: string) => call(detail.GET, 'inbound-emails/' + id, id);
    const submit = () => call(answer.PUT, 'inbound-emails/reply-drafts/' + draft, draft, true);
    const counts = await count();
    assert.equal(counts.data?.drafts_requested, 1, JSON.stringify(counts));
    assert.equal(counts.data.new_count, 0);
    const queue = await waiting();
    assert.equal(queue.data?.[0]?.message_id, message, JSON.stringify(queue));
    assert.equal((await source(message)).status, 200);
    assert.equal((await source(unrelated)).status, 404);
    assert.equal((await loadAccessibleMessage(service, agent, acting, message)).id, message);
    await choose([b]);
    await assert.rejects(loadAccessibleMessage(service, agent, acting, message), { statusCode: 404 });
    assert.equal((await draftWriter(service, access, a)).writer, null);
    assert.equal((await count()).data?.drafts_requested, 0);
    assert.deepEqual((await waiting()).data, []);
    assert.equal((await source(message)).status, 404);
    assert.equal((await submit()).status, 404);
    await choose([a,b]);
    assert.equal((await submit()).status, 200);
    assert.equal((await source(message)).status, 404);
    await choose([b]);
    await sorting(true);
    assert.deepEqual(await reach(), [b]);
    await query('UPDATE pm.inboxes SET last_received_at=now() WHERE id=$1', [b]);
    assert.ok((await view()).inboxes.find(row => row.id === b)?.received_at);
    await query('UPDATE pm.business_settings SET assistants_enabled=false');
    await assert.rejects(choose([a,b]), { statusCode: 403 });
    await choose([]);
    await query('UPDATE pm.business_settings SET assistants_enabled=true');
    await sorting(true);
    assert.deepEqual(await reach(), [], 'explicit none must survive global sorting');
    await choose([a]);
    await query('SELECT pm.set_agent_delegate($1, $2)', [agent, other]);
    assert.deepEqual(await query('SELECT inbox_id FROM pm.inbox_access WHERE member_id=$1', [agent]), []);
    assert.deepEqual(await query('SELECT inbox_id FROM pm.inbox_handlers WHERE handler_member_id=$1', [agent]), []);
    console.log('Assistant mailbox choices, revocation, legacy behavior and access checks passed');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
