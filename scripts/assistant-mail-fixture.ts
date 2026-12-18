import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { PGlite } from '@electric-sql/pglite';

// A previously installed personal sorter with the original five switches.
// Run the real handlers on the isolated workspace, including job rechecks.
export async function checkAssistantMail(db: PGlite, person: string, project: string) {
  const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
  const assistant = randomUUID(), inbox = randomUUID(), key = randomUUID();
  const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
  const scopes = ['tasks.read', 'tasks.create', 'tasks.manage_all', 'projects.read', 'inbound_email.read',
    'inbound_email.triage', 'inbound_email.signal'];
  await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='inbox'");
  await q("INSERT INTO pm.team_members(id,name,email,role,delegate_of,autonomy) VALUES ($1,'Sorter','sorter@example.test','agent',$2,'autonomous')", [assistant, person]);
  await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
    SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [assistant, scopes]);
  await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,created_by,scopes,permissions)
    VALUES ($1,'Sorter','pk_live',$2,$3,$3,$4,'scoped')`, [key, createHash('sha256').update(secret).digest('hex'), assistant, scopes]);
  await q(`INSERT INTO pm.inboxes(id,name,address,owner_member_id,handler_member_id,triage_mode,auto_apply,default_assignee_member_id)
    VALUES ($1,'Enquiries','owner@inbox.example',$2,$3,'legacy',true,$2)`, [inbox, person, assistant]);
  await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches)
    VALUES ($1,$2,'{"sort_inbox":true,"create_tasks":true,"remind_me":true,"draft_replies":true,"remember":false}')`, [assistant, person]);

  const add = async (body: string, age: number, thread = randomUUID()) => {
    const id = randomUUID();
    await q(`INSERT INTO pm.conversations(id,inbox_id,last_message_at) VALUES ($1,$2,now() - interval '30 minutes')
      ON CONFLICT DO NOTHING`, [thread, inbox]);
    await q(`INSERT INTO pm.messages(id,inbox_id,thread_id,status,provider,provider_email_id,internet_message_id,
      received_at,subject,kind,auth,sender_verified,delivery,text_body,new_text)
      VALUES ($1,$2,$3,'new','test',$4,$4,now() - $5 * interval '1 minute','Request','person',
      '{"trust":"trusted"}',true,'direct',$6,$6)`, [id, inbox, thread, 'm-' + id, age, body]);
    await q("INSERT INTO pm.participants(message_id,kind,address) VALUES ($1,'from','client@example.test')", [id]);
    await q("INSERT INTO pm.message_candidates(message_id,project_id,reason) VALUES ($1,$2,'sender')", [id, project]);
    return { id, thread };
  };
  const mail = await add('Add the size chart. Delivery zip code 90210. Your order code is 10984. Your Acme code is 482913.', 30);
  const hidden = await add('Your reset code is 482913', 20);
  await add('Use 482913 to finish signing in', 19);
  await add('Use 482913 to reset your password', 18);
  await add('Re: thanks', 12, hidden.thread);
  await q('INSERT INTO pm.reply_drafts (thread_id,message_id,requested_by) VALUES ($1,$2,$3)', [hidden.thread, hidden.id, person]);
  const headers = { 'x-api-key': secret, 'content-type': 'application/json' };
  const signalRoute = await import('../src/app/api/v1/inbox/signal/route');
  const signal = async () => {
    const response = await signalRoute.GET(new NextRequest('http://localhost/api/v1/inbox/signal?handled=me', { headers }));
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result.error));
    return result.data;
  };
  const legacy = await signal();
  const planRoute = await import('../src/app/api/v1/inbox/messages/[id]/plan/route');
  const plan = async (id: string, item: object) => {
    const response = await planRoute.POST(new NextRequest('http://localhost/api/v1/inbox/messages/' + id + '/plan', {
      method: 'POST', headers, body: JSON.stringify({ mode: 'live', summary: 'Client request', items: [item] }),
    }), { params: Promise.resolve({ id }) } as never);
    const result = await response.json();
    return { status: response.status, ...result };
  };
  await q("UPDATE pm.inboxes SET triage_mode='plans' WHERE id=$1", [inbox]);
  const item = { type: 'create_task', intent: 'new_work', project_id: project, title: 'Add the size chart' };
  const explicit = await plan(mail.id, { ...item, suggested_assignee_id: person });
  const ordinary = await plan(mail.id, item);
  console.log('Legacy Inbox counts', legacy.new_count, legacy.drafts_requested, 'plan', ordinary.status, ordinary.error ?? '');
  assert.equal(ordinary.status, 201, JSON.stringify(ordinary.error));
  assert.equal(ordinary.data.plan.mode, 'live');
  assert.equal(ordinary.data.items[0].state, 'done', JSON.stringify(ordinary.data.items[0]));
  assert.deepEqual(await q(`SELECT a.member_id FROM pm.task_assignees a JOIN pm.tasks t ON a.task_id=t.id
    WHERE t.project_id=$1 AND t.title=$2`, [project, item.title]), [{ member_id: person }]);
  assert.equal(explicit.status, 422);
  assert.equal(explicit.error.details.items[0].reason, 'assistant_switch_off_assign_tasks');
  assert.equal(legacy.new_count, 1);
  assert.equal(legacy.drafts_requested, 0);
  const visible = await q('SELECT received_at FROM pm.messages WHERE id=$1', [mail.id]) as { received_at: Date }[];
  assert.equal(Date.parse(legacy.newest_received_at), visible[0].received_at.getTime());
  const after = await signal();
  assert.equal(after.plans_new_count, 0);
  assert.equal(after.drafts_requested, 0);
  const task = await q('SELECT id FROM pm.tasks WHERE project_id=$1 AND title=$2', [project, item.title]) as { id: string }[];
  const comment = { type: 'comment', intent: 'change', task_id: task[0].id, text: 'Use the large size chart' };
  const followUp = await add('Use the large size chart', 10);
  const response = await plan(followUp.id, comment);
  assert.equal(response.status, 201, JSON.stringify(response.error));
  assert.equal(response.data.items[0].state, 'done', JSON.stringify(response.data.items[0]));
  assert.deepEqual(await q('SELECT text FROM pm.task_comments WHERE task_id=$1 AND deleted_at IS NULL', [task[0].id]),
    [{ text: comment.text }]);
  const comments = await import('../src/app/api/v1/tasks/[id]/comments/route');
  const direct = await comments.POST(new NextRequest('http://localhost/api/v1/tasks/' + task[0].id + '/comments', {
    method: 'POST', headers, body: JSON.stringify({ text: 'Not a plan', user_id: assistant }),
  }), { params: Promise.resolve({ id: task[0].id }) } as never);
  assert.equal(direct.status, 403, await direct.text());
  const asked = await add('Please advise. Your Acme code is 482913.', 8);
  for (const id of [asked.id, hidden.id]) {
    await q("UPDATE pm.messages SET status='needs_human' WHERE id=$1", [id]);
    await q(`INSERT INTO pm.triage(message_id,member_id,outcome,summary,question_for_human)
      VALUES ($1,$2,'needs_human','Review','Which date?')`, [id, assistant]);
  }
  await q('INSERT INTO pm.reply_drafts (thread_id,message_id,requested_by) VALUES ($1,$2,$3)', [asked.thread, asked.id, person]);
  const waiting = await signal();
  assert.equal(waiting.waiting_count, 1);
  assert.equal(waiting.drafts_requested, 1);
  await q("UPDATE pm.messages SET topic='code' WHERE id=$1", [asked.id]);
  const masked = await signal();
  assert.equal(masked.waiting_count, 0);
  assert.equal(masked.unsummarized_count, waiting.unsummarized_count - 1);
  assert.equal(masked.drafts_requested, 0);
  const statusRoute = await import('../src/app/api/v1/agents/me/status/route');
  const status = async () => (await (await statusRoute.GET(new NextRequest('http://localhost/api/v1/agents/me/status', { headers }))).json()).data.assistant_access;
  const before = await status();
  assert.deepEqual(before.inbox_plan_actions, ['comments.create']);
  assert.equal(before.support_reported, false);
  await q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions)
    VALUES ($1,$2,$3,ARRAY['inbox.read','inbox.triage','tasks.create','comments.create'])`, [key, assistant, person]);
  const installed = await status();
  assert.deepEqual(installed.inbox_plan_actions, ['comments.create']);
  assert.ok(!installed.actions.some(({ id }: { id: string }) => id === 'comments.create'));
  await q(`UPDATE pm.assistant_preferences SET switches = switches || '{"inbox_comments":false}'::jsonb WHERE agent_id=$1`, [assistant]);
  assert.equal((await status()).inbox_plan_actions, undefined);
  const denied = await plan((await add('Comment on this', 20)).id, comment);
  assert.equal(denied.status, 422);
  assert.equal(denied.error.details.items[0].reason, 'assistant_switch_off_post_comments');
}
