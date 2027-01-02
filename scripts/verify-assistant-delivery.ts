// Real approval and route handlers, local PostgREST, synthetic data and a recording mail transport.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import nodemailer, { type SendMailOptions } from 'nodemailer';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';
import { isSensitiveWrite, needsWriteReview } from '../src/lib/agent-write-preview';
import { assistantClientUpdate, assistantPortalUpdate } from '../src/lib/schemas/assistant-delivery';

async function main() {
  const person = randomUUID(), agent = randomUUID(), key = randomUUID(), project = randomUUID(), contact = randomUUID();
  const path = `/api/v1/projects/${project}/`;
  const target = { type: 'agent.write', details: { risk_class: 3, method: 'POST', path: path + 'client-notifications' } };
  // Both are read whole before Approve; only a personal delivery keeps its names out of the shared question.
  for (const personal of [false, true]) {
    const action = personal ? { ...target, details: { ...target.details, personal_delivery: true } } : target;
    assert.equal(needsWriteReview(action), true);
    assert.equal(isSensitiveWrite(action), personal);
  }
  for (const link of ['view at client.example.com/open', 'https://example.test/', 'javascript:run()', 'www.example.com', '/portal/token']) {
    assert.equal(assistantPortalUpdate.safeParse({ title: 'Update', content: link }).success, false, link);
    assert.equal(assistantClientUpdate.safeParse({ type: 'project_summary', contact_id: contact, recipient: 'a@example.test', summary: link }).success, false, link);
  }
  const db = await createFullSchemaDatabase();
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  const sent: SendMailOptions[] = [];
  const original = nodemailer.createTransport;
  nodemailer.createTransport = (() => ({
    async sendMail(options: SendMailOptions) { sent.push(options); return { messageId: 'synthetic' }; },
  })) as unknown as typeof original;
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
    NEXT_PUBLIC_APP_URL: 'http://localhost', APP_ENCRYPTION_KEY: 'e'.repeat(64) });
  try {
    const { encrypt } = await import('../src/lib/email/crypto');
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    const scopes = ['projects.read', 'contacts.read', 'communications.manage', 'portal.manage'];
    const actions = ['projects.read', 'contacts.read', 'communications.send', 'portal.publish'];
    const recipient = 'client@example.test';
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','inbox','portal','contacts','billing','time')");
    await q("INSERT INTO pm.team_members(id,name,email,role) VALUES ($1,'Owner','owner@example.test','owner')", [person]);
    await q("INSERT INTO pm.team_members(id,name,email,role,delegate_of,autonomy) VALUES ($1,'Assistant','helper@example.test','agent',$2,'autonomous')", [agent, person]);
    await q("INSERT INTO pm.projects(id,name,budget_type,budget_value) VALUES ($1,'Print project','amount',75000)", [project]);
    await q("INSERT INTO pm.contacts(id,name,email) VALUES ($1,'Buyer',$2)", [contact, recipient]);
    await q("INSERT INTO pm.project_contacts(project_id,contact_id,is_primary_client) VALUES ($1,$2,true)", [project, contact]);
    await q("INSERT INTO pm.portal_settings(project_id,enabled,show_updates,token) VALUES ($1,true,true,'private-example-link')", [project]);
    await q(`INSERT INTO pm.smtp_accounts(label,host,username,encrypted_password,from_name,from_email,is_default)
      VALUES ('Fixture','localhost','test',$1,'Fixture','pm@example.test',true)`, [encrypt('fixture')]);
    await q(`INSERT INTO pm.api_keys(id,name,key_prefix,key_hash,team_member_id,scopes,permissions)
      VALUES ($1,'Assistant','pk_live',$2,$3,$4,'scoped')`, [key, createHash('sha256').update(secret).digest('hex'), agent, scopes]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    await q('INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions) VALUES ($1,$2,$3,$4)', [key, agent, person, actions]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches)
      VALUES ($1,$2,'{"read_work":true,"read_clients":true,"send_updates":true,"publish_portal":true}')`, [agent, person]);

    const mail = await import('../src/app/api/v1/projects/[id]/client-notifications/route');
    const portal = await import('../src/app/api/v1/projects/[id]/portal/updates/route');
    const { answerQuestion, getQuestion } = await import('../src/lib/api/questions');
    const { pendingReviews } = await import('../src/lib/api/write-reviews');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const service = (await import('../src/lib/api/supabase-service')).getServiceClient();
    const access = await resolveMemberAccess(service, person);
    assert.ok(access);
    const ctx = { db: service, memberId: person, access, channel: 'app' as const };
    const post = async (body: object, publish = false) => {
      const route = publish ? portal : mail;
      const response = await route.POST(new NextRequest('http://localhost' + path + (publish ? 'portal/updates' : 'client-notifications'), {
        method: 'POST', headers: { 'x-api-key': secret, 'content-type': 'application/json' }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ id: project }) });
      return { status: response.status, json: await response.json() };
    };
    const waiting = async (body: object, publish = false) => {
      const response = await post(body, publish);
      assert.equal(response.status, 202, JSON.stringify(response.json));
      assert.equal(response.json.data.status, 'awaiting_approval');
      const id = response.json.data.approval_id;
      const question = await getQuestion(ctx, id);
      assert.doesNotMatch(JSON.stringify(question.action), /client@example.test|Print project|private-example-link|Proofs ready/);
      const review = (await pendingReviews(ctx, [question])).get(id);
      assert.ok(review && !review.blocked, JSON.stringify(review));
      const text = JSON.stringify(review.rows);
      assert.ok(text.includes('Print project') && !text.includes('private-example-link'), text);
      return { id, text, write: response.json.data.pending_write_id };
    };
    const approve = async (id: string, status: 'done' | 'failed') => {
      await answerQuestion(ctx, id, { choice: 'approve' });
      assert.deepEqual(await q('SELECT status FROM pm.agent_pending_writes WHERE question_id=$1', [id]), [{ status }]);
      const { performed } = await getQuestion(ctx, id);
      assert.ok(performed);
      assert.equal(performed.type, 'agent.write');
      assert.equal(performed.status, status);
      assert.equal(performed.result.outcome, status);
      return performed.result;
    };
    const email = { type: 'project_summary', summary: 'Proofs ready for review.', contact_id: contact, recipient };
    const update = { title: 'Printing', content: 'Proofs delivered.', update_type: 'milestone' };
    for (const body of [{ type: 'portal_welcome' }, { type: 'project_summary' }, { ...email, recipient: 'other@example.test' },
      { ...email, summary: 'https://example.test/portal/private-example-link' }]) assert.ok((await post(body)).status >= 400);
    const chatCannotApprove = (id: string) => assert.rejects(
      answerQuestion({ ...ctx, via: 'chat' }, id, { choice: 'approve' }),
      { statusCode: 403, details: { reason: 'review_in_app' } },
    );
    const first = await waiting(email);
    await chatCannotApprove(first.id);
    assert.ok(first.text.includes(recipient) && first.text.includes(email.summary));
    assert.equal(sent.length, 0);
    await q("UPDATE pm.contacts SET email='replacement@example.test' WHERE id=$1", [contact]);
    await approve(first.id, 'failed');
    await q("UPDATE pm.contacts SET email=$2 WHERE id=$1", [contact, recipient]);
    const second = await waiting({ ...email, summary: 'Approved proofs.' });
    await q("UPDATE pm.workspace_modules SET enabled=false WHERE module_id='inbox'");
    await approve(second.id, 'failed');
    assert.equal(sent.length, 0);
    // Portal publication is independent of Inbox. Visibility is checked again on approval.
    const hidden = await waiting(update, true);
    await chatCannotApprove(hidden.id);
    assert.ok(hidden.text.includes(update.title) && hidden.text.includes(update.content));
    await q('UPDATE pm.portal_settings SET show_updates=false WHERE project_id=$1', [project]);
    await approve(hidden.id, 'failed');
    assert.deepEqual(await q('SELECT id FROM pm.portal_updates'), []);
    await q('UPDATE pm.portal_settings SET show_updates=true WHERE project_id=$1', [project]);
    const revoked = await waiting({ ...update, title: 'Revoked' }, true);
    await q("UPDATE pm.assistant_preferences SET switches=switches - 'publish_portal' WHERE agent_id=$1", [agent]);
    await approve(revoked.id, 'failed');
    assert.deepEqual(await q('SELECT id FROM pm.portal_updates'), []);
    await q(`UPDATE pm.assistant_preferences SET switches=switches || '{"publish_portal":true}' WHERE agent_id=$1`, [agent]);
    const visible = await waiting({ ...update, title: 'Published' }, true);
    const postReceipt = await approve(visible.id, 'done');
    assert.equal(postReceipt.pending_write_id, visible.write);
    assert.equal(postReceipt.status, 201);
    assert.equal((postReceipt.data as { id: string }).id, visible.write);
    assert.deepEqual(await q('SELECT id, title FROM pm.portal_updates'), [{ id: visible.write, title: 'Published' }]);
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='inbox'");
    const summary = 'Final proofs approved.';
    const send = await waiting({ ...email, summary });
    const mailReceipt = await approve(send.id, 'done');
    assert.equal(mailReceipt.pending_write_id, send.write);
    assert.equal(mailReceipt.status, 200);
    assert.deepEqual(mailReceipt.data, { sent: true, type: 'project_summary' });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, recipient);
    assert.equal(sent[0].text, summary);
    assert.ok(!sent[0].cc && !sent[0].bcc && !sent[0].attachments);
    assert.doesNotMatch(JSON.stringify(sent[0]), /private-example-link|75,?000|balance|last payment/i);
    assert.deepEqual(await q("SELECT id, status, rendered_text FROM pm.client_communications"), [{ id: send.write, status: 'sent', rendered_text: summary }]);
    console.log('Reviewed personal client sends and portal publications passed');
  } finally {
    nodemailer.createTransport = original;
    await server.close();
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
