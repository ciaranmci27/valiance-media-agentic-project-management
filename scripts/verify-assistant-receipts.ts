// The actual PM approval, draft and receipt handlers on disposable synthetic data.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  const send = globalThis.fetch;
  let lostReply = false;
  // A read-only preflight uses the same RPC. Drop just the first saved draft.
  globalThis.fetch = async (...args) => {
    const response = await send(...args);
    if (!lostReply && response.ok && response.url === server.url + '/rest/v1/rpc/assistant_invoice_draft'
      && (await response.clone().json())?.status === 'draft') {
      lostReply = true;
      await response.arrayBuffer();
      return Response.json({ message: 'Lost acknowledgement' }, { status: 503 });
    }
    return response;
  };
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => ((await q(sql + ' RETURNING id', args))[0] as { id: string }).id;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','time','billing')");
    const person = await id("INSERT INTO pm.team_members(name,email,role) VALUES ('Pat','pat@example.test','owner')");
    const agent = await id("INSERT INTO pm.team_members(name,email,role,delegate_of) VALUES ('Helper','helper@example.test','agent',$1)", [person]);
    const app = await id("INSERT INTO pm.chat_connections(provider,display_name,credentials) VALUES ('app','App','')");
    const project = await id("INSERT INTO pm.projects(name) VALUES ('Design')");
    const scopes = ['projects.read', 'invoices.read', 'invoices.draft', 'notifications.manage_own'];
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches)
      VALUES ($1,$2,'{"read_billing":true,"draft_invoices":true}')`, [agent, person]);
    const issue = async () => {
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      const key = await id(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions)
        VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')`, [createHash('sha256').update(secret).digest('hex'), agent, scopes]);
      await q('INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions) VALUES ($1,$2,$3,$4)',
        [key, agent, person, ['invoices.read', 'invoices.draft']]);
      return { key, secret };
    };
    const caller = await issue(), neighbor = await issue();
    const { POST } = await import('../src/app/api/v1/projects/[id]/invoice-drafts/route');
    const { answerQuestion } = await import('../src/lib/api/questions');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const service = getServiceClient();
    const access = await resolveMemberAccess(service, person);
    assert.ok(access);
    const session = { db: service, memberId: person, access, channel: 'app' as const };
    const propose = async (date: string) => {
      const request_id = await id(`INSERT INTO pm.chat_messages(connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
        VALUES ($1,'inbound','pending',$2::text,$2::text,$2::uuid,$3,'Please prepare my draft',true)`, [app, person, agent]);
      const response = await POST(new NextRequest(`http://localhost/api/v1/projects/${project}/invoice-drafts`, {
        method: 'POST', headers: { 'x-api-key': caller.secret, 'content-type': 'application/json', 'idempotency-key': request_id },
        body: JSON.stringify({ request_id, date, due_date: null, currency: 'USD', amount: 30, line_items: [{ description: 'Private line', amount: 30 }] }),
      }), { params: Promise.resolve({ id: project }) });
      const body = await response.json();
      assert.equal(response.status, 202, JSON.stringify(body.error));
      return { id: String(body.data.approval_id), request_id, pending_write_id: String(body.data.pending_write_id) };
    };
    const first = await propose('2026-12-18');
    const { GET } = await import('../src/app/api/v1/agents/me/assistant-receipts/[id]/route');
    const check = async ({ id, request_id, pending_write_id }: typeof first, status = 200, callerKey = caller.secret, extra = '') => {
      const response = await GET(new NextRequest(
        `http://localhost/api/v1/agents/me/assistant-receipts/${id}?request_id=${request_id}&pending_write_id=${pending_write_id}${extra}`,
        { headers: { 'x-api-key': callerKey } }), { params: Promise.resolve({ id }) });
      const body = await response.json();
      assert.equal(response.status, status, JSON.stringify(body.error));
      assert.doesNotMatch(JSON.stringify(body), /Private line|Please prepare|body_sha|agent_id|principal_id/);
      if (status === 200) assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      return body.data;
    };
    const expected = { ...first, action: 'invoices.draft' };
    assert.deepEqual(await check(first), { ...expected, status: 'pending' });
    await check(first, 404, neighbor.secret);
    for (const key of ['request_id', 'pending_write_id', 'id']) await check({ ...first, [key]: randomUUID() }, 404);
    await check({ ...first, request_id: '' }, 400);
    await check(first, 400, caller.secret, '&pending_write_id=' + first.pending_write_id);
    assert.deepEqual(await q('SELECT invoice_id FROM pm.assistant_invoice_requests'), []);
    const answer = await answerQuestion(session, first.id, { choice: 'approve' });
    assert.equal(lostReply, true);
    assert.equal(answer.performed?.status, 'done');
    const [{ invoice_id }] = await q('SELECT invoice_id FROM pm.assistant_invoice_requests WHERE request_id=$1', [first.request_id]) as { invoice_id: string }[];
    const done = { ...expected, status: 'done', result: { id: invoice_id, status: 'draft', project_id: project } };
    assert.deepEqual(await check(first), done);
    // A new private turn has no in-memory state from the original request.
    const detail = await import('../src/app/api/v1/chat/messages/[id]/route');
    const start = await import('../src/app/api/v1/chat/messages/[id]/start/route');
    const chat = async (message: string, dispatch?: boolean, key = caller.secret, limit = 20) => {
      const path = 'http://localhost/api/v1/chat/messages/' + message + (dispatch === undefined ? '' : '/start');
      const headers = { 'x-api-key': key, 'content-type': 'application/json' };
      const params = Promise.resolve({ id: message });
      const response = dispatch === undefined
        ? await detail.GET(new NextRequest(path, { headers }), { params })
        : await start.POST(new NextRequest(path, { method: 'POST', headers,
          body: JSON.stringify({ dispatch, instance: 'owner-test', history_limit: limit }) }), { params });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body.error));
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      return body.data;
    };
    assert.equal((await chat(first.request_id)).assistant_receipts, undefined, 'no reference to the current request');
    await q("UPDATE pm.chat_messages SET status='replied' WHERE id=$1", [first.request_id]);
    const later = await id(`INSERT INTO pm.chat_messages(connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
      VALUES ($1,'inbound','pending',$2::text,$2::text,$2::uuid,$3,'Was it saved?',true)`, [app, person, agent]);
    const references = [{ ...expected, project_id: project }];
    const resumed = await chat(later);
    assert.ok(resumed.thread.some((entry: { id: string }) => entry.id === first.request_id));
    assert.deepEqual(resumed.assistant_receipts, references);
    assert.deepEqual((await chat(later, true)).message.assistant_receipts, references);
    assert.deepEqual((await chat(later, false)).assistant_receipts, references);
    assert.equal((await chat(later, false, caller.secret, 1)).assistant_receipts, undefined, 'outside returned history');
    assert.equal((await chat(later, undefined, neighbor.secret)).assistant_receipts, undefined, 'different key');
    await q("UPDATE pm.chat_messages SET is_direct=false WHERE id=$1", [later]);
    assert.equal((await chat(later)).assistant_receipts, undefined, 'no references in a group');
    await q("UPDATE pm.chat_messages SET is_direct=true WHERE id=$1", [later]);
    await q("UPDATE pm.chat_messages SET thread_id='different' WHERE id=$1", [first.request_id]);
    assert.equal((await chat(later)).assistant_receipts, undefined, 'different thread');
    await q("UPDATE pm.chat_messages SET thread_id=null WHERE id=$1", [first.request_id]);
    // Neither a sibling key nor a stale application receipt is authority.
    await check(first, 404, neighbor.secret);
    await q("UPDATE pm.workspace_modules SET enabled=false WHERE module_id='billing'");
    await check(first, 403);
    assert.equal((await chat(later)).assistant_receipts, undefined, 'the billing module is off');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='billing'");
    await q("UPDATE pm.api_keys SET scopes=array_remove(scopes,'invoices.draft') WHERE id=$1", [caller.key]);
    await check(first, 403);
    await q('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2', [scopes, caller.key]);
    await q('UPDATE pm.agent_pending_writes SET origin_personal=false WHERE id=$1', [first.pending_write_id]);
    await check(first, 404);
    await q('UPDATE pm.agent_pending_writes SET origin_personal=true WHERE id=$1', [first.pending_write_id]);
    await q("UPDATE pm.questions SET decided_via='api_key' WHERE id=$1", [first.id]);
    await check(first, 404);
    await q("UPDATE pm.questions SET decided_via='app' WHERE id=$1", [first.id]);
    const other = await id("INSERT INTO pm.projects(name) VALUES ('Other')");
    const changeTarget = (target: string) => q('UPDATE pm.agent_pending_writes SET path=$1 WHERE id=$2',
      [`/api/v1/projects/${target}/invoice-drafts`, first.pending_write_id]);
    await changeTarget(other);
    await check(first, 404);
    await changeTarget(project);
    await q("UPDATE pm.agent_pending_writes SET result=jsonb_set(result,'{data,id}',to_jsonb($2::text)) WHERE id=$1", [first.pending_write_id, randomUUID()]);
    await check(first, 409);
    // Crash after the draft transaction committed but before either status was recorded.
    await q("UPDATE pm.agent_pending_writes SET result=null,status='running',performed_at=null WHERE id=$1", [first.pending_write_id]);
    await q('UPDATE pm.questions SET performed=null WHERE id=$1', [first.id]);
    assert.deepEqual(await check(first), done);
    await q("UPDATE pm.agent_pending_writes SET status='pending' WHERE id=$1", [first.pending_write_id]);
    await q("UPDATE pm.questions SET status='open',answer_choice=null,answered_by=null,answered_at=null,decided_via=null WHERE id=$1", [first.id]);
    assert.deepEqual(await check(first), done);
    await q("UPDATE pm.project_invoices SET amount=40 WHERE id=$1", [invoice_id]);
    await check(first, 409);
    await q('UPDATE pm.chat_messages SET stop_requested_at=now() WHERE id=$1', [first.request_id]);
    await check(first, 404);
    assert.equal((await chat(later)).assistant_receipts, undefined, 'original request stopped');
    const second = await propose('2026-12-19');
    await answerQuestion(session, second.id, { choice: 'reject' });
    assert.deepEqual(await check(second), { ...second, action: 'invoices.draft', status: 'declined' });
    const third = await propose('2026-12-20');
    await q("UPDATE pm.questions SET status='expired' WHERE id=$1", [third.id]);
    assert.deepEqual(await check(third), { ...third, action: 'invoices.draft', status: 'expired' });
    const fourth = await propose('2026-12-21');
    await q("UPDATE pm.api_keys SET scopes=array_remove(scopes,'invoices.draft') WHERE id=$1", [caller.key]);
    assert.equal((await answerQuestion(session, fourth.id, { choice: 'approve' })).performed?.status, 'failed');
    await q('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2', [scopes, caller.key]);
    assert.deepEqual(await check(fourth), { ...fourth, action: 'invoices.draft', status: 'failed' });
    assert.deepEqual(await q('SELECT id,status FROM pm.project_invoices'), [{ id: invoice_id, status: 'draft' }]);
    assert.deepEqual(await q('SELECT id FROM pm.tasks'), []);
    console.log('Assistant receipt checks passed on a disposable synthetic database.');
  } finally {
    globalThis.fetch = send;
    await server.close();
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
