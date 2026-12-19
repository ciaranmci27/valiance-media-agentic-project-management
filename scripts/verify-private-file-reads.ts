// Real v1 handlers and a synthetic PM database. The only Storage is this local stand-in.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';

const hash = (bytes: string | Buffer) => createHash('sha256').update(bytes).digest('hex');

async function main() {
  const db = await createFullSchemaDatabase();
  const reads: string[] = [];
  const text = Buffer.from('Meeting notes');
  let content = text;
  let redirect = false;
  let onDownload: (() => Promise<unknown>) | undefined;
  const server = await startFakePostgrest(db, {
    keepAliveTimeout: 0,
    handle: async (_request, response, url) => {
      if (!url.pathname.startsWith('/storage/')) return false;
      reads.push(url.pathname);
      await onDownload?.();
      if (redirect) response.writeHead(302, { location: '/storage/redirected' });
      response.end(content);
      return true;
    },
  });
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => ((await q(sql + ' RETURNING id', args))[0] as { id: string }).id;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','inbox')");
    const person = await id("INSERT INTO pm.team_members(name,email,role) VALUES ('Pat','pat@example.test','member')");
    const agent = await id("INSERT INTO pm.team_members(name,email,role,delegate_of) VALUES ('Helper','helper@example.test','agent',$1)", [person]);
    const scopes = ['projects.read', 'tasks.read', 'files.read', 'inbound_email.read', 'inbound_email.triage'];
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    const issue = async (member: string) => {
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      const key = await id(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions)
        VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')`, [hash(secret), member, scopes]);
      return { key, secret };
    };
    const personal = await issue(agent), human = await issue(person);
    const inbox = await id("INSERT INTO pm.inboxes(name,address,owner_member_id) VALUES ('Work','work@example.test',$1)", [person]);
    const second = await id("INSERT INTO pm.inboxes(name,address,owner_member_id) VALUES ('Other','other@example.test',$1)", [person]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches,inbox_ids,inbox_person_id)
      VALUES ($1,$2,'{"read_work":true,"sort_inbox":true}',$3,$2)`, [agent, person, [inbox, second]]);
    await q('INSERT INTO pm.inbox_access(inbox_id,member_id) VALUES ($1,$2),($3,$2) ON CONFLICT DO NOTHING', [inbox, agent, second]);
    const connection = await id("INSERT INTO pm.chat_connections(provider,display_name,credentials) VALUES ('app','App','')");
    const request = await id(`INSERT INTO pm.chat_messages(connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
      VALUES ($1,'inbound','pending',$2::text,$2::text,$2::uuid,$3,'Read these files',true)`, [connection, person, agent]);
    const project = await id("INSERT INTO pm.projects(name) VALUES ('Work')");
    await q('INSERT INTO pm.project_members(project_id,member_id) VALUES ($1,$2)', [project, person]);
    const task = await id("INSERT INTO pm.tasks(project_id,title) VALUES ($1,'Notes')", [project]);
    const other = await id("INSERT INTO pm.tasks(project_id,title) VALUES ($1,'Other')", [project]);
    const upload = async (bytes: Buffer, mime: string, size = bytes.length) => id(
      `INSERT INTO pm.task_files(task_id,kind,name,mime_type,file_size,sha256,storage_path)
       VALUES ($1,'upload','File',$2,$3,$4,$5)`, [task, mime, size, hash(bytes), project + '/' + hash(bytes)]);
    const file = await upload(text, 'text/plain');
    const thread = await id("INSERT INTO pm.conversations(inbox_id,subject_normalized,channel,last_message_at) VALUES ($1,'Notes','email',now())", [inbox]);
    const mail = () => id(`INSERT INTO pm.messages(inbox_id,thread_id,channel,status,provider,provider_email_id,internet_message_id,received_at,subject,kind)
      VALUES ($1,$2,'email','new','test',$3,$3,now(),'Notes','person')`, [inbox, thread, randomUUID()]);
    const message = await mail(), reply = await mail();
    const copy = randomUUID(), path = inbox + '/files/' + copy;
    await q('INSERT INTO pm.files(id,inbox_id,sha256,size_bytes,storage_path,stored_at) VALUES ($1,$2,$3,$4,$5,now())',
      [copy, inbox, hash(text), text.length, path]);
    const attachment = await id(`INSERT INTO pm.attachments(message_id,position,filename,content_type,size_bytes,sha256,storage_path,file_id,uploaded_at)
      VALUES ($1,0,'notes.txt','text/plain',$2,$3,$4,$5,now())`, [message, text.length, hash(text), path, copy]);
    const linked = await id(`INSERT INTO pm.task_files(task_id,kind,name,email_attachment_id) VALUES ($1,'email_attachment','Notes',$2)`, [task, attachment]);
    const taskRoute = await import('../src/app/api/v1/tasks/[id]/files/[fileId]/content/route');
    const mailRoute = await import('../src/app/api/v1/inbox/messages/[id]/attachments/[aid]/content/route');
    const req = (route: string, chat = request, key = personal.secret) => new NextRequest('http://localhost/api/v1/' + route, {
      headers: { 'x-api-key': key, ...(chat ? { 'x-pm-chat-message-id': chat } : {}) },
    });
    const read = (fileId = file, id = task, chat = request, key = personal.secret) =>
      taskRoute.GET(req(`tasks/${id}/files/${fileId}/content`, chat, key), { params: Promise.resolve({ id, fileId }) });
    const email = (id = message, aid = attachment) =>
      mailRoute.GET(req(`inbox/messages/${id}/attachments/${aid}/content`), { params: Promise.resolve({ id, aid }) });
    const success = async (response: Response, object: string, mime = 'text/plain') => {
      if (response.status !== 200) assert.fail('Expected content, received ' + response.status + ' ' + await response.text());
      assert.equal(reads.at(-1), '/storage/v1/object/' + object);
      assert.equal(response.headers.get('content-type'), mime);
      assert.equal(response.headers.get('content-length'), String(content.length));
      assert.match(response.headers.get('content-disposition') ?? '', /^attachment/);
      assert.match(response.headers.get('cache-control') ?? '', /no-store/);
      assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(response.headers.get('location'), null);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), content);
    };
    const denied = async (response: Response, ...statuses: number[]) => {
      assert.ok(statuses.includes(response.status), `Got ${response.status} instead of ${statuses.join('/')}`);
      assert.doesNotMatch(await response.text(), /Meeting notes|storage\/v1|redirected/);
    };
    await success(await read(), `pm-task-files/${project}/${hash(text)}`);
    await success(await email(), 'pm-inbound-email/' + path);
    await success(await read(linked), 'pm-inbound-email/' + path);
    const entityPath = `project/${project}/1734800000000-notes.txt`;
    const entityUrl = server.url + '/storage/v1/object/public/pm-entity-files/' + entityPath;
    const entity = await id(`INSERT INTO pm.entity_files(entity_type,entity_id,name,file_url,file_size,mime_type)
      VALUES ('project',$1,'Notes',$2,$3,'text/plain')`, [project, entityUrl, text.length]);
    const projectFile = await id(`INSERT INTO pm.task_files(task_id,kind,name,entity_file_id) VALUES ($1,'project_file','Notes',$2)`, [task, entity]);
    await success(await read(projectFile), 'pm-entity-files/' + entityPath);
    const legacy = randomUUID(), legacyPath = inbox + '/' + message + '/' + legacy;
    await q(`INSERT INTO pm.attachments(id,message_id,position,filename,content_type,size_bytes,sha256,storage_path,uploaded_at)
      VALUES ($1,$2,1,'legacy.txt','text/plain',$3,$4,$5,now())`, [legacy, message, text.length, hash(text), legacyPath]);
    await success(await email(message, legacy), 'pm-inbound-email/' + legacyPath);
    const before = reads.length;
    await denied(await read(file, other), 404);
    await denied(await read(file, task, ''), 400, 403);
    await denied(await read(file, task, request, human.secret), 403);
    // Even a valid explicit delegation back to the same person is not a direct request.
    await q("UPDATE pm.api_keys SET scopes=array_append(scopes,'agents.act_for') WHERE id=$1", [personal.key]);
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      VALUES ($1,'agents.act_for','api','allow') ON CONFLICT DO NOTHING`, [agent]);
    const token = 'pd_' + randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
    await q(`INSERT INTO pm.delegation_tokens(token_hash,agent_id,principal_id,minted_via,expires_at)
      VALUES ($1,$2,$3,'session',now()+interval '15 minutes')`, [hash(token), agent, person]);
    const explicit = req(`tasks/${task}/files/${file}/content`);
    explicit.headers.set('x-act-for', token);
    await denied(await taskRoute.GET(explicit, { params: Promise.resolve({ id: task, fileId: file }) }), 403);
    await q('UPDATE pm.chat_messages SET is_direct=false WHERE id=$1', [request]);
    await denied(await read(), 403, 404);
    await q('UPDATE pm.chat_messages SET is_direct=true WHERE id=$1', [request]);
    await denied(await email(reply), 404);
    await q("UPDATE pm.messages SET subject='Your verification code is 173832' WHERE id=$1", [reply]);
    await denied(await email(), 404);
    await denied(await read(linked), 404);
    await q("UPDATE pm.messages SET subject='Notes' WHERE id=$1", [reply]);
    await q("UPDATE pm.inboxes SET agent_readable_types='{pdf}' WHERE id=$1", [inbox]);
    await denied(await read(linked), 403);
    await q("UPDATE pm.inboxes SET agent_readable_types='{text}' WHERE id=$1", [inbox]);
    await q('UPDATE pm.assistant_preferences SET inbox_ids=$1 WHERE agent_id=$2', [[second], agent]);
    await denied(await email(), 404);
    await denied(await read(linked), 404);
    await q('UPDATE pm.assistant_preferences SET inbox_ids=$1 WHERE agent_id=$2', [[inbox, second], agent]);
    await q('UPDATE pm.attachments SET storage_path=$1 WHERE id=$2', [second + '/files/' + copy, attachment]);
    await denied(await email(), 404);
    await q('UPDATE pm.attachments SET storage_path=$1 WHERE id=$2', [path, attachment]);
    await q('UPDATE pm.files SET deleting_at=now() WHERE id=$1', [copy]);
    await denied(await email(), 404);
    await q('UPDATE pm.files SET deleting_at=null WHERE id=$1', [copy]);
    await q("UPDATE pm.messages SET status='receiving' WHERE id=$1", [message]);
    await denied(await read(linked), 404);
    await q("UPDATE pm.messages SET status='new' WHERE id=$1", [message]);
    await q('UPDATE pm.task_files SET storage_path=$1 WHERE id=$2', [project + '/other/' + hash(text), file]);
    await denied(await read(), 404);
    await q('UPDATE pm.task_files SET storage_path=$1 WHERE id=$2', [project + '/' + hash(text), file]);
    for (const url of [entityUrl.replace(server.url, 'https://example.invalid'), entityUrl.replace(project, randomUUID()), entityUrl + '%2Fother', entityUrl + '?token=unused']) {
      await q('UPDATE pm.entity_files SET file_url=$1 WHERE id=$2', [url, entity]);
      await denied(await read(projectFile), 404);
    }
    const link = await id("INSERT INTO pm.task_files(task_id,kind,name,url) VALUES ($1,'link','Outside','https://example.invalid')", [task]);
    await denied(await read(link), 404, 415);
    await denied(await read(await upload(Buffer.from('<svg/>'), 'image/svg+xml')), 415);
    await denied(await read(await upload(Buffer.from('large'), 'text/plain', 8 * 1024 * 1024 + 1)), 413);
    await q("UPDATE pm.workspace_modules SET enabled=false WHERE module_id='inbox'");
    await denied(await read(linked), 403);
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id='inbox'");
    await q("UPDATE pm.api_keys SET scopes=array_remove(scopes,'inbound_email.read') WHERE id=$1", [personal.key]);
    await denied(await read(linked), 403);
    await q('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2', [scopes, personal.key]);
    await q("UPDATE pm.api_keys SET scopes=array_remove(scopes,'files.read') WHERE id=$1", [personal.key]);
    await denied(await email(), 403);
    await denied(await read(), 403);
    await q('UPDATE pm.api_keys SET scopes=$1 WHERE id=$2', [scopes, personal.key]);
    assert.equal(reads.length, before, 'Denied access or bad metadata must stop before touching storage');
    redirect = true;
    await denied(await read(), 502);
    assert.equal(reads.length, before + 1, 'No redirects or retries');
    redirect = false;
    content = Buffer.from('Changed notes');
    await denied(await read(), 409, 502);
    content = Buffer.alloc(text.length + 1);
    await denied(await read(), 409, 413, 502);
    content = Buffer.from('<html>Not a PDF</html>');
    await denied(await read(await upload(content, 'application/pdf')), 415);
    content = Buffer.from('%PDF-1.7\n%%EOF\n');
    await success(await read(await upload(content, 'application/pdf')), `pm-task-files/${project}/${hash(content)}`, 'application/pdf');
    content = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
    await success(await read(await upload(content, 'image/png')), `pm-task-files/${project}/${hash(content)}`, 'image/png');
    for (const unsafe of [Buffer.from('<svg/> '), Buffer.from([0xc3, 0x28]), Buffer.from([0x41, 0, 0x42])]) {
      content = unsafe;
      await denied(await read(await upload(content, 'text/plain')), 415);
    }
    content = text;
    onDownload = () => q('UPDATE pm.chat_messages SET stop_requested_at=now() WHERE id=$1', [request]);
    await denied(await read(), 404, 403);
    await q('UPDATE pm.chat_messages SET stop_requested_at=null WHERE id=$1', [request]);
    onDownload = () => q('DELETE FROM pm.inbox_access WHERE member_id=$1 AND inbox_id=$2', [agent, inbox]);
    await denied(await read(linked), 404, 403);
    onDownload = () => q('DELETE FROM pm.project_members WHERE member_id=$1 AND project_id=$2', [person, project]);
    await denied(await read(), 404, 403);
    onDownload = undefined;
    await denied(await read(), 404);
    console.log('Private file reads passed with isolated task, project, inbox and storage fixtures.');
  } finally {
    await server.close();
    await db.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
