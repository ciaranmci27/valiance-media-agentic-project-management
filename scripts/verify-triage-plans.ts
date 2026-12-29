/**
 * Triage plans end to end, on the full schema through the real routes:
 * - a live plan applies what it may (task, comment, reminder, reply owed),
 *   records the triage and sets the message's status;
 * - a project outside the message's scope is proposed, the people who can act
 *   are notified, and accepting it applies it as theirs;
 * - one bad item rejects the whole plan with nothing written;
 * - the same key and body replays without a second task; another body is 409;
 * - a failed item leaves the plan partial and a retry adds nothing twice;
 * - a shadow plan records decisions only: no task, no triage, no status, no
 *   notification; the shadow context leaves out what the message caused;
 * - undo puts back what applied items did, or reports a change since;
 * - one open question per conversation; mute is Morgan's alone;
 * - the queue waits for a quiet conversation and skips muted ones; the
 *   signal counts plan inboxes apart;
 * - nobody signed in writes plans.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-triage-plans.ts
 */
import { createHash, randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { PGlite } from '@electric-sql/pglite';
import { createFullSchemaDatabase } from './full-schema-db';
import { startFakePostgrest } from './fake-postgrest';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 900)}`);
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- response bodies are read loosely in checks
type Body = { success?: boolean; data?: Record<string, any>; error?: { code?: string; message?: string; details?: Record<string, any> } };
type Row = Record<string, unknown>;

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ids = {
  owner: id(1), planner: id(2), tom: id(3),
  acme: id(10), birch: id(11), old: id(12),
  inbox: id(20), tomInbox: id(21),
  agentTask: id(30), personTask: id(31),
};
let next = 100;
const sha = (value: string) => createHash('sha256').update(value).digest('hex');

async function seed(db: PGlite) {
  await db.exec(`DROP FUNCTION pm.consume_api_rate_limit(uuid, integer, integer);
    CREATE FUNCTION pm.consume_api_rate_limit(p_api_key_id uuid, p_limit integer, p_window_seconds integer)
    RETURNS jsonb LANGUAGE sql AS $$ SELECT jsonb_build_object('allowed', true, 'remaining', p_limit - 1,
      'reset_at', now() + make_interval(secs => p_window_seconds)) $$;`);
  await db.exec(`
    INSERT INTO pm.team_members (id, name, email, role) VALUES
      ('${ids.owner}', 'Morgan Lee', 'owner@agency.example', 'owner'),
      ('${ids.planner}', 'Planner P.', 'planner-bot@agency.example', 'agent'),
      ('${ids.tom}', 'Tom', 'tom@agency.example', 'member');
    INSERT INTO pm.projects (id, name, status) VALUES
      ('${ids.acme}', 'Acme', 'active'), ('${ids.birch}', 'Birch', 'active'), ('${ids.old}', 'Old site', 'completed');
    INSERT INTO pm.tasks (id, project_id, title, created_by, due_date) VALUES
      ('${ids.agentTask}', '${ids.acme}', 'Swap the hero image', '${ids.planner}', '2026-11-10'),
      ('${ids.personTask}', '${ids.acme}', 'Footer links', '${ids.owner}', '2026-11-20');
    UPDATE pm.business_settings SET inbound_email_domain = 'relay.example.test';
    -- Apply automatically is on here, so the plans below exercise applying; "Suggestions first" turns it off.
    INSERT INTO pm.inboxes (id, name, address, handler_member_id, triage_mode, auto_apply)
      VALUES ('${ids.inbox}', 'Planner', 'planner@agency.example', '${ids.planner}', 'plans', true);
    -- Shared inboxes are read by their members (20261205200000_email_groups.sql, which made every Owner one).
    INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ('${ids.inbox}', '${ids.owner}') ON CONFLICT DO NOTHING;
  `);
  const permissions = ['inbound_email.read', 'inbound_email.triage', 'inbound_email.signal', 'tasks.read', 'tasks.create', 'tasks.manage_all',
    'projects.read', 'projects.read_all', 'reminders.manage_own', 'files.read', 'files.upload', 'project_context.manage', 'leads.manage'];
  await db.query(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
    SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [ids.planner, permissions]);
  const secret = `pk_live_${randomUUID().replace(/-/g, '')}`;
  await db.query(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
    VALUES ('Planner', 'pk_live', $1, $2, $3, 'scoped')`, [sha(secret), ids.planner, permissions]);
  return secret;
}

/** A conversation with one message from `from`; returns both ids. */
async function message(db: PGlite, fields: {
  conversation?: string; from?: string; to?: string[]; trust?: string; candidates?: string[]; teammate?: string; delivery?: string;
  subject?: string; minutesAgo?: number; status?: string; inbox?: string;
} = {}) {
  const inbox = fields.inbox ?? ids.inbox;
  const conversation = fields.conversation ?? id(next++);
  const received = new Date(Date.now() - (fields.minutesAgo ?? 30) * 60_000).toISOString();
  if (!fields.conversation) {
    await db.query('INSERT INTO pm.conversations (id, inbox_id, last_message_at) VALUES ($1, $2, $3)', [conversation, inbox, received]);
  } else {
    await db.query('UPDATE pm.conversations SET last_message_at = $2 WHERE id = $1', [conversation, received]);
  }
  const messageId = id(next++);
  await db.query(`INSERT INTO pm.messages (id, inbox_id, thread_id, status, provider, provider_email_id, internet_message_id,
      received_at, subject, kind, auth, sender_member_id, sender_verified, delivery, text_body, new_text)
    VALUES ($1, $2, $3, $4, 'test', $11, $11, $5, $6, 'person', $7, $8, $9, $10, 'Hi Planner, please swap the hero image.', 'Hi Planner, please swap the hero image.')`, [
    messageId, inbox, conversation, fields.status ?? 'new', received, fields.subject ?? 'Hero image',
    JSON.stringify({ trust: fields.trust ?? 'trusted' }), fields.teammate ?? null, (fields.trust ?? 'trusted') === 'trusted', fields.delivery ?? 'direct', `m-${messageId}`,
  ]);
  await db.query("INSERT INTO pm.participants (message_id, kind, address) VALUES ($1, 'from', $2)", [messageId, fields.from ?? 'dana@acme.example']);
  for (const to of fields.to ?? ['planner@agency.example']) {
    await db.query("INSERT INTO pm.participants (message_id, kind, address) VALUES ($1, 'to', $2)", [messageId, to]);
  }
  for (const project of fields.candidates ?? [ids.acme]) {
    await db.query("INSERT INTO pm.message_candidates (message_id, project_id, reason) VALUES ($1, $2, 'sender')", [messageId, project]);
  }
  return { conversation, message: messageId };
}

async function main() {
  // One table of plan item kinds (plan-item-kinds.ts) drives the card and the server: what it says
  // can be undone or restored must be exactly what undoItem and restoreItem in plans.ts handle.
  {
    const { readFileSync } = await import('node:fs');
    const { PLAN_ITEM_KINDS } = await import('../src/lib/communications/plan-item-kinds');
    const { PLAN_ITEM_TYPES } = await import('../src/lib/communications/triage-policy');
    const source = readFileSync(new URL('../src/lib/communications/plans.ts', import.meta.url), 'utf8');
    const casesIn = (fn: string) => {
      const start = source.indexOf(`export async function ${fn}(`);
      const body = source.slice(start, source.indexOf('\n}\n', start));
      return new Set([...body.matchAll(/case '([a-z_]+)'/g)].map((m) => m[1]));
    };
    const undoCases = casesIn('undoItem');
    const restoreCases = casesIn('restoreItem');
    const kinds = Object.entries(PLAN_ITEM_KINDS);
    check('every plan item type has a kind', PLAN_ITEM_TYPES.every((type) => type in PLAN_ITEM_KINDS));
    const undoWrong = kinds.filter(([type, kind]) => kind.undo !== undoCases.has(type)).map(([type]) => type);
    check('a kind marked undoable is exactly one undoItem handles', undoWrong.length === 0, undoWrong);
    const restoreWrong = kinds.filter(([type, kind]) => kind.restore !== restoreCases.has(type)).map(([type]) => type);
    check('a kind marked restorable is exactly one restoreItem handles', restoreWrong.length === 0, restoreWrong);
    check('nothing restores that cannot first be undone', kinds.every(([, kind]) => !kind.restore || kind.undo));
  }

  // The Add all toast: how many went in, and what did not, by name with why.
  {
    const { addAllWords } = await import('../src/lib/communications/plan-item-kinds');
    const items = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, name: `Task ${id.toUpperCase()}` }));
    const ok = (id: string) => ({ id, ok: true });
    const all = addAllWords(items, items.map((item) => ok(item.id)));
    check('add all: everything in says how many', all.text === 'Added 5' && all.tone === 'success' && all.failed.length === 0, all);
    const one = addAllWords(items, [ok('a'), ok('b'), ok('c'), ok('d'), { id: 'e', ok: false, error: 'That task is in Trash' }]);
    check('add all: one refused is named, with why', one.text === 'Added 4. Could not add "Task E": That task is in Trash.' && one.tone === 'info' && one.failed.join() === 'e', one);
    const two = addAllWords(items, [ok('a'), ok('b'), ok('c'), { id: 'd', ok: false, error: 'Gone' }, { id: 'e', ok: false, error: 'No access' }]);
    check('add all: several refused are counted plainly', two.text === 'Added 3. Could not add 2. Each one says why.' && two.failed.join() === 'd,e', two);
    const refused = { ok: false, error: 'You can no longer add to that project.' };
    const same = addAllWords(items.slice(0, 2), [{ id: 'A', ...refused }, { id: 'b', ...refused }]);
    check('add all: none in, for one reason, says it once (ids matched whatever their case)', same.text === 'Could not add 2: You can no longer add to that project.'
      && same.tone === 'error', same);
    const unanswered = addAllWords(items.slice(0, 2), [ok('a')]);
    check('add all: an id the answer left out did not go in', unanswered.text === 'Added 1. Could not add "Task B": There was no answer for it.', unanswered);

    // What Add all takes: groups stay whole, held ones wait, and a group the person ungrouped goes as it shows.
    const { addAllChoice, ungroupEdits } = await import('../src/lib/communications/plan-item-kinds');
    const plain = (itemId: string, parent: string | null = null) => ({ id: itemId, type: 'create_task', decision_reason: null, parent_item_id: parent });
    const held = (itemId: string, parent: string | null = null) => ({ ...plain(itemId, parent), decision_reason: 'The sender could not be checked, so this waits for you.' });
    const heldParent = addAllChoice([held('p'), plain('a', 'p'), plain('b', 'p'), plain('x')], new Set());
    check('add all: a piece whose parent is held waits with it, and the count says so',
      heldParent.items.map((i) => i.id).join() === 'x' && heldParent.count === 1, heldParent);
    const heldChild = addAllChoice([plain('p'), held('a', 'p'), plain('b', 'p')], new Set());
    check('add all: a parent with a held piece comes in through its plain piece, counted once',
      heldChild.items.map((i) => i.id).join() === 'b' && heldChild.count === 2, heldChild);
    const whole = addAllChoice([plain('p'), plain('a', 'p'), plain('b', 'p')], new Set());
    check('add all: a plain group goes whole, with no edits', whole.count === 3 && Object.keys(whole.edits).length === 0, whole);
    const loose = addAllChoice([held('p'), plain('a', 'p'), plain('b', 'p'), held('c', 'p')], new Set(['p']));
    check('add all: once ungrouped, the plain pieces go alone, each with its Ungroup, and the held parent waits',
      loose.items.map((i) => i.id).join() === 'a,b' && loose.count === 2
        && JSON.stringify(loose.edits) === JSON.stringify({ a: { parent_item: null }, b: { parent_item: null } }), loose);
    const looseParent = addAllChoice([plain('p'), plain('a', 'p'), held('c', 'p')], new Set(['p']));
    check('add all: an ungrouped parent goes alone even with a held piece, as do its plain pieces',
      looseParent.items.map((i) => i.id).join() === 'p,a' && looseParent.count === 2
        && JSON.stringify(looseParent.edits) === JSON.stringify({ p: { parent_item: null }, a: { parent_item: null } }), looseParent);
    check('select some: the chosen rows carry their Ungroup, the rest none',
      JSON.stringify(ungroupEdits([plain('p'), plain('a', 'p'), plain('x')], new Set(['p']))) === JSON.stringify({ p: { parent_item: null }, a: { parent_item: null } }));
  }

  // Who the work is aimed at: owner, company, teammate, client or other.
  {
    const { planItemSchema } = await import('../src/lib/communications/plan-schemas');
    const { PLAN_INTENTS } = await import('../src/lib/communications/triage-policy');
    const base = { type: 'add_context' as const, intent: PLAN_INTENTS[0], project_id: randomUUID(), category: 'business_context', content: 'Context.' };
    const read = (addressee?: string) => {
      const parsed = planItemSchema.safeParse(addressee === undefined ? base : { ...base, addressee });
      return parsed.success ? (parsed.data as { addressee: string }).addressee : `invalid: ${parsed.error.issues[0]?.message}`;
    };
    check('addressee: left out, the Owner', read() === 'owner', read());
    check('addressee: the company is accepted', read('company') === 'company', read('company'));
    check('addressee: a teammate is accepted', read('teammate') === 'teammate', read('teammate'));
    check('addressee: an unknown value is refused', read('boss').startsWith('invalid'), read('boss'));
  }
  // Near-duplicate titles and comments: the same work in other words matches, related work does not.
  {
    const { sameWork, commentKey } = await import('../src/lib/communications/duplicates');
    const pairs: [string, string, boolean][] = [
      ['Investigate Amazon margin differences', 'Investigate Amazon and Walmart.com margin differences', true],
      ['Investigate Walmart.com margin differences', 'Investigate Amazon and Walmart.com margin differences', true],
      ['Review Amazon margin drop', 'Review the Amazon margins drop', true],
      ['Amazon margin down 12% vs last week', 'Amazon margin down 9% vs last week', true],
      ['Investigate Amazon margin differences', 'Investigate Walmart.com margin differences', false],
      ['Update homepage hero copy', 'Update homepage footer links', false],
      ['Fix Amazon listing images', 'Investigate Amazon margin differences', false],
      ['Fix login', 'Fix login page on mobile Safari', false],
    ];
    for (const [a, b, same] of pairs) check(`duplicates: "${a}" and "${b}" ${same ? 'match' : 'differ'}`, sameWork(a, b) === same);
    check('duplicates: an alert comment that differs only in its time is the same',
      commentKey('Data health: run failed at 14:00 UTC. Shopify sync timed out.') === commentKey('Data health: run failed at 15:00 UTC. Shopify sync timed out.'));
    check('duplicates: a comment with another amount is not the same',
      commentKey('Client approved a budget of $5,000.') !== commentKey('Client approved a budget of $8,000.'));
    check('duplicates: a comment naming another invoice is not the same', commentKey('Invoice 1042 paid.') !== commentKey('Invoice 1043 paid.'));
    check('duplicates: a comment that differs only in its date is the same',
      commentKey('Sync failed on 2026-10-06, retrying.') === commentKey('Sync failed on 2026-10-07, retrying.') && commentKey('Run failed Oct 6, 2026 at 2:00 PM') === commentKey('Run failed Oct 7, 2026 at 3:15 pm'));
    check('duplicates: a comment that says something else is not',
      commentKey('Data health: run failed at 14:00 UTC.') !== commentKey('Data health: run recovered at 15:00 UTC.'));
  }

  const db = await createFullSchemaDatabase();
  await db.exec('RESET ROLE');
  const key = await seed(db);
  const server = await startFakePostgrest(db);
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: server.url, SUPABASE_SERVICE_ROLE_KEY: 'fake-service-key' });
  const q = async <T = Row>(sql: string, params: unknown[] = []) => {
    await db.exec('RESET ROLE');
    return (await db.query<T>(sql, params)).rows;
  };

  const planRoute = await import('../src/app/api/v1/inbox/messages/[id]/plan/route');
  const contextRoute = await import('../src/app/api/v1/inbox/messages/[id]/context/route');
  const queueRoute = await import('../src/app/api/v1/inbox/queue/route');
  const plansRoute = await import('../src/app/api/v1/inbox/plans/route');
  const signalRoute = await import('../src/app/api/v1/inbound-emails/signal/route');
  const plans = await import('../src/lib/communications/plans');
  const { resolveMemberAccess } = await import('../src/lib/api/access');
  const { getServiceClient } = await import('../src/lib/api/supabase-service');

  const call = async (handler: (request: NextRequest, context: never) => Promise<Response>, method: string, path: string, params: Record<string, string> = {}, body?: unknown) => {
    const response = await handler(new NextRequest(`http://localhost${path}`, {
      method,
      headers: { 'x-api-key': key, 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }), { params: Promise.resolve(params) } as never);
    return { status: response.status, body: await response.json() as Body };
  };
  const plan = (messageId: string, body: unknown) => call(planRoute.POST, 'POST', `/api/v1/inbox/messages/${messageId}/plan`, { id: messageId }, body);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

  try {
    // ---- A live plan --------------------------------------------------------------
    const first = await message(db);
    const live = await plan(first.message, {
      summary: 'Dana wants the hero image swapped and a size chart.',
      thread_summary: 'Hero image swap',
      idempotency_key: 'k1',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Add the size chart', evidence: 'add a size chart' },
        { type: 'comment', intent: 'change', task_id: ids.agentTask, text: 'Dana: use the beach photo.' },
        { type: 'add_reminder', intent: 'waiting_on', title: 'Chase Dana for the photo', remind_on: '2026-11-03', task_id: ids.agentTask },
        { type: 'reply_owed', intent: 'reply_owed', who: 'Dana', what: 'When the swap goes live', kind: 'info', project_id: ids.acme },
      ],
    });
    const items = (live.body.data?.items ?? []) as Row[];
    check('live: the plan is recorded and applied', live.status === 201 && live.body.data?.plan.status === 'applied' && items.length === 4, live.body);
    check('live: each item applied', items.every((i) => i.state === 'done' && i.decision === 'apply'), items.map((i) => [i.type, i.decision, i.state, i.error]));
    const created = items[0].task_id as string;
    const [task] = await q('SELECT title, project_id, deleted_at FROM pm.tasks WHERE id = $1', [created]);
    check('live: the new task exists on its project', task?.title === 'Add the size chart' && task.project_id === ids.acme, task);
    const links = await q('SELECT task_id, relation FROM pm.task_links WHERE message_id = $1 ORDER BY relation', [first.message]);
    check('live: the message links the new task (created) and the commented one (updated)',
      links.some((l) => l.task_id === created && l.relation === 'created') && links.some((l) => l.task_id === ids.agentTask && l.relation === 'updated'), links);
    const [triage] = await q('SELECT outcome, plan_id, question_for_human FROM pm.triage WHERE message_id = $1', [first.message]);
    check('live: a triage row records the plan for the Inbox and the summary feed', triage?.plan_id === live.body.data?.plan.id && triage.outcome === 'needs_reply', triage);
    const [status] = await q('SELECT status FROM pm.messages WHERE id = $1', [first.message]);
    check('live: nothing waits on a person, so the message is handled', status.status === 'handled', status);
    const [point] = await q("SELECT who, state FROM pm.reply_points WHERE conversation_id = $1", [first.conversation]);
    check('live: the reply owed is a point on the conversation', point?.who === 'Dana' && point.state === 'open', point);
    const [reminder] = await q('SELECT owner_id, source_message_id FROM pm.reminders WHERE title = $1', ['Chase Dana for the photo']);
    check('live: the reminder is Morgan\'s, from the message', reminder?.owner_id === ids.owner && reminder.source_message_id === first.message, reminder);
    await settle();
    const [notified] = await q("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_id = $1 AND is_read = false", [first.message]);
    check('live: a reply owed notifies Morgan', notified.n === 1, notified);

    // ---- Replay and conflict ----------------------------------------------------------
    const again = await plan(first.message, {
      summary: 'Dana wants the hero image swapped and a size chart.', thread_summary: 'Hero image swap', idempotency_key: 'k1',
      items: (live.body.data?.items as Row[]).map((i) => i.payload),
    });
    const [taskCount] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Add the size chart' AND deleted_at IS NULL");
    check('replay: the same key and body replays, no second task', again.status === 200 && again.body.data?.replayed === true && taskCount.n === 1, [again.status, taskCount]);
    const conflict = await plan(first.message, { summary: 'Something else', idempotency_key: 'k1', items: [] });
    check('replay: the same key with another body is 409', conflict.status === 409, conflict.body);

    // ---- A reminder with no date applies as unsure ------------------------------------
    const dateless = await message(db);
    const undated = await plan(dateless.message, {
      summary: 'Dana will send the logo files.',
      items: [{ type: 'add_reminder', intent: 'waiting_on', title: 'Check Dana sent the logo files', task_id: ids.agentTask }],
    });
    const [undatedItem] = (undated.body.data?.items ?? []) as Row[];
    check('dateless reminder: applies with Undo, its reason saying to check when', undated.status === 201 && undatedItem?.decision === 'apply' && undatedItem.state === 'done'
      && /No date/.test(String(undatedItem.decision_reason)), [undated.status, undatedItem?.decision, undatedItem?.state, undatedItem?.decision_reason]);

    // ---- Invalid items reject the plan ----------------------------------------------
    const bad = await message(db);
    const invalid = await plan(bad.message, {
      summary: 'Two things',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Fine one' },
        { type: 'comment', intent: 'change', task_id: id(999), text: 'On a task that does not exist' },
      ],
    });
    const [badPlans] = await q('SELECT count(*)::int AS n FROM pm.plans WHERE message_id = $1', [bad.message]);
    const [badTasks] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Fine one'");
    check('invalid: one bad item rejects the plan, naming it, and nothing is written',
      invalid.status === 422 && invalid.body.error?.details?.items?.[0]?.index === 1 && badPlans.n === 0 && badTasks.n === 0, [invalid.body, badPlans, badTasks]);

    // ---- Out of scope: proposed, notified, accepted as a person ------------------------
    const scoped = await message(db);
    const proposed = await plan(scoped.message, {
      summary: 'Dana also mentions Birch.',
      items: [{ type: 'create_task', intent: 'new_work', project_id: ids.birch, title: 'Birch landing page' }],
    });
    const proposal = (proposed.body.data?.items as Row[])?.[0];
    check('scope: another client\'s project is proposed, never applied', proposal?.decision === 'propose' && proposal.state === 'pending', proposal);
    const [birchTasks] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Birch landing page'");
    const [scopedStatus] = await q('SELECT status FROM pm.messages WHERE id = $1', [scoped.message]);
    check('scope: nothing is created and the message waits on a person', birchTasks.n === 0 && scopedStatus.status === 'needs_human', [birchTasks, scopedStatus]);
    await settle();
    const [waiting] = await q("SELECT title, link FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1 AND is_read = false", [scoped.message]);
    check('scope: Morgan is notified, with a link to the thread', !!waiting && String(waiting.link).includes(scoped.message), waiting);

    const service = getServiceClient();
    const ownerAccess = await resolveMemberAccess(service, ids.owner);
    const person = { db: service, memberId: ids.owner, access: ownerAccess!, channel: 'app' as const, asPerson: true };
    await plans.acceptItem(person, proposal.id as string, {}, 'Planner');
    const [accepted] = await q('SELECT state, resolved_by, task_id FROM pm.plan_items WHERE id = $1', [proposal.id]);
    const [filed] = await q('SELECT source FROM pm.conversation_projects WHERE conversation_id = $1 AND project_id = $2', [scoped.conversation, ids.birch]);
    check('accept: Morgan accepting applies it as his: task made, Birch filed as person', accepted.state === 'accepted' && accepted.resolved_by === ids.owner
      && !!accepted.task_id && filed?.source === 'person', [accepted, filed]);
    const [read] = await q("SELECT is_read FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1", [scoped.message]);
    check('accept: with nothing left waiting, the notification is read', read?.is_read === true, read);

    // ---- Suspicious sender (a failed signature, older mail read from its check): everything proposes ----
    const spoof = await message(db, { trust: 'untrusted' });
    await q(`UPDATE pm.messages SET auth = auth || '{"dkim":"fail"}'::jsonb WHERE id = $1`, [spoof.message]);
    const spoofed = await plan(spoof.message, { summary: 'Asks for a change', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Spoofed change' }] });
    check('trust: a suspicious sender\'s task is proposed', (spoofed.body.data?.items as Row[])?.[0]?.decision === 'propose', spoofed.body);

    // ---- A failed item, then a retry --------------------------------------------------
    await q('INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id) VALUES ($1, $2)', [ids.agentTask, ids.personTask]);
    const moving = await message(db, { candidates: [ids.acme, ids.birch] });
    const partialBody = {
      summary: 'Move the hero task and add a note', idempotency_key: 'k-partial',
      items: [
        { type: 'comment', intent: 'change', task_id: ids.personTask, text: 'Noted.' },
        { type: 'update_task', intent: 'change', task_id: ids.agentTask, changes: { project_id: ids.birch } },
      ],
    };
    const partial = await plan(moving.message, partialBody);
    const partialItems = (partial.body.data?.items ?? []) as Row[];
    check('partial: an item that cannot apply fails alone and the plan is partial',
      partial.body.data?.plan.status === 'partial' && partialItems[0]?.state === 'done' && partialItems[1]?.state === 'failed', partialItems.map((i) => [i.type, i.decision, i.state, i.error]));
    await plan(moving.message, partialBody);
    const [notes] = await q("SELECT count(*)::int AS n FROM pm.task_comments WHERE task_id = $1 AND text = 'Noted.' AND deleted_at IS NULL", [ids.personTask]);
    check('partial: a retry finishes what it can and adds nothing twice', notes.n === 1, notes);

    // ---- Shadow ---------------------------------------------------------------------
    const legacy = await message(db, { status: 'handled' });
    await q("INSERT INTO pm.task_links (message_id, task_id, relation) VALUES ($1, $2, 'updated')", [legacy.message, ids.agentTask]);
    // What the old triage left: its triage and the summary it wrote.
    await q("INSERT INTO pm.triage (message_id, outcome, summary) VALUES ($1, 'task', 'Updated the hero task')", [legacy.message]);
    await q("UPDATE pm.conversations SET summary = 'Hero swap, task updated' WHERE id = $1", [legacy.conversation]);
    await q("INSERT INTO pm.conversation_projects (conversation_id, project_id, source, message_id) VALUES ($1, $2, 'inferred', $3)", [legacy.conversation, ids.birch, legacy.message]);
    const liveContext = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${legacy.message}/context`, { id: legacy.message });
    const shadowContext = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${legacy.message}/context?mode=shadow`, { id: legacy.message });
    check('context: the live bundle shows the message\'s links; the shadow one leaves them out',
      (liveContext.body.data?.message.linked_tasks ?? []).length === 1 && (shadowContext.body.data?.message.linked_tasks ?? []).length === 0, [liveContext.body.error, shadowContext.body.error]);
    const inThread = (context: Body) => ((context.data?.message.thread.messages ?? []) as Row[]).find((m) => m.id === legacy.message);
    const liveEntry = inThread(liveContext.body);
    const shadowEntry = inThread(shadowContext.body);
    check('context: the live thread shows the message\'s triage, links and status; the shadow one leaves them out',
      !!(liveEntry?.latest_triage as Row | null)?.summary && (liveEntry?.linked_tasks as Row[]).length === 1 && liveEntry?.status === 'handled'
      && !!shadowEntry && shadowEntry.latest_triage === null && (shadowEntry.linked_tasks as Row[]).length === 0 && shadowEntry.status === 'new', [liveEntry, shadowEntry]);
    check('context: the live bundle has the summary the old triage wrote; the shadow one does not',
      liveContext.body.data?.message.thread.summary === 'Hero swap, task updated' && shadowContext.body.data?.message.thread.summary === null,
      [liveContext.body.data?.message.thread.summary, shadowContext.body.data?.message.thread.summary]);
    check('context: the shadow message itself is new and untriaged',
      liveContext.body.data?.message.latest_triage !== null && liveContext.body.data?.message.status === 'handled'
      && shadowContext.body.data?.message.latest_triage === null && shadowContext.body.data?.message.status === 'new', [liveContext.body.data?.message.status, shadowContext.body.data?.message.status]);
    check('context: the project the old triage filed is the live bundle\'s; the shadow one has none',
      liveContext.body.data?.message.project?.id === ids.birch && shadowContext.body.data?.message.project === null
      && (shadowContext.body.data?.message.projects ?? []).length === 0, [liveContext.body.data?.message.project, shadowContext.body.data?.message.project]);
    check('context: speaker, delivery and the projects in scope with their open tasks', liveContext.body.data?.speaker === 'client'
      && liveContext.body.data?.delivery === 'direct' && liveContext.body.data?.addressed_to_agent === true
      && (liveContext.body.data?.projects ?? []).some((p: Row) => p.id === ids.acme && (p.open_tasks as Row[]).length >= 2), liveContext.body.data);
    // A client whose mail tool adds an unsubscribe footer is still the client, not machine mail.
    const footered = await message(db);
    await db.query("UPDATE pm.messages SET auto_mail_reason = 'Unsubscribe link (newsletter)' WHERE id = $1", [footered.message]);
    const footeredContext = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${footered.message}/context`, { id: footered.message });
    check('context: a known person with a footer-only bulk guess is still the client', footeredContext.body.data?.speaker === 'client', footeredContext.body.data?.speaker);
    const shadow = await plan(legacy.message, {
      mode: 'shadow', summary: 'Shadow read', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Shadow only task' }],
    });
    const [shadowTasks] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Shadow only task'");
    const [shadowTriage] = await q('SELECT count(*)::int AS n FROM pm.triage WHERE message_id = $1', [legacy.message]);
    const [shadowStatus] = await q('SELECT status FROM pm.messages WHERE id = $1', [legacy.message]);
    const [shadowNotes] = await q('SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_id = $1', [legacy.message]);
    check('shadow: decisions recorded, nothing applied, no triage beyond the old one, no status change, no notification',
      shadow.status === 201 && (shadow.body.data?.items as Row[])?.[0]?.decision === 'apply' && (shadow.body.data?.items as Row[])?.[0]?.state === 'skipped'
      && shadowTasks.n === 0 && shadowTriage.n === 1 && shadowStatus.status === 'handled' && shadowNotes.n === 0, [shadow.body, shadowTasks, shadowTriage, shadowStatus, shadowNotes]);

    const compared = await call(plansRoute.GET, 'GET', '/api/v1/inbox/plans?days=7');
    const pair = ((compared.body.data?.messages ?? []) as Row[]).find((m) => m.message_id === legacy.message) as Row & { shadow: { items: Row[] }; older: { links: Row[] } };
    check('compare: a shadow plan is listed beside what the older triage did',
      pair?.shadow.items[0]?.what === 'Shadow only task' && pair.shadow.items[0]?.project === 'Acme'
      && pair.older.links.some((l) => l.task === 'Swap the hero image' && l.relation === 'updated'), compared.body);

    // ---- Undo -----------------------------------------------------------------------
    const agent = { db: service, memberId: ids.owner, access: ownerAccess!, channel: 'app' as const, asPerson: true };
    await plans.undoPlan(agent, live.body.data?.plan.id as string);
    const [undoneTask] = await q('SELECT deleted_at FROM pm.tasks WHERE id = $1', [created]);
    const [undonePoint] = await q('SELECT state FROM pm.reply_points WHERE conversation_id = $1', [first.conversation]);
    const [undoneReminder] = await q("SELECT deleted_at FROM pm.reminders WHERE title = 'Chase Dana for the photo'");
    check('undo: the created task and reminder go to Trash, the reply owed is resolved',
      !!undoneTask.deleted_at && undonePoint.state === 'resolved' && !!undoneReminder.deleted_at, [undoneTask, undonePoint, undoneReminder]);

    const dated = await message(db);
    const moved = await plan(dated.message, {
      summary: 'New date', items: [{ type: 'update_task', intent: 'change', task_id: ids.agentTask, changes: { due_date: '2026-11-14' } }],
    });
    const moveItem = (moved.body.data?.items as Row[])?.[0];
    check('fields: a date the agent set moves', moveItem?.decision === 'apply' && moveItem.state === 'done', moveItem);
    await q("UPDATE pm.tasks SET due_date = '2026-11-30' WHERE id = $1", [ids.agentTask]);
    const changed = await plans.undoItem(agent, moveItem.id as string);
    check('undo: a field a person changed since is left alone and reported', (changed as Row).changed_since === true, changed);
    const personDate = await message(db);
    const personMove = await plan(personDate.message, {
      summary: 'New date', items: [{ type: 'update_task', intent: 'change', task_id: ids.personTask, changes: { due_date: '2026-12-01' } }],
    });
    check('fields: a date a person set waits for them', (personMove.body.data?.items as Row[])?.[0]?.decision === 'propose', personMove.body);

    // ---- Questions and mute -------------------------------------------------------------
    const asking = await message(db);
    const asked = await plan(asking.message, { summary: 'Which brand?', items: [{ type: 'ask', intent: 'new_work', question: 'Curves or Nuts?', default: 'Curves' }] });
    check('ask: a question waits on its conversation', (asked.body.data?.items as Row[])?.[0]?.state === 'pending', asked.body);
    const followUp = await message(db, { conversation: asking.conversation });
    const second = await plan(followUp.message, { summary: 'Asks again', items: [{ type: 'ask', intent: 'new_work', question: 'Which brand again?' }] });
    check('ask: a second open question on the conversation is refused', second.status === 422 && second.body.error?.details?.reason === 'question_already_open', second.body);
    const [askTriage] = await q('SELECT question_for_human FROM pm.triage WHERE message_id = $1', [asking.message]);
    check('ask: the question and its default reach the Inbox', askTriage?.question_for_human === 'Curves or Nuts? Default: Curves', askTriage);

    const clientMute = await plan(followUp.message, { summary: 'Client says stop', items: [{ type: 'mute_conversation', intent: 'context' }] });
    check('mute: a client cannot mute', (clientMute.body.data?.items as Row[])?.[0]?.decision === 'reject', clientMute.body);
    const fromOwner = await message(db, { teammate: ids.owner, from: 'owner@agency.example', candidates: [] });
    const ownerMute = await plan(fromOwner.message, { summary: 'Ignore this thread', items: [{ type: 'mute_conversation', intent: 'owner_instruction' }] });
    const [muted] = await q('SELECT muted_at, muted_by FROM pm.conversations WHERE id = $1', [fromOwner.conversation]);
    check('mute: Morgan writing to Planner mutes the conversation', (ownerMute.body.data?.items as Row[])?.[0]?.decision === 'apply' && !!muted.muted_at && muted.muted_by === ids.planner, [ownerMute.body, muted]);

    // ---- Queue and signal -----------------------------------------------------------------
    const fresh = await message(db, { minutesAgo: 1 });
    const quiet = await message(db, { minutesAgo: 10 });
    const mutedNew = await message(db, { minutesAgo: 10 });
    await q('UPDATE pm.conversations SET muted_at = now() WHERE id = $1', [mutedNew.conversation]);
    const queue = await call(queueRoute.GET, 'GET', '/api/v1/inbox/queue?mode=plans');
    const queued = ((queue.body.data?.messages ?? []) as Row[]).map((m) => m.id);
    check('queue: a quiet conversation is ready; a busy or muted one is not',
      queued.includes(quiet.message) && !queued.includes(fresh.message) && !queued.includes(mutedNew.message), queue.body);
    const signal = await call(signalRoute.GET, 'GET', '/api/v1/inbox/signal');
    const newestReady = ((queue.body.data?.messages ?? []) as Row[]).map((m) => m.received_at as string)
      .sort((x, y) => Date.parse(y) - Date.parse(x))[0];
    check('signal: plan inboxes count apart from the old triage\'s new mail, with the newest ready time',
      signal.body.data?.new_count === 0 && signal.body.data?.plans_new_count >= 1 && signal.body.data?.shadow_pending_count === 0
        && !!newestReady && signal.body.data?.plans_newest_received_at === newestReady, signal.body);

    // ---- A person in the Inbox --------------------------------------------------------------
    const inboxPlans = await import('../src/lib/communications/inbox-plans');
    const inboxService = await import('../src/lib/communications/inbox-service');
    const ownerCtx = { service, access: ownerAccess!, memberId: ids.owner };
    const proposing = await message(db);
    const twoProposals = await plan(proposing.message, {
      summary: 'Two proposals and a reply owed',
      items: [
        { type: 'add_context', intent: 'context', project_id: ids.acme, category: 'business_context', content: 'Acme closes Dec 20 to Jan 5.' },
        { type: 'create_task', intent: 'new_work', project_id: ids.birch, title: 'Birch audit' },
        { type: 'reply_owed', intent: 'reply_owed', who: 'Dana', what: 'Holiday hours', kind: 'schedule' },
      ],
    });
    const [contextItem, birchItem, owedItem] = (twoProposals.body.data?.items ?? []) as Row[];
    const shown = (await inboxService.threadDetail(ownerCtx, proposing.conversation)).messages.find((m) => m.id === proposing.message);
    check('inbox: the thread shows the plan, item by item, and the reply owed',
      shown?.plan?.items.length === 3 && shown.plan.items.some((i) => i.state === 'pending' && i.label.startsWith('New task: Birch audit'))
      && shown.plan.items.some((i) => i.label.startsWith('Note for Acme')) && shown.reply_points?.[0]?.who === 'Dana', shown?.plan);

    // A suggestion names the reminder or lead it changes, only for someone who may see it.
    const named = await message(db);
    const [namedReminder] = await q("INSERT INTO pm.reminders (title, owner_id, created_by, source, project_id) VALUES ('Send the hosting quote', $1, $1, 'manual', $2) RETURNING id", [ids.tom, ids.acme]);
    const [privateReminder] = await q("INSERT INTO pm.reminders (title, owner_id, created_by, source) VALUES ('Toms secret errand', $1, $1, 'manual') RETURNING id", [ids.tom]);
    const [namedLead] = await q("INSERT INTO pm.leads (name) VALUES ('Harbor Bakery') RETURNING id");
    const [namedPlan] = await q("INSERT INTO pm.plans (message_id, conversation_id, mode, status, summary) VALUES ($1, $2, 'live', 'applied', 'Names') RETURNING id", [named.message, named.conversation]);
    const suggest = (position: number, type: string, payload: object) => q(`INSERT INTO pm.plan_items (plan_id, conversation_id, mode, position, type, intent, decision, state, payload)
      VALUES ($1, $2, 'live', $3, $4, 'change', 'propose', 'pending', $5)`, [namedPlan.id, named.conversation, position, type, JSON.stringify(payload)]);
    await suggest(0, 'update_reminder', { reminder_id: namedReminder.id, remind_on: '2026-12-28' });
    await suggest(1, 'complete_reminder', { reminder_id: namedReminder.id });
    await suggest(2, 'complete_reminder', { reminder_id: privateReminder.id });
    await suggest(3, 'log_interaction', { lead_id: namedLead.id, title: 'Asked for a quote' });
    const labels = async (context: typeof ownerCtx) => (await inboxService.threadDetail(context, named.conversation)).messages.find((m) => m.id === named.message)?.plan?.items.map((i) => i.label);
    const ownerSees = await labels(ownerCtx);
    check('inbox: a suggestion names the reminder it moves or ticks off, and the lead it notes', JSON.stringify(ownerSees) === JSON.stringify([
      'Move reminder: Send the hosting quote', 'Tick off reminder: Send the hosting quote', 'Tick off a reminder', 'Note on lead Harbor Bakery: Asked for a quote']), ownerSees);
    await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ids.inbox, ids.tom]);
    await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
      SELECT $1, key, 'app', effect FROM (VALUES ('leads.read', 'deny'), ('leads.read_all', 'deny'), ('inbound_email.read', 'allow')) AS v(key, effect) ON CONFLICT DO NOTHING`, [ids.tom]);
    const tomSees = await labels({ service, access: (await resolveMemberAccess(service, ids.tom))!, memberId: ids.tom });
    check('inbox: someone who may not read leads sees no lead name, and their own private reminder is named', !!tomSees && !JSON.stringify(tomSees).includes('Harbor Bakery')
      && tomSees[2] === 'Tick off reminder: Toms secret errand', tomSees);
    await q('UPDATE pm.reminders SET deleted_at = now() WHERE id = $1', [namedReminder.id]);
    check('inbox: a reminder in Trash is not named', (await labels(ownerCtx))?.[0] === 'Move a reminder', await labels(ownerCtx));
    await q('DELETE FROM pm.inbox_access WHERE inbox_id = $1 AND member_id = $2', [ids.inbox, ids.tom]);
    await q('DELETE FROM pm.team_member_permissions WHERE member_id = $1', [ids.tom]);

    await inboxPlans.acceptPlanItem(ownerCtx, contextItem.id as string);
    const [contextRow] = await q("SELECT is_active, source FROM pm.project_context WHERE content = 'Acme closes Dec 20 to Jan 5.'");
    check('inbox: accepting a fact adds it to the project\'s context', contextRow?.is_active === true && contextRow.source === 'agent', contextRow);
    await inboxPlans.dismissPlanItem(ownerCtx, birchItem.id as string);
    const [dismissed] = await q('SELECT state, resolved_by FROM pm.plan_items WHERE id = $1', [birchItem.id]);
    const [stillWaiting] = await q("SELECT is_read FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1", [proposing.message]);
    check('inbox: a dismissed proposal is resolved; the reply owed still waits, so the notification stays',
      dismissed.state === 'dismissed' && dismissed.resolved_by === ids.owner && stillWaiting?.is_read === false, [dismissed, stillWaiting]);
    const owedPoint = await q('SELECT id FROM pm.reply_points WHERE plan_item_id = $1', [owedItem.id]);
    await inboxPlans.resolveReplyPoint(ownerCtx, owedPoint[0].id as string);
    const [nowRead] = await q("SELECT is_read FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1", [proposing.message]);
    check('inbox: resolving the last thing waiting marks the notification read', nowRead?.is_read === true, nowRead);

    const undoing = await message(db);
    const toUndo = await plan(undoing.message, { summary: 'A task', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Undo me' }] });
    await inboxPlans.undoWholePlan(ownerCtx, toUndo.body.data?.plan.id as string);
    const [undoneByInbox] = await q("SELECT deleted_at FROM pm.tasks WHERE title = 'Undo me'");
    check('inbox: undoing a plan from the Inbox puts its task in Trash', !!undoneByInbox?.deleted_at, undoneByInbox);

    await inboxService.answerAgentQuestion(ownerCtx, asking.conversation, asking.message, 'Curves');
    const [answered] = await q("SELECT state, result FROM pm.plan_items WHERE conversation_id = $1 AND type = 'ask'", [asking.conversation]);
    check('inbox: answering the question resolves the plan\'s open question', answered?.state === 'accepted' && (answered.result as Row)?.answer === 'Curves', answered);

    const stale = await message(db);
    const staleProposal = await plan(stale.message, { summary: 'Old proposal', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.birch, title: 'Stale Birch idea' }] });
    const staleId = (staleProposal.body.data?.items as Row[])[0].id;
    // Suggestions are most of the agent's work now: two weeks is not long enough to lapse.
    await q("UPDATE pm.plan_items SET created_at = now() - interval '15 days' WHERE id = $1", [staleId]);
    await plans.expireWaiting(service);
    const [stillWaiting15] = await q('SELECT state FROM pm.plan_items WHERE id = $1', [staleId]);
    check('expiry: a suggestion two weeks old still waits', stillWaiting15.state === 'pending', stillWaiting15);
    await q("UPDATE pm.plan_items SET created_at = now() - interval '31 days' WHERE id = $1", [staleId]);
    const expired = await plans.expireWaiting(service);
    const [lapsed] = await q('SELECT state FROM pm.plan_items WHERE id = $1', [staleId]);
    check('expiry: a suggestion waiting over 30 days lapses quietly', expired.proposals >= 1 && lapsed.state === 'expired', [expired, lapsed]);

    // ---- Review fixes -----------------------------------------------------------------------
    // The inbox decides: a live plan on an inbox not switched to plans is recorded as shadow.
    await q("UPDATE pm.inboxes SET triage_mode = 'shadow' WHERE id = $1", [ids.inbox]);
    const shadowInbox = await message(db);
    const forced = await plan(shadowInbox.message, { mode: 'live', summary: 'Asked live', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Never made' }] });
    const [neverMade] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Never made'");
    check('mode: a live plan on a shadow inbox is recorded as shadow and applies nothing',
      forced.body.data?.plan.mode === 'shadow' && (forced.body.data?.items as Row[])[0]?.state === 'skipped' && neverMade.n === 0, [forced.body, neverMade]);
    await q("UPDATE pm.inboxes SET triage_mode = 'plans' WHERE id = $1", [ids.inbox]);

    // Accepting needs the project: a member who cannot open Birch cannot approve work there.
    const outside = await message(db);
    const birchProposal = await plan(outside.message, { summary: 'Birch work', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.birch, title: 'Birch only' }] });
    const tomAccess = await resolveMemberAccess(service, ids.tom);
    let refusedAccept = 0;
    try {
      await plans.acceptItem({ db: service, memberId: ids.tom, access: tomAccess!, channel: 'app', asPerson: true }, (birchProposal.body.data?.items as Row[])[0].id as string);
    } catch (error) { refusedAccept = (error as { statusCode?: number }).statusCode ?? 0; }
    const [birchOnly] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Birch only'");
    check('accept: a member who cannot open the project cannot approve work on it', refusedAccept === 403 && birchOnly.n === 0, [refusedAccept, birchOnly]);

    // A revert of something a person approved waits for them.
    const teammateNote = await message(db, { teammate: ids.tom, from: 'tom@agency.example' });
    const revertAccepted = await plan(teammateNote.message, { summary: 'Scrap it', items: [{ type: 'revert_item', intent: 'change', plan_item_id: contextItem.id }] });
    check('revert: undoing what a person approved is proposed, not applied', (revertAccepted.body.data?.items as Row[])?.[0]?.decision === 'propose', revertAccepted.body);

    // A message edits only the reminders its own conversation set.
    const [otherReminder] = await q("INSERT INTO pm.reminders (title, owner_id, created_by, source) VALUES ('Private', $1, $1, 'manual') RETURNING id", [ids.owner]);
    const nosy = await message(db);
    const tick = await plan(nosy.message, { summary: 'All sorted', items: [{ type: 'complete_reminder', intent: 'handoff', reminder_id: otherReminder.id }] });
    check('reminders: a message cannot tick off a reminder its conversation did not set',
      tick.status === 422 && tick.body.error?.details?.items?.[0]?.reason === 'reminder_not_on_this_conversation', tick.body);

    // One live plan at a time per message.
    const busy = await message(db);
    await q("INSERT INTO pm.plans (message_id, conversation_id, mode, status, summary) VALUES ($1, $2, 'live', 'applying', 'Running')", [busy.message, busy.conversation]);
    const overlapping = await plan(busy.message, { summary: 'Again', items: [] });
    check('concurrency: a second live plan while one is applying is refused', overlapping.status === 409 && overlapping.body.error?.details?.reason === 'plan_in_progress', overlapping.body);

    // Undoing an amendment puts the reply owed back as it was.
    const amendFirst = await message(db);
    const original = await plan(amendFirst.message, { summary: 'Asks the price', items: [{ type: 'reply_owed', intent: 'reply_owed', who: 'Dana', what: 'The price', kind: 'decision' }] });
    const [originalPoint] = await q('SELECT id FROM pm.reply_points WHERE plan_item_id = $1', [(original.body.data?.items as Row[])[0].id]);
    const amendSecond = await message(db, { conversation: amendFirst.conversation });
    const amended = await plan(amendSecond.message, { summary: 'Asks again', items: [{ type: 'reply_owed', intent: 'reply_owed', point_id: originalPoint.id, who: 'Dana', what: 'The price, urgently', kind: 'decision', urgent: true }] });
    await plans.undoItem(agent, (amended.body.data?.items as Row[])[0].id as string);
    const [restored] = await q('SELECT what, urgent, state FROM pm.reply_points WHERE id = $1', [originalPoint.id]);
    check('undo: undoing an amendment restores the reply owed, still open', restored.what === 'The price' && restored.urgent === false && restored.state === 'open', restored);

    // ---- Subtasks ---------------------------------------------------------------------
    // The context lists top-level tasks, each with its open subtasks under it.
    const build = id(40);
    await q(`INSERT INTO pm.tasks (id, project_id, title, created_by) VALUES ($1, $2, 'Build the product pages', $3)`, [build, ids.acme, ids.owner]);
    await q(`INSERT INTO pm.tasks (id, project_id, parent_task_id, title, created_by) VALUES ($1, $2, $3, 'Product page copy', $4)`, [id(41), ids.acme, build, ids.owner]);
    const piece = await message(db, { subject: 'Size chart' });
    const pieceContext = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${piece.message}/context`, { id: piece.message });
    const acmeTasks = (((pieceContext.body.data?.projects ?? []) as Row[]).find((p) => p.id === ids.acme)?.open_tasks ?? []) as Row[];
    const buildEntry = acmeTasks.find((t) => t.id === build);
    check('subtasks: the context nests a subtask under its parent, not beside it',
      ((buildEntry?.subtasks ?? []) as Row[]).some((s) => s.id === id(41)) && !acmeTasks.some((t) => t.id === id(41)), acmeTasks);
    // A new piece of an open task becomes its subtask.
    const nested = await plan(piece.message, {
      summary: 'Dana asks for a size chart on the product pages',
      items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_task_id: build, title: 'Add the size chart to the product pages' }],
    });
    const nestedId = (nested.body.data?.items as Row[] | undefined)?.[0]?.task_id as string | undefined;
    const [nestedTask] = nestedId ? await q('SELECT parent_task_id, project_id FROM pm.tasks WHERE id = $1', [nestedId]) : [];
    check('subtasks: a create_task with a parent makes a subtask of it', nested.status === 201 && nestedTask?.parent_task_id === build && nestedTask.project_id === ids.acme, [nested.body, nestedTask]);
    // A parent in another project, or one that is itself a subtask, is refused before anything is written.
    const wrongParent = await message(db);
    const refusedParents = await plan(wrongParent.message, {
      summary: 'Two bad parents',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.birch, parent_task_id: build, title: 'Wrong project' },
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_task_id: id(41), title: 'Too deep' },
      ],
    });
    const reasons = ((refusedParents.body.error?.details?.items ?? []) as Row[]).map((i) => i.reason);
    check('subtasks: a parent in another project, or a subtask as parent, is refused by name',
      refusedParents.status === 422 && reasons.includes('project_does_not_match_parent_task') && reasons.includes('parent_task_is_a_subtask'), refusedParents.body);

    // ---- Duplicate work and repeated comments --------------------------------------------
    // One email opens a combined margin task; the next plan splits it, and a later digest repeats it.
    const margins = await message(db, { subject: 'Margin report' });
    const combined = await plan(margins.message, {
      summary: 'Margins differ by channel',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Investigate Amazon and Walmart.com margin differences' },
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Investigate Amazon and Walmart margin differences' },
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Refresh the logo files' },
      ],
    });
    const combinedItems = (combined.body.data?.items ?? []) as Row[];
    check('duplicates: a task repeated in the same plan waits, naming the first; the rest apply',
      combinedItems[0]?.state === 'done' && combinedItems[1]?.decision === 'propose' && combinedItems[1]?.decision_reason === "Looks like 'Investigate Amazon and Walmart.com margin differences', also in this plan."
        && combinedItems[2]?.state === 'done', combinedItems.map((i) => [i.decision, i.state, i.decision_reason]));
    const split = await message(db, { conversation: margins.conversation });
    const splitPlan = await plan(split.message, {
      summary: 'One task per channel',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Investigate Amazon margin differences' },
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Investigate Walmart.com margin differences' },
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Update the shipping policy page' },
      ],
    });
    const splitItems = (splitPlan.body.data?.items ?? []) as Row[];
    // The combined task's repeat still waits from the first plan, so the split is not suggested again.
    check('duplicates: tasks that repeat a waiting suggestion are skipped, naming it',
      splitItems.slice(0, 2).every((i) => i.decision === 'reject' && i.state === 'skipped'
        && i.decision_reason === "Already suggested: 'Investigate Amazon and Walmart margin differences'."), splitItems.map((i) => [i.decision, i.state, i.decision_reason]));
    check('duplicates: related but different work still applies', splitItems[2]?.decision === 'apply' && splitItems[2]?.state === 'done', splitItems[2]);
    const digest = await message(db, { conversation: margins.conversation });
    const digestPlan = await plan(digest.message, { summary: 'Daily digest', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Investigate Amazon and Walmart margin differences again' }] });
    // It also looks like the open combined task, but a suggestion already waiting is the one a person will see.
    check('duplicates: a task this conversation already proposes is not suggested twice',
      ((digestPlan.body.data?.items ?? []) as Row[])[0]?.decision === 'reject'
        && ((digestPlan.body.data?.items ?? []) as Row[])[0]?.decision_reason === "Already suggested: 'Investigate Amazon and Walmart margin differences'.", digestPlan.body.data?.items);

    // Hourly alerts: the same comment from the same agent on the same task within a day is skipped.
    const alertTask = id(50);
    await q(`INSERT INTO pm.tasks (id, project_id, title, created_by) VALUES ($1, $2, 'Data health checks', $3)`, [alertTask, ids.acme, ids.owner]);
    const alertOne = await message(db, { subject: 'Data health: run failed' });
    const firstAlert = await plan(alertOne.message, { summary: 'Run failed', items: [{ type: 'comment', intent: 'context', task_id: alertTask, text: 'Data health: run failed at 14:00 UTC. Shopify sync timed out.' }] });
    const alertTwo = await message(db, { subject: 'Data health: run failed' });
    const secondAlert = await plan(alertTwo.message, { summary: 'Run failed again', items: [
      { type: 'comment', intent: 'context', task_id: alertTask, text: 'Data health: run failed at 15:00 UTC. Shopify sync timed out.' },
      { type: 'comment', intent: 'context', task_id: ids.personTask, text: 'Data health: run failed at 15:00 UTC. Shopify sync timed out.' },
    ] });
    const secondItems = (secondAlert.body.data?.items ?? []) as Row[];
    const alertComments = await q('SELECT text FROM pm.task_comments WHERE task_id = $1 AND deleted_at IS NULL', [alertTask]);
    check('comments: a repeat of the agent\'s comment on the task in the last day is skipped with a reason',
      ((firstAlert.body.data?.items ?? []) as Row[])[0]?.state === 'done' && secondItems[0]?.decision === 'reject' && secondItems[0]?.state === 'skipped'
        && secondItems[0]?.decision_reason === 'Same as the comment already left on this task in the last day.' && alertComments.length === 1,
      [secondItems.map((i) => [i.decision, i.state, i.decision_reason]), alertComments]);
    check('comments: the same text on another task still applies', secondItems[1]?.state === 'done', secondItems[1]);
    await q("UPDATE pm.task_comments SET created_at = now() - interval '25 hours' WHERE task_id = $1", [alertTask]);
    const alertThree = await message(db, { subject: 'Data health: run failed' });
    const thirdAlert = await plan(alertThree.message, { summary: 'Run failed a day later', items: [{ type: 'comment', intent: 'context', task_id: alertTask, text: 'Data health: run failed at 15:00 UTC. Shopify sync timed out.' }] });
    check('comments: the same comment after a day applies again', ((thirdAlert.body.data?.items ?? []) as Row[])[0]?.state === 'done', thirdAlert.body.data?.items);

    // ---- Suggestions first ------------------------------------------------------------------
    // Apply automatically off (every inbox's default): everything the policy allows waits as a
    // suggestion, email and meeting alike, under one bell notification per message.
    await q('UPDATE pm.inboxes SET auto_apply = false WHERE id = $1', [ids.inbox]);
    const suggested = await message(db, { subject: 'Launch checklist' });
    const suggestedPlan = await plan(suggested.message, {
      summary: 'Dana lists the launch work.',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Write the launch email' },
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Book the launch photo shoot' },
        { type: 'comment', intent: 'change', task_id: ids.agentTask, text: 'Dana: launch is the 14th.' },
        { type: 'add_reminder', intent: 'waiting_on', title: 'Chase Dana for the launch copy', remind_on: '2026-12-10' },
        { type: 'link_task', intent: 'context', task_id: ids.personTask, relation: 'related' },
        { type: 'reply_owed', intent: 'reply_owed', who: 'Dana', what: 'Confirm the launch date', kind: 'info', project_id: ids.acme },
      ],
    });
    const suggestedItems = (suggestedPlan.body.data?.items ?? []) as Row[];
    const work = suggestedItems.filter((i) => i.type !== 'reply_owed');
    check('suggestions first: with Apply automatically off, every change waits as a suggestion',
      suggestedPlan.status === 201 && work.length === 5 && work.every((i) => i.decision === 'propose' && i.state === 'pending'),
      suggestedItems.map((i) => [i.type, i.decision, i.state]));
    check('suggestions first: the reply owed still reaches a person at once', suggestedItems.find((i) => i.type === 'reply_owed')?.state === 'done', suggestedItems);
    const [launchTasks] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title IN ('Write the launch email', 'Book the launch photo shoot')");
    const [launchStatus] = await q('SELECT status FROM pm.messages WHERE id = $1', [suggested.message]);
    check('suggestions first: nothing is created and the message waits on a person', launchTasks.n === 0 && launchStatus.status === 'needs_human', [launchTasks, launchStatus]);
    await settle();
    const bells = await q("SELECT message FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1", [suggested.message]);
    check('suggestions first: five suggestions ring one bell, which counts them', bells.length === 1 && /5 suggestions to add/.test(String(bells[0].message)), bells);
    const addedOne = await inboxPlans.acceptPlanItem(ownerCtx, work[0].id as string);
    const [stillOne] = await q("SELECT count(*)::int AS n FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1", [suggested.message]);
    const [launchEmail] = await q("SELECT id FROM pm.tasks WHERE title = 'Write the launch email' AND deleted_at IS NULL");
    check('suggestions first: Add applies one as the person\'s; the bell stays one', !!addedOne && !!launchEmail && stillOne.n === 1, [addedOne, launchEmail, stillOne]);

    // Apply automatically on: what the policy allows applies, with Undo; money, an unverified
    // sender and a stranger still wait whatever the setting.
    await q('UPDATE pm.inboxes SET auto_apply = true WHERE id = $1', [ids.inbox]);
    const autoMsg = await message(db, { subject: 'Invoice and a banner' });
    const autoPlan = await plan(autoMsg.message, {
      summary: 'Dana wants a new banner and asks when the invoice is paid.',
      items: [
        { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Design the holiday banner' },
        { type: 'add_reminder', intent: 'money', title: 'Check the November invoice was paid', remind_on: '2026-12-15' },
      ],
    });
    const autoItems = (autoPlan.body.data?.items ?? []) as Row[];
    check('apply automatically: the banner task applies; the invoice reminder still waits',
      autoItems[0]?.decision === 'apply' && autoItems[0]?.state === 'done' && autoItems[1]?.decision === 'propose' && autoItems[1]?.state === 'pending'
        && /Money/.test(String(autoItems[1]?.decision_reason)), autoItems.map((i) => [i.type, i.decision, i.state, i.decision_reason]));
    const undoBanner = await inboxPlans.undoPlanItem(ownerCtx, autoItems[0].id as string);
    const [banner] = await q("SELECT deleted_at FROM pm.tasks WHERE title = 'Design the holiday banner'");
    check('apply automatically: the applied task keeps its Undo', !!banner?.deleted_at && !(undoBanner as Row).changed_since, [undoBanner, banner]);
    // Unverified is no sign of a fake: it follows the rules. Suspicious makes everything wait.
    const unverified = await message(db, { trust: 'unknown', subject: 'Quick favour' });
    const unverifiedPlan = await plan(unverified.message, { summary: 'A request', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Swap the footer logo' }] });
    check('apply automatically: an unverified sender\'s plain request applies', (unverifiedPlan.body.data?.items as Row[])?.[0]?.state === 'done', unverifiedPlan.body.data?.items);
    // A guest on the project (possibly the client's own people): the unverified sender's task waits.
    const guest = randomUUID();
    await q("INSERT INTO pm.team_members (id, name, role, email) VALUES ($1, 'Gail Guest', 'guest', 'gail@client.example')", [guest]);
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [ids.acme, guest]);
    const guestSeen = await message(db, { trust: 'unknown', subject: 'Quick favour for the shared board' });
    const guestPlan = await plan(guestSeen.message, { summary: 'A request', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Swap the sidebar logo' }] });
    check('apply automatically: on a project with a guest, an unverified sender\'s task waits', (guestPlan.body.data?.items as Row[])?.[0]?.state === 'pending', guestPlan.body.data?.items);
    await q('DELETE FROM pm.project_members WHERE member_id = $1', [guest]);
    const suspicious = await message(db, { trust: 'untrusted', subject: 'Quick favour, again' });
    await q(`UPDATE pm.messages SET auth = auth || '{"standing":"suspicious","signals":[{"code":"dkim_failed","text":"x"}]}'::jsonb WHERE id = $1`, [suspicious.message]);
    const suspiciousPlan = await plan(suspicious.message, { summary: 'A request', items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Swap the header logo' }] });
    check('apply automatically: a suspicious sender\'s request still waits', (suspiciousPlan.body.data?.items as Row[])?.[0]?.state === 'pending', suspiciousPlan.body.data?.items);
    const strangerMsg = await message(db, { from: 'someone@unknown.example', candidates: [], subject: 'Partnership' });
    const strangerPlan = await plan(strangerMsg.message, { summary: 'A pitch', items: [{ type: 'create_lead', intent: 'new_business', name: 'Unknown Co' }] });
    check('apply automatically: a stranger\'s lead still waits', (strangerPlan.body.data?.items as Row[])?.[0]?.state === 'pending', strangerPlan.body.data?.items);

    // ---- A personal inbox's person is its instruction-giver ------------------------------------
    // Tom (a Member) owns a personal inbox Planner sorts. Writing to Planner there, he gives
    // instructions as the Owner does on a shared inbox; on the shared inbox he stays a teammate.
    await q('UPDATE pm.inboxes SET auto_apply = false WHERE id = $1', [ids.inbox]);
    await q(`INSERT INTO pm.inboxes (id, name, address, handler_member_id, triage_mode, owner_member_id, created_by)
      VALUES ($1, 'Tom', 'tom@agency.example', $2, 'plans', $3, $3)`, [ids.tomInbox, ids.planner, ids.tom]);
    await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ids.tomInbox, ids.planner]);
    // Tom works on Acme only.
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ids.acme, ids.tom]);
    const tomAsks = await message(db, { inbox: ids.tomInbox, from: 'tom@agency.example', to: ['tom@agency.example'], teammate: ids.tom, subject: 'Planner, make a task' });
    // Written to the agent: its address is the inbox's own.
    await q("UPDATE pm.participants SET address = 'tom@agency.example' WHERE message_id = $1 AND kind = 'to'", [tomAsks.message]);
    const tomContext = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${tomAsks.message}/context`, { id: tomAsks.message });
    check('personal inbox: its person writing to the agent is the instruction-giver (speaker owner)', tomContext.body.data?.speaker === 'owner', tomContext.body.data?.speaker ?? tomContext.body);
    const tomPlan = await plan(tomAsks.message, { summary: 'Tom asks for a task.', items: [{ type: 'create_task', intent: 'owner_instruction', project_id: ids.acme, title: 'Tom asked for this task' }] });
    check('personal inbox: their own instruction applies with Apply automatically off', ((tomPlan.body.data?.items ?? []) as Row[])[0]?.state === 'done', tomPlan.body.data?.items ?? tomPlan.body);
    // Applied at once, it is held to Tom's own reach, as his Add would be: Birch is not his.
    const tomBirch = await message(db, { inbox: ids.tomInbox, from: 'tom@agency.example', to: ['tom@agency.example'], teammate: ids.tom, subject: 'Planner, a Birch task' });
    await q("UPDATE pm.participants SET address = 'tom@agency.example' WHERE message_id = $1 AND kind = 'to'", [tomBirch.message]);
    await q("INSERT INTO pm.message_candidates (message_id, project_id, reason) VALUES ($1, $2, 'sender') ON CONFLICT DO NOTHING", [tomBirch.message, ids.birch]);
    const tomBirchPlan = await plan(tomBirch.message, { summary: 'Tom asks for a Birch task.', items: [{ type: 'create_task', intent: 'owner_instruction', project_id: ids.birch, title: 'Tom wants this on Birch' }] });
    const tomBirchItem = ((tomBirchPlan.body.data?.items ?? []) as Row[])[0];
    const [tomBirchTask] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Tom wants this on Birch'");
    check('personal inbox: an instruction on a project the person cannot open is not applied with the agent\'s reach',
      tomBirchPlan.status === 201 && tomBirchItem?.state !== 'done' && tomBirchTask.n === 0, [tomBirchPlan.status, tomBirchItem?.decision, tomBirchItem?.state, tomBirchItem?.decision_reason, tomBirchTask]);
    // The scope and person-set checks for them are policy rows (verify-triage-policy.ts): a
    // verified teammate's message reaches every project open to messages, so the scope check
    // bites only on one that is not.
    const tomShared = await message(db, { from: 'tom@agency.example', teammate: ids.tom, subject: 'Planner, make a task' });
    const tomSharedContext = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${tomShared.message}/context`, { id: tomShared.message });
    const tomSharedPlan = await plan(tomShared.message, { summary: 'Tom asks for a task.', items: [{ type: 'create_task', intent: 'owner_instruction', project_id: ids.acme, title: 'Tom asked here too' }] });
    check('shared inbox: Tom stays a teammate and his request is a suggestion', tomSharedContext.body.data?.speaker === 'teammate'
      && ((tomSharedPlan.body.data?.items ?? []) as Row[])[0]?.state === 'pending', [tomSharedContext.body.data?.speaker, tomSharedPlan.body.data?.items]);
    await q('UPDATE pm.inboxes SET auto_apply = true WHERE id = $1', [ids.inbox]);

    // ---- Send back, then a new plan ----------------------------------------------------------
    // A plan after a send back is new work: never the earlier plan replayed from an idempotency key.
    const resent = await message(db, { subject: 'Homepage copy' });
    const firstTry = await plan(resent.message, {
      summary: 'Dana wants new homepage copy.', idempotency_key: 'session-1:homepage',
      items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Rewrite the homepage copy' }],
    });
    const firstPlanId = firstTry.body.data?.plan.id;
    await inboxService.sendBackToAgent(ownerCtx, resent.conversation, resent.message);
    const secondTry = await plan(resent.message, {
      summary: 'Dana wants new homepage copy.', idempotency_key: 'session-1:homepage',
      items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Rewrite the homepage copy' }],
    });
    check('send back: the same key and body after a send back plans afresh, not a replay',
      secondTry.status === 201 && secondTry.body.data?.replayed === false && !!secondTry.body.data?.plan.id && secondTry.body.data?.plan.id !== firstPlanId,
      [secondTry.status, secondTry.body.data?.replayed, firstPlanId, secondTry.body.data?.plan.id]);
    const [resentStatus] = await q('SELECT status FROM pm.messages WHERE id = $1', [resent.message]);
    check('send back: the new plan moves the message on from New', resentStatus.status !== 'new', resentStatus);
    const changedBody = await plan(resent.message, {
      summary: 'Dana wants new homepage copy, shorter.', idempotency_key: 'session-1:homepage',
      items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Rewrite the homepage copy, shorter' }],
    });
    check('send back: the key is still a key: another body with it now is 409', changedBody.status === 409, changedBody.body);
    const retried = await plan(resent.message, {
      summary: 'Dana wants new homepage copy.', idempotency_key: 'session-1:homepage',
      items: [{ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Rewrite the homepage copy' }],
    });
    check('send back: a retry of the new plan replays it', retried.status === 200 && retried.body.data?.replayed === true && retried.body.data?.plan.id === secondTry.body.data?.plan.id, retried.body.data?.plan);
    // The card's Replaced toggle reads the earlier reply from the thread.
    const resentThread = await inboxService.threadDetail(ownerCtx, resent.conversation);
    const resentShown = resentThread.messages.find((m) => m.id === resent.message);
    check('send back: the thread shows the new reply, with the one it replaced as earlier',
      resentShown?.plan?.id === secondTry.body.data?.plan.id && resentShown?.plan?.earlier?.id === firstPlanId && resentShown?.plan?.earlier?.summary === 'Dana wants new homepage copy.'
        && !resentShown?.plan?.earlier?.earlier, resentShown?.plan);
    // The older triage route: the same, a triage after a send back is recorded, never the old one replayed.
    const triageRoute = await import('../src/app/api/v1/inbound-emails/[id]/triage/route');
    const older = await message(db, { subject: 'Older triage' });
    const triageBody = { outcome: 'no_action', urgent: false, summary: 'Nothing to do yet.', idempotency_key: 'older-key-1', links: [] };
    const olderFirst = await call(triageRoute.POST, 'POST', `/api/v1/inbound-emails/${older.message}/triage`, { id: older.message }, triageBody);
    await inboxService.sendBackToAgent(ownerCtx, older.conversation, older.message);
    const olderSecond = await call(triageRoute.POST, 'POST', `/api/v1/inbound-emails/${older.message}/triage`, { id: older.message }, triageBody);
    const [olderStatus] = await q('SELECT status FROM pm.messages WHERE id = $1', [older.message]);
    check('send back: the older triage route records a new triage after a send back, not a replay',
      olderFirst.status === 201 && olderSecond.status === 201 && olderSecond.body.data?.replayed === false
        && olderSecond.body.data?.triage.id !== olderFirst.body.data?.triage.id && olderStatus.status === 'handled',
      [olderFirst.status, olderSecond.status, olderSecond.body.data?.replayed, olderStatus]);

    // The Idempotency-Key header's stored answer is dropped by a send back too.
    const headered = await message(db, { subject: 'Footer links' });
    await plan(headered.message, { summary: 'Footer links', items: [{ type: 'comment', intent: 'change', task_id: ids.personTask, text: 'Dana: footer links look fine.' }] });
    const headerPath = `/api/v1/inbox/messages/${headered.message}/plan`;
    await q(`INSERT INTO pm.api_idempotency_keys (api_key_id, path, idempotency_key, request_hash, state, response_status, response_body, completed_at)
      SELECT id, $1, 'hdr-1', 'h', 'completed', 201, '{}', now() FROM pm.api_keys LIMIT 1`, [headerPath]);
    await inboxService.sendBackToAgent(ownerCtx, headered.conversation, headered.message);
    const [stored] = await q('SELECT count(*)::int AS n FROM pm.api_idempotency_keys WHERE path = $1', [headerPath]);
    check('send back: a stored Idempotency-Key answer for the plan is dropped', stored.n === 0, stored);

    // ---- Groups, tags, who it is for, and repeats ---------------------------------------
    // A kickoff meeting splits the spring launch into a parent task and three pieces. With Apply
    // automatically off everything waits; Add on the parent makes all four, the pieces under it.
    {
      await q('UPDATE pm.inboxes SET auto_apply = false WHERE id = $1', [ids.inbox]);
      const groupItems = (body: Body) => (body.data?.items ?? []) as Row[];
      const kickoff = await message(db, { subject: 'Meeting transcript: Spring launch kickoff (Dec 7)' });
      await q("UPDATE pm.messages SET channel = 'meeting' WHERE id = $1", [kickoff.message]);
      const launch = await plan(kickoff.message, {
        summary: 'Kickoff: the spring launch, in three pieces.',
        items: [
          { type: 'create_task', intent: 'commitment', project_id: ids.acme, title: 'Run the spring launch', tags: ['launch', ' spring '], suggested_assignee_id: ids.tom },
          { type: 'create_task', intent: 'commitment', project_id: ids.acme, parent_item: 0, title: 'Write the launch email copy' },
          { type: 'create_task', intent: 'commitment', project_id: ids.acme, parent_item: 0, title: 'Book the product photo shoot', confidence: 'unsure' },
          { type: 'create_task', intent: 'commitment', project_id: ids.acme, parent_item: 0, title: 'Set up the launch landing page' },
        ],
      });
      const launchItems = groupItems(launch.body);
      check('groups: a meeting\'s parent and its three pieces all wait as suggestions',
        launch.status === 201 && launchItems.length === 4 && launchItems.every((i) => i.decision === 'propose' && i.state === 'pending'), [launch.status, launch.body.error, launchItems.map((i) => [i.decision, i.state])]);
      check('groups: an unsure piece from a meeting keeps why to check it', /not sure/.test(String(launchItems[2]?.decision_reason)), launchItems[2]?.decision_reason);
      const [launchTriage] = await q('SELECT question_for_human FROM pm.triage WHERE message_id = $1', [kickoff.message]);
      const [launchStatus] = await q('SELECT status FROM pm.messages WHERE id = $1', [kickoff.message]);
      check('groups: suggestions alone ask no question, and the meeting still waits on a person', launchTriage?.question_for_human === null && launchStatus.status === 'needs_human', [launchTriage, launchStatus]);
      const { waitingQuestions } = await import('../src/lib/communications/agent-read');
      const listed = (await waitingQuestions(service, [ids.inbox])).find((row) => row.message_id === kickoff.message);
      check('groups: the questions list still shows the waiting suggestions, counted from the plan items', listed?.suggestions_waiting === 4 && listed.question === '4 suggestions to add', listed);
      const shownGroup = (await inboxService.threadDetail(ownerCtx, kickoff.conversation)).messages.find((m) => m.id === kickoff.message)?.plan?.items ?? [];
      check('groups: the card shows each piece under its parent, and who the parent is for',
        shownGroup.filter((i) => i.parent_item_id === launchItems[0].id && i.parent_title === 'Run the spring launch').length === 3
          && shownGroup.find((i) => i.id === launchItems[0].id)?.suggested_assignee?.name === 'Tom', shownGroup.map((i) => [i.title, i.parent_title, i.suggested_assignee]));
      const added = await inboxPlans.acceptPlanItemView(ownerCtx, launchItems[0].id as string);
      const parentTask = added.created?.id;
      const launchTasks = await q<{ id: string; title: string; parent_task_id: string | null; tags: string[] }>(
        "SELECT id, title, parent_task_id, tags FROM pm.tasks WHERE title IN ('Run the spring launch', 'Write the launch email copy', 'Book the product photo shoot', 'Set up the launch landing page') AND deleted_at IS NULL");
      check('groups: Add on the parent makes four tasks, the three pieces as its subtasks',
        !!parentTask && launchTasks.length === 4 && launchTasks.filter((t) => t.parent_task_id === parentTask).length === 3
          && (added.children ?? []).length === 3 && (added.children ?? []).every((c) => c.item.state === 'accepted'), [parentTask, launchTasks, added.children?.map((c) => c.item.state)]);
      const spring = launchTasks.find((t) => t.id === parentTask);
      check('groups: the parent carries its tags, trimmed', JSON.stringify(spring?.tags) === JSON.stringify(['launch', 'spring']), spring);
      const springPeople = await q<{ member_id: string }>('SELECT member_id FROM pm.task_assignees WHERE task_id = $1', [parentTask]);
      check('who it is for: a person\'s Add gives the task to the member the agent suggested', springPeople.length === 1 && springPeople[0].member_id === ids.tom, springPeople);
      const { syncWaitingNotification } = plans;
      await syncWaitingNotification(service, { id: kickoff.message, thread_id: kickoff.conversation, inbox_id: ids.inbox, subject: 'Meeting transcript: Spring launch kickoff (Dec 7)' }, 'Planner');
      const [groupBell] = await q("SELECT is_read FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1", [kickoff.message]);
      check('groups: with the whole group added nothing waits, so the bell is read', groupBell?.is_read === true, groupBell);

      // Adding a piece first adds its parent, then the piece under it; the other piece keeps waiting.
      const pricingMsg = await message(db, { subject: 'Pricing page' });
      const pricing = groupItems((await plan(pricingMsg.message, {
        summary: 'Dana wants the pricing page refreshed.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Refresh the pricing page' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Update the plan comparison table' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Rewrite the pricing FAQ' },
        ],
      })).body);
      const tableFirst = await inboxPlans.acceptPlanItemView(ownerCtx, pricing[1].id as string);
      const [pricingParent] = await q<{ id: string }>("SELECT id FROM pm.tasks WHERE title = 'Refresh the pricing page' AND deleted_at IS NULL");
      const [tableTask] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Update the plan comparison table' AND deleted_at IS NULL");
      const [faqWaits] = await q('SELECT state FROM pm.plan_items WHERE id = $1', [pricing[2].id]);
      check('groups: Add on a piece adds its parent first, then the piece under it; its sibling still waits',
        tableFirst.parent?.item.state === 'accepted' && !!pricingParent && tableTask?.parent_task_id === pricingParent.id && faqWaits.state === 'pending',
        [tableFirst.parent?.item.state, pricingParent, tableTask, faqWaits]);
      await inboxPlans.acceptPlanItem(ownerCtx, pricing[2].id as string);
      const [faqTask] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Rewrite the pricing FAQ' AND deleted_at IS NULL");
      check('groups: a piece added after its parent goes under the parent\'s task', faqTask?.parent_task_id === pricingParent?.id, faqTask);

      // A piece whose parent's task is done by now is added as a top-level task, not under it.
      const photoMsg = await message(db, { subject: 'Photo refresh' });
      const photo = groupItems((await plan(photoMsg.message, {
        summary: 'New product photos for the shop.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Refresh the product photos' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Reshoot the hero image' },
        ],
      })).body);
      await inboxPlans.dismissPlanItem(ownerCtx, photo[1].id as string);
      const photoParent = await inboxPlans.acceptPlanItem(ownerCtx, photo[0].id as string);
      await q("UPDATE pm.tasks SET status = 'done' WHERE id = $1", [photoParent.task_id]);
      await inboxPlans.restorePlanItem(ownerCtx, photo[1].id as string);
      await inboxPlans.acceptPlanItem(ownerCtx, photo[1].id as string);
      const [hero] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Reshoot the hero image' AND deleted_at IS NULL");
      check('groups: a piece whose parent task is done by now is added as a top-level task', !!hero && hero.parent_task_id === null, hero);

      // Add all with a piece's own edits: the parent leaves it for them, and it still goes under the parent.
      const signMsg = await message(db, { subject: 'Shop signage' });
      const sign = groupItems((await plan(signMsg.message, {
        summary: 'New signage for the shop.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Order new shop signage' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Measure the window' },
        ],
      })).body);
      const bulk = await inboxPlans.bulkPlanItems(ownerCtx, { action: 'accept', ids: [sign[0].id as string, sign[1].id as string], edits: { [sign[1].id as string]: { title: 'Measure the front window' } } });
      const [signParent] = await q<{ id: string }>("SELECT id FROM pm.tasks WHERE title = 'Order new shop signage' AND deleted_at IS NULL");
      const [windowTask] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Measure the front window' AND deleted_at IS NULL");
      check('groups: Add all keeps a piece\'s own edits when its parent is in the same request, under the parent',
        bulk.results.every((r) => r.ok) && !!windowTask && windowTask.parent_task_id === signParent?.id, [bulk.results, windowTask, signParent]);

      // Ungroup: the piece becomes a top-level task; a piece moved away from its parent's project is refused.
      const blogMsg = await message(db, { subject: 'Blog move', candidates: [ids.acme, ids.birch] });
      const blog = groupItems((await plan(blogMsg.message, {
        summary: 'The blog moves to the new site.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Move the blog to the new site' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Redirect the old blog links' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Export the blog comments' },
        ],
      })).body);
      let moved = 0;
      let movedReason = '';
      try {
        await inboxPlans.acceptPlanItem(ownerCtx, blog[2].id as string, { project_id: ids.birch });
      } catch (error) {
        moved = (error as { status?: number }).status ?? 0;
        movedReason = (error as Error).message;
      }
      check('groups: a piece cannot move to another project than its parent\'s while grouped', moved === 422 && /Ungroup/.test(movedReason), [moved, movedReason]);
      await inboxPlans.acceptPlanItem(ownerCtx, blog[1].id as string, { parent_item: null });
      const [redirect] = await q<{ parent_task_id: string | null; project_id: string }>("SELECT parent_task_id, project_id FROM pm.tasks WHERE title = 'Redirect the old blog links' AND deleted_at IS NULL");
      const [blogParent] = await q('SELECT state FROM pm.plan_items WHERE id = $1', [blog[0].id]);
      const [ungrouped] = await q("SELECT payload ? 'parent_item' AS grouped FROM pm.plan_items WHERE id = $1", [blog[1].id]);
      check('groups: Ungroup adds the piece as a top-level task in its project, recorded as ungrouped; the parent still waits',
        redirect?.parent_task_id === null && redirect.project_id === ids.acme && blogParent.state === 'pending' && ungrouped?.grouped === false, [redirect, blogParent, ungrouped]);

      // Skip the parent: its waiting pieces are skipped too, and one Restore brings them all back.
      const skipped = await inboxPlans.dismissPlanItemView(ownerCtx, blog[0].id as string);
      const blogStates = await q<{ id: string; state: string }>('SELECT id, state FROM pm.plan_items WHERE id = ANY($1::uuid[])', [[blog[0].id, blog[2].id]]);
      check('groups: skipping a parent skips its waiting pieces with it',
        blogStates.every((row) => row.state === 'dismissed') && (skipped.children ?? []).length === 1, [blogStates, skipped.children]);
      const restored = await inboxPlans.restorePlanItemView(ownerCtx, blog[0].id as string);
      const backStates = await q<{ state: string }>('SELECT state FROM pm.plan_items WHERE id = ANY($1::uuid[])', [[blog[0].id, blog[2].id]]);
      check('groups: one Restore brings the parent and its pieces back', backStates.every((row) => row.state === 'pending') && (restored.children as unknown[] | undefined)?.length === 1, [backStates, restored]);
      // A piece whose parent was skipped is added as a top-level task, as Ungroup makes it.
      await inboxPlans.dismissPlanItem(ownerCtx, blog[0].id as string);
      await inboxPlans.restorePlanItem(ownerCtx, blog[2].id as string);
      await inboxPlans.acceptPlanItem(ownerCtx, blog[2].id as string);
      const [comments] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Export the blog comments' AND deleted_at IS NULL");
      check('groups: a piece whose parent was skipped is added as a top-level task', !!comments && comments.parent_task_id === null, comments);

      // Ungroup on a parent: it is added alone; its pieces wait on, each its own top-level task once added.
      const kitMsg = await message(db, { subject: 'Press kit' });
      const kit = groupItems((await plan(kitMsg.message, {
        summary: 'A press kit, in two pieces.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Build the press kit' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Gather the press photos' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Write the founder bio' },
        ],
      })).body);
      const kitAlone = await inboxPlans.acceptPlanItemView(ownerCtx, kit[0].id as string, { parent_item: null });
      const kitStates = await q<{ id: string; state: string; grouped: boolean }>("SELECT id, state, payload ? 'parent_item' AS grouped FROM pm.plan_items WHERE id = ANY($1::uuid[])", [[kit[1].id, kit[2].id]]);
      check('groups: Ungroup on the parent adds it alone; its pieces still wait, recorded as ungrouped',
        kitAlone.item.state === 'accepted' && kitStates.every((row) => row.state === 'pending' && !row.grouped)
          && (kitAlone.children ?? []).length === 2 && (kitAlone.children ?? []).every((c) => c.item.state === 'pending' && !c.item.parent_item_id), [kitAlone.item.state, kitStates, kitAlone.children]);
      await inboxPlans.acceptPlanItem(ownerCtx, kit[1].id as string);
      const [photos] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Gather the press photos' AND deleted_at IS NULL");
      check('groups: a piece of an ungrouped parent is added as a top-level task', !!photos && photos.parent_task_id === null, photos);

      // The card's words: a change from and to, files, a lead, and what went back with a send back.
      const wordsMsg = await message(db, { subject: 'Footer date', candidates: [ids.acme, ids.birch] });
      const wordsPlan = groupItems((await plan(wordsMsg.message, {
        summary: 'Footer links move a few weeks, a new lead, and a note.',
        items: [
          { type: 'update_task', intent: 'change', task_id: ids.personTask, changes: { due_date: '2026-12-15', priority: 'high' } },
          { type: 'create_lead', intent: 'new_business', name: 'Dana Lee', company: 'Acme Labs' },
          { type: 'add_reminder', intent: 'waiting_on', title: 'Chase the footer copy', remind_on: '2026-12-09', remind_at: '09:00' },
        ],
      })).body);
      await inboxService.sendBackToAgent(ownerCtx, wordsMsg.conversation, wordsMsg.message);
      await plan(wordsMsg.message, { summary: 'Footer links move.', items: [{ type: 'update_task', intent: 'change', task_id: ids.personTask, changes: { due_date: '2026-12-15' } }] });
      const wordsShown = (await inboxService.threadDetail(ownerCtx, wordsMsg.conversation)).messages.find((m) => m.id === wordsMsg.message)?.plan;
      const wordsEarlier = wordsShown?.earlier?.items ?? [];
      const footerChange = wordsShown?.items[0]?.changes ?? [];
      check('words: a task change says what it moves from and to',
        JSON.stringify(footerChange) === JSON.stringify([{ field: 'due_date', from: '2026-11-20', to: '2026-12-15' }]), footerChange);
      check('words: a lead says who and where; a reminder keeps its time',
        wordsEarlier.find((i) => i.type === 'create_lead')?.lead?.company === 'Acme Labs' && wordsEarlier.find((i) => i.type === 'add_reminder')?.remind_at === '09:00', wordsEarlier);
      check('words: what waited when the email went back to the agent says it was sent back',
        wordsPlan.length === 3 && wordsEarlier.length === 3 && wordsEarlier.every((i) => i.state === 'expired' && i.sent_back === true), wordsEarlier.map((i) => [i.state, i.sent_back]));
      const expiredChange = wordsEarlier.find((i) => i.type === 'update_task')?.changes ?? [];
      check('words: a change that never applied does not guess what it moved from',
        expiredChange.length === 2 && expiredChange.every((change) => !('from' in change)), expiredChange);
      // Added: it says what it moved from (what the apply recorded), not the task as it is now.
      await inboxPlans.acceptPlanItem(ownerCtx, wordsShown!.items[0].id);
      const appliedShown = (await inboxService.threadDetail(ownerCtx, wordsMsg.conversation)).messages.find((m) => m.id === wordsMsg.message)?.plan;
      const appliedChange = appliedShown?.items[0]?.changes ?? [];
      check('words: an added change still says what it moved from, not the new value twice',
        appliedShown?.items[0]?.state === 'accepted' && JSON.stringify(appliedChange) === JSON.stringify([{ field: 'due_date', from: '2026-11-20', to: '2026-12-15' }]), appliedChange);
      await inboxPlans.undoPlanItem(ownerCtx, wordsShown!.items[0].id);

      // A failed item: Retry adds it as the person's (failing again, it stays failed); Skip waves it off.
      await q('UPDATE pm.inboxes SET auto_apply = true WHERE id = $1', [ids.inbox]);
      const stuckTask = id(next++);
      const blocker = id(next++);
      const deeper = id(next++);
      await q("INSERT INTO pm.tasks (id, project_id, title, created_by) VALUES ($1, $4, 'Move the sitemap', $5), ($2, $4, 'Sitemap blocker', $5), ($3, $4, 'Sitemap audit', $5)",
        [stuckTask, blocker, deeper, ids.acme, ids.planner]);
      await q('INSERT INTO pm.task_dependencies (task_id, blocked_by_task_id) VALUES ($1, $2), ($2, $3)', [stuckTask, blocker, deeper]);
      const failMsg = await message(db, { candidates: [ids.acme, ids.birch] });
      const failing = groupItems((await plan(failMsg.message, {
        summary: 'Move the sitemap task to Birch, twice over.',
        items: [
          { type: 'update_task', intent: 'change', task_id: stuckTask, changes: { project_id: ids.birch } },
          { type: 'update_task', intent: 'change', task_id: blocker, changes: { project_id: ids.birch } },
        ],
      })).body);
      await q('UPDATE pm.inboxes SET auto_apply = false WHERE id = $1', [ids.inbox]);
      let retryFailed = 0;
      try {
        await inboxPlans.acceptPlanItem(ownerCtx, failing[0].id as string);
      } catch (error) {
        retryFailed = (error as { status?: number }).status ?? 500;
      }
      const [stillFailed] = await q('SELECT state FROM pm.plan_items WHERE id = $1', [failing[0].id]);
      check('failed: Retry that fails again leaves it failed', failing[0]?.state === 'failed' && retryFailed > 0 && stillFailed.state === 'failed', [failing[0]?.state, retryFailed, stillFailed]);
      await q('DELETE FROM pm.task_dependencies WHERE task_id = $1', [stuckTask]);
      const retried = await inboxPlans.acceptPlanItemView(ownerCtx, failing[0].id as string);
      const [movedTask] = await q<{ project_id: string }>('SELECT project_id FROM pm.tasks WHERE id = $1', [stuckTask]);
      check('failed: Retry adds it as the person\'s', retried.item.state === 'accepted' && movedTask.project_id === ids.birch, [retried.item.state, movedTask]);
      const skippedFailed = await inboxPlans.dismissPlanItemView(ownerCtx, failing[1].id as string);
      check('failed: Skip waves a failed item off', failing[1]?.state === 'failed' && skippedFailed.item.state === 'dismissed', [failing[1]?.state, failing[1]?.error, skippedFailed.item.state]);

      // A group whose parent failed when it applied on its own: its piece failed with it, and Retry on
      // the piece adds the parent first, then the piece under it (never a top-level task).
      await db.exec(`CREATE FUNCTION pm.test_refuse_launch_kit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.title = 'Build the launch kit' THEN RAISE EXCEPTION 'The launch kit cannot be made right now'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER test_refuse_launch_kit BEFORE INSERT ON pm.tasks FOR EACH ROW EXECUTE FUNCTION pm.test_refuse_launch_kit();`);
      await q('UPDATE pm.inboxes SET auto_apply = true WHERE id = $1', [ids.inbox]);
      const kitFailMsg = await message(db, { subject: 'Launch kit' });
      const kitFail = groupItems((await plan(kitFailMsg.message, {
        summary: 'A launch kit, with one piece.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Build the launch kit' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Book the launch photographer' },
        ],
      })).body);
      await q('UPDATE pm.inboxes SET auto_apply = false WHERE id = $1', [ids.inbox]);
      await db.exec('DROP TRIGGER test_refuse_launch_kit ON pm.tasks; DROP FUNCTION pm.test_refuse_launch_kit();');
      const pieceRetry = await inboxPlans.acceptPlanItemView(ownerCtx, kitFail[1].id as string);
      const [kitParent] = await q<{ id: string }>("SELECT id FROM pm.tasks WHERE title = 'Build the launch kit' AND deleted_at IS NULL");
      const [photographer] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Book the launch photographer' AND deleted_at IS NULL");
      check('failed: Retry on a piece of a failed parent retries the parent first, then the piece under it',
        kitFail[0]?.state === 'failed' && kitFail[1]?.state === 'failed' && pieceRetry.item.state === 'accepted' && pieceRetry.parent?.item.state === 'accepted'
          && !!kitParent && photographer?.parent_task_id === kitParent.id, [kitFail.map((i) => [i.state, i.error]), pieceRetry.parent?.item.state, kitParent, photographer]);

      // Reopen without Mark handled's receipt: the newest handled email needs you again; the reminder it closed stays closed.
      const reopenFirst = await message(db, { subject: 'Footer copy', status: 'needs_human', minutesAgo: 40 });
      const reopenLater = await message(db, { conversation: reopenFirst.conversation, subject: 'Re: Footer copy', status: 'needs_human', minutesAgo: 10 });
      await q("INSERT INTO pm.reminders (owner_id, created_by, title, source_message_id) VALUES ($1, $1, 'Reply to Dana', $2)", [ids.owner, reopenLater.message]);
      const markedFooter = await inboxService.markThreadHandled(ownerCtx, reopenFirst.conversation);
      const reopenedFooter = await inboxService.reopenThread(ownerCtx, reopenFirst.conversation);
      const footerRows = await q<{ id: string; status: string; reviewed_at: string | null }>('SELECT id, status, reviewed_at FROM pm.messages WHERE thread_id = $1 ORDER BY received_at', [reopenFirst.conversation]);
      const [footerReminder] = await q<{ status: string }>('SELECT status FROM pm.reminders WHERE source_message_id = $1', [reopenLater.message]);
      check('reopen: the newest handled email needs you again, unreviewed; the earlier one and the closed reminder stay',
        markedFooter.closed_reminders.length === 1 && reopenedFooter.message_id === reopenLater.message
          && footerRows[0].status === 'handled' && !!footerRows[0].reviewed_at && footerRows[1].status === 'needs_human' && footerRows[1].reviewed_at === null
          && footerReminder?.status === 'done', [markedFooter.closed_reminders, reopenedFooter, footerRows, footerReminder]);
      const footerList = await inboxService.listThreads(ownerCtx, { inboxId: null, projectId: null, tab: 'everything', search: '', limit: 200, offset: 0 });
      check('reopen: the list reads it as needing you', footerList.threads.find((t) => t.id === reopenFirst.conversation)?.state === 'needs_you');
      let reopenAgain = 0;
      try {
        await inboxService.reopenThread(ownerCtx, reopenFirst.conversation);
      } catch (error) {
        reopenAgain = (error as { status?: number }).status ?? 500;
      }
      check('reopen: a thread that already waits is refused (409)', reopenAgain === 409, reopenAgain);

      // A teammate's forward that failed its check: the list pill names the forwarder as the open thread does (the member's name).
      const forward = await message(db, { subject: 'Fwd: New bank details', from: 'morgan.home@mail.example' });
      await q("UPDATE pm.participants SET name = 'M at home' WHERE message_id = $1 AND kind = 'from'", [forward.message]);
      await q(`UPDATE pm.messages SET routing_basis = 'forwarded_original', forwarded_by_member_id = $2, original_from_address = 'billing@crest.example',
        original_from_name = 'Crest Billing', is_forward = true, status = 'needs_human', auth = $3 WHERE id = $1`,
      [forward.message, ids.owner, JSON.stringify({ trust: 'untrusted', dkim: 'fail', from_domain: 'mail.example' })]);
      const forwardList = await inboxService.listThreads(ownerCtx, { inboxId: null, projectId: null, tab: 'everything', search: '', limit: 200, offset: 0 });
      const forwardPill = forwardList.threads.find((t) => t.id === forward.conversation)?.sender_warning;
      check('forward: the list\'s warning names the forwarder by their member name', forwardPill?.label === 'About the forwarder, Morgan Lee', forwardPill);

      // Repeats: a suggestion already waiting is not suggested twice, and its pieces go with it;
      // a lookalike of an open task waits, saying so.
      const repeatMsg = await message(db, { conversation: pricingMsg.conversation, subject: 'Re: Pricing page' });
      await q("INSERT INTO pm.plan_items (plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, decision_reason, state) SELECT plan_id, 9, conversation_id, 'live', 'create_task', 'new_work', $2, $3::jsonb, 'propose', 'x', 'pending' FROM pm.plan_items WHERE id = $1",
        [pricing[0].id, ids.acme, JSON.stringify({ type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Add a holiday discount banner' })]);
      const repeat = groupItems((await plan(repeatMsg.message, {
        summary: 'Dana repeats the banner and asks for the hero again.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Add the holiday discount banner' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, title: 'Pick the banner colours' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Swap the hero image' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Plan the newsletter for January' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Plan the January newsletter' },
        ],
      })).body);
      check('repeats: a suggestion already waiting is skipped, naming it, so nobody sees it twice',
        repeat[0]?.decision === 'reject' && repeat[0]?.decision_reason === "Already suggested: 'Add a holiday discount banner'.", repeat[0]);
      check('groups: a piece of a skipped parent is skipped with it', repeat[1]?.decision === 'reject' && repeat[1]?.decision_reason === 'Its parent task was not added.', repeat[1]);
      check('repeats: a lookalike of an open task still waits, its reason naming it',
        repeat[2]?.decision === 'propose' && repeat[2]?.decision_reason === "Looks like 'Swap the hero image', already open.", repeat[2]);
      check('repeats: the same suggestion twice in one plan is suggested once',
        repeat[3]?.decision === 'propose' && repeat[4]?.decision === 'reject' && repeat[4]?.decision_reason === "Already suggested: 'Plan the newsletter for January'.", [repeat[3], repeat[4]]);

      // Bad groups and an unknown member are refused before anything is written.
      const badGroupMsg = await message(db, { candidates: [ids.acme, ids.birch] });
      const badGroup = await plan(badGroupMsg.message, {
        summary: 'Bad groups',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'A parent' },
          { type: 'create_task', intent: 'new_work', project_id: ids.birch, parent_item: 0, title: 'In another project' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 1, title: 'Under a piece' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 3, title: 'Under itself' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 0, parent_task_id: ids.agentTask, title: 'Two parents' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'For a stranger', suggested_assignee_id: randomUUID() },
        ],
      });
      const badReasons = ((badGroup.body.error?.details?.items ?? []) as Row[]).map((i) => `${i.index}:${i.reason}`);
      check('groups: a bad parent_item or an unknown member is refused by name, nothing written',
        badGroup.status === 422 && ['1:project_does_not_match_parent_item', '2:parent_item_has_parent', '3:parent_item_invalid', '4:parent_item_and_parent_task_id', '5:suggested_assignee_not_found']
          .every((reason) => badReasons.includes(reason)), badGroup.body);

      // Apply automatically on: a parent applies before its pieces wherever they sit, and the agent's
      // own apply keeps the inbox's defaults, never the member it suggests.
      await q('UPDATE pm.inboxes SET auto_apply = true WHERE id = $1', [ids.inbox]);
      const autoGroupMsg = await message(db, { subject: 'Shop photos' });
      const autoGroup = groupItems((await plan(autoGroupMsg.message, {
        summary: 'New shop photos.',
        items: [
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, parent_item: 1, title: 'Retouch the shop photos' },
          { type: 'create_task', intent: 'new_work', project_id: ids.acme, title: 'Refresh the shop photos', suggested_assignee_id: ids.tom },
        ],
      })).body);
      const [retouch] = await q<{ parent_task_id: string | null }>("SELECT parent_task_id FROM pm.tasks WHERE title = 'Retouch the shop photos' AND deleted_at IS NULL");
      check('groups: applied automatically, the parent is made first and the piece goes under it',
        autoGroup.every((i) => i.state === 'done') && !!retouch && retouch.parent_task_id === autoGroup[1]?.task_id, [autoGroup.map((i) => [i.state, i.error]), retouch]);
      const shopPeople = await q<{ member_id: string }>('SELECT member_id FROM pm.task_assignees WHERE task_id = $1', [autoGroup[1]?.task_id]);
      check('who it is for: applied by the agent, the task keeps the inbox\'s default (the Owner), not the suggested member',
        shopPeople.length === 1 && shopPeople[0].member_id === ids.owner, shopPeople);
      await q('UPDATE pm.inboxes SET auto_apply = false WHERE id = $1', [ids.inbox]);
    }

    // ---- The home project: a shared inbox's triage agent files on it --------------------------
    // Sorter reads projects by membership only (projects.read, no read_all). It handles the shared
    // Support inbox, so the home project's rule lets it open the home project (20261204000000).
    {
      const sorter = id(95);
      const support = id(96);
      await q("INSERT INTO pm.team_members (id, name, email, role) VALUES ($1, 'Sorter', 'sorter-bot@agency.example', 'agent')", [sorter]);
      await q("INSERT INTO pm.inboxes (id, name, address, triage_mode) VALUES ($1, 'Support', 'support@agency.example', 'plans')", [support]);
      await q('INSERT INTO pm.inbox_handlers (inbox_id, handler_member_id, is_primary) VALUES ($1, $2, true)', [support, sorter]);
      const sorterPermissions = ['inbound_email.read', 'inbound_email.triage', 'tasks.read', 'tasks.create', 'projects.read'];
      await q(`INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect)
        SELECT $1, key, 'api', 'allow' FROM unnest($2::text[]) AS key ON CONFLICT DO NOTHING`, [sorter, sorterPermissions]);
      const sorterKey = `pk_live_${randomUUID().replace(/-/g, '')}`;
      await q(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions)
        VALUES ('Sorter', 'pk_live', $1, $2, $3, 'scoped')`, [sha(sorterKey), sorter, sorterPermissions]);
      const [home] = await q<{ id: string }>('SELECT id FROM pm.projects WHERE is_home');
      const internal = await message(db, { inbox: support, candidates: [], from: 'vendor@supplies.example', to: ['support@agency.example'] });
      const response = await planRoute.POST(new NextRequest(`http://localhost/api/v1/inbox/messages/${internal.message}/plan`, {
        method: 'POST',
        headers: { 'x-api-key': sorterKey, 'content-type': 'application/json' },
        body: JSON.stringify({ summary: 'Renew the office supplies order', items: [{ type: 'create_task', intent: 'new_work', project_id: home.id, title: 'Renew the supplies order' }] }),
      }), { params: Promise.resolve({ id: internal.message }) } as never);
      const filed = await response.json() as Body;
      const item = (filed.data?.items as Row[] | undefined)?.[0];
      check('home project: a projects.read agent that handles a shared inbox files a plan on it', [200, 201].includes(response.status) && !!item && item.decision !== 'reject', { status: response.status, body: filed });
    }

    // ---- What the agent is told: the team, today, and each project's own lists ---------------
    // A busy project with 85 fresh open tasks cannot crowd Acme's tasks out of the context, a task
    // finished this week is listed so it is not suggested again, and today is the workspace's date.
    {
      await q("UPDATE pm.team_members SET timezone = 'Pacific/Kiritimati' WHERE id = $1", [ids.owner]);
      await q(`INSERT INTO pm.tasks (project_id, title, created_by, updated_at)
        SELECT $1, 'Birch chore ' || n, $2, now() + make_interval(mins => n) FROM generate_series(1, 85) AS n`, [ids.birch, ids.owner]);
      await q(`INSERT INTO pm.tasks (project_id, title, created_by, status) VALUES ($1, 'Send the November report', $2, 'done')`, [ids.acme, ids.owner]);
      const asked = await message(db, { candidates: [ids.acme, ids.birch] });
      const told = await call(contextRoute.GET, 'GET', `/api/v1/inbox/messages/${asked.message}/context`, { id: asked.message });
      const projects = (told.body.data?.projects ?? []) as Row[];
      const acmeShown = projects.find((p) => p.id === ids.acme);
      const birchShown = projects.find((p) => p.id === ids.birch);
      check('context: each project gets its own open tasks, so a busy one cannot crowd another out',
        ((acmeShown?.open_tasks ?? []) as Row[]).length > 0 && ((birchShown?.open_tasks ?? []) as Row[]).length === 40,
        [((acmeShown?.open_tasks ?? []) as Row[]).length, ((birchShown?.open_tasks ?? []) as Row[]).length]);
      check('context: what a project finished lately is listed, so it is not suggested again',
        ((acmeShown?.recently_done ?? []) as Row[]).some((t) => t.title === 'Send the November report' && !!t.completed_at), acmeShown?.recently_done);
      const team = (told.body.data?.team ?? []) as Row[];
      check('context: the team lists who work can go to, by id and name, never a guest',
        [ids.owner, ids.tom].every((member) => team.some((t) => t.id === member && typeof t.name === 'string'))
          && !team.some((t) => t.name === 'Gail Guest'), team);
      const kiritimati = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Kiritimati', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
      check('context: today and the time zone are the workspace\'s, not the server\'s',
        told.body.data?.timezone === 'Pacific/Kiritimati' && told.body.data?.today === kiritimati, [told.body.data?.timezone, told.body.data?.today, kiritimati]);
      await q("UPDATE pm.team_members SET timezone = 'UTC' WHERE id = $1", [ids.owner]);
    }

    // An old pending plan must not gain its decider's rights once its
    // proposer no longer works for that person.
    const approvalMessage = await message(db);
    const pendingPlan = await plan(approvalMessage.message, { summary: 'Pending transfer', items: [
      { type: 'create_task', intent: 'new_work', project_id: ids.birch, title: 'Task after transfer' },
    ] });
    const waitingItem = pendingPlan.body.data?.items?.[0];
    await q(`UPDATE pm.plans SET assistant_person_id = $2, assistant_key_id = (SELECT id FROM pm.api_keys WHERE team_member_id = $3 LIMIT 1)
      WHERE message_id = $1`, [approvalMessage.message, ids.owner, ids.planner]);
    const blocked = await plans.acceptItem(person, waitingItem.id).then(() => false, (error) => error.statusCode === 403);
    const [afterTransfer] = await q("SELECT count(*)::int AS n FROM pm.tasks WHERE title = 'Task after transfer'");
    check('a pending inbox proposal cannot run after losing a personal binding', waitingItem.state === 'pending' && blocked && afterTransfer.n === 0, afterTransfer);

    const worksFor = async (person: string | null) => {
      await q("SELECT set_config('pm.delegate_change', 'on', false)");
      await q('UPDATE pm.team_members SET delegate_of = $1 WHERE id = $2', [person, ids.planner]);
      await q("SELECT set_config('pm.delegate_change', '', false)");
    };
    // The person whose assistant it is approves with their own access, whatever became of the key since.
    const ownPlan = async (title: string, person_id: string | null, key: 'none' | 'revoked') => {
      const mail = await message(db);
      const made = await plan(mail.message, { summary: title, items: [{ type: 'create_task', intent: 'new_work', project_id: ids.birch, title }, { type: 'add_reminder', intent: 'new_work', title: `Remember: ${title}`, remind_on: '2027-01-20', project_id: ids.birch }] });
      const revoked = key === 'none' ? null : (await q<{ id: string }>(`INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions, revoked_at)
        VALUES ('Old', 'pk_live', $1, $2, '{}', 'scoped', now()) RETURNING id`, [`old key ${title}`, ids.planner]))[0].id;
      await q('UPDATE pm.plans SET assistant_person_id = $2, assistant_key_id = $3 WHERE message_id = $1', [mail.message, person_id, revoked]);
      return (made.body.data?.items ?? []) as Row[];
    };
    const own: [string, Row[]][] = [];
    for (const [when, madeFor, key] of [['from before its person was recorded', null, 'none'], ['whose key was replaced', ids.owner, 'revoked']] as const) own.push([when, await ownPlan(`Own plan ${when}`, madeFor, key)]);
    const [others] = await ownPlan('Made for somebody else', ids.tom, 'revoked');
    await worksFor(ids.owner);
    for (const [when, [task, reminder]] of own) {
      const [result, second] = [await plans.acceptItem(person, String(task.id)).catch((error) => error), await plans.acceptItem(person, String(reminder.id)).catch((error) => error)];
      const [row] = await q<{ created_by: string; people: string[] | null; reminds: string | null }>("SELECT t.created_by, (SELECT array_agg(a.member_id) FROM pm.task_assignees a WHERE a.task_id = t.id) AS people, (SELECT owner_id FROM pm.reminders WHERE title = 'Remember: ' || $1) AS reminds FROM pm.tasks t WHERE title = $1", [`Own plan ${when}`]);
      check(`its own person approves an assistant's plan ${when}`, row?.people?.[0] === ids.owner && row.reminds === ids.owner, [String(result?.message ?? ''), String(second?.message ?? ''), row]);
    }
    const elses = await plans.acceptItem(person, String(others.id)).then(() => 0, (error) => error.statusCode);
    check('a plan made for somebody else is not theirs to run', elses === 403, elses);
    await worksFor(null);

    // ---- Nobody signed in writes plans ------------------------------------------------------
    await db.exec(`RESET ROLE; INSERT INTO auth.users (id, email) VALUES ('${id(90)}', 'rae@agency.example')`);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [id(90)]);
    await db.exec('SET ROLE authenticated');
    let refused = '';
    try {
      await db.query("INSERT INTO pm.plans (message_id, conversation_id, mode, summary) VALUES ($1, $2, 'live', 'x')", [first.message, first.conversation]);
    } catch (error) { refused = (error as Error).message; }
    check('grants: a signed-in member cannot write a plan', /permission denied/.test(refused), refused);
    await db.exec('RESET ROLE');
  } finally {
    await server.close();
    await db.close();
  }

  if (failures.length) {
    console.error(`triage plans: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exitCode = 1;
  } else {
    console.log(`triage plans: ${passed} checks passed.`);
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});
