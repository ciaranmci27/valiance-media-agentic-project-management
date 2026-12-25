import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  const service = createClient(server.url, 'fake-service-key', { db: { schema: 'pm' }, auth: { persistSession: false } }) as unknown as SupabaseClient;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: 'f'.repeat(64) });
  const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
  try {
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Sample' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='agents'");
    const person = randomUUID(), agent = randomUUID(), other = randomUUID(), keyId = randomUUID();
    await q("INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Owner','owner@example.test','owner'), ($2,'Other','other@example.test','owner')", [person, other]);
    await q(`INSERT INTO pm.team_members(id,name,email,role,delegate_of,assistant_template,autonomy)
      VALUES ($1,'Assistant','assistant@example.test','agent',$2,'personal-assistant','autonomous')`, [agent, person]);
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    const scopes = ['projects.read', 'tasks.read', 'tasks.create', 'notifications.manage_own'];
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    const host = randomUUID();
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,ai_server)
      VALUES ($1,'AI server','pk_live',$2,$3,'{agents.host}','scoped',true)`, [host, randomUUID(), person]);
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,created_by_key_id)
      VALUES ($1,'Test','pk_live',$2,$3,$4,'scoped',$5)`, [keyId, createHash('sha256').update(secret).digest('hex'), agent, scopes, host]);
    const manual = () => q(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ('Manual','pk_live',$1,$2,$3,'scoped')`, [randomUUID(),agent,scopes]);
    const revokeManual = () => q("UPDATE pm.api_keys SET revoked_at=now() WHERE team_member_id=$1 AND name='Manual' AND revoked_at IS NULL", [agent]);
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const access = (await resolveMemberAccess(service, person))!;
    const { sendAppMessage } = await import('../src/lib/chat/app');
    const { getAssistantMessage, replyToMessage } = await import('../src/lib/chat/messages');
    const caller = { memberId: agent, access: (await resolveMemberAccess(service, agent))!, principalId: person };
    const ordinary = await sendAppMessage(service, { id: person, channel: 'app', access }, {
      agent_id: agent, text: 'What needs my attention today? Please check my tasks and reply here without changing anything.',
      client_id: 'pilot-0001',
    });
    assert.equal((await getAssistantMessage(service, caller, ordinary.message.id)).assistant_pilot, undefined);
    const { readAssistantPilot, sendAssistantPilot, isPilotMessage } = await import('../src/lib/api/assistant-pilot');
    const read = () => readAssistantPilot(service, access);
    await q("UPDATE pm.team_members SET agent_profile='lean-assistant' WHERE id=$1", [agent]);
    const attempt = () => sendAssistantPilot(service, access, { agent_id: agent, after: null });
    await manual();
    assert.equal((await attempt()).state, 'manual', 'never send a pilot to a manual installation');
    await revokeManual();
    assert.equal((await attempt()).state, 'connecting', 'legacy access is no declaration');
    await q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,routines)
      VALUES ($1,$2,$3,'{tasks.read,projects.read,tasks.create}','{}')`, [keyId, agent, person]);
    // A pm:false installation can have a server-issued key and task access.
    // An older declaration without the runtime field defaults to custom.
    assert.equal((await attempt()).state, 'manual', 'never send a trial to a managed custom installation');
    assert.deepEqual(await q("SELECT id FROM pm.chat_messages WHERE agent_id=$1 AND dedupe_key LIKE 'app:pilot:%'", [agent]), []);
    await q("UPDATE pm.assistant_key_support SET runtime='stock' WHERE api_key_id=$1", [keyId]);
    await q("UPDATE pm.team_members SET agent_profile='no-search' WHERE id=$1", [agent]);
    assert.equal((await attempt()).state, 'connecting', 'missing search tool');
    await q("UPDATE pm.team_members SET agent_profile='lean-assistant' WHERE id=$1", [agent]);
    assert.equal((await read()).state, 'available');
    await assert.rejects(readAssistantPilot(service, { ...access, role: 'member' }));
    assert.equal((await readAssistantPilot(service, (await resolveMemberAccess(service, other))!)).state, 'missing');
    const send = (after: string | null) => sendAssistantPilot(service, access, { agent_id: agent, after });
    await assert.rejects(sendAssistantPilot(service, access, { agent_id: other, after: null }));
    const first = await send(null);
    const id = first.message_id!;
    assert.equal(first.state, 'waiting');
    assert.equal(first.ready, false);
    assert.equal((await send(null)).message_id, id);
    assert.equal((await getAssistantMessage(service, caller, id)).assistant_pilot, true);
    assert.equal(await isPilotMessage(service, agent, person, id), true);
    assert.equal(await isPilotMessage(service, agent, person, ordinary.message.id), false);
    assert.equal(await isPilotMessage(service, agent, other, id), false);
    assert.equal(await isPilotMessage(service, agent, person, 'invalid'), false);
    const { GET, POST } = await import('../src/app/api/v1/tasks/route');
    const tasks = (messageId: string, query = '') => GET(new NextRequest('http://localhost/api/v1/tasks' + query, {
      headers: { 'x-api-key': secret, 'X-PM-Chat-Message-Id': messageId },
    }));
    assert.equal((await tasks(ordinary.message.id)).status, 200);
    assert.equal((await tasks(id, '?dispatch_for=invalid')).status, 400);
    const write = await POST(new NextRequest('http://localhost/api/v1/tasks', {
      method: 'POST', headers: { 'x-api-key': secret, 'X-PM-Chat-Message-Id': id, 'content-type': 'application/json' },
      body: JSON.stringify({ project_id: randomUUID(), title: 'Never created' }),
    }));
    assert.equal(write.status, 403);
    assert.equal((await write.json()).error.details.reason, 'pilot_read_only');
    await replyToMessage(service, caller, id, { text: 'No proof of a lookup' });
    assert.equal((await tasks(id)).status, 200);
    assert.equal((await read()).state, 'unverified');
    const second = await send(id);
    const next = second.message_id!;
    assert.notEqual(next, id);
    const mcp = await import('../src/app/api/mcp/route');
    const call = async (name: string) => {
      const response = await mcp.POST(new NextRequest('http://localhost/api/mcp', {
        method: 'POST', headers: { 'x-api-key': secret, 'X-PM-Chat-Message-Id': next, 'mcp-protocol-version': '2025-06-18',
          'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
      }));
      assert.equal(response.status, 200);
      const text = await response.text();
      return JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text).result.structuredContent;
    };
    assert.equal((await call('list_projects')).error.reason, 'pilot_read_only');
    assert.equal((await call('search_tasks')).ok, true);
    assert.equal((await read()).state, 'looked_up');
    await replyToMessage(service, caller, ordinary.message.id, { text: 'Wrong reply' });
    assert.equal((await read()).ready, false);
    await replyToMessage(service, caller, next, { text: 'No tasks found' });
    await q("UPDATE pm.chat_messages SET text = 'I couldn''t finish that request. If you asked me to take an action, please check what changed before trying again.' WHERE reply_to_id = $1", [next]);
    const broken = await read();
    assert.equal(broken.state, 'failed', 'a lookup followed by a failed turn is not an answer');
    assert.equal(broken.ready, false);
    await q("UPDATE pm.chat_messages SET text = 'No tasks found' WHERE reply_to_id = $1", [next]);
    const complete = await read();
    assert.equal(complete.ready, true);
    await q("UPDATE pm.assistant_key_support SET runtime='custom' WHERE api_key_id=$1", [keyId]);
    assert.equal((await read()).ready, false, 'a managed custom installation cannot inherit verification');
    await q("UPDATE pm.assistant_key_support SET runtime='stock' WHERE api_key_id=$1", [keyId]);
    await q("UPDATE pm.assistant_key_support SET reported_at=now()-interval '49 hours' WHERE api_key_id=$1", [keyId]);
    assert.equal((await read()).ready, false, 'stale report');
    await q('UPDATE pm.assistant_key_support SET reported_at=now() WHERE api_key_id=$1', [keyId]);
    await manual();
    assert.equal((await read()).ready, false, 'manual installation');
    await revokeManual();
    await q("UPDATE pm.team_members SET agent_profile='no-search' WHERE id=$1", [agent]);
    assert.equal((await read()).ready, false, 'missing search tool');
    await q("UPDATE pm.team_members SET agent_profile='lean-assistant' WHERE id=$1", [agent]);
    assert.ok(!JSON.stringify(complete).includes('No tasks found'));
    await q("UPDATE pm.chat_messages SET created_at = created_at + interval '1 hour' WHERE reply_to_id = $1", [next]);
    assert.equal((await read()).ready, false);
    await q("UPDATE pm.chat_messages SET created_at = created_at - interval '1 hour' WHERE reply_to_id = $1", [next]);
    assert.equal((await read()).ready, true);
    await q('UPDATE pm.api_keys SET revoked_at=now() WHERE id=$1', [keyId]);
    assert.equal((await read()).ready, false);
    console.log('Assistant pilot passed. Only the matching private lookup and reply count.');
  } finally {
    await new Promise(resolve => setTimeout(resolve, 100));
    await server.close();
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
