/**
 * Instant agent actions (20261206000000_action_idempotency.sql), over the
 * real session routes and a fake PostgREST over PGlite with the full schema:
 * - Accepting, dismissing and undoing an inbox suggestion answers the item as
 *   the thread shows it (and what accepting made), in under 20 database
 *   calls; the "needs you" notification syncs after the answer.
 * - The same Idempotency-Key from the same member answers the first response
 *   again and does the work once (accept, bulk, suggestion approve, a reply
 *   to a blocked agent, a question's answer); another request under the same
 *   key is 422; another member's same key is theirs.
 * - Bulk accept or dismiss: partial success, each item checked for access.
 * - Approving a suggestion is one call and all or nothing: a failure at its
 *   last step leaves the suggestion pending with no task. Bulk approve and
 *   dismiss report each suggestion.
 * - The unanswered chat sweep does nothing while the AI agents module is off.
 *
 *   npm run -s test:instant-actions
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1500)}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- answers are untyped JSON read field by field
type Loose = any;
type Answer = { status: number; body: Loose; headers: Headers };

const APP = 'https://pm.example.com';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LOGINS = {
  owner: { id: id(901), email: 'olivia@agency.example' },
  ana: { id: id(902), email: 'ana@agency.example' },
};
let signedIn = LOGINS.owner;
let requests = 0;

function standIn() {
  return async (request: IncomingMessage, response: ServerResponse, url: URL) => {
    requests++;
    if (url.pathname === '/auth/v1/user' && request.method === 'GET') {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ id: signedIn.id, aud: 'authenticated', role: 'authenticated', email: signedIn.email, user_metadata: {}, app_metadata: {}, created_at: '2026-11-25T00:00:00Z' }));
      return true;
    }
    return false;
  };
}

function installSession(supabaseUrl: string) {
  const name = `sb-${new URL(supabaseUrl).hostname.split('.')[0]}-auth-token`;
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const store = {
    getAll: () => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      const user = { id: signedIn.id, email: signedIn.email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-11-25T00:00:00Z' };
      const session = {
        access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: signedIn.id, email: signedIn.email, role: 'authenticated', aud: 'authenticated', exp })}.sig`,
        refresh_token: 'fake-refresh', token_type: 'bearer', expires_in: 3600, expires_at: exp, user,
      };
      return [{ name, value: `base64-${Buffer.from(JSON.stringify(session)).toString('base64url')}` }];
    },
    get: (key: string) => store.getAll().find((cookie) => cookie.name === key),
    set: () => undefined,
  };
  const nextHeaders = createRequire(__filename)('next/headers') as { cookies: () => Promise<typeof store> };
  nextHeaders.cookies = async () => store;
}

/** Work a route queued with after(): held until flushAfter, so a request's own calls are counted apart from it. */
const afterQueue: (() => unknown)[] = [];
function installAfter() {
  const nextServer = createRequire(__filename)('next/server') as { after: (work: () => unknown) => void };
  nextServer.after = (work) => { afterQueue.push(work); };
}
async function flushAfter(): Promise<number> {
  let ran = 0;
  while (afterQueue.length) {
    await afterQueue.shift()!();
    ran++;
  }
  return ran;
}

async function main() {
  const db = await createFullSchemaDatabase();
  await db.exec('RESET ROLE');
  const q = async <T = Loose>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };
  const count = async (sql: string, params: unknown[] = []) => (await q<{ n: number }>(sql, params))[0].n;
  await db.exec('DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users');
  await q('UPDATE pm.workspace_modules SET enabled = true');
  const member = async (name: string, role: string, login?: { id: string; email: string }) => {
    const memberId = (await q<{ id: string }>('INSERT INTO pm.team_members (name, email, role) VALUES ($1, $2, $3) RETURNING id', [name, login?.email ?? `${name.toLowerCase()}@agency.example`, role]))[0].id;
    if (login) {
      await q('INSERT INTO auth.users (id, email, email_confirmed_at) VALUES ($1, $2, now())', [login.id, login.email]);
      await q('UPDATE pm.team_members SET auth_user_id = $1 WHERE id = $2', [login.id, memberId]);
    }
    return memberId;
  };
  const owner = await member('Olivia', 'owner', LOGINS.owner);
  const ana = await member('Ana', 'member', LOGINS.ana);
  const planner = await member('Ashley', 'agent');
  const acme = (await q<{ id: string }>("INSERT INTO pm.projects (name, status) VALUES ('Acme', 'active') RETURNING id"))[0].id;
  await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3)', [acme, ana, planner]);
  await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
    SELECT $1, key, 'app', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`,
  [ana, ['inbound_email.read', 'inbound_email.triage', 'tasks.read', 'projects.read']]);
  const inbox = async (name: string, readers: string[]) => {
    const inboxId = (await q<{ id: string }>("INSERT INTO pm.inboxes (name, address, handler_member_id, triage_mode) VALUES ($1, $2, $3, 'plans') RETURNING id",
      [name, `${name.toLowerCase()}@agency.example`, planner]))[0].id;
    for (const reader of readers) await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2)', [inboxId, reader]);
    return inboxId;
  };
  // Ana reads and triages the shared inbox, not the private one.
  const shared = await inbox('Shared', [owner, ana]);
  const privateInbox = await inbox('Private', [owner]);
  let n = 1000;
  const thread = async (inboxId: string, titles: string[]) => {
    const conversation = id(n++);
    await q(`INSERT INTO pm.conversations (id, inbox_id, subject_normalized, channel, project_id, project_source, last_message_at)
      VALUES ($1, $2, 'hero', 'email', $3, 'mapped', now())`, [conversation, inboxId, acme]);
    const message = id(n++);
    await q(`INSERT INTO pm.messages (id, inbox_id, thread_id, channel, status, provider, provider_email_id, internet_message_id,
        received_at, subject, kind, auth, text_body, new_text)
      VALUES ($1, $2, $3, 'email', 'needs_human', 'test', $4, $4, now(), 'Hero image', 'person', '{"trust":"trusted"}', 'Body', 'Body')`,
    [message, inboxId, conversation, `m-${message}`]);
    const plan = id(n++);
    await q(`INSERT INTO pm.plans (id, message_id, conversation_id, member_id, mode, status, summary) VALUES ($1, $2, $3, $4, 'live', 'partial', 'Suggestions')`,
      [plan, message, conversation, planner]);
    const items: string[] = [];
    for (const [i, title] of titles.entries()) {
      const itemId = id(n++);
      const payload = { type: 'create_task', intent: 'new_work', project_id: acme, title };
      await q(`INSERT INTO pm.plan_items (id, plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, state)
        VALUES ($1, $2, $3, $4, 'live', 'create_task', 'new_work', $5, $6, 'propose', 'pending')`, [itemId, plan, i, conversation, acme, JSON.stringify(payload)]);
      items.push(itemId);
    }
    return { conversation, message, plan, items };
  };
  const tasksTitled = (title: string) => count('SELECT count(*)::int AS n FROM pm.tasks WHERE title = $1 AND deleted_at IS NULL', [title]);
  const itemState = async (itemId: string) => (await q<{ state: string }>('SELECT state FROM pm.plan_items WHERE id = $1', [itemId]))[0]?.state;

  const server = await startFakePostgrest(db, { handle: standIn() });
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key', NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon-key', NEXT_PUBLIC_APP_URL: APP,
  });
  installSession(server.url);
  installAfter();
  try {
    const acceptRoute = await import('../src/app/api/workspace/inbox/plan-items/[id]/accept/route');
    const dismissRoute = await import('../src/app/api/workspace/inbox/plan-items/[id]/dismiss/route');
    const undoRoute = await import('../src/app/api/workspace/inbox/plan-items/[id]/undo/route');
    const bulkRoute = await import('../src/app/api/workspace/inbox/plan-items/bulk/route');
    const approveRoute = await import('../src/app/api/workspace/task-suggestions/[id]/approve/route');
    const suggestionsBulkRoute = await import('../src/app/api/workspace/task-suggestions/bulk/route');
    const commentsRoute = await import('../src/app/api/workspace/tasks/[id]/comments/route');
    const answerRoute = await import('../src/app/api/workspace/questions/[id]/answer/route');
    const inboxService = await import('../src/lib/communications/inbox-service');
    const { sweepUnansweredChat } = await import('../src/lib/chat/unanswered');
    const { resolveMemberAccess } = await import('../src/lib/api/access');
    const { getServiceClient } = await import('../src/lib/api/supabase-service');
    const service = getServiceClient();
    const json = async (response: Response): Promise<Answer> => ({ status: response.status, body: await response.json().catch(() => null), headers: response.headers });
    const post = async (handler: (request: Request, context: never) => Promise<Response>, path: string, params: Record<string, string> = {}, body?: unknown, headers: Record<string, string> = {}) =>
      json(await handler(new Request(`${APP}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', origin: APP, ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }), { params: Promise.resolve(params) } as never));
    /** A request's own database calls (auth included), apart from what it queued for after the answer. */
    const counted = async (work: () => Promise<Answer>): Promise<Answer & { calls: number; afterCalls: number }> => {
      const start = requests;
      const answer = await work();
      const calls = requests - start;
      const afterStart = requests;
      await flushAfter();
      return { ...answer, calls, afterCalls: requests - afterStart };
    };
    const accept = (itemId: string, body?: unknown, headers?: Record<string, string>) =>
      counted(() => post(acceptRoute.POST, `/api/workspace/inbox/plan-items/${itemId}/accept`, { id: itemId }, body, headers));
    const ownerCtx = { service, access: (await resolveMemberAccess(service, owner))!, memberId: owner };
    const threadItem = async (threadId: string, itemId: string) =>
      (await inboxService.threadDetail(ownerCtx, threadId)).messages.flatMap((m) => m.plan?.items ?? []).find((item) => item.id === itemId);

    // ---- Accept answers the item and what it made, in few calls ---------------------------------
    const warm = await thread(shared, ['Warm the caches']);
    await accept(warm.items[0]);
    const one = await thread(shared, ['Send the proposal', 'Swap the hero', 'Order the prints']);
    const accepted = await accept(one.items[0]);
    const view = accepted.body?.data?.item;
    const created = accepted.body?.data?.created;
    check('accept: 200 with the item accepted and the task it made', accepted.status === 200 && view?.state === 'accepted'
      && view?.label === 'New task: Send the proposal' && view?.project_name === 'Acme' && created?.type === 'task'
      && typeof created?.id === 'string' && created?.url === `/projects/${acme}?task=${created?.id}` && view?.task_id === created?.id, accepted.body);
    check('accept: the item is exactly what the thread read shows for it', JSON.stringify(view) === JSON.stringify(await threadItem(one.conversation, one.items[0])),
      { view, thread: await threadItem(one.conversation, one.items[0]) });
    check('accept: under 20 calls before the answer (auth included); the notification sync waits for after it',
      accepted.calls < 20 && accepted.afterCalls > 0, { calls: accepted.calls, after: accepted.afterCalls });
    console.log(`  accept: ${accepted.calls} calls before the answer, ${accepted.afterCalls} after it`);

    const dismissed = await counted(() => post(dismissRoute.POST, `/api/workspace/inbox/plan-items/${one.items[1]}/dismiss`, { id: one.items[1] }));
    check('dismiss: answers the dismissed item as the thread shows it', dismissed.status === 200 && dismissed.body?.data?.dismissed === true
      && JSON.stringify(dismissed.body?.data?.item) === JSON.stringify(await threadItem(one.conversation, one.items[1])) && dismissed.body?.data?.item?.state === 'dismissed', dismissed.body);
    console.log(`  dismiss: ${dismissed.calls} calls before the answer, ${dismissed.afterCalls} after it`);
    const undone = await counted(() => post(undoRoute.POST, `/api/workspace/inbox/plan-items/${one.items[0]}/undo`, { id: one.items[0] }));
    check('undo: answers what it did and the item, now undone', undone.status === 200 && undone.body?.data?.undone === true
      && undone.body?.data?.item?.state === 'undone' && undone.body?.data?.item?.id === one.items[0]
      && (await tasksTitled('Send the proposal')) === 0, undone.body);
    console.log(`  undo: ${undone.calls} calls before the answer, ${undone.afterCalls} after it`);

    // ---- Idempotency-Key ----------------------------------------------------------------------------
    const key = { 'idempotency-key': 'add-order-prints-1' };
    const first = await accept(one.items[2], undefined, key);
    const again = await accept(one.items[2], undefined, key);
    check('idempotent: the same key answers the first response again, and one task exists', first.status === 200 && again.status === 200
      && JSON.stringify(again.body) === JSON.stringify(first.body) && again.headers.get('idempotency-replayed') === 'true'
      && (await tasksTitled('Order the prints')) === 1, { first: first.body, again: again.body });
    const plain = await accept(one.items[2]);
    check('idempotent: without the key a second accept is refused (409), nothing made twice', plain.status === 409 && (await tasksTitled('Order the prints')) === 1, plain.body);
    const reused = await accept(one.items[2], { title: 'Something else' }, key);
    check('idempotent: the same key on another request is 422', reused.status === 422, reused.body);
    signedIn = LOGINS.ana;
    const anaKey = await counted(() => post(dismissRoute.POST, `/api/workspace/inbox/plan-items/${warm.items[0]}/dismiss`, { id: warm.items[0] }, undefined, key));
    signedIn = LOGINS.owner;
    check("idempotent: keys are each member's own (Ana's same key runs, and is refused as already accepted)", anaKey.status === 409, anaKey.body);
    const failedFirst = await thread(shared, ['Retry me']);
    await q("UPDATE pm.projects SET deleted_at = now() WHERE id = $1", [acme]);
    const refusedRun = await accept(failedFirst.items[0], undefined, { 'idempotency-key': 'retry-me' });
    await q("UPDATE pm.projects SET deleted_at = NULL WHERE id = $1", [acme]);
    const retried = await accept(failedFirst.items[0], undefined, { 'idempotency-key': 'retry-me' });
    check('idempotent: an error is not kept, so a retry with the same key runs again', refusedRun.status >= 400 && retried.status === 200
      && (await tasksTitled('Retry me')) === 1, { refusedRun: refusedRun.body, retried: retried.body });

    // ---- Bulk ---------------------------------------------------------------------------------------
    const many = await thread(shared, ['Bulk one', 'Bulk two', 'Bulk three']);
    const gone = id(9999);
    const bulk = await counted(() => post(bulkRoute.POST, '/api/workspace/inbox/plan-items/bulk', {},
      { action: 'accept', ids: [many.items[0], many.items[1], one.items[2], gone], edits: { [many.items[1]]: { title: 'Bulk two, renamed' } } }, { 'idempotency-key': 'bulk-1' }));
    const results = bulk.body?.data?.results ?? [];
    const result = (itemId: string) => results.find((row: Loose) => row.id === itemId);
    check('bulk: 200 with each item answered: two added (one with its edit), one already added (409), one missing (404)', bulk.status === 200
      && result(many.items[0])?.ok === true && result(many.items[0])?.item?.state === 'accepted' && result(many.items[0])?.created?.type === 'task'
      && result(many.items[1])?.ok === true && (await tasksTitled('Bulk two, renamed')) === 1
      && result(one.items[2])?.ok === false && result(one.items[2])?.status === 409
      && result(gone)?.ok === false && result(gone)?.status === 404 && (await itemState(many.items[2])) === 'pending', results);
    console.log(`  bulk accept of 2 (and 2 refused): ${bulk.calls} calls before the answer, ${bulk.afterCalls} after it`);
    const bulkAgain = await post(bulkRoute.POST, '/api/workspace/inbox/plan-items/bulk', {},
      { action: 'accept', ids: [many.items[0], many.items[1], one.items[2], gone], edits: { [many.items[1]]: { title: 'Bulk two, renamed' } } }, { 'idempotency-key': 'bulk-1' });
    await flushAfter();
    check('bulk: replayed by its key, nothing made twice', JSON.stringify(bulkAgain.body) === JSON.stringify(bulk.body) && (await tasksTitled('Bulk one')) === 1, bulkAgain.body);
    const tooMany = await post(bulkRoute.POST, '/api/workspace/inbox/plan-items/bulk', {}, { action: 'dismiss', ids: Array.from({ length: 101 }, (_, i) => id(50000 + i)) });
    check('bulk: more than 100 ids is 422', tooMany.status === 422, tooMany.body);

    const hidden = await thread(privateInbox, ['Private one']);
    signedIn = LOGINS.ana;
    const anaBulk = await post(bulkRoute.POST, '/api/workspace/inbox/plan-items/bulk', {}, { action: 'dismiss', ids: [many.items[2], hidden.items[0]] });
    await flushAfter();
    signedIn = LOGINS.owner;
    const anaResults = anaBulk.body?.data?.results ?? [];
    check("bulk: access per item: Ana dismisses in her inbox, the private inbox's item looks missing to her and stays",
      anaBulk.status === 200 && anaResults[0]?.ok === true && anaResults[0]?.item?.state === 'dismissed'
        && anaResults[1]?.ok === false && anaResults[1]?.status === 404 && (await itemState(hidden.items[0])) === 'pending', anaResults);

    // ---- Suggestions: one call, all or nothing --------------------------------------------------------
    const goal = (await q<{ id: string }>("INSERT INTO pm.project_goals (project_id, title) VALUES ($1, 'Launch') RETURNING id", [acme]))[0].id;
    const suggest = async (title: string) => (await q<{ id: string }>(`INSERT INTO pm.task_suggestions (project_id, goal_id, proposed_by, title, description, reasoning, metadata)
      VALUES ($1, $2, $3, $4, 'Why', 'Because', $5) RETURNING id`, [acme, goal, planner, title,
      JSON.stringify({ acceptance_criteria: ['It loads in a second', 'It works on mobile'], proposed_fix: 'Cache it' })]))[0].id;
    const approve = (suggestionId: string, body: unknown = {}, headers: Record<string, string> = {}) =>
      counted(() => post(approveRoute.POST, `/api/workspace/task-suggestions/${suggestionId}/approve`, { id: suggestionId }, body, headers));
    const fast = await suggest('Speed up the shop');
    const approved = await approve(fast, { priority: 'high' }, { 'idempotency-key': 'approve-fast' });
    const task = approved.body?.data?.task;
    const criteria = await q<{ criterion: string }>('SELECT criterion FROM pm.task_acceptance_criteria WHERE task_id = $1 ORDER BY sort_order', [task?.id]);
    const [row] = await q<{ status: string; converted_task_id: string; reviewed_by: string }>('SELECT status, converted_task_id, reviewed_by FROM pm.task_suggestions WHERE id = $1', [fast]);
    check('approve: one call approves it and makes its task with criteria, priority and the link back', approved.status === 200
      && approved.body?.data?.suggestion?.status === 'approved' && row.status === 'approved' && row.converted_task_id === task?.id && row.reviewed_by === owner
      && task?.priority === 'high' && task?.url === `/projects/${acme}?task=${task?.id}` && String(task?.description).includes('Proposed fix: Cache it')
      && JSON.stringify(criteria.map((c) => c.criterion)) === JSON.stringify(['It loads in a second', 'It works on mobile'])
      && task?.acceptance_criteria?.length === 2, approved.body);
    console.log(`  suggestion approve: ${approved.calls} calls before the answer`);
    const approvedAgain = await approve(fast, { priority: 'high' }, { 'idempotency-key': 'approve-fast' });
    check('approve: replayed by its key, one task', JSON.stringify(approvedAgain.body) === JSON.stringify(approved.body)
      && (await count('SELECT count(*)::int AS n FROM pm.tasks WHERE source_task_suggestion_id = $1', [fast])) === 1, approvedAgain.body);
    const approvedTwice = await approve(fast);
    check('approve: approving it again without the key is 409, nothing made', approvedTwice.status === 409
      && (await count('SELECT count(*)::int AS n FROM pm.tasks WHERE source_task_suggestion_id = $1', [fast])) === 1, approvedTwice.body);

    // A failure at the last step (linking the task back) undoes everything before it.
    const fragile = await suggest('Fragile approval');
    await db.exec('RESET ROLE');
    await db.exec(`CREATE FUNCTION pm.test_fail_link() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NEW.converted_task_id IS NOT NULL THEN RAISE EXCEPTION 'injected failure'; END IF; RETURN NEW; END $$;
      CREATE TRIGGER test_fail_link BEFORE UPDATE ON pm.task_suggestions FOR EACH ROW EXECUTE FUNCTION pm.test_fail_link();`);
    const broken = await approve(fragile);
    await db.exec('RESET ROLE; DROP TRIGGER test_fail_link ON pm.task_suggestions; DROP FUNCTION pm.test_fail_link();');
    const [after] = await q<{ status: string; reviewed_by: string | null; converted_task_id: string | null }>('SELECT status, reviewed_by, converted_task_id FROM pm.task_suggestions WHERE id = $1', [fragile]);
    check('approve: a failure halfway leaves it pending, unreviewed, with no task and no criteria', broken.status >= 500
      && after.status === 'pending' && after.reviewed_by === null && after.converted_task_id === null
      && (await count("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Fragile approval'")) === 0
      && (await count("SELECT count(*)::int AS n FROM pm.task_acceptance_criteria c JOIN pm.tasks t ON t.id = c.task_id WHERE t.title = 'Fragile approval'")) === 0,
    { broken: broken.body, after });
    const recovered = await approve(fragile);
    check('approve: once the failure is gone, it approves', recovered.status === 200 && (await tasksTitled('Fragile approval')) === 1, recovered.body);

    const second = await suggest('Second finding');
    const third = await suggest('Third finding');
    const suggestionBulk = await counted(() => post(suggestionsBulkRoute.POST, '/api/workspace/task-suggestions/bulk', {}, { action: 'approve', ids: [second, fast, gone] }));
    const sResults = suggestionBulk.body?.data?.results ?? [];
    check('suggestions bulk: approves what waits, reports the reviewed one (409) and the missing one (404)', suggestionBulk.status === 200
      && sResults[0]?.ok === true && sResults[0]?.task?.title === 'Second finding' && sResults[0]?.suggestion?.status === 'approved'
      && sResults[1]?.ok === false && sResults[1]?.status === 409 && sResults[2]?.ok === false && sResults[2]?.status === 404, sResults);
    const declined = await post(suggestionsBulkRoute.POST, '/api/workspace/task-suggestions/bulk', {}, { action: 'dismiss', ids: [third] });
    await flushAfter();
    check('suggestions bulk: dismiss declines', declined.body?.data?.results?.[0]?.ok === true
      && (await q('SELECT status FROM pm.task_suggestions WHERE id = $1', [third]))[0].status === 'declined', declined.body);
    signedIn = LOGINS.ana;
    const anaApprove = await approve(await suggest('Not for Ana'));
    signedIn = LOGINS.owner;
    check('approve: without suggestions.manage it is refused (403)', anaApprove.status === 403, anaApprove.body);

    // ---- A reply to a blocked agent, and a question's answer --------------------------------------------
    const stuck = (await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, created_by) VALUES ($1, 'Stuck task', $2) RETURNING id", [acme, planner]))[0].id;
    const reply = (headers: Record<string, string>) => counted(() => post(commentsRoute.POST, `/api/workspace/tasks/${stuck}/comments`, { id: stuck }, { text: 'Use the blue logo.' }, headers));
    const sent = await reply({ 'idempotency-key': 'reply-1' });
    const resent = await reply({ 'idempotency-key': 'reply-1' });
    check('reply: posted once as the person, a retry with its key answers the same comment', sent.status === 201 && sent.body?.data?.user_id === owner
      && JSON.stringify(resent.body) === JSON.stringify(sent.body)
      && (await count("SELECT count(*)::int AS n FROM pm.task_comments WHERE task_id = $1 AND text = 'Use the blue logo.'", [stuck])) === 1, { sent: sent.body, resent: resent.body });

    const question = (await q<{ id: string }>("INSERT INTO pm.questions (project_id, asked_by, asked_to, question) VALUES ($1, $2, $3, 'Blue or green?') RETURNING id", [acme, planner, owner]))[0].id;
    const answer = (headers: Record<string, string>) => counted(() => post(answerRoute.POST, `/api/workspace/questions/${question}/answer`, { id: question }, { text: 'Blue' }, headers));
    const answered = await answer({ 'idempotency-key': 'answer-1' });
    const answeredAgain = await answer({ 'idempotency-key': 'answer-1' });
    const answeredPlain = await answer({});
    check('answer: a retry with its key answers the first response; without it the question is already answered (409)', answered.status === 200
      && answered.body?.data?.status === 'answered' && JSON.stringify(answeredAgain.body) === JSON.stringify(answered.body) && answeredPlain.status === 409,
    { answered: answered.body, again: answeredAgain.body, plain: answeredPlain.body });

    // ---- Unanswered chat sweep follows the AI agents module ----------------------------------------------
    await q("UPDATE pm.workspace_modules SET enabled = false WHERE module_id = 'agents'");
    const sweepStart = requests;
    const swept = await sweepUnansweredChat(service);
    check('unanswered: with AI agents off the sweep marks nothing and reads only the module switches', swept.marked === 0 && requests - sweepStart === 1, { swept, calls: requests - sweepStart });
    await q("UPDATE pm.workspace_modules SET enabled = true WHERE module_id = 'agents'");
  } finally {
    await server.close();
    await db.close();
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  for (const failure of failures) console.log(`  FAIL ${failure}`);
  process.exit(failures.length ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
