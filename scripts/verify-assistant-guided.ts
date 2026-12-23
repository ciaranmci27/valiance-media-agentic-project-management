import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function verify() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  const query = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;
  try {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
    const mcp = await import('../src/app/api/mcp/route');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { checkMemberAccess, resolveMemberAccess } = await import('../src/lib/api/access');
    const { createPmClient } = await import('../src/lib/supabase/pm-client');
    const { chooseFeature, readPersonalOptions, reviewFeatures, decideFeature } = await import('../src/lib/api/assistant-management');
    const { assistantCapabilities } = await import('../src/lib/api/assistant-access');
    const { assistantMcpSupport } = await import('../src/lib/mcp/assistant-support');
    const { draftWriter } = await import('../src/lib/communications/inbox-drafts');
    const client = getServiceClient();
    await query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await query("INSERT INTO pm.business_settings(business_name) SELECT 'Test' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await query('UPDATE pm.business_settings SET assistants_enabled=true, api_enabled=true');
    await query('UPDATE pm.workspace_modules SET enabled=true');
    const person = randomUUID(), owner = randomUUID(), agent = randomUUID(), key = randomUUID();
    await query(`INSERT INTO pm.team_members(id,name,email,role) VALUES
      ($1,'Owner','owner@example.test','owner'),($2,'Pat','pat@example.test','member')`, [owner, person]);
    await query(`INSERT INTO pm.team_members(id,name,email,role,delegate_of,agent_profile,autonomy)
      VALUES ($1,'Helper','helper@example.test','agent',$2,'lean-assistant','autonomous')`, [agent,person]);
    await query(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,'team.read',channel,'allow' FROM unnest(ARRAY['app','api']) channel ON CONFLICT DO NOTHING`, [person]);
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    const scopes = ['tasks.read', 'inbound_email.signal'];
    await query(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ($1,'Fixture','pk_live',$2,$3,$4,'scoped')`, [key,createHash('sha256').update(secret).digest('hex'),agent,scopes]);
    const report = ['tasks.read','team.read','inbox.read','inbox.drafts'];
    await query(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime,routines,local_routines)
      VALUES ($1,$2,$3,$4,'stock','{triage}','{}')`, [key, agent, person, report]);
    const boss = (await resolveMemberAccess(client, owner))!;
    const me = (await resolveMemberAccess(client, person))!;
    // A database that cannot answer is not a lost permission: screens retry a 503, and a gate still stays shut.
    const down = createPmClient('http://127.0.0.1:9', 'fake-service-key');
    await assert.rejects(checkMemberAccess(down, person), { statusCode: 503 });
    assert.equal(await resolveMemberAccess(down, person), null);
    assert.equal(await checkMemberAccess(client, randomUUID()), null);
    const rights = () => assistantCapabilities(client, agent, me, { running: true });
    type Setting = Parameters<typeof chooseFeature>[2]['setting'];
    const change = async (setting: Setting, action: 'adopt'|'request'|'enable'|'disable') => {
      const { version } = await readPersonalOptions(client, me);
      return chooseFeature(client, me, { action, agent_id: agent, setting, version });
    };
    const approve = async (setting: Setting) => {
      await change(setting, 'request');
      const request = (await reviewFeatures(client, boss)).requests.find(r => r.setting === setting)!;
      assert.deepEqual(request.includes, []);
      await decideFeature(client, boss, { id: request.id, decision: 'approve' });
    };
    const rpc = async (method: string, params?: unknown) => {
      const response = await mcp.POST(new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream',
          'x-api-key': secret, 'mcp-protocol-version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }));
      const text = await response.text();
      const answer = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
      assert.ok(answer.result, JSON.stringify(answer.error));
      return answer.result;
    };
    const tools = async (): Promise<string[]> => (await rpc('tools/list')).tools.map((tool: { name: string }) => tool.name);
    const call = async (name: string, args = {}) => (await rpc('tools/call', { name, arguments: args })).structuredContent;
    const deny = async (permission: string) => query(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      VALUES ($1,$2,'api','deny')`, [agent,permission]);
    const clear = async (permission: string) => query("DELETE FROM pm.team_member_permissions WHERE member_id=$1 AND permission_key=$2 AND effect='deny'", [agent,permission]);
    const api = (path: string) => new NextRequest('http://localhost/api/v1/' + path, { headers: { 'x-api-key': secret } });
    const inbox = randomUUID(), thread = randomUUID(), source = randomUUID(), other = randomUUID(), draft = randomUUID();
    await query("INSERT INTO pm.inboxes(id,name,address,owner_member_id) VALUES ($1,'Mine','mine@example.test',$2)", [inbox,person]);
    await change('manual','adopt');
    await approve('draft_replies');
    await change('draft_replies','enable');
    assert.ok(!(await tools()).includes('get_email'));
    assert.match((await draftWriter(client, me, inbox)).refusal ?? '', /share this inbox in Assistant settings.*Sorting can stay off/);
    await query('INSERT INTO pm.inbox_access(inbox_id,member_id) VALUES ($1,$2)', [inbox,agent]);
    await query(`INSERT INTO pm.conversations(id,inbox_id,subject_normalized,channel,last_message_at)
      VALUES ($1,$2,'Notes','email',now())`, [thread,inbox]);
    for (const id of [source,other]) await query(`INSERT INTO pm.messages(id,inbox_id,thread_id,channel,status,provider,provider_email_id,internet_message_id,received_at,subject,kind,new_text)
      VALUES ($1,$2,$3,'email','new','test',$4,$4,now(),'Notes','person',$5)`, [id,inbox,thread,randomUUID(),id === source ? 'Requested' : 'Unrelated']);
    await query('INSERT INTO pm.reply_drafts(id,thread_id,message_id,requested_by) VALUES ($1,$2,$3,$4)', [draft,thread,source,person]);
    assert.deepEqual((await rights()).actions.filter(id => id.startsWith('inbox.')), ['inbox.drafts']);
    const visible = await tools();
    for (const name of ['list_reply_drafts','get_email','write_reply_draft']) assert.ok(visible.includes(name), name);
    for (const name of ['list_inbox','list_inbox_threads','list_sender_rules','list_inbox_questions']) assert.ok(!visible.includes(name), name);
    assert.equal((await (await import('../src/app/api/v1/inbox/messages/route')).GET(api('inbox/messages'))).status, 403);
    assert.equal((await call('list_reply_drafts')).data[0].message_id, source);
    assert.equal((await call('get_email', { message_id: source })).data.new_text, 'Requested');
    assert.equal((await call('get_email', { message_id: other })).status, 404);
    await deny('inbound_email.read');
    assert.ok(!(await tools()).includes('get_email'));
    assert.ok(!(await tools()).includes('write_reply_draft'));
    await clear('inbound_email.read');
    assert.equal((await call('write_reply_draft', { draft_id: draft, body: 'Thank you' })).data.status, 'ready');
    assert.equal((await call('get_email', { message_id: source })).status, 404);
    await change('draft_replies','disable');
    assert.ok(!(await tools()).includes('get_email'));
    console.log('Guided drafts read the requested message only, with no sorting or original inbox read scope.');

    assert.ok((await assistantMcpSupport(client, agent)).mcp_actions.includes('team.read'));
    const member = await import('../src/app/api/v1/team-members/[id]/route');
    const lookup = () => member.GET(api('team-members/' + owner), { params: Promise.resolve({ id: owner }) });
    assert.equal((await lookup()).status, 403, 'knowing a teammate ID does not grant directory access');
    await approve('read_team');
    assert.ok(!(await tools()).includes('list_team'));
    assert.equal((await lookup()).status, 403, 'the person must still enable directory access');
    await change('read_team','enable');
    assert.equal((await call('list_team', { search: 'Pat' })).data[0].id, person);
    assert.deepEqual((await rights()).actions.sort(), ['tasks.read','team.read']);
    const response = await lookup();
    assert.equal(response.status, 200);
    const teammate = (await response.json()).data;
    assert.deepEqual([teammate.id, teammate.name], [owner, 'Owner']);
    assert.deepEqual(Object.keys(teammate).sort(),
      ['id','name','email','avatar','role','status','timezone','created_at','updated_at'].sort());
    await deny('team.read');
    assert.ok(!(await tools()).includes('list_team'));
    assert.equal((await lookup()).status, 403, 'an explicit deny takes precedence');
    await clear('team.read');
    assert.ok((await tools()).includes('list_team'));
    assert.equal((await lookup()).status, 200);
    await change('read_team','disable');
    assert.ok(!(await tools()).includes('list_team'));
    assert.equal((await lookup()).status, 403, 'disabling access also stops individual lookups');
    assert.deepEqual(await query('SELECT scopes FROM pm.api_keys WHERE id=$1', [key]), [{ scopes }]);
    console.log('Team lookup needs consent and grants no other task, project or profile access.');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
