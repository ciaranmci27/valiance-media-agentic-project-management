import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

async function verify() {
  const db = await createFullSchemaDatabase();
  // Put a person's decision after the agent checked the rule but before the write.
  let takeOver: string | undefined;
  const server = await startFakePostgrest(db, {
    keepAliveTimeout: 0,
    handle: async (request, _response, url) => {
      if (takeOver && request.method === 'PATCH' && url.pathname.endsWith('/sender_rules')) {
        await db.query("UPDATE pm.sender_rules SET source='person', action='always' WHERE id=$1", [takeOver]);
        takeOver = undefined;
      }
      return false;
    },
  });
  try {
    Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key' });
    const mcp = await import('../src/app/api/mcp/route');
    const query = async (sql: string, values: unknown[] = []) => (await db.query(sql, values)).rows;
    const insert = async (sql: string, values: unknown[]) => ((await query(sql + ' RETURNING id', values))[0] as { id: string }).id;
    await query("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await query("INSERT INTO pm.business_settings(business_name) SELECT 'Test' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await query('UPDATE pm.business_settings SET assistants_enabled=true');
    await query('UPDATE pm.workspace_modules SET enabled=true');
    const me = await insert("INSERT INTO pm.team_members(name,email,role) VALUES ('Pat','pat@example.test','owner')", []);
    const agent = await insert(`INSERT INTO pm.team_members(name,email,role,delegate_of,autonomy,agent_profile)
      VALUES ('Helper','helper@example.test','agent',$1,'autonomous','lean-assistant')`, [me]);
    const scopes = ['tasks.read', 'projects.read', 'projects.manage', 'team.read', 'files.read', 'inbound_email.read', 'inbound_email.triage'];
    const actions = ['tasks.read', 'team.read', 'projects.read', 'projects.edit', 'files.read', 'inbox.read', 'inbox.triage', 'inbox.drafts'];
    await query(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, [...scopes, 'team.manage']]);
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    const key = await insert(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')`, [createHash('sha256').update(secret).digest('hex'), agent, scopes]);
    await query("INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime) VALUES ($1,$2,$3,$4,'stock')", [key, agent, me, actions]);
    await query(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches)
      VALUES ($1,$2,'{"read_work":true,"read_team":true,"edit_work":true,"sort_inbox":true,"draft_replies":true}')`, [agent, me]);
    const inbox = await insert("INSERT INTO pm.inboxes(name,address,owner_member_id) VALUES ('One','one@example.test',$1)", [me]);
    const other = await insert("INSERT INTO pm.inboxes(name,address) VALUES ('Team','team@example.test')", []);
    await query('INSERT INTO pm.inbox_access(inbox_id,member_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [inbox, agent]);
    const rpc = async (method: string, params?: unknown) => {
      const response = await mcp.POST(new NextRequest('http://localhost/api/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'x-api-key': secret, 'mcp-protocol-version': '2025-06-18' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      }));
      const text = await response.text();
      const answer = JSON.parse(/^data: (.*)$/m.exec(text)?.[1] ?? text);
      assert.ok(answer.result, JSON.stringify(answer.error));
      return answer.result;
    };
    const list = async (): Promise<string[]> => (await rpc('tools/list')).tools.map((tool: { name: string }) => tool.name);
    const call = async (name: string, args = {}) => (await rpc('tools/call', { name, arguments: args })).structuredContent;
    const names = await list();
    const extra = ['create_project', 'list_team', 'list_sender_rules', 'list_inbox_senders', 'add_sender_rule', 'update_sender_rule', 'label_email_attachment', 'list_inbox_questions'];
    assert.deepEqual(extra.filter(name => !names.includes(name)), []);
    assert.ok(names.includes('list_task_files'));
    for (const link of ['get_task_file_link', 'get_email_attachment_link']) {
      assert.ok(!names.includes(link), 'Private file reading cannot use ' + link);
      assert.equal((await call(link)).status, 404);
    }
    const teammate = (await call('list_team', { search: 'Pat' })).data[0];
    assert.equal(teammate.id, me);
    const request = { name: 'New project', idempotency_key: randomUUID() };
    for (const field of ['member_ids', 'contact', 'contact_id', 'hourly_rate', 'autonomous_enabled']) {
      assert.equal((await call('create_project', { ...request, [field]: null })).status, 422);
    }
    await query(`UPDATE pm.assistant_preferences SET switches='{"read_work":false,"edit_work":true,"sort_inbox":true}' WHERE agent_id=$1`, [agent]);
    assert.ok(!(await list()).includes('get_project'));
    const created = await call('create_project', request);
    assert.ok(created.data?.id, JSON.stringify(created));
    assert.equal((await call('create_project', request)).data.id, created.data.id);
    assert.deepEqual(await query("SELECT id FROM pm.projects WHERE name='New project'"), [{ id: created.data.id }]);
    assert.deepEqual(await query('SELECT * FROM pm.project_members WHERE project_id=$1', [created.data.id]), []);
    await query("UPDATE pm.team_members SET autonomy='ask_all' WHERE id=$1", [agent]);
    const pending = await call('create_project', { name: 'Waiting' });
    assert.equal(pending.data?.status, 'awaiting_approval', JSON.stringify(pending));
    assert.ok(pending.data.approval_id);
    assert.deepEqual(await query("SELECT id FROM pm.projects WHERE name='Waiting'"), []);
    await query("UPDATE pm.team_members SET autonomy='autonomous' WHERE id=$1", [agent]);

    const rule = { match_kind: 'domain', match_value: 'tool.example', topic: 'usage', action: 'fyi', reason: 'Weekly usage reports from the same domain.' };
    const workspace = await insert(`INSERT INTO pm.sender_rules(match_kind,match_value,topic,action,source,created_by)
      VALUES ('domain','tool.example','usage','always','agent',$1)`, [agent]);
    assert.equal((await call('add_sender_rule', rule)).status, 403);
    assert.equal((await call('add_sender_rule', { ...rule, inbox_id: other })).ok, false);
    const added = await call('add_sender_rule', { ...rule, inbox_id: inbox });
    assert.equal(added.data?.rule?.inbox_id, inbox, JSON.stringify(added));
    assert.deepEqual(await query('SELECT disabled_at FROM pm.sender_rules WHERE id=$1', [workspace]), [{ disabled_at: null }]);
    assert.equal((await call('update_sender_rule', { rule_id: workspace, enabled: false })).status, 403);
    const rule_id = added.data.rule.id;
    assert.equal((await call('update_sender_rule', { rule_id, action: 'ignore' })).data.rule.action, 'ignore');
    takeOver = rule_id;
    assert.equal((await call('update_sender_rule', { rule_id, action: 'fyi' })).status, 409);
    assert.equal(takeOver, undefined);
    assert.deepEqual(await query('SELECT action FROM pm.sender_rules WHERE id=$1', [rule_id]), [{ action: 'always' }]);
    const second = { ...rule, inbox_id: inbox, match_value: 'weekly.example' };
    const secondId = (await call('add_sender_rule', second)).data.rule.id;
    takeOver = secondId;
    assert.equal((await call('add_sender_rule', second)).status, 409);
    assert.equal(takeOver, undefined);
    assert.deepEqual(await query('SELECT disabled_at FROM pm.sender_rules WHERE id=$1', [secondId]), [{ disabled_at: null }]);
    assert.equal((await call('update_sender_rule', { rule_id, enabled: false })).status, 409);
    assert.equal((await call('add_sender_rule', { ...rule, inbox_id: inbox })).status, 409);
    for (const name of ['list_sender_rules', 'list_inbox_senders', 'list_inbox_questions']) {
      assert.equal((await call(name, { inbox_id: inbox })).ok, true);
      assert.equal((await call(name, { inbox_id: other })).ok, false);
    }

    await query(`UPDATE pm.assistant_preferences SET switches='{"read_work":true,"read_team":true,"sort_inbox":true}' WHERE agent_id=$1`, [agent]);
    await query("UPDATE pm.api_keys SET scopes=array_remove(scopes,'team.read') WHERE id=$1", [key]);
    assert.ok(!(await list()).includes('list_team'));
    await query('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2', [scopes, key]);
    await query(`UPDATE pm.assistant_preferences SET switches='{"read_work":true,"read_team":false,"edit_work":false,"sort_inbox":true}' WHERE agent_id=$1`, [agent]);
    assert.ok(!(await list()).includes('list_team'), 'project reads do not override a team lookup opt-out');
    await query(`UPDATE pm.assistant_preferences SET switches='{"read_work":false,"edit_work":false,"sort_inbox":true}' WHERE agent_id=$1`, [agent]);
    const limited = await list();
    for (const name of ['list_team', 'create_project', 'label_email_attachment']) assert.ok(!limited.includes(name), name);
    assert.ok(limited.includes('add_sender_rule'));
    // A known member ID cannot bypass the same personal directory switch.
    const member = await import('../src/app/api/v1/team-members/[id]/route');
    const detail = () => member.GET(new NextRequest('http://localhost/api/v1/team-members/' + me,
      { headers: { 'x-api-key': secret } }), { params: Promise.resolve({ id: me }) });
    assert.equal((await detail()).status, 403, 'team access is off');
    await query("UPDATE pm.assistant_preferences SET switches=switches || '{\"read_team\":true}'::jsonb WHERE agent_id=$1", [agent]);
    const response = await detail();
    assert.equal(response.status, 200);
    // The agent has team.manage through its member grants. Neither personal
    // read should expose management fields through its directory key.
    const fields = ['id','name','email','avatar','role','status','timezone','created_at','updated_at'].sort();
    assert.deepEqual([Object.keys(teammate).sort(), Object.keys((await response.json()).data).sort()], [fields, fields]);
    const thread = await insert("INSERT INTO pm.conversations(inbox_id,subject_normalized,channel,last_message_at) VALUES ($1,'Notes','email',now())", [inbox]);
    const message = (text: string) => insert(`INSERT INTO pm.messages(inbox_id,thread_id,channel,status,provider,provider_email_id,internet_message_id,received_at,subject,kind,new_text)
      VALUES ($1,$2,'email','new','test',$3,$3,now(),'Notes','person',$4)`, [inbox, thread, randomUUID(), text]);
    const source = await message('Requested email');
    const unrelated = await message('Other text');
    const attachment = await insert(`INSERT INTO pm.attachments(message_id,position,filename,content_type,size_bytes,sha256,storage_path,uploaded_at)
      VALUES ($1,0,'receipt.pdf','application/pdf',1200,repeat('a',64),$2,now())`, [source, `${inbox}/${source}/receipt.pdf`]);
    await query(`UPDATE pm.assistant_preferences SET switches='{"read_work":true,"sort_inbox":true}' WHERE agent_id=$1`, [agent]);
    const label = await call('label_email_attachment', { message_id: source, attachment_id: attachment, agent_label: 'Receipt' });
    assert.equal(label.ok, true, JSON.stringify(label));
    assert.deepEqual(await query('SELECT agent_label FROM pm.attachments WHERE id=$1', [attachment]), [{ agent_label: 'Receipt' }]);
    const draft = await insert('INSERT INTO pm.reply_drafts(thread_id,message_id,requested_by) VALUES ($1,$2,$3)', [thread, source, me]);
    await query(`UPDATE pm.assistant_preferences SET switches='{"sort_inbox":false,"draft_replies":true}' WHERE agent_id=$1`, [agent]);
    const drafts = await list();
    for (const name of ['get_email', 'list_reply_drafts', 'write_reply_draft']) assert.ok(drafts.includes(name), name);
    for (const name of ['list_inbox', 'list_inbox_threads', 'list_inbox_questions', 'add_sender_rule']) assert.ok(!drafts.includes(name), name);
    assert.equal((await call('list_reply_drafts', { handled: 'me' })).data[0].message_id, source);
    const read = await call('get_email', { message_id: source });
    assert.equal(read.data?.new_text, 'Requested email', JSON.stringify(read));
    assert.ok(!JSON.stringify(read).includes('Other text'));
    assert.equal((await call('get_email', { message_id: unrelated })).status, 404);
    // A long request reads on in its own words only: never the whole text, which quotes the conversation.
    const own = `${'My own words. '.repeat(1500)}THE END`;
    await query('UPDATE pm.messages SET new_text=$2, text_body=$3 WHERE id=$1', [source, own, `${own} Quoted: Other text`]);
    const long = (await call('get_email', { message_id: source })).data;
    let whole = long.new_text.slice(0, long.next_text_offset);
    for (let next = long.next_text_offset, n = 0; next != null && n < 20; n += 1) {
      const part = (await call('get_email', { message_id: source, text_offset: next })).data;
      assert.deepEqual(Object.keys(part).sort(), ['id', 'next_text_offset', 'subject', 'text', 'text_length', 'text_offset', 'text_truncated']);
      whole += part.text;
      next = part.next_text_offset;
    }
    assert.equal(whole, own);
    assert.equal((await call('get_email', { message_id: unrelated, text_offset: 0 })).status, 404);
    assert.equal((await call('write_reply_draft', { draft_id: draft, body: 'Thanks' })).data.status, 'ready');
    assert.equal((await call('get_email', { message_id: source })).status, 404);
    await query(`UPDATE pm.assistant_preferences SET switches='{"read_work":true,"sort_inbox":true}' WHERE agent_id=$1`, [agent]);
    const visible = await insert("INSERT INTO pm.projects(name) VALUES ('Visible')", []);
    const hidden = created.data.id;
    await query("INSERT INTO pm.project_members(project_id,member_id) VALUES ($1,$2)", [visible, me]);
    await query("INSERT INTO pm.team_members(name,email,role) VALUES ('Owner','owner@example.test','owner')");
    await query("UPDATE pm.team_members SET role='member' WHERE id=$1", [me]);
    // The sync trigger chooses by source, timestamp, then UUID. Make the
    // hidden project primary independently of both randomly generated ids.
    await query(`INSERT INTO pm.conversation_projects(conversation_id,project_id,source)
      VALUES ($1,$2,'mapped'),($1,$3,'person')`, [thread, visible, hidden]);
    assert.deepEqual(await query('SELECT project_id FROM pm.conversations WHERE id=$1', [thread]), [{ project_id: hidden }]);
    await query("UPDATE pm.messages SET status='needs_human' WHERE id=$1", [unrelated]);
    await query(`INSERT INTO pm.triage(message_id,member_id,outcome,summary,question_for_human)
      VALUES ($1,$2,'needs_human','Review','Which date?')`, [unrelated, agent]);
    const waiting = await call('list_inbox_questions', { inbox_id: inbox });
    const summaries = await call('list_inbox', { inbox_id: inbox, status: 'needs_human' });
    assert.equal(summaries.data?.[0]?.project, null, JSON.stringify(summaries));
    assert.deepEqual(summaries.data[0].projects.map((project: { id: string }) => project.id), [visible]);
    assert.deepEqual((await call('list_inbox', { project_id: hidden })).data, []);
    const tag = 'waiting, "open"';
    await query(`INSERT INTO pm.tasks(project_id,title,tags,status) VALUES
      ($1,'A partial',ARRAY['waiting','open'],'todo'),($1,'B open',ARRAY[$3,'other'],'in_progress'),
      ($1,'C done',ARRAY[$3],'done'),($1,'D case',ARRAY[upper($3)],'todo'),($2,'E hidden',ARRAY[$3],'todo')`,
    [visible, hidden, tag]);
    const search = (page: number) => call('search_tasks', { tag, sort: 'title', order: 'asc', page, limit: 1 });
    const first = await search(1);
    const secondPage = await search(2);
    assert.deepEqual({
      question: waiting.data?.[0]?.question,
      project: waiting.data?.[0]?.project,
      filed: waiting.data?.[0]?.projects?.map((project: { id: string }) => project.id),
      open: first.data?.[0]?.title, done: secondPage.data?.[0]?.title, total: first.meta?.total,
    }, { question: 'Which date?', project: null, filed: [visible], open: 'B open', done: 'C done', total: 2 });
    assert.equal((await call('search_tasks', { tag, status: 'done' })).meta.total, 1);
    assert.equal((await call('search_tasks', { tag: ' ' })).status, 422);
    const tasks = await import('../src/app/api/v1/tasks/route');
    for (const args of ['tag=', 'tag=a&tag=b', 'tag=' + 'a'.repeat(51)]) {
      const response = await tasks.GET(new NextRequest('http://localhost/api/v1/tasks?' + args, { headers: { 'x-api-key': secret } }));
      assert.equal(response.status, 400, args);
    }
    console.log('Personal MCP project receipts, team scopes, mailbox rules and requested draft checks passed');
  } finally {
    await server.close();
    await db.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
