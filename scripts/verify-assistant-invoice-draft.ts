// Synthetic PM chat, provider identity and billing rows. Only a local PostgREST stand-in.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { createRequire } from 'node:module';
import { mock } from 'node:test';
import { AuthClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

// Stand in only for the signed-in login. The session routes still resolve
// the owner and both members' permissions through the local database.
async function optIn(login: string, agent: string, key: string, scopes: string[], secret: string, post: () => Promise<{ status: number }>) {
  const access = await import('../src/app/api/workspace/access/route');
  const keys = await import('../src/app/api/workspace/api-keys/[id]/route');
  const settings = await import('../src/app/api/workspace/assistant/route');
  const support = await import('../src/app/api/v1/agents/me/assistant-support/route');
  const request = (path: string, input?: object, method = 'PATCH') => new Request('http://localhost/api/workspace/' + path,
    input ? { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) } : undefined);
  const keyUrl = 'api-keys/' + key;
  const context = { params: Promise.resolve({ id: key }) };
  const nextScopes = [...scopes, 'invoices.draft'];
  const edit = () => keys.PATCH(request(keyUrl, { scopes: nextScopes }), context);
  const enable = () => settings.PATCH(request('assistant', { switches: { draft_invoices: true } }));
  mock.method(createRequire(__filename)('next/headers'), 'cookies', async () => ({ getAll: () => [] }));
  mock.method(AuthClient.prototype, 'getClaims', async () => ({ data: { claims: { sub: login } }, error: null }));
  try {
    assert.equal((await edit()).status, 422, 'Editing a personal key cannot give its member a missing permission');
    const allowed = await access.PUT(request('access', {
      target: 'member', member_id: agent, permission_key: 'invoices.draft', access_channel: 'api', effect: 'allow',
    }, 'PUT'));
    assert.equal(allowed.status, 200);
    const options = (await (await keys.GET(request(keyUrl), context)).json()).data;
    assert.deepEqual(options.key.scopes, scopes);
    assert.ok(options.available_scopes.includes('invoices.draft') && !options.available_scopes.includes('invoices.manage'));
    const edited = await edit();
    assert.equal(edited.status, 200);
    const change = await edited.json();
    assert.equal(change.data.id, key);
    assert.deepEqual(change.data.scopes, nextScopes);
    assert.equal(change.scopes_given, undefined);
    assert.equal((await enable()).status, 403, 'The key has not reported draft support yet');
    const reported = await support.PUT(new NextRequest('http://localhost/api/v1/agents/me/assistant-support', {
      method: 'PUT', headers: { 'x-api-key': secret, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, actions: ['invoices.read', 'invoices.draft'] }),
    }), { params: Promise.resolve({}) });
    assert.equal(reported.status, 200);
    const before = (await (await settings.GET(request('assistant'))).json()).data;
    assert.ok(before.capabilities.configurable.includes('draft_invoices'));
    assert.equal(before.assistant.preferences.switches.draft_invoices, false);
    assert.equal((await post()).status, 403, 'Member, key and runtime support alone cannot opt the person in');
    const enabled = await enable();
    assert.equal(enabled.status, 200);
    const after = (await enabled.json()).data;
    assert.equal(after.assistant.preferences.switches.draft_invoices, true);
    assert.ok(after.capabilities.actions.includes('invoices.draft'));
  } finally {
    mock.restoreAll();
  }
}

async function main() {
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'local', SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    assert.deepEqual(await q("SELECT module_id FROM pm.permission_modules WHERE permission_key = 'invoices.draft'"), [{ module_id: 'billing' }]);
    const { checkAssistantInvoiceDraft, saveAssistantInvoiceDraft } = await import('../src/lib/api/assistant-invoice-draft');
    const { assistantInvoiceDraftSchema } = await import('../src/lib/schemas/assistant-invoice');
    // Both run again safely, in order: the later one replaces functions of the first.
    for (const migration of ['20261217230055_assistant_workspace_access.sql', '20261222230000_assistant_invoice_lines.sql']) {
      await db.exec(readFileSync(join(__dirname, '../supabase/migrations', migration), 'utf8'));
    }
    const login = randomUUID(), agent = randomUUID(), project = randomUUID(), other = randomUUID();
    const app = randomUUID(), telegram = randomUUID(), linked = randomUUID(), first = randomUUID(), second = randomUUID();
    const body = { request_id: first, currency: 'USD', date: '2026-12-16', due_date: null as string | null, amount: 0.30,
      line_items: [{ description: 'Design', amount: 0.10 }, { description: 'Artwork', amount: 0.20 }] };
    assert.deepEqual(assistantInvoiceDraftSchema.parse(body), body);
    for (const patch of [
      { status: 'paid' }, { paid_date: body.date }, { date: '2026-02-30' }, { due_date: '2026-01-01' },
      { amount: 0.31 }, { amount: 0.301 }, { amount: 1e10 }, { amount: '0.30' }, { line_items: [] },
      ...[{ description: '' }, { amount: 0.301 }, { amount: -0.30 }, { retainer_id: project }].map(change =>
        ({ line_items: [{ description: 'Design', amount: 0.30, ...change }] })),
    ]) assert.equal(assistantInvoiceDraftSchema.safeParse({ ...body, ...patch }).success, false, JSON.stringify(patch));

    await q("INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ($1,'owner@example.test',now())", [login]);
    const [{ id: person }] = await q("SELECT id FROM pm.team_members WHERE auth_user_id=$1 AND role='owner'", [login]) as { id: string }[];
    await q("INSERT INTO pm.team_members(id,name,email,role,delegate_of) VALUES ($1,'Assistant','helper@example.test','agent',$2)", [agent, person]);
    await q("INSERT INTO pm.projects(id,name) VALUES ($1,'Work'),($2,'Other')", [project, other]);
    await q("INSERT INTO pm.chat_connections(id,provider,display_name,credentials) VALUES ($1,'app','App',''),($2,'telegram','Test','pm1:fixture')", [app, telegram]);
    await q("INSERT INTO pm.member_identities(id,member_id,provider,external_id,verified_at,verified_method) VALUES ($1,$2,'telegram','42',now(),'link')", [linked, person]);
    await q(`INSERT INTO pm.chat_messages(id,connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct,app_context,identity_id)
      VALUES ($1,$2,'inbound','pending',$3::text,$3::text,$3::uuid,$4,'Private evidence',true,jsonb_build_object('kind','project','id',$5::text),null),
             ($6,$7,'inbound','notified','42','42',$3::uuid,$4,'Private evidence',null,null,$8)`, [first, app, person, agent, project, second, telegram, linked]);
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const service = getServiceClient();
    const path = `/api/v1/projects/${project}/invoice-drafts`;
    // An approval stands only for this exact body, requester and target.
    const approved = async (input: typeof body) => {
      const write = randomUUID(), question = randomUUID();
      await q(`INSERT INTO pm.questions(id,asked_by,asked_to,kind,question,choices,allow_other,action)
        VALUES ($1,$2,$3,'approval','Make a draft?','["approve","reject"]',false,
          jsonb_build_object('type','agent.write','summary','Invoice draft','details',jsonb_build_object('pending_write_id',$4::text)))`,
      [question, agent, person, write]);
      await q(`UPDATE pm.questions SET status='answered',answer_choice='approve',answered_by=$2,answered_at=now(),decided_via='app' WHERE id=$1`, [question, person]);
      await q(`INSERT INTO pm.agent_pending_writes(id,question_id,agent_id,principal_id,method,path,body,body_sha,risk_class,level,status)
        VALUES ($1,$2,$3,$4,'POST',$5,$6,$1::uuid::text,4,'ask_all','running')`, [write, question, agent, person, path, JSON.stringify(input)]);
      return write;
    };
    let approval: string = randomUUID();
    const check = (input = body, id = project) => checkAssistantInvoiceDraft(service, agent, person, `/api/v1/projects/${id}/invoice-drafts`, input);
    const save = (input = body) => saveAssistantInvoiceDraft(service, agent, person, path, input, approval);
    const denied = { statusCode: 403 }, conflict = { statusCode: 409 };
    const fromTelegram = { ...body, request_id: second };
    assert.equal(await check(), null);
    assert.equal(await check(fromTelegram), null);
    await q("UPDATE pm.chat_messages SET app_context=jsonb_build_object('refs',jsonb_build_array(jsonb_build_object('kind','project','id',$2::text))) WHERE id=$1", [first, other]);
    await assert.rejects(check(), denied);
    await q("UPDATE pm.chat_messages SET app_context=jsonb_build_object('kind','project','id',$2::text) WHERE id=$1", [first, project]);
    await q("UPDATE pm.chat_messages SET created_at=now()-interval '25 hours' WHERE id=$1", [first]);
    await assert.rejects(check(), denied);
    await q("UPDATE pm.chat_messages SET created_at=now() WHERE id=$1", [first]);
    await assert.rejects(check(body, other), denied);
    await assert.rejects(checkAssistantInvoiceDraft(service, agent, randomUUID(), path, body), denied);
    await assert.rejects(check({ ...body, currency: 'EUR' }), { statusCode: 400 });
    assert.deepEqual(await q('SELECT id FROM pm.project_invoices'), []);
    await assert.rejects(save(), denied);
    approval = await approved(body);
    await assert.rejects(save({ ...body, due_date: '2026-12-30' }), denied);
    const saved = await save();
    assert.equal(saved.status, 'draft');
    assert.deepEqual(await q(`SELECT id, status, currency, amount::text, invoice_type, line_items->0->>'description' AS description,
      line_items->1->>'item_type' AS type, created_by, paid_date FROM pm.project_invoices`),
    [{ id: saved.id, status: 'draft', currency: 'USD', amount: '0.30', invoice_type: 'fixed', description: 'Design', type: 'fixed', created_by: agent, paid_date: null }]);
    assert.deepEqual(await q('SELECT id FROM pm.invoice_payments'), []);
    assert.deepEqual(await q('SELECT id FROM pm.tasks'), []);
    // Lose the response and repeat even after the conversation has moved on.
    await q("UPDATE pm.chat_messages SET status='replied', created_at=now()-interval '2 days' WHERE id=$1", [first]);
    assert.deepEqual(await check(), saved);
    assert.deepEqual(await save(), saved);
    await assert.rejects(save({ ...body, due_date: '2026-12-30' }), conflict);
    await assert.rejects(save(fromTelegram), conflict);
    await assert.rejects(check({ ...fromTelegram, line_items: [...body.line_items].reverse() }), conflict);
    await q("UPDATE pm.project_invoices SET status='sent' WHERE id=$1", [saved.id]);
    await assert.rejects(check(), conflict);
    await assert.rejects(save(), conflict);
    assert.deepEqual(await q('SELECT id FROM pm.project_invoices'), [{ id: saved.id }]);
    await q(`INSERT INTO pm.project_invoices(project_id,invoice_number,amount,status,invoice_type,date,description)
      VALUES ($1,'INV-002',100,'sent','fixed','2026-12-16','Production')`, [project]);
    await assert.rejects(check({ ...fromTelegram, amount: 100, line_items: [{ description: 'Production', amount: 100 }] }), conflict);
    await q("INSERT INTO pm.project_billing_plans(project_id,currency) VALUES ($1,'EUR')", [project]);
    const next = { ...fromTelegram, date: '2026-12-17', currency: 'EUR' };
    await assert.rejects(check({ ...next, currency: 'USD' }), { statusCode: 400 });
    assert.equal(await check(next), null);
    approval = await approved(next);
    await q("UPDATE pm.member_identities SET verified_at=null,verified_method=null WHERE id=$1", [linked]);
    await assert.rejects(save(next), denied);
    await q("UPDATE pm.member_identities SET verified_at=created_at,verified_method='link' WHERE id=$1", [linked]);
    await q("UPDATE pm.chat_messages SET is_direct=false WHERE id=$1", [second]);
    await assert.rejects(save(next), denied);
    await q("UPDATE pm.chat_messages SET is_direct=null WHERE id=$1", [second]);
    const secondSaved = await save(next);
    assert.deepEqual(await q('SELECT status, currency FROM pm.project_invoices WHERE id=$1', [secondSaved.id]), [{ status: 'draft', currency: 'EUR' }]);
    await q("UPDATE pm.chat_messages SET stop_requested_at=now() WHERE id=$1", [second]);
    await assert.rejects(check(next), denied);
    // Exercise the actual POST, review, approval replay and lost response path.
    // A scoped agent has no general billing or payment grant, even on autonomy.
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    const key = randomUUID(), third = randomUUID();
    const scopes = ['projects.read', 'invoices.read'];
    const untouched = randomUUID();
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','time','billing')");
    await q("UPDATE pm.team_members SET autonomy='autonomous' WHERE id=$1", [agent]);
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ($1,'Draft assistant','pk_live',$2,$3,$4,'scoped')`, [key, createHash('sha256').update(secret).digest('hex'), agent, scopes]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ($1,'Other key','pk_live',$2,$3,$4,'scoped')`, [untouched, createHash('sha256').update(randomUUID()).digest('hex'), agent, scopes]);
    await q(`INSERT INTO pm.chat_messages(id,connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
      VALUES ($1,$2,'inbound','pending',$3::text,$3::text,$3::uuid,$4,'Private evidence',true)`, [third, app, person, agent]);
    const { POST } = await import('../src/app/api/v1/projects/[id]/invoice-drafts/route');
    const { answerQuestion, getQuestion } = await import('../src/lib/api/questions');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const post = async (idempotent = true, request = third, date = '2026-12-18', credential = secret) => {
      const response = await POST(new NextRequest('http://localhost' + path, {
        method: 'POST', headers: { 'x-api-key': credential, 'content-type': 'application/json', ...(idempotent ? { 'Idempotency-Key': request } : {}) },
        body: JSON.stringify({ ...next, request_id: request, date }),
      }), { params: Promise.resolve({ id: project }) });
      return { status: response.status, json: await response.json() };
    };
    const otherGrants = () => q(`SELECT member_id,permission_key,access_channel,effect FROM pm.team_member_permissions
      WHERE member_id<>$1 OR permission_key<>'invoices.draft' ORDER BY 1,2,3`, [agent]);
    const before = await otherGrants();
    await optIn(login, agent, key, scopes, secret, post);
    assert.deepEqual(await otherGrants(), before);
    assert.deepEqual(await q("SELECT permission_key FROM pm.role_permissions WHERE permission_key='invoices.draft'"), []);
    assert.deepEqual(await q(`SELECT member_id,access_channel,effect,created_by,given_with_key FROM pm.team_member_permissions
      WHERE permission_key='invoices.draft'`), [{ member_id: agent, access_channel: 'api', effect: 'allow', created_by: person, given_with_key: false }]);
    assert.deepEqual(await q('SELECT scopes FROM pm.api_keys WHERE id=$1', [untouched]), [{ scopes }]);
    assert.deepEqual(await q('SELECT api_key_id FROM pm.assistant_key_support'), [{ api_key_id: key }]);
    const noKey = await post(false);
    assert.equal(noKey.status, 400, JSON.stringify(noKey.json));
    const waiting = await post();
    assert.equal(waiting.status, 202, JSON.stringify(waiting.json));
    assert.equal(waiting.json.data.status, 'awaiting_approval');
    assert.equal(waiting.json.data.risk_class, 4);
    const question = waiting.json.data.approval_id;
    assert.equal(waiting.json.data.asked_to, person);
    assert.equal((await post()).json.data.approval_id, question);
    assert.deepEqual(await q('SELECT invoice_id FROM pm.assistant_invoice_requests WHERE request_id=$1', [third]), []);
    const access = await resolveMemberAccess(service, person);
    assert.ok(access);
    const answered = await answerQuestion({ db: service, memberId: person, access, channel: 'app' }, question, { choice: 'approve' });
    assert.equal(answered.decision, 'approved');
    const performed = await q('SELECT status, result FROM pm.agent_pending_writes WHERE question_id=$1', [question]);
    assert.equal((performed[0] as { status: string }).status, 'done', JSON.stringify(performed));
    const result = await post();
    assert.equal(result.json.data?.status, 'draft', JSON.stringify(result.json));
    const ctx = { db: service, memberId: person, access, channel: 'app' as const };
    const receipt = (await getQuestion(ctx, question)).performed;
    assert.ok(receipt);
    assert.equal(receipt.type, 'agent.write');
    assert.equal(receipt.status, 'done');
    assert.deepEqual(receipt.result, {
      status: 201, outcome: 'done', pending_write_id: waiting.json.data.pending_write_id, data: result.json.data,
    });
    assert.deepEqual(Object.keys(result.json.data).sort(), ['id', 'status']);
    assert.deepEqual(await q("SELECT id, status FROM pm.project_invoices WHERE date='2026-12-18'"), [result.json.data]);
    assert.deepEqual(await q('SELECT id FROM pm.invoice_payments'), []);
    assert.deepEqual(await q('SELECT id FROM pm.tasks'), []);
    // Even an old, overly broad key cannot use general invoice editing.
    const paid = randomUUID();
    await q(`INSERT INTO pm.project_invoices(id,project_id,invoice_number,amount,status,date,paid_date)
      VALUES ($1,$2,'INV-005',100,'paid','2026-12-01','2026-12-02')`, [paid, project]);
    await q("UPDATE pm.api_keys SET scopes=array_append(scopes,'invoices.manage') WHERE id=$1", [key]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      VALUES ($1,'invoices.manage','api','allow') ON CONFLICT DO NOTHING`, [agent]);
    const { PATCH } = await import('../src/app/api/v1/projects/[id]/invoices/[invoiceId]/route');
    const editPaid = (credential: string) => PATCH(new NextRequest(`http://localhost/api/v1/projects/${project}/invoices/${paid}`, {
      method: 'PATCH', headers: { 'x-api-key': credential, 'content-type': 'application/json' }, body: JSON.stringify({ status: 'draft' }),
    }), { params: Promise.resolve({ id: project, invoiceId: paid }) });
    assert.equal((await editPaid(secret)).status, 403);
    assert.deepEqual(await q('SELECT status FROM pm.project_invoices WHERE id=$1', [paid]), [{ status: 'paid' }]);
    const fourth = randomUUID();
    await q(`INSERT INTO pm.chat_messages(id,connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
      VALUES ($1,$2,'inbound','pending',$3::text,$3::text,$3::uuid,$4,'Another request',true)`, [fourth, app, person, agent]);
    const again = () => post(true, fourth, '2026-12-19');
    const proposed = await again();
    assert.equal(proposed.status, 202, JSON.stringify(proposed.json));
    const changed = { ...next, request_id: fourth, date: '2026-12-19' };
    await assert.rejects(check(changed, other), conflict);
    await assert.rejects(check({ ...changed, amount: 5, line_items: [{ description: 'Different', amount: 5 }] }), conflict);
    await q("UPDATE pm.assistant_preferences SET switches='{}' WHERE agent_id=$1", [agent]);
    await answerQuestion({ db: service, memberId: person, access, channel: 'app' }, proposed.json.data.approval_id, { choice: 'approve' });
    assert.deepEqual(await q("SELECT status FROM pm.agent_pending_writes WHERE question_id=$1", [proposed.json.data.approval_id]), [{ status: 'failed' }]);
    assert.equal((await post()).status, 403);
    await q(`UPDATE pm.assistant_preferences SET switches='{"read_billing":true,"draft_invoices":true,"edit_sales":true}' WHERE agent_id=$1`, [agent]);
    assert.equal((await again()).status, 409);
    assert.deepEqual(await q("SELECT id FROM pm.project_invoices WHERE date='2026-12-19'"), []);

    // A managed assistant has only project read on its own key. Choosing
    // invoice drafts authorizes one reviewed operation plus its dependency.
    const { readPersonalOptions, chooseFeature, decideFeature, reviewFeatures } = await import('../src/lib/api/assistant-management');
    const support = await import('../src/app/api/v1/agents/me/assistant-support/route');
    const managed = randomUUID(), principal = randomUUID(), managedKey = randomUUID(), host = randomUUID();
    const managedSecret = 'pk_live_' + randomUUID().replaceAll('-', '');
    await q("INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Alex','alex@example.test','owner')", [principal]);
    await q(`INSERT INTO pm.team_members(id,name,email,role,delegate_of,agent_profile,autonomy)
      VALUES ($1,'Managed','managed@example.test','agent',$2,'lean-assistant','autonomous')`, [managed, principal]);
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,ai_server)
      VALUES ($1,'Server','pk_live',$2,$3,'{agents.host}','scoped',true)`, [host, randomUUID(), person]);
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions,created_by_key_id)
      VALUES ($1,'Managed','pk_live',$2,$3,'{projects.read}','scoped',$4)`,
    [managedKey, createHash('sha256').update(managedSecret).digest('hex'), managed, host]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      VALUES ($1,'projects.read','api','allow') ON CONFLICT DO NOTHING`, [managed]);
    const me = await resolveMemberAccess(service, principal);
    assert.ok(me);
    const managedContext = { db: service, memberId: principal, access: me, channel: 'app' as const };
    const ask = async (date: string) => {
      const message = randomUUID();
      await q(`INSERT INTO pm.chat_messages(id,connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
        VALUES ($1,$2,'inbound','pending',$3::text,$3::text,$3::uuid,$4,'Please prepare a draft',true)`, [message, app, principal, managed]);
      return () => post(true, message, date, managedSecret);
    };
    const managedPost = await ask('2026-12-20');
    const getOptions = () => readPersonalOptions(service, me);
    const invoices = () => q('SELECT * FROM pm.project_invoices ORDER BY id');
    const previousInvoices = await invoices();
    const payments = () => q('SELECT * FROM pm.invoice_payments ORDER BY id');
    const previousPayments = await payments();
    assert.equal((await managedPost()).status, 403);
    assert.ok(!(await getOptions()).options.some(option => option.setting === 'draft_invoices'));
    const reported = await support.PUT(new NextRequest('http://localhost/api/v1/agents/me/assistant-support', {
      method: 'PUT', headers: { 'x-api-key': managedSecret, 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, actions: ['projects.read', 'invoices.read', 'invoices.draft', 'invoices.notices'] }),
    }), { params: Promise.resolve({}) });
    assert.equal(reported.status, 200);
    const options = await getOptions();
    assert.equal(options.adoption, false);
    assert.equal(options.options.find(option => option.setting === 'draft_invoices')?.action, 'enable');
    assert.equal((await managedPost()).status, 403, 'a support report cannot enable a missing grant');
    await chooseFeature(service, me, { agent_id: managed, setting: 'draft_invoices', action: 'enable', version: options.version });
    const hold = await managedPost();
    assert.equal(hold.status, 202, JSON.stringify(hold.json));
    assert.equal(hold.json.data.status, 'awaiting_approval');
    assert.equal(hold.json.data.risk_class, 4);
    assert.equal(hold.json.data.asked_to, principal);
    assert.equal((await editPaid(managedSecret)).status, 403);
    assert.deepEqual(await invoices(), previousInvoices);
    assert.deepEqual(await q('SELECT scopes FROM pm.api_keys WHERE id=$1', [managedKey]), [{ scopes: ['projects.read'] }]);
    assert.deepEqual(await q("SELECT permission_key FROM pm.team_member_permissions WHERE member_id=$1 AND permission_key LIKE 'invoices.%'", [managed]), []);
    await answerQuestion(managedContext, hold.json.data.approval_id, { choice: 'approve' });
    const madeDraft = (await managedPost()).json.data;
    assert.equal(madeDraft?.status, 'draft');
    assert.deepEqual(await q('SELECT id,status,created_by,paid_date FROM pm.project_invoices WHERE id=$1', [madeDraft.id]),
      [{ id: madeDraft.id, status: 'draft', created_by: managed, paid_date: null }]);
    assert.deepEqual(await q('SELECT * FROM pm.project_invoices WHERE id<>$1 ORDER BY id', [madeDraft.id]), previousInvoices);
    const queued = await ask('2026-12-21');
    const pending = await queued();
    assert.equal(pending.status, 202, JSON.stringify(pending.json));
    await q("UPDATE pm.assistant_key_support SET reported_at=now()-interval '49 hours' WHERE api_key_id=$1", [managedKey]);
    assert.equal((await queued()).status, 403, 'a pending draft needs a current support report');
    await q('UPDATE pm.assistant_key_support SET reported_at=now() WHERE api_key_id=$1', [managedKey]);
    await q("UPDATE pm.team_members SET role='member' WHERE id=$1", [principal]);
    assert.equal((await queued()).status, 403, 'the person must still be able to manage invoices');
    await q("UPDATE pm.team_members SET role='owner' WHERE id=$1", [principal]);
    assert.equal((await queued()).json.data?.approval_id, pending.json.data.approval_id);
    const permission = (await reviewFeatures(service, access)).requests.find(row => row.state === 'enabled' && row.setting === 'draft_invoices');
    assert.ok(permission);
    const beforeRevoke = await invoices();
    await decideFeature(service, access, { id: permission.id, decision: 'revoke' });
    assert.equal((await managedPost()).status, 403, 'even a successful idempotency receipt requires current authority');
    assert.equal((await queued()).status, 403);
    await answerQuestion(managedContext, pending.json.data.approval_id, { choice: 'approve' });
    assert.equal((await getQuestion(managedContext, pending.json.data.approval_id)).performed?.status, 'failed');
    assert.deepEqual(await invoices(), beforeRevoke);
    assert.deepEqual(await payments(), previousPayments);

    // Proposal edits use the same gates. Only new or still-unsent draft text can change.
    const lead = randomUUID();
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('sales','contacts')");
    await q("UPDATE pm.api_keys SET scopes=scopes||ARRAY['leads.manage','leads.read_all'] WHERE id=$1", [key]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest(ARRAY['leads.manage','leads.read_all']) AS scope ON CONFLICT DO NOTHING`, [agent]);
    await q("UPDATE pm.assistant_key_support SET actions=array_append(actions,'proposals.edit') WHERE api_key_id=$1", [key]);
    await q("INSERT INTO pm.leads(id,name) VALUES ($1,'Lead')", [lead]);
    const proposals = await import('../src/app/api/v1/leads/[id]/proposals/route');
    const proposal = await import('../src/app/api/v1/leads/[id]/proposals/[proposalId]/route');
    const editProposal = async (body: object, proposalId?: string, token?: string) => {
      const method = proposalId ? 'PATCH' : 'POST';
      const url = `http://localhost/api/v1/leads/${lead}/proposals` + (proposalId ? '/' + proposalId : '');
      const response = await (proposalId ? proposal.PATCH : proposals.POST)(new NextRequest(url, {
        method, headers: { 'x-api-key': secret, 'content-type': 'application/json', ...(token ? { 'x-act-for': token } : {}) },
        body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: lead, ...(proposalId && { proposalId }) }) });
      return { status: response.status, json: await response.json() };
    };
    const made = await editProposal({ title: 'Offer' });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    const offer = made.json.data.id;
    assert.equal((await editProposal({ description: 'New wording' }, offer)).status, 200);
    assert.equal((await editProposal({ title: 'Offer', estimated_value: 10 })).status, 403);
    for (const change of [{ status: 'draft' }, { sent_at: null }, { estimated_value: 50 }]) {
      assert.equal((await editProposal(change, offer)).status, 403);
    }
    await q("UPDATE pm.team_members SET autonomy='ask_all' WHERE id=$1", [agent]);
    const deferred = await editProposal({ title: 'Too late' }, offer);
    assert.equal(deferred.status, 202, JSON.stringify(deferred.json));
    await q("UPDATE pm.lead_proposals SET status='sent',sent_at=now() WHERE id=$1", [offer]);
    await answerQuestion({ db: service, memberId: person, access, channel: 'app' }, deferred.json.data.approval_id, { choice: 'approve' });
    assert.deepEqual(await q('SELECT title, description, status FROM pm.lead_proposals WHERE id=$1', [offer]),
      [{ title: 'Offer', description: 'New wording', status: 'sent' }]);
    assert.deepEqual(await q("SELECT status FROM pm.agent_pending_writes WHERE question_id=$1", [deferred.json.data.approval_id]), [{ status: 'failed' }]);
    // An old key can still hold agents.act_for. Neither that grant nor a
    // matching explicit delegation can turn a personal approval into a company one.
    await q("UPDATE pm.api_keys SET scopes=array_append(scopes,'agents.act_for') WHERE id=$1", [key]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      VALUES ($1,'agents.act_for','api','allow') ON CONFLICT DO NOTHING`, [agent]);
    const token = 'pd_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    const tokenId = randomUUID();
    await q(`INSERT INTO pm.delegation_tokens(id,token_hash,agent_id,principal_id,minted_via,expires_at)
      VALUES ($1,$2,$3,$4,'session',now()+interval '15 minutes')`, [tokenId, createHash('sha256').update(token).digest('hex'), agent, person]);
    const queue = async (title: string, explicit = false) => {
      const response = await editProposal({ title }, undefined, explicit ? token : undefined);
      assert.equal(response.status, 202, JSON.stringify(response.json));
      return response.json.data;
    };
    const lost = await queue('Lost permission');
    await q("UPDATE pm.api_keys SET scopes=array_remove(scopes,'leads.manage') WHERE id=$1", [key]);
    await answerQuestion(ctx, lost.approval_id, { choice: 'approve' });
    assert.equal((await getQuestion(ctx, lost.approval_id)).performed?.status, 'failed');
    await q("UPDATE pm.api_keys SET scopes=array_append(scopes,'leads.manage') WHERE id=$1", [key]);
    const standing = await queue('Personal');
    const explicit = await queue('Personal with token', true);
    const ambiguous = await queue('Old ambiguous request', true);
    await q('UPDATE pm.agent_pending_writes SET origin_personal=null WHERE id=$1', [ambiguous.pending_write_id]);
    const deniedDecision = async (id: string) => {
      await assert.rejects(answerQuestion(ctx, id, { choice: 'approve' }), denied);
      assert.deepEqual(await q('SELECT status FROM pm.questions WHERE id=$1', [id]), [{ status: 'open' }]);
    };
    await deniedDecision(ambiguous.approval_id);
    const newPerson = randomUUID();
    await q("INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Second','second@example.test','owner')", [newPerson]);
    await q("SELECT set_config('pm.delegate_change','on',false)");
    await q('UPDATE pm.team_members SET delegate_of=$2 WHERE id=$1', [agent, newPerson]);
    await deniedDecision(standing.approval_id);
    await q('UPDATE pm.team_members SET delegate_of=null WHERE id=$1', [agent]);
    // A normal rebind irrevocably revokes both. Model a legacy live grant
    // with fresh synthetic records to test the separate replay check.
    const legacyKey = randomUUID(), legacyToken = randomUUID();
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
      SELECT $1,'Legacy fixture','pk_live',$2,team_member_id,scopes,permissions FROM pm.api_keys WHERE id=$3`,
    [legacyKey, createHash('sha256').update(randomUUID()).digest('hex'), key]);
    await q(`INSERT INTO pm.delegation_tokens(id,token_hash,agent_id,principal_id,minted_via,expires_at)
      VALUES ($1,$2,$3,$4,'session',now()+interval '15 minutes')`, [legacyToken, createHash('sha256').update(randomUUID()).digest('hex'), agent, person]);
    await q(`UPDATE pm.agent_pending_writes SET api_key_id=$1,
      delegation_token_id=CASE WHEN delegation_token_id=$2 THEN $3::uuid ELSE delegation_token_id END
      WHERE id IN ($4,$5)`, [legacyKey, tokenId, legacyToken, standing.pending_write_id, explicit.pending_write_id]);
    const { performPendingWrite } = await import('../src/lib/api/autonomy');
    for (const proposal of [standing, explicit]) {
      await deniedDecision(proposal.approval_id);
      const deniedReplay = await performPendingWrite(service, proposal.pending_write_id);
      assert.equal(deniedReplay.outcome, 'failed');
      assert.equal(deniedReplay.error?.reason, 'principal_changed', JSON.stringify(deniedReplay));
    }
    assert.deepEqual(await q('SELECT title FROM pm.lead_proposals WHERE lead_id=$1', [lead]), [{ title: 'Offer' }]);
    console.log('Assistant invoice and proposal drafts passed');
  } finally { await server.close(); await db.close(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
