/**
 * Files in in-app chat (lib/chat/app-files.ts), through the real v1 routes
 * (withApi, supabase-js, a fake PostgREST over PGlite, storage in memory):
 * - Ana uploads to a signed link and sends files to her assistant; the app
 *   reads each back, takes its type from its bytes (a program renamed
 *   photo.png stays a document; an SVG is never an image) and keeps it at
 *   {member}/{upload_id}. Text may be empty with files.
 * - Her assistant fetches the bytes through the ordinary attachment route
 *   (200); another agent gets 404. Ana opens her own file through her route;
 *   Ben gets 404. Her thread signs the app's files (one storage call) and
 *   never puts a signed link into what an agent reads.
 * - Limits: 21 MB (413), 11 files (422), the same file twice; a retry with
 *   the same client_id is the same message and claims nothing again.
 * - A name like "><img onerror>.png never reaches a header as markup.
 * - Deletion: retention, a person's removal and an upload never sent queue
 *   paths; the drain removes them from storage, and never a file a message
 *   still holds.
 *
 *   npm run -s test:chat-files
 */
import { createHash, randomUUID } from 'node:crypto';
import type { PGlite } from '@electric-sql/pglite';
import { NextRequest } from 'next/server';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';
import { FakeStorage } from './inbound-email-fixtures';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose; headers: Headers; bytes: Buffer };

const APP_KEY = 'e'.repeat(64);
const BUCKET = 'pm-chat-files';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('a tiny png body')]);
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
const EXE = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(64, 0x90), Buffer.from([0, 0, 0])]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>');

async function seed(db: PGlite) {
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => (await db.query<T>(sql, params)).rows;
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  const member = async (name: string, role: string) => {
    const user = randomUUID();
    await q("INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES ($1, $2, jsonb_build_object('display_name', $3::text))", [user, `${name.toLowerCase()}@example.com`, name]);
    return (await q<{ id: string }>('UPDATE pm.team_members SET role = $2 WHERE auth_user_id = $1 RETURNING id', [user, role]))[0].id;
  };
  await member('Olivia', 'owner');
  await q("INSERT INTO pm.business_settings (business_name) SELECT 'Acme' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
  await q('UPDATE pm.business_settings SET assistants_enabled = true');
  const ana = await member('Ana', 'member');
  const ben = await member('Ben', 'member');
  const assistant = async (name: string, email: string, person: string) =>
    (await q<{ id: string }>("INSERT INTO pm.team_members (name, email, role, delegate_of, assistant_template) VALUES ($1, $2, 'agent', $3, 'personal-assistant') RETURNING id", [name, email, person]))[0].id;
  const nova = await assistant('Nova', 'nova@example.com', ana);
  const bix = await assistant('Bix', 'bix@example.com', ben);
  const key = async (memberId: string, scopes: string[]) => {
    const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
    await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
      VALUES ('Key', 'pk_live', $1, $2, $3, 'scoped')`, [createHash('sha256').update(secret).digest('hex'), memberId, scopes]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [memberId, scopes]);
    return secret;
  };
  const scopes = ['notifications.manage_own'];
  const keys = { ana: await key(ana, [...scopes, 'team.read']), ben: await key(ben, scopes), nova: await key(nova, scopes), bix: await key(bix, scopes) };
  return { q, ana, ben, nova, bix, keys };
}

async function main() {
  const db = await createFullSchemaDatabase();
  const storage = new FakeStorage();
  const server = await startFakePostgrest(db, { handle: storage.handler });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', APP_ENCRYPTION_KEY: APP_KEY,
    NEXT_PUBLIC_APP_URL: 'https://pm.example.com',
  });
  const s = await seed(db);

  try {
    const uploadRoute = await import('../src/app/api/v1/chat/app/uploads/route');
    const sendRoute = await import('../src/app/api/v1/chat/app/messages/route');
    const threadRoute = await import('../src/app/api/v1/chat/app/conversations/[id]/route');
    const personFileRoute = await import('../src/app/api/v1/chat/app/messages/[id]/files/[n]/route');
    const agentFileRoute = await import('../src/app/api/v1/chat/messages/[id]/attachments/[n]/route');
    const messageRoute = await import('../src/app/api/v1/chat/messages/[id]/route');
    const { sniffFile, drainChatFileDeletions } = await import('../src/lib/chat/app-files');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');

    const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, apiKey: string,
      options: { body?: unknown; params?: Record<string, string> } = {}): Promise<Answer> => {
      const response = await handler(new NextRequest(`http://localhost${path}`, {
        method, headers: { 'x-api-key': apiKey, 'content-type': 'application/json' },
        ...(method === 'GET' ? {} : { body: JSON.stringify(options.body ?? {}) }),
      }), { params: Promise.resolve(options.params ?? {}) } as never);
      const bytes = Buffer.from(await response.arrayBuffer());
      let body: Loose = null;
      try { body = JSON.parse(bytes.toString()); } catch { body = null; }
      return { status: response.status, body, headers: response.headers, bytes };
    };
    const reason = (answer: Answer) => answer.body?.error?.details?.reason;
    const upload = async (apiKey: string, bytes: Buffer, type = 'application/octet-stream') => {
      const link = await call(uploadRoute.POST, 'POST', '/api/v1/chat/app/uploads', apiKey);
      const put = await fetch(String(link.body?.data?.upload_url), { method: 'PUT', headers: { 'content-type': type }, body: new Uint8Array(bytes) });
      return { link, put: put.status, id: String(link.body?.data?.upload_id) };
    };
    const send = (apiKey: string, body: unknown) => call(sendRoute.POST, 'POST', '/api/v1/chat/app/messages', apiKey, { body });
    const objects = () => [...storage.objects.keys()].filter((key) => key.startsWith(`${BUCKET}/`));

    // ── What a file is, from its bytes ───────────────────────────────────
    check('sniff: a PNG is a photo', sniffFile(PNG, 'x.bin').kind === 'photo' && sniffFile(PNG, 'x.bin').mime_type === 'image/png');
    check('sniff: a program renamed photo.png stays a document', sniffFile(EXE, 'photo.png').kind === 'document' && sniffFile(EXE, 'photo.png').mime_type === 'application/octet-stream', sniffFile(EXE, 'photo.png'));
    check('sniff: an SVG is markup, never a photo', sniffFile(SVG, 'logo.png').mime_type === 'image/svg+xml' && sniffFile(SVG, 'logo.png').kind === 'document', sniffFile(SVG, 'logo.png'));
    check('sniff: HTML pretending to be text is HTML', sniffFile(Buffer.from('<!DOCTYPE html><p>hi'), 'notes.txt').mime_type === 'text/html');
    check('sniff: CSV text by its name, a docx by its zip and name', sniffFile(Buffer.from('a,b\n1,2\n'), 'x.csv').mime_type === 'text/csv'
      && sniffFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'plan.docx').mime_type.includes('wordprocessingml')
      && sniffFile(Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]), 'plan.png').mime_type === 'application/zip');

    // ── Upload and send ──────────────────────────────────────────────────
    const photo = await upload(s.keys.ana, PNG, 'image/png');
    check('upload: a signed link in Ana\'s own incoming folder', photo.link.status === 201 && photo.put === 200
      && storage.objects.has(`${BUCKET}/${s.ana}/incoming/${photo.id}`) && photo.link.body?.data?.max_bytes === 20 * 1024 * 1024, photo.link.body);
    const fake = await upload(s.keys.ana, EXE, 'image/png');
    const pdf = await upload(s.keys.ana, PDF, 'application/pdf');
    const sent = await send(s.keys.ana, { agent_id: s.nova, text: '', client_id: 'files-0001', files: [
      { upload_id: photo.id, name: 'Pasted image.png' }, { upload_id: fake.id, name: 'photo.png' }, { upload_id: pdf.id, name: 'brief.pdf' },
    ] });
    const messageId = String(sent.body?.data?.message?.id);
    const [row] = await s.q('SELECT text, attachments FROM pm.chat_messages WHERE id = $1', [messageId]);
    const stored = (row?.attachments ?? []) as Loose[];
    check('send: no words with three files is a message', sent.status === 201 && row?.text === '' && stored.length === 3, sent.body);
    const openUploads = await s.q('SELECT path FROM pm.chat_file_deletions WHERE path LIKE $1 AND claimed_at IS NULL', [`${s.ana}/incoming/%`]);
    const linkRows = await s.q("SELECT path FROM pm.chat_file_deletions WHERE path LIKE $1 AND claimed_at IS NOT NULL AND queued_at <= now() + interval '3 hours'", [`${s.ana}/incoming/%`]);
    check('send: sent uploads no longer count as open uploads, but stay queued until their links run out', openUploads.length === 0 && linkRows.length === 3, { openUploads, linkRows });
    check('send: each file is stored at {member}/{upload_id}, out of incoming', stored[0]?.ref === `app:${s.ana}/${photo.id}`
      && storage.objects.has(`${BUCKET}/${s.ana}/${photo.id}`) && !storage.objects.has(`${BUCKET}/${s.ana}/incoming/${photo.id}`), stored);
    check('send: the renamed program is a document the browser downloads', stored[1]?.kind === 'document' && stored[1]?.mime_type === 'application/octet-stream'
      && storage.objects.get(`${BUCKET}/${s.ana}/${fake.id}`)?.contentType === 'application/octet-stream', stored[1]);
    check('send: the photo and the PDF keep their own types', stored[0]?.kind === 'photo' && stored[0]?.mime_type === 'image/png' && stored[2]?.mime_type === 'application/pdf' && stored[2]?.size === PDF.length, stored);
    const empty = await send(s.keys.ana, { agent_id: s.nova, text: '  ' });
    check('send: no words and no files is refused (422)', empty.status === 422, empty.body);

    // ── Agents read it as any chat file ──────────────────────────────────
    const read = await call(messageRoute.GET, 'GET', `/api/v1/chat/messages/${messageId}`, s.keys.nova, { params: { id: messageId } });
    const readText = JSON.stringify(read.body);
    check('agent: lists three attachments with type and size, never the ref or a signed link', read.status === 200 && read.body?.data?.attachments?.length === 3
      && read.body.data.attachments[0].mime_type === 'image/png' && !readText.includes('app:') && !readText.includes('token=signed'), read.body?.data?.attachments);
    const { chatMessagePayload } = await import('../src/lib/chat/messages');
    const payload = await chatMessagePayload(getServiceClient(), messageId);
    const feed = await s.q("SELECT data FROM pm.event_feed WHERE agent_id = $1 AND subject_id = $2 AND event_type = 'chat.message'", [s.nova, messageId]);
    const outward = JSON.stringify([payload, feed]);
    check('agent: chat.message says it has three files, with no ref or link in the webhook or the feed', payload.has_attachments === true && payload.attachment_count === 3
      && feed.length === 1 && !outward.includes('app:') && !outward.includes('token='), payload);
    const fetched = await call(agentFileRoute.GET, 'GET', `/api/v1/chat/messages/${messageId}/attachments/0`, s.keys.nova, { params: { id: messageId, n: '0' } });
    check('agent: its own assistant fetches the bytes (200)', fetched.status === 200 && fetched.bytes.equals(PNG) && fetched.headers.get('content-type') === 'image/png', { status: fetched.status, body: fetched.body });
    const stranger = await call(agentFileRoute.GET, 'GET', `/api/v1/chat/messages/${messageId}/attachments/0`, s.keys.bix, { params: { id: messageId, n: '0' } });
    check('agent: another agent gets 404', stranger.status === 404, stranger.status);

    // ── The person's own reads ───────────────────────────────────────────
    const own = await call(personFileRoute.GET, 'GET', `/api/v1/chat/app/messages/${messageId}/files/2`, s.keys.ana, { params: { id: messageId, n: '2' } });
    check('person: Ana downloads her PDF with its name', own.status === 200 && own.bytes.equals(PDF) && /filename="brief\.pdf"/.test(own.headers.get('content-disposition') ?? ''), { status: own.status, cd: own.headers.get('content-disposition') });
    const notBens = await call(personFileRoute.GET, 'GET', `/api/v1/chat/app/messages/${messageId}/files/2`, s.keys.ben, { params: { id: messageId, n: '2' } });
    check('person: Ben gets 404 on Ana\'s message', notBens.status === 404, notBens.status);
    const asAgent = await call(personFileRoute.GET, 'GET', `/api/v1/chat/app/messages/${messageId}/files/2`, s.keys.nova, { params: { id: messageId, n: '2' } });
    check('person: an agent\'s key is refused (403 people_only)', asAgent.status === 403 && reason(asAgent) === 'people_only', asAgent.body);
    const signsBefore = storage.signCalls;
    const thread = await call(threadRoute.GET, 'GET', `/api/v1/chat/app/conversations/${s.nova}`, s.keys.ana, { params: { id: s.nova } });
    const files = (thread.body?.data?.messages ?? []).find((m: Loose) => m.id === messageId)?.attachments ?? [];
    check('thread: each file with index, type, size and a signed link, in one storage call', thread.status === 200 && files.length === 3
      && files.every((f: Loose, i: number) => f.index === i && typeof f.url === 'string' && f.url.includes('token=signed')) && files[0].size === PNG.length
      && storage.signCalls === signsBefore + 1, { files, calls: storage.signCalls - signsBefore });

    // ── Unsafe names and markup ──────────────────────────────────────────
    const svg = await upload(s.keys.ana, SVG, 'image/svg+xml');
    const nasty = '"><img src=x onerror=alert(1)>.png';
    const svgSent = await send(s.keys.ana, { agent_id: s.nova, text: 'logo', files: [{ upload_id: svg.id, name: nasty }] });
    const svgId = String(svgSent.body?.data?.message?.id);
    const svgFile = await call(agentFileRoute.GET, 'GET', `/api/v1/chat/messages/${svgId}/attachments/0`, s.keys.nova, { params: { id: svgId, n: '0' } });
    const cd = svgFile.headers.get('content-disposition') ?? '';
    check('markup: an SVG with a script is a download of bytes, stored and served as one', svgSent.status === 201 && svgFile.status === 200
      && svgFile.headers.get('content-type') === 'application/octet-stream' && svgFile.headers.get('x-content-type-options') === 'nosniff'
      && storage.objects.get(`${BUCKET}/${s.ana}/${svg.id}`)?.contentType === 'application/octet-stream', { status: svgFile.status, type: svgFile.headers.get('content-type') });
    check('markup: the name "><img onerror>.png never breaks out of the header', cd.startsWith('attachment; filename="') && !/filename="[^"]*"[^;]*</.test(cd)
      && (cd.match(/"/g) ?? []).length === 2, cd);

    // ── At most 50 uploads wait at once, until sent or drained (a day) ──
    await s.q(`INSERT INTO pm.chat_file_deletions (path, queued_at) SELECT $1 || '/incoming/' || gen_random_uuid(), now() + interval '20 hours' FROM generate_series(1, 50)`, [s.ben]);
    const capped = await call(uploadRoute.POST, 'POST', '/api/v1/chat/app/uploads', s.keys.ben);
    check('cap: 50 unsent uploads from hours ago still wait, so a 51st is refused (429 too_many_uploads)', capped.status === 429 && reason(capped) === 'too_many_uploads', capped.body);
    await s.q("UPDATE pm.chat_file_deletions SET claimed_at = now() WHERE path LIKE $1", [`${s.ben}/incoming/%`]);
    const freed = await call(uploadRoute.POST, 'POST', '/api/v1/chat/app/uploads', s.keys.ben);
    check('cap: sent ones no longer count', freed.status === 201, freed.body);

    // ── Try again with the same files ────────────────────────────────────
    const again = await send(s.keys.ana, { agent_id: s.nova, text: '', retry_of: svgId });
    const [againRow] = await s.q('SELECT attachments FROM pm.chat_messages WHERE id = $1', [again.body?.data?.message?.id ?? null]);
    check('try again: a files-only message goes again holding the same stored file', again.status === 201 && again.body?.data?.message?.id !== svgId
      && againRow?.attachments?.[0]?.ref === `app:${s.ana}/${svg.id}` && again.body.data.message.attachments?.length === 1, again.body);
    const notHers = await send(s.keys.ben, { agent_id: s.bix, text: '', retry_of: svgId });
    check('try again: someone else\'s message reads as missing', notHers.status === 404, notHers.body);
    const both = await send(s.keys.ana, { agent_id: s.nova, text: 'x', retry_of: svgId, files: [{ upload_id: randomUUID(), name: 'a.png' }] });
    check('try again: files and retry_of together are refused', both.status === 422, both.body);

    // ── Limits ───────────────────────────────────────────────────────────
    const big = await upload(s.keys.ana, Buffer.concat([PNG, Buffer.alloc(21 * 1024 * 1024)]), 'image/png');
    const tooBig = await send(s.keys.ana, { agent_id: s.nova, text: 'big', files: [{ upload_id: big.id, name: 'big.png' }] });
    check('limits: a 21 MB file is refused (413) and its upload removed', tooBig.status === 413 && reason(tooBig) === 'file_too_large'
      && !storage.objects.has(`${BUCKET}/${s.ana}/incoming/${big.id}`), tooBig.body);
    const eleven = Array.from({ length: 11 }, () => ({ upload_id: randomUUID(), name: 'a.png' }));
    const tooMany = await send(s.keys.ana, { agent_id: s.nova, text: 'many', files: eleven });
    check('limits: 11 files are refused (422)', tooMany.status === 422, tooMany.body);
    const twice = await upload(s.keys.ana, PNG, 'image/png');
    const same = await send(s.keys.ana, { agent_id: s.nova, text: 'twice', files: [{ upload_id: twice.id, name: 'a.png' }, { upload_id: twice.id, name: 'b.png' }] });
    check('limits: the same upload twice in a message is refused', same.status === 400, same.body);
    const benTakes = await send(s.keys.ben, { agent_id: s.bix, text: 'mine now', files: [{ upload_id: twice.id, name: 'a.png' }] });
    check('limits: Ben cannot send Ana\'s upload (409 upload_missing: it is not in his folder)', benTakes.status === 409 && reason(benTakes) === 'upload_missing', benTakes.body);
    const reused = await send(s.keys.ana, { agent_id: s.nova, text: 'again', files: [{ upload_id: photo.id, name: 'again.png' }] });
    check('limits: a file already sent is not sent again by its upload id (409 upload_used)', reused.status === 409 && reason(reused) === 'upload_used', reused.body);
    // The signed link still works for two hours: new bytes put to it never replace the sent file.
    const rePut = await fetch(String(photo.link.body?.data?.upload_url), { method: 'PUT', headers: { 'content-type': 'image/png' }, body: new Uint8Array(PDF) });
    const overwrite = await send(s.keys.ana, { agent_id: s.nova, text: 'swap', files: [{ upload_id: photo.id, name: 'swap.png' }] });
    check('reused link: bytes put again are refused (409 upload_used) and removed; the sent file keeps its bytes', rePut.status === 200 && overwrite.status === 409
      && reason(overwrite) === 'upload_used' && storage.objects.get(`${BUCKET}/${s.ana}/${photo.id}`)?.bytes.equals(PNG) === true
      && !storage.objects.has(`${BUCKET}/${s.ana}/incoming/${photo.id}`)
      && (await s.q('SELECT 1 FROM pm.chat_file_deletions WHERE path = $1', [`${s.ana}/incoming/${photo.id}`])).length === 1, { rePut: rePut.status, overwrite: overwrite.body });

    // ── Retry ────────────────────────────────────────────────────────────
    const before = objects().length;
    const retry = await send(s.keys.ana, { agent_id: s.nova, text: '', client_id: 'files-0001', files: [
      { upload_id: photo.id, name: 'Pasted image.png' }, { upload_id: fake.id, name: 'photo.png' }, { upload_id: pdf.id, name: 'brief.pdf' },
    ] });
    const count = await s.q("SELECT count(*)::int AS n FROM pm.chat_messages WHERE member_id = $1 AND dedupe_key = $2", [s.ana, `app:c:${s.ana}:files-0001`]);
    check('retry: the same client_id is the same message, nothing claimed or stored again', retry.status === 201 && retry.body?.data?.message?.id === messageId
      && count[0].n === 1 && objects().length === before, { status: retry.status, n: count[0]?.n, objects: objects().length - before });
    // A first try that stored its files and then failed before the message was recorded: the retry takes them as they are.
    const half = await upload(s.keys.ana, PDF, 'application/pdf');
    const service = getServiceClient();
    storage.objects.set(`${BUCKET}/${s.ana}/${half.id}`, { bytes: PDF, contentType: 'application/pdf' });
    storage.objects.delete(`${BUCKET}/${s.ana}/incoming/${half.id}`);
    const resumed = await send(s.keys.ana, { agent_id: s.nova, text: 'resumed', client_id: 'files-0002', files: [{ upload_id: half.id, name: 'brief.pdf' }] });
    check('retry: a file stored by a try that failed before recording is taken as it is', resumed.status === 201 && resumed.body?.data?.message?.attachments?.[0]?.mime_type === 'application/pdf', resumed.body);

    // ── Files with refs and a quote, in one send ─────────────────────────
    const withAll = await upload(s.keys.ana, PDF, 'application/pdf');
    const all = await send(s.keys.ana, { agent_id: s.nova, text: '> Here are the files\n\nAnd one more for Ben', client_id: 'files-0003',
      refs: [{ kind: 'person', id: s.ben }], quote_of: messageId, files: [{ upload_id: withAll.id, name: 'extra.pdf' }] });
    const allView = all.body?.data?.message;
    check('together: a quote, an @-mention and a file go in one message', all.status === 201 && allView?.quote_of === messageId
      && allView?.refs?.[0]?.id === s.ben && allView?.attachments?.length === 1 && allView.attachments[0].mime_type === 'application/pdf', all.body);
    const compose = await import('../src/lib/chat/compose');
    const store = new Map<string, string>();
    const memory = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); }, removeItem: (k: string) => { store.delete(k); } };
    compose.writeDraft(memory, 'd', { text: '', refs: [], files: 2 });
    check('drafts: only how many files there were, never the files', store.get('d') === JSON.stringify({ text: '', refs: [], files: 2 })
      && compose.readDraft(memory, 'd')?.files === 2, store.get('d'));

    // ── Deletion ─────────────────────────────────────────────────────────
    const unsent = await upload(s.keys.ana, PNG, 'image/png');
    // The day has passed for every queued row: an unsent upload goes, a claimed file a message holds stays.
    await s.q("UPDATE pm.chat_file_deletions SET queued_at = now() - interval '1 minute'");
    const firstDrain = await drainChatFileDeletions(service);
    check('drain: an upload never sent is removed; files messages hold stay, out of the queue', firstDrain.outcome === 'complete'
      && !storage.objects.has(`${BUCKET}/${s.ana}/incoming/${unsent.id}`) && storage.objects.has(`${BUCKET}/${s.ana}/${photo.id}`)
      && storage.objects.has(`${BUCKET}/${s.ana}/${half.id}`)
      && (await s.q('SELECT count(*)::int AS n FROM pm.chat_file_deletions'))[0].n === 0, { firstDrain, objects: objects() });

    await s.q('UPDATE pm.business_settings SET chat_retention_days = 7');
    await s.q("UPDATE pm.chat_messages SET created_at = now() - interval '30 days', status = 'replied' WHERE id = $1", [messageId]);
    await s.q('SELECT pm.apply_chat_attachment_retention()');
    const queued = await s.q<{ path: string }>('SELECT path FROM pm.chat_file_deletions ORDER BY path');
    check('retention: forgetting a message\'s files queues its three paths', queued.length === 3 && queued.every((q) => q.path.startsWith(`${s.ana}/`)), queued);
    const drained = await drainChatFileDeletions(service);
    check('retention: the drain removes them from storage and clears the queue', drained.removed === 3 && !storage.objects.has(`${BUCKET}/${s.ana}/${photo.id}`)
      && !storage.objects.has(`${BUCKET}/${s.ana}/${pdf.id}`) && storage.objects.has(`${BUCKET}/${s.ana}/${svg.id}`)
      && (await s.q('SELECT count(*)::int AS n FROM pm.chat_file_deletions'))[0].n === 0, { drained, objects: objects() });

    // A file removed from storage while a message still names it: the retry says so too.
    storage.objects.delete(`${BUCKET}/${s.ana}/${svg.id}`);
    const lostOne = await send(s.keys.ana, { agent_id: s.nova, text: 'logo again', retry_of: svgId });
    check('try again: a file no longer stored is not silently dropped (409 files_gone)', lostOne.status === 409 && reason(lostOne) === 'files_gone', lostOne.body);
    const goneRetry = await send(s.keys.ana, { agent_id: s.nova, text: 'Here they are again', retry_of: messageId });
    check('try again: once a file is gone, it says to attach them again (409 files_gone), nothing recorded', goneRetry.status === 409 && reason(goneRetry) === 'files_gone'
      && goneRetry.body?.error?.message === 'Attach the files again to retry', goneRetry.body);

    const benFile = await upload(s.keys.ben, PNG, 'image/png');
    const benSent = await send(s.keys.ben, { agent_id: s.bix, text: 'from Ben', files: [{ upload_id: benFile.id, name: 'b.png' }] });
    // People are never hard-deleted today; this is what ON DELETE SET NULL on member_id would do if one ever were.
    await s.q('UPDATE pm.chat_messages SET member_id = NULL WHERE member_id = $1', [s.ben]);
    const left = await s.q('SELECT member_id, attachments FROM pm.chat_messages WHERE id = $1', [benSent.body?.data?.message?.id]);
    const benQueued = await s.q('SELECT path FROM pm.chat_file_deletions WHERE path = $1', [`${s.ben}/${benFile.id}`]);
    check('person deleted: their files leave the message and are queued', benSent.status === 201 && left[0]?.member_id === null && left[0]?.attachments === null
      && benQueued.length === 1, { benSent: benSent.status, left, benQueued });
    await drainChatFileDeletions(service);
    check('person deleted: the drain removes them', !storage.objects.has(`${BUCKET}/${s.ben}/${benFile.id}`), objects());
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`chat-files: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`chat-files: all ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
