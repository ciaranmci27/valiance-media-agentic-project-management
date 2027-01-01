/**
 * A personal assistant's invoice requests from end to end on synthetic data:
 * a Telegram album arrives as one request, every line keeps the type it was
 * asked for, a wrong request can be withdrawn and a wrong draft corrected.
 *
 *   npm run -s test:assistant-invoice-lines
 */
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import { startFakePostgrest } from './fake-postgrest';
import { createFullSchemaDatabase } from './full-schema-db';
import { settle } from './lib/after-work';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Line = { description: string; amount: number; item_type?: string };
type Held = { approval_id: string; pending_write_id: string };

const MIGRATION = '20261222230000_assistant_invoice_lines.sql';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const file = (path: string) => readFileSync(join(__dirname, '../supabase', path), 'utf8');
  assert.ok(file('schema.sql').includes(file(`migrations/${MIGRATION}`).trim()), 'schema.sql mirrors the migration');
  const db = await createFullSchemaDatabase();
  // It must be safe to run again.
  await db.exec(file(`migrations/${MIGRATION}`));
  const server = await startFakePostgrest(db, { keepAliveTimeout: 0 });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_APP_URL: 'http://localhost', APP_ENCRYPTION_KEY: 'e'.repeat(64),
  });
  try {
    const q = async (sql: string, args: unknown[] = []) => (await db.query<Loose>(sql, args)).rows;
    const id = async (sql: string, args: unknown[] = []) => (await q(sql + ' RETURNING id', args))[0].id as string;
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    await q("INSERT INTO pm.business_settings(business_name) SELECT 'Example' WHERE NOT EXISTS (SELECT 1 FROM pm.business_settings)");
    await q('UPDATE pm.business_settings SET assistants_enabled=true');
    await q("UPDATE pm.workspace_modules SET enabled=true WHERE module_id IN ('agents','time','billing')");
    const person = await id("INSERT INTO pm.team_members(name,email,role) VALUES ('Pat','pat@example.test','owner')");
    const agent = await id("INSERT INTO pm.team_members(name,email,role,delegate_of) VALUES ('Helper','helper@example.test','agent',$1)", [person]);
    const project = await id("INSERT INTO pm.projects(name) VALUES ('Design')");
    const scopes = ['projects.read', 'invoices.read', 'invoices.draft', 'notifications.manage_own'];
    await q(`INSERT INTO pm.team_member_permissions(member_id,permission_key,access_channel,effect)
      SELECT $1,scope,'api','allow' FROM unnest($2::text[]) AS scope ON CONFLICT DO NOTHING`, [agent, scopes]);
    await q(`INSERT INTO pm.assistant_preferences(agent_id,updated_by,switches) VALUES ($1,$2,'{"read_billing":true,"draft_invoices":true}')`, [agent, person]);
    const issue = async () => {
      const secret = 'pk_live_' + randomUUID().replaceAll('-', '');
      const key = await id(`INSERT INTO pm.api_keys(name,key_prefix,key_hash,team_member_id,scopes,permissions) VALUES ('Fixture','pk_live',$1,$2,$3,'scoped')`,
        [createHash('sha256').update(secret).digest('hex'), agent, scopes]);
      await q('INSERT INTO pm.assistant_key_support(api_key_id,agent_id,person_id,actions) VALUES ($1,$2,$3,$4)', [key, agent, person, ['invoices.read', 'invoices.draft']]);
      return secret;
    };
    const secret = await issue(), sibling = await issue();

    // ── A Telegram album is one request ─────────────────────────────────
    const { sealCredentials } = await import('../src/lib/chat/connections');
    const { albumTiming, deliverHeldChat } = await import('../src/lib/chat/inbound');
    const { chatHttp } = await import('../src/lib/chat/providers/adapter');
    // Nothing leaves this machine.
    chatHttp.fetch = async () => Response.json({ ok: true, result: { message_id: 1 } });
    const inbound = await import('../src/app/api/chat/inbound/[id]/route');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const service = getServiceClient();
    const telegram = randomUUID();
    await q("INSERT INTO pm.chat_connections(id,provider,display_name,credentials) VALUES ($1,'telegram','Test',$2)",
      [telegram, sealCredentials(telegram, { bot_token: '1:fixture', secret_token: 'hook' })]);
    await q("INSERT INTO pm.member_identities(member_id,provider,external_id,verified_at,verified_method) VALUES ($1,'telegram','42',now(),'link')", [person]);
    let update = 100;
    const say = async (fields: object, updateId = ++update, messageId = updateId) => {
      const response = await inbound.POST(new Request(`http://localhost/api/chat/inbound/${telegram}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-telegram-bot-api-secret-token': 'hook' },
        body: JSON.stringify({ update_id: updateId, message: { message_id: messageId, from: { id: 42 }, chat: { id: 42, type: 'private' }, ...fields } }),
      }), { params: Promise.resolve({ id: telegram }) });
      const body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body as Loose;
    };
    const photo = (ref: string, album?: string, caption?: string) => ({ photo: [{ file_id: ref, file_size: 900, width: 9, height: 9 }], ...(album && { media_group_id: album }), ...(caption && { caption }) });
    const heard = () => q("SELECT id,status,text,attachments FROM pm.chat_messages WHERE direction='inbound' ORDER BY created_at,id");
    const refs = (row: Loose) => row.attachments.map((entry: Loose) => entry.ref);

    // The app's own wait for more photos ends when this test says so: on a busy
    // machine a photo takes longer to come in than any short wait, and is then late.
    albumTiming.waitMs = 3_600_000;
    const timer = globalThis.setTimeout;
    const waits: { over: () => void; at: number }[] = [];
    globalThis.setTimeout = ((work: () => void, ms = 0, ...more: []) => (ms > albumTiming.waitMs ? waits.push({ over: work, at: Date.now() + ms }) : timer(work, ms, ...more))) as unknown as typeof setTimeout;
    // The second photo first: they are kept in the order they were sent.
    const late = ++update;
    const second = await say(photo('PARKING', 'album-1'), late + 1); update = late + 1;
    const first = await say(photo('LUNCH', 'album-1', 'Reimbursement invoice for these'), late);
    assert.equal(first.id, second.id);
    let [message, ...others] = await heard();
    assert.deepEqual(others, []);
    assert.equal(message.status, 'unrouted', 'held while more photos may come');
    assert.equal(await deliverHeldChat(service, agent), 0, 'a poll in between leaves it alone');
    assert.equal((await say(photo('LUNCH', 'album-1', 'Reimbursement invoice for these'), late)).status, 'duplicate', 'a retried photo is not added twice');
    globalThis.setTimeout = timer;
    assert.equal(waits.length, 2, 'every photo waits its own turn');
    const [{ album_until: heldUntil }] = await q('SELECT album_until FROM pm.chat_messages WHERE id=$1', [first.id]);
    assert.ok(new Date(heldUntil).getTime() <= waits[1].at, 'the last photo\'s wait ends after the time the album is held');
    await q("UPDATE pm.chat_messages SET album_until=now()-interval '1 second' WHERE id=$1", [first.id]);
    for (const { over } of waits) over();
    await settle();
    [message, ...others] = await heard();
    assert.deepEqual(others, []);
    assert.ok(['pending', 'notified'].includes(message.status), message.status);
    assert.equal(message.text, 'Reimbursement invoice for these');
    assert.deepEqual(refs(message), ['LUNCH', 'PARKING']);
    const album = message.id as string;
    assert.equal((await say(photo('LUNCH', 'album-1', 'Reimbursement invoice for these'), late)).status, 'duplicate', 'nor after it was passed on');
    // One that comes too late is its own message, once.
    const straggler = ++update;
    await say(photo('TAXI', 'album-1'), straggler);
    assert.equal((await say(photo('TAXI', 'album-1'), straggler)).status, 'duplicate');
    assert.deepEqual((await heard()).map(refs), [['LUNCH', 'PARKING'], ['TAXI']]);
    // Words right after an album: the album goes first, complete.
    albumTiming.waitMs = 60_000;
    const { id: waiting } = await say(photo('A', 'album-2')) as Loose;
    await say(photo('B', 'album-2'));
    assert.equal((await q('SELECT status FROM pm.chat_messages WHERE id=$1', [waiting]))[0].status, 'unrouted');
    await say({ text: 'Both are reimbursements' });
    const order = await q("SELECT id,text,status FROM pm.chat_messages WHERE direction='inbound' ORDER BY created_at DESC,id LIMIT 2");
    assert.deepEqual(order.map((row) => row.text), ['Both are reimbursements', '']);
    assert.ok(order.every((row) => ['pending', 'notified'].includes(row.status)), JSON.stringify(order));
    // The server stopped before it could pass an album on: the next poll does.
    const { id: stranded } = await say(photo('C', 'album-3')) as Loose;
    await q("UPDATE pm.chat_messages SET album_until=now()-interval '1 second' WHERE id=$1", [stranded]);
    assert.equal(await deliverHeldChat(service, agent), 1);
    // Paused: held as any message is, and one message when it resumes.
    albumTiming.waitMs = 20;
    await q('UPDATE pm.team_members SET status=\'suspended\',suspended_by=$2,suspended_at=now() WHERE id=$1', [agent, person]);
    const { id: paused } = await say(photo('D', 'album-4')) as Loose;
    await say(photo('E', 'album-4'));
    await settle();
    assert.equal((await q('SELECT status FROM pm.chat_messages WHERE id=$1', [paused]))[0].status, 'unrouted');
    await q('UPDATE pm.team_members SET status=\'active\',suspended_by=NULL,suspended_at=NULL WHERE id=$1', [agent]);
    assert.equal(await deliverHeldChat(service, agent), 1);
    assert.deepEqual(refs((await q('SELECT attachments FROM pm.chat_messages WHERE id=$1', [paused]))[0]), ['D', 'E']);

    // ── The approval says what each line is ─────────────────────────────
    const drafts = await import('../src/app/api/v1/projects/[id]/invoice-drafts/route');
    const edits = await import('../src/app/api/v1/projects/[id]/invoice-drafts/[invoiceId]/route');
    const withdrawals = await import('../src/app/api/v1/agents/me/assistant-receipts/[id]/withdraw/route');
    const receipts = await import('../src/app/api/v1/agents/me/assistant-receipts/[id]/route');
    const invoicesApi = await import('../src/app/api/v1/projects/[id]/invoices/[invoiceId]/route');
    const { answerQuestion, getQuestion } = await import('../src/lib/api/questions');
    const { pendingReviews } = await import('../src/lib/api/write-reviews');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { invoiceTaxAmount } = await import('../src/lib/invoice-payments');
    const access = await resolveMemberAccess(service, person);
    assert.ok(access);
    const session = { db: service, memberId: person, access, channel: 'app' as const };
    const call = async (handler: Loose, method: string, path: string, params: object, body?: object, key = secret, headers: object = {}) => {
      const response = await handler(new NextRequest('http://localhost/api/v1' + path, {
        method, headers: { 'x-api-key': key, 'content-type': 'application/json', ...headers }, ...(body && { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) });
      return { status: response.status as number, json: await response.json() as Loose };
    };
    const app = await id("INSERT INTO pm.chat_connections(provider,display_name,credentials) VALUES ('app','App','')");
    const ask = () => id(`INSERT INTO pm.chat_messages(connection_id,direction,status,conversation_id,external_user_id,member_id,agent_id,text,is_direct)
      VALUES ($1,'inbound','pending',$2::text,$2::text,$2::uuid,$3,'A private request',true)`, [app, person, agent]);
    const body = (request_id: string, date: string, line_items: Line[]) => ({
      request_id, date, due_date: null as string | null, currency: 'USD', amount: Math.round(line_items.reduce((sum, line) => sum + line.amount * 100, 0)) / 100, line_items,
    });
    const propose = (input: ReturnType<typeof body>) =>
      call(drafts.POST, 'POST', `/projects/${project}/invoice-drafts`, { id: project }, input, secret, { 'idempotency-key': input.request_id });
    const correct = (invoice: string, input: object & { request_id: string }) =>
      call(edits.POST, 'POST', `/projects/${project}/invoice-drafts/${invoice}`, { id: project, invoiceId: invoice }, input, secret, { 'idempotency-key': input.request_id });
    const withdraw = ({ approval_id, pending_write_id }: Held, key = secret) =>
      call(withdrawals.POST, 'POST', `/agents/me/assistant-receipts/${approval_id}/withdraw`, { id: approval_id }, { pending_write_id }, key);
    const receipt = async ({ approval_id, pending_write_id }: Held, request: string) => (await call(receipts.GET, 'GET',
      `/agents/me/assistant-receipts/${approval_id}?request_id=${request}&pending_write_id=${pending_write_id}`, { id: approval_id })).json.data;
    const held = (answer: { status: number; json: Loose }) => {
      assert.equal(answer.status, 202, JSON.stringify(answer.json));
      return answer.json.data as Held;
    };
    const approve = async ({ approval_id }: Held) => (await answerQuestion(session, approval_id, { choice: 'approve' })).performed?.status;
    const review = async ({ approval_id }: Held) => {
      const question = await getQuestion(session, approval_id);
      const [row] = await q('SELECT * FROM pm.questions WHERE id=$1', [approval_id]);
      assert.ok(question.can_answer);
      const found = (await pendingReviews(session, [row])).get(approval_id);
      assert.ok(found);
      return found;
    };
    const rows = (found: Loose) => found.rows.map((row: Loose) => `${row.label}: ${row.value}`);
    const invoices = () => q('SELECT id,status,amount::float AS amount,date,line_items,updated_at FROM pm.project_invoices ORDER BY created_at,id');
    const read = async (invoice: string) => (await call(invoicesApi.GET, 'GET', `/projects/${project}/invoices/${invoice}`, { id: project, invoiceId: invoice })).json.data;

    const expenses: Line[] = [{ description: 'Client lunch', amount: 62.4, item_type: 'reimbursement' }, { description: 'Fixed price, parking', amount: 18, item_type: 'reimbursement' }];
    const fromAlbum = body(album, '2026-12-20', expenses);
    for (const item_type of ['hourly', 'recurring', '', null]) {
      assert.equal((await propose({ ...fromAlbum, line_items: [{ ...expenses[0], item_type: item_type as string }, expenses[1]] })).status, 422, String(item_type));
    }
    assert.deepEqual(await q('SELECT id FROM pm.agent_pending_writes'), [], 'nothing is submitted for a type it cannot save');
    const lunch = held(await propose(fromAlbum));
    assert.equal((await q("SELECT id FROM pm.questions WHERE kind='approval'")).length, 1);
    const shown = await review(lunch);
    assert.ok(!shown.blocked);
    // The type leads, so a description can never pass for one.
    assert.deepEqual(rows(shown), ['Project: Design', 'Date: 2026-12-20', 'Due: No due date', 'Invoice line 1: Reimbursement, no tax · USD 62.40 · Client lunch',
      'Invoice line 2: Reimbursement, no tax · USD 18.00 · Fixed price, parking', 'Total before tax: USD 80.40']);
    assert.equal(await approve(lunch), 'done');
    const [saved] = await invoices();
    assert.equal(saved.status, 'draft');
    assert.equal(saved.amount, 80.4);
    assert.deepEqual(saved.line_items.map((line: Loose) => [line.item_type, line.description, line.amount]), expenses.map((line) => [line.item_type, line.description, line.amount]));
    assert.equal(invoiceTaxAmount({ ...saved, invoice_type: 'fixed' }, 10), 0);
    await q('UPDATE pm.projects SET tax_rate=10 WHERE id=$1', [project]);
    const total = async (invoice: string) => Number((await q('SELECT pm.invoice_total(i)::float AS total FROM pm.project_invoices i WHERE id=$1', [invoice]))[0].total);
    assert.equal(await total(saved.id), 80.4, 'no tax on a reimbursement');

    // ── A request already waiting when lines gained a type ──────────────
    const old = await ask();
    const plain = held(await propose(body(old, '2026-12-19', [{ description: 'Design work', amount: 100 }])));
    assert.ok(rows(await review(plain)).includes('Invoice line 1: Fixed price · USD 100.00 · Design work'));
    assert.equal(await approve(plain), 'done');
    const fixed = (await invoices()).find((row) => row.date === '2026-12-19');
    assert.equal(fixed.line_items[0].item_type, 'fixed');
    assert.equal(await total(fixed.id), 110, 'the project tax still applies to work');

    // The same bill as another type is still the same bill, and names it.
    const again = await propose(body(await ask(), '2026-12-20', expenses.map((line) => ({ ...line, item_type: 'fixed' }))));
    assert.equal(again.status, 409);
    assert.equal(again.json.error.details.reason, 'duplicate_invoice');
    assert.match(again.json.error.message, /^Invoice INV-\d+ already has these lines/);

    // ── Withdraw, then ask again from the same message ──────────────────
    const request = await ask();
    const wrong = held(await propose(body(request, '2026-12-21', [{ description: 'Train', amount: 40, item_type: 'fixed' }])));
    assert.equal((await propose(body(request, '2026-12-21', [{ description: 'Train', amount: 40, item_type: 'reimbursement' }]))).status, 409, 'one open request per message');
    assert.equal((await withdraw(wrong, sibling)).status, 404, 'only the key that made it');
    assert.equal((await withdraw({ ...wrong, pending_write_id: lunch.pending_write_id })).status, 404);
    const taken = await withdraw(wrong);
    assert.equal(taken.status, 200, JSON.stringify(taken.json));
    assert.equal(taken.json.data.status, 'withdrawn');
    assert.equal((await withdraw(wrong)).json.data.status, 'withdrawn', 'a retry answers the same');
    await assert.rejects(answerQuestion(session, wrong.approval_id, { choice: 'approve' }), { statusCode: 409 });
    assert.deepEqual(await q('SELECT status FROM pm.agent_pending_writes WHERE id=$1', [wrong.pending_write_id]), [{ status: 'cancelled' }]);
    assert.equal((await receipt(wrong, request)).status, 'withdrawn');
    const right = held(await propose(body(request, '2026-12-21', [{ description: 'Train', amount: 40, item_type: 'reimbursement' }])));
    assert.notEqual(right.approval_id, wrong.approval_id);
    assert.deepEqual(await q("SELECT id FROM pm.agent_pending_writes WHERE status='pending'"), [{ id: right.pending_write_id }]);
    assert.equal(await approve(right), 'done');
    assert.equal((await withdraw(right)).status, 409, 'too late once approved');
    assert.equal((await receipt(right, request)).status, 'done');
    assert.equal((await receipt(wrong, request))?.status, 'withdrawn', 'still withdrawn once its replacement is saved');
    assert.deepEqual((await invoices()).filter((row) => row.date === '2026-12-21').map((row) => row.line_items[0].item_type), ['reimbursement']);
    // The very same request again after withdrawing: a new approval, not the old answer.
    const repeat = await ask();
    const same = body(repeat, '2026-12-22', [{ description: 'Hotel', amount: 90, item_type: 'reimbursement' }]);
    const before = held(await propose(same));
    await withdraw(before);
    const after = held(await propose(same));
    assert.notEqual(after.approval_id, before.approval_id);
    // Declined by the person is final.
    await answerQuestion(session, after.approval_id, { choice: 'reject' });
    assert.equal((await withdraw(after)).status, 409);
    assert.equal((await propose({ ...same, date: '2026-12-23' })).status, 409);

    // ── Correct her own draft ───────────────────────────────────────────
    const current = await read(fixed.id);
    const change = (request_id: string, version: string, line_items: Line[], date = '2026-12-19') => ({ ...body(request_id, date, line_items), version });
    const better: Line[] = [{ description: 'Design work', amount: 100, item_type: 'reimbursement' }, { description: 'Prints', amount: 12.5, item_type: 'fixed' }];
    assert.equal((await correct(fixed.id, change(await ask(), current.updated_at, [{ description: 'Design work', amount: 100, item_type: 'fixed' }]))).status, 400, 'nothing to change');
    const editRequest = await ask();
    const edit = held(await correct(fixed.id, change(editRequest, current.updated_at, better)));
    assert.deepEqual((await read(fixed.id)).line_items, current.line_items, 'nothing changes before approval');
    const compared = await review(edit);
    assert.ok(!compared.blocked);
    assert.deepEqual(rows(compared), ['Project: Design', `Invoice: ${current.invoice_number}`, 'Date: 2026-12-19', 'Due: No due date',
      'Invoice line 1 (before): Fixed price · USD 100.00 · Design work', 'Invoice line 1 (after): Reimbursement, no tax · USD 100.00 · Design work',
      'Invoice line 2 (new): Fixed price · USD 12.50 · Prints', 'Total before tax (before): USD 100.00', 'Total before tax (after): USD 112.50']);
    assert.equal(await approve(edit), 'done');
    const edited = await read(fixed.id);
    assert.deepEqual(edited.line_items.map((line: Loose) => [line.item_type, line.amount]), [['reimbursement', 100], ['fixed', 12.5]]);
    assert.equal(edited.status, 'draft');
    assert.equal(edited.invoice_number, current.invoice_number);
    assert.equal(await total(fixed.id), 113.75);
    assert.deepEqual(await receipt(edit, editRequest), { id: edit.approval_id, pending_write_id: edit.pending_write_id, request_id: editRequest,
      action: 'invoices.draft', status: 'done', result: { id: fixed.id, status: 'draft', project_id: project } });
    assert.equal((await correct(fixed.id, change(editRequest, current.updated_at, better))).json.data?.status, 'draft', 'a retry answers the saved draft');
    assert.equal((await propose(body(editRequest, '2026-12-24', better))).status, 409, 'one invoice or correction per message');

    // Changed since she read it: refused when asked, when shown and when approved.
    assert.equal((await correct(fixed.id, change(await ask(), current.updated_at, better.slice(0, 1)))).json.error.details.reason, 'draft_changed');
    const stale = held(await correct(fixed.id, change(await ask(), edited.updated_at, better.slice(0, 1))));
    await sleep(5);
    await q("UPDATE pm.project_invoices SET description='A person was here' WHERE id=$1", [fixed.id]);
    const blocked = await review(stale);
    assert.equal(blocked.blocked, true);
    assert.ok(rows(blocked).some((row: string) => row.startsWith('Out of date')), JSON.stringify(blocked));
    await assert.rejects(answerQuestion(session, stale.approval_id, { choice: 'approve' }), { statusCode: 403 });
    assert.equal((await withdraw(stale)).status, 200);
    // Past the screen, the database still refuses.
    const version = async (invoice: string) => (await read(invoice)).updated_at as string;
    const { saveAssistantInvoiceDraft } = await import('../src/lib/api/assistant-invoice-draft');
    const unapproved = change(await ask(), await version(fixed.id), better.slice(0, 1));
    const editPath = `/api/v1/projects/${project}/invoice-drafts/${fixed.id}`;
    await assert.rejects(saveAssistantInvoiceDraft(service, agent, person, editPath, unapproved, randomUUID()), { statusCode: 403 });
    await assert.rejects(saveAssistantInvoiceDraft(service, agent, person, editPath, { ...unapproved, version: current.updated_at }, randomUUID()), { statusCode: 409 });

    // Only what these fields can carry, only hers, only unsent.
    const line = (extra: object) => JSON.stringify([{ id: randomUUID(), position: 0, item_type: 'fixed', description: 'Design work', amount: 112.5, ...extra }]);
    const keep = JSON.stringify(edited.line_items);
    for (const extra of [{ item_type: 'hourly' }, { recurrence_frequency: 'monthly' }, { service_start_date: '2026-12-01' }]) {
      await q('UPDATE pm.project_invoices SET line_items=$2 WHERE id=$1', [fixed.id, line(extra)]);
      assert.equal((await correct(fixed.id, change(await ask(), await version(fixed.id), better.slice(0, 1)))).json.error.details?.reason, 'draft_unsupported', JSON.stringify(extra));
    }
    await q('UPDATE pm.project_invoices SET line_items=$2 WHERE id=$1', [fixed.id, keep]);
    const manual = await id(`INSERT INTO pm.project_invoices(project_id,invoice_number,amount,status,invoice_type,date,created_by) VALUES ($1,'INV-900',5,'draft','fixed','2026-12-01',$2)`, [project, person]);
    assert.equal((await correct(manual, change(await ask(), await version(manual), better))).status, 404, 'a draft a person made');
    const elsewhere = await id(`INSERT INTO pm.project_invoices(project_id,invoice_number,amount,status,invoice_type,date,created_by) VALUES ($1,'INV-901',5,'draft','fixed','2026-12-01',$2)`, [project, agent]);
    assert.equal((await correct(elsewhere, change(await ask(), await version(elsewhere), better))).status, 404, 'no approved request behind it');
    const racing = held(await correct(fixed.id, change(await ask(), await version(fixed.id), better.slice(0, 1))));
    await q("UPDATE pm.project_invoices SET status='sent' WHERE id=$1", [fixed.id]);
    await assert.rejects(answerQuestion(session, racing.approval_id, { choice: 'approve' }), { statusCode: 403 });
    assert.equal((await correct(fixed.id, change(await ask(), await version(fixed.id), better.slice(0, 1)))).status, 409);
    assert.deepEqual((await read(fixed.id)).line_items.map((entry: Loose) => entry.item_type), ['reimbursement', 'fixed']);
    assert.deepEqual(await q('SELECT id FROM pm.invoice_payments'), []);
    assert.deepEqual(await q('SELECT id FROM pm.tasks'), []);
    console.log('Assistant invoice lines, albums, withdrawals and corrections passed');
  } finally { await server.close(); await db.close(); }
}

// An album still waiting would hold the process open.
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
