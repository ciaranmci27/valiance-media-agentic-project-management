// Real private conversation, PM permissions, approval and replay on a disposable database.
// Only the isolated storage adapter supplies bytes. No external provider or agent is called.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import sharp from 'sharp';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

async function verify() {
  const db = await createFullSchemaDatabase();
  let image = await sharp({ create: { width: 16, height: 12, channels: 3, background: '#117766' } }).png().withMetadata().toBuffer();
  const original = image;
  const uploads = new Map<string, Buffer>();
  let duringFetch: (() => Promise<void>) | undefined;
  const server = await startFakePostgrest(db, {
    keepAliveTimeout: 0,
    handle: async (req, res, url) => {
      if (!url.pathname.startsWith('/storage/')) return false;
      if (req.method === 'POST') {
        const parts: Buffer[] = [];
        for await (const part of req) parts.push(part);
        if (uploads.has(url.pathname)) res.writeHead(409);
        else uploads.set(url.pathname, Buffer.concat(parts));
        res.end(JSON.stringify({ Key: url.pathname, Id: randomUUID() }));
      } else {
        await duringFetch?.();
        res.end(uploads.get(url.pathname) ?? image);
      }
      return true;
    },
  });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key',
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test', NEXT_PUBLIC_APP_URL: 'http://localhost' });
  // Lose only the acknowledgement of an actual, committed photo transaction.
  const send = globalThis.fetch;
  let dropPhotoReply = false;
  globalThis.fetch = async (...args) => {
    const response = await send(...args);
    if (dropPhotoReply && response.ok && response.url === server.url + '/rest/v1/rpc/save_assistant_photo') {
      dropPhotoReply = false;
      await response.arrayBuffer();
      return Response.json({ message: 'Lost acknowledgement' }, { status: 503 });
    }
    return response;
  };
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    const create = async (sql: string, args: unknown[] = []) => ((await q(sql + ' RETURNING id', args))[0] as { id: string }).id;
    await q("SELECT set_config('request.jwt.claim.role','service_role',false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q("UPDATE pm.business_settings SET assistants_enabled=true");
    const person = await create("INSERT INTO pm.team_members(name,email,role) VALUES ('Pat','pat@example.test','owner')");
    const agent = await create("INSERT INTO pm.team_members(name,email,role,delegate_of,autonomy) VALUES ('Ari','ari@example.test','agent',$1,'autonomous')", [person]);
    const scopes = ['projects.read', 'tasks.read', 'notifications.manage_own', 'files.read', 'files.upload'];
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
    const key = await create(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes)
      VALUES ('Fixture','pk_live',$1,$2,$3)`, [createHash('sha256').update(secret).digest('hex'), agent, scopes]);
    const actions = ['tasks.read', 'projects.read', 'chat.attachments.read', 'files.read', 'files.upload'];
    await q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime)
      VALUES ($1,$2,$3,$4,'stock')`, [key, agent, person, actions]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches)
      VALUES ($1,$2,'{"read_work":true,"read_attachments":true,"share_files":true}')`, [agent, person]);
    const project = await create("INSERT INTO pm.projects(name) VALUES ('Atlas')");
    const task = await create("INSERT INTO pm.tasks(project_id,title) VALUES ($1,'Fix header')", [project]);
    const app = await create("INSERT INTO pm.chat_connections(provider,display_name,credentials) VALUES ('app','App','')");
    const link = await create("INSERT INTO pm.member_identities(member_id,provider,external_id,verified_at,verified_method) VALUES ($1,'telegram','42',now()-interval '1 day','link')", [person]);
    const tg = await create("INSERT INTO pm.chat_connections(provider,display_name,credentials) VALUES ('telegram','Demo','pm1:fixture')");
    const message = (age: number, provider = app) => create(`INSERT INTO pm.chat_messages
      (connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct,attachments,created_at,identity_id)
      VALUES ($1,'inbound',$2,$3,$3,$4,$5,'Share the screenshot',$6,$7,now()-$8::int*interval '1 minute',$9)`,
      [provider, age ? 'replied' : 'pending', provider === app ? person : '42', person, agent, provider === app ? true : null,
        JSON.stringify([{ kind: 'document', name: 'private.png', ref: provider === app ? 'app:' + person + '/' + randomUUID() : 'fake',
          mime_type: 'image/png', size: image.length }]), age, provider === app ? null : link]);
    const old = await message(6);
    const source = await message(5);
    for (let i = 4; i > 0; --i) await message(i);
    const request = await message(0);
    const second = { kind: 'photo', name: 'detail.jpg', ref: 'app:' + person + '/' + randomUUID(), mime_type: 'image/jpeg' };
    await q('UPDATE pm.chat_messages SET attachments=attachments || $1::jsonb WHERE id=$2', [JSON.stringify([second]), source]);
    const telegram = await message(0, tg);
    const dbClient = (await import('../src/lib/api/supabase-service')).getServiceClient();
    const { requirePrivateSource } = await import('../src/lib/api/assistant-chat-source');
    const earlier = (id: string) => requirePrivateSource(dbClient, agent, person, request, id);
    await earlier(source);
    await earlier(request);
    await assert.rejects(earlier(old));
    await assert.rejects(earlier(telegram));
    await requirePrivateSource(dbClient, agent, person, telegram, telegram);
    await q('UPDATE pm.member_identities SET verified_at=null,verified_method=null WHERE id=$1', [link]);
    await assert.rejects(requirePrivateSource(dbClient, agent, person, telegram, telegram));
    const { POST } = await import('../src/app/api/v1/chat/messages/[id]/attachments/[n]/share/route');
    const { answerQuestion, getQuestion } = await import('../src/lib/api/questions');
    const access = await (await import('../src/lib/api/access')).resolveMemberAccess(dbClient, person);
    assert.ok(access);
    const ctx = { db: dbClient, access, memberId: person, channel: 'app' as const };
    const post = async (to: object, from = source, header = request, requestId = request, slot = 0) => {
      const reply = await POST(new NextRequest('http://localhost/api/v1/chat/messages/' + from + '/attachments/' + slot + '/share', {
        method: 'POST', headers: { 'x-api-key': secret, 'content-type': 'application/json', 'X-PM-Chat-Message-Id': header,
          'Idempotency-Key': [requestId, from, slot, Object.values(to)[0]].join(':') },
        body: JSON.stringify({ request_id: requestId, ...to }),
      }), { params: Promise.resolve({ id: from, n: String(slot) }) });
      return { status: reply.status, json: await reply.json() };
    };
    const target = { task_id: task };
    const review = async (to: object, from = source, slot = 0) => {
      const held = await post(to, from, request, request, slot);
      assert.equal(held.status, 202, JSON.stringify(held));
      const details = held.json.data;
      assert.equal(details.asked_to, person);
      const view = await getQuestion(ctx, details.approval_id);
      const { pendingReviews } = await import('../src/lib/api/write-reviews');
      view.write_review = (await pendingReviews(ctx, [view])).get(view.id);
      assert.ok(!view.write_review?.blocked);
      assert.deepEqual(view.write_review?.photo, { message: from, index: slot });
      assert.match(JSON.stringify(view.write_review), /Atlas/);
      assert.match(JSON.stringify(view.write_review), /access/);
      assert.doesNotMatch(JSON.stringify(view), /app:|private\.png|storage\/v1/);
      return details;
    };
    assert.equal((await post(target, source, telegram)).status, 403);
    assert.ok((await post(target, old)).status >= 400);
    assert.ok((await post(target, telegram)).status >= 400);
    for (const extra of [{ url: 'https://example.test' }, { project_id: project }, { proof: {} }]) {
      assert.ok((await post({ ...target, ...extra })).status >= 400);
    }
    image = Buffer.from('<svg/>');
    assert.ok((await post(target)).status >= 400);
    image = original;
    // An unreported key can have legacy file grants. It cannot start a new private transfer.
    await q('DELETE FROM pm.assistant_key_support WHERE api_key_id=$1', [key]);
    assert.equal((await post(target)).status, 403, 'unreported connection');
    assert.deepEqual(await q('SELECT id FROM pm.agent_pending_writes'), []);
    await q(`INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions,runtime)
      VALUES ($1,$2,$3,$4,'stock')`, [key, agent, person, actions]);
    const first = await review(target);
    assert.equal((await post(target)).json.data.approval_id, first.approval_id);
    assert.equal(uploads.size, 0);
    assert.deepEqual(await q('SELECT id FROM pm.task_files'), []);
    const answer = (id: string) => answerQuestion(ctx, id, { choice: 'approve' });
    const answered = await answer(first.approval_id);
    assert.equal(answered.performed?.status, 'done', JSON.stringify(answered.performed));
    const receipt = async (item: typeof first) => {
      const { GET } = await import('../src/app/api/v1/agents/me/assistant-receipts/[id]/route');
      const url = 'http://localhost/api/v1/agents/me/assistant-receipts/' + item.approval_id + '?request_id=' + request + '&pending_write_id=' + item.pending_write_id;
      const response = await GET(new NextRequest(url, { headers: { 'x-api-key': secret } }), { params: Promise.resolve({ id: item.approval_id }) });
      return { status: response.status, json: await response.json() };
    };
    const saved = await receipt(first);
    assert.equal(saved.json.data?.status, 'done', JSON.stringify(saved));
    const file = saved.json.data.result;
    assert.deepEqual(file, { id: file.id, task_id: task, project_id: project, status: 'attached' });
    assert.deepEqual(await q('SELECT id,task_id FROM pm.task_files'), [{ id: file.id, task_id: task }]);
    const uploaded = Array.from(uploads.values())[0];
    assert.ok(uploaded && !uploaded.equals(original));
    assert.equal((await sharp(uploaded).metadata()).exif, undefined);
    assert.ok((await post(target)).status < 400);
    assert.equal(uploads.size, 1);
    const sha = createHash('sha256').update(uploaded).digest('hex');
    await q('UPDATE pm.agent_pending_writes SET shared_photo_sha=$1 WHERE id=$2', ['0'.repeat(64), first.pending_write_id]);
    assert.ok((await receipt(first)).status >= 400, 'contradictory receipt');
    await q('UPDATE pm.agent_pending_writes SET shared_photo_sha=$1 WHERE id=$2', [sha, first.pending_write_id]);
    image = await sharp(original).negate().jpeg().toBuffer();
    const next = await review(target, source, 1);
    assert.notEqual(next.approval_id, first.approval_id);
    assert.notEqual(next.pending_write_id, first.pending_write_id);
    dropPhotoReply = true;
    const recovered = await answer(next.approval_id).catch(() => null);
    assert.equal(dropPhotoReply, false);
    const recovery = {
      answer: recovered?.performed?.status ?? 'threw',
      question: (await getQuestion(ctx, next.approval_id)).status,
      receipt: (await receipt(next)).json.data?.status,
    };
    // A save can outlive either status record. A subsequent decline or expiry
    // does not remove a file that was already shared.
    await q("UPDATE pm.agent_pending_writes SET result=null, status='pending', decided_at=null, performed_at=null WHERE id=$1", [first.pending_write_id]);
    await q(`UPDATE pm.questions SET status='open',performed=null,answer_choice=null,answered_by=null,
      answered_at=null,decided_via=null WHERE id=$1`, [first.approval_id]);
    const reopened = (await receipt(first)).json.data?.status;
    await q("UPDATE pm.questions SET status='answered',answer_choice='reject',answered_by=$1,answered_at=now(),decided_via='app' WHERE id=$2", [person, first.approval_id]);
    const declined = (await receipt(first)).json.data?.status;
    await q("UPDATE pm.agent_pending_writes SET status='expired' WHERE id=$1", [first.pending_write_id]);
    await q("UPDATE pm.questions SET status='expired',answer_choice=null,answered_by=null,answered_at=null,decided_via=null WHERE id=$1", [first.approval_id]);
    const expired = (await receipt(first)).json.data?.status;
    await q("UPDATE pm.tasks SET title='Corrected heading' WHERE id=$1", [task]);
    await q("UPDATE pm.projects SET name='Atlas renamed' WHERE id=$1", [project]);
    const renamed = (await receipt(next)).json.data?.result?.id ?? 'unverified';
    const uppercase = await post({ project_id: project }, request.toUpperCase());
    const files = await q('SELECT id FROM pm.task_files WHERE id <> $1', [file.id]) as { id: string }[];
    assert.equal(files.length, 1);
    assert.deepEqual({ recovery, reopened, declined, expired, renamed, uppercase: uppercase.status }, {
      recovery: { answer: 'done', question: 'answered', receipt: 'done' },
      reopened: 'done', declined: 'done', expired: 'done', renamed: files[0].id, uppercase: 400,
    });
    const secondFile = await receipt(next);
    assert.equal(secondFile.json.data?.status, 'done', JSON.stringify(secondFile));
    assert.notEqual(secondFile.json.data.result.id, file.id);
    assert.ok((await post(target, source, request, request, 1)).status < 400);
    assert.equal((await q('SELECT id FROM pm.task_files WHERE task_id=$1', [task])).length, 2);
    assert.equal(uploads.size, 2);
    image = original;
    const toProject = await review({ project_id: project }, request);
    await answer(toProject.approval_id);
    const projectFile = await receipt(toProject);
    assert.equal(projectFile.json.data?.status, 'done', JSON.stringify(projectFile));
    assert.deepEqual(await q('SELECT entity_id,visibility FROM pm.entity_files'), [{ entity_id: project, visibility: 'internal' }]);
    // A follow-up private turn can check the three original decisions without
    // exposing file contents, record names or any inferred approval outcome.
    const { GET: detail } = await import('../src/app/api/v1/chat/messages/[id]/route');
    const references = async (id: string) => {
      const response = await detail(new NextRequest('http://localhost/api/v1/chat/messages/' + id,
        { headers: { 'x-api-key': secret } }), { params: Promise.resolve({ id }) });
      assert.equal(response.status, 200);
      return (await response.json()).data.assistant_receipts;
    };
    assert.equal(await references(request), undefined);
    const after = await message(0);
    const reference = (item: typeof first, task_id?: string) => ({
      id: item.approval_id, request_id: request, pending_write_id: item.pending_write_id,
      action: 'attach_chat_file', project_id: project, ...(task_id ? { task_id } : {}),
    });
    assert.deepEqual(await references(after), [reference(toProject), reference(next, task), reference(first, task)]);
    await q("UPDATE pm.chat_messages SET dedupe_key='app:pilot:control' WHERE id=$1", [after]);
    assert.equal(await references(after), undefined, 'no history in a pilot');
    await q("UPDATE pm.chat_messages SET dedupe_key=null WHERE id=$1", [after]);
    await q("UPDATE pm.api_keys SET scopes=array_remove(scopes,'files.upload') WHERE id=$1", [key]);
    assert.equal(await references(after), undefined, 'lost permission');
    await q('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2', [scopes, key]);
    await q("UPDATE pm.task_files SET deleted_at=now(),deleted_by=$1 WHERE id=$2", [person, file.id]);
    const missing = await receipt(first);
    assert.equal(missing.status, 409);
    assert.match(missing.json.error.message, /Do not retry/);
    const another = await create("INSERT INTO pm.tasks(project_id,title) VALUES ($1,'New work')", [project]);
    const changed = await review({ task_id: another });
    await q("UPDATE pm.tasks SET title='Different task' WHERE id=$1", [another]);
    await assert.rejects(answer(changed.approval_id));
    assert.deepEqual(await q('SELECT id FROM pm.task_files WHERE task_id=$1', [another]), []);
    const revoked = await review({ task_id: another }, request);
    duringFetch = async () => {
      duringFetch = undefined;
      await q('UPDATE pm.api_keys SET paused_at=now() WHERE id=$1', [key]);
    };
    try { await answer(revoked.approval_id); } catch { /* A refused replay may reject before recording an outcome. */ }
    assert.equal(duringFetch, undefined);
    assert.deepEqual(await q('SELECT id FROM pm.task_files WHERE task_id=$1', [another]), []);
    assert.deepEqual(await q('SELECT id FROM pm.project_invoices'), []);
    console.log('Verified private files, source history, consent, destination, replay, receipts and revocation.');
  } finally {
    globalThis.fetch = send;
    await server.close();
    await db.close();
  }
}
verify().catch(error => { console.error(error); process.exitCode = 1; });
