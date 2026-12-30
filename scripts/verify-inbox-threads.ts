/**
 * What a person decides about a conversation as a whole, and what the list
 * and the thread say of it (inbox-service.ts, inbox-replied.ts,
 * inbox-change-project.ts), on the full schema behind the real v1 routes and
 * MCP server:
 * - Done sets aside what waits (suggestions, the question, replies owed) for
 *   the whole team, closes only the person's own "Reply to" reminders, clears
 *   the notification for everyone, and its Undo puts exactly that back; a
 *   receipt from before it did all that still works; Reopen brings the plan
 *   back whole;
 * - "I replied" settles the replies, and finishes the conversation only when
 *   nothing else waits; its Undo is exact too;
 * - "Make a plan" puts mail at the front of the agent's queue, twice is once,
 *   and it is refused only when no agent can read the inbox;
 * - another project takes the plan with it, never writes what a receipt
 *   claims, and its Undo gives back what was written;
 * - needs reply follows the newest reading; the list says what they asked,
 *   what nobody read and what may be fake; meetings, files and file names
 *   are found; a longer list asks the database nothing more;
 * - what the screen shows at once (inbox-optimistic.ts) is what the server
 *   then answers;
 * - someone without permission changes nothing;
 * - the reads, Done and another project work before the migration is applied.
 *
 *   npm run -s test:inbox-threads
 */
import { randomUUID } from 'node:crypto';
import { createHarness, type Handler, type Harness } from './parity/harness';

// Counted before anything makes a client: supabase-js keeps the fetch it finds.
let requests = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = (...args) => { requests++; return realFetch(...args); };

let passed = 0;
const failures: string[] = [];
const check: Harness['check'] = (label, ok, detail) => {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 1200)}`);
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const routes = <M extends object>(module: M) => module as unknown as Record<keyof M, Handler>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are checked field by field
type Row = Record<string, any>;

interface MailSpec {
  status?: 'new' | 'needs_human' | 'handled' | 'ignored';
  minutesAgo?: number;
  from?: [address: string, name: string];
  auth?: Row;
  text?: string;
  kind?: string;
  topic?: string;
  sortReason?: string;
  files?: string[];
  /** What the agent made of it; plan: its suggestions and question. */
  read?: { outcome: string; summary?: string; question?: string; category?: string };
  plan?: Row[];
  riskyAsk?: boolean;
  /** Replies owed: what they asked. */
  owed?: string[];
  toAgent?: string[];
}
interface Mail { id: string; plan: string | null; items: string[]; owed: string[] }
interface Thread { id: string; mail: Mail[] }

async function scenario(h: Harness) {
  const { q, key, call, tool, members } = h;
  const one = async (sql: string, params: unknown[] = []) => (await q<Row>(sql, params))[0];
  const { owner, member, admin, agent } = members;

  // ── Seed ───────────────────────────────────────────────────────────────
  const project = async (name: string) => (await one('INSERT INTO pm.projects (name) VALUES ($1) RETURNING id', [name])).id as string;
  const [bloomwell, crest, solstice, neoforge] = [await project('Bloomwell'), await project('Crest'), await project('Solstice'), await project('NeoForge')];
  for (const id of [bloomwell, crest, solstice]) await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2)', [id, member]);
  const allow = (who: string, channel: string, permissions: string[], effect = 'allow') => q(
    `INSERT INTO pm.team_member_permissions (member_id, permission_key, access_channel, effect) SELECT $1, k, $2, $4 FROM unnest($3::text[]) AS k
     ON CONFLICT (member_id, permission_key, access_channel) DO UPDATE SET effect = EXCLUDED.effect`, [who, channel, permissions, effect]);
  const triages = ['inbound_email.read', 'inbound_email.triage'];
  for (const channel of ['app', 'api']) {
    await allow(member, channel, [...triages, 'tasks.manage_all']);
    await allow(member, channel, ['projects.read_all'], 'deny');
    await allow(admin, channel, ['inbound_email.read']);
    await allow(admin, channel, ['inbound_email.triage', 'inbound_email.manage'], 'deny');
  }
  await allow(agent, 'api', triages);
  await key(agent, triages);
  const inbox = async (name: string, handler: string | null) => {
    const id = (await one("INSERT INTO pm.inboxes (name, address, handler_member_id, triage_mode) VALUES ($1, $2, $3, 'plans') RETURNING id",
      [name, `${name.toLowerCase()}@agency.example`, handler])).id as string;
    await q('INSERT INTO pm.inbox_access (inbox_id, member_id) SELECT $1, m FROM unnest($2::uuid[]) AS m ON CONFLICT DO NOTHING', [id, [owner, member, admin, ...(handler ? [handler] : [])]]);
    return id;
  };
  const studio = await inbox('Studio', agent);
  const unsorted = await inbox('Unsorted', null);
  const betaTask = (await one("INSERT INTO pm.tasks (project_id, title, due_date) VALUES ($1, 'Beta launch', '2027-01-04') RETURNING id", [bloomwell])).id as string;
  const section = (await one("INSERT INTO pm.initiatives (project_id, name) VALUES ($1, 'Website') RETURNING id", [bloomwell])).id as string;
  const parentTask = (await one("INSERT INTO pm.tasks (project_id, title) VALUES ($1, 'Homepage') RETURNING id", [bloomwell])).id as string;

  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
  let clock = 60;
  const thread = async (subject: string, mails: MailSpec[], options: { inbox?: string; channel?: string; projects?: [id: string, source: string][] } = {}): Promise<Thread> => {
    const inboxId = options.inbox ?? studio;
    const channel = options.channel ?? 'email';
    clock += 5;
    const newest = mails.at(-1)!.minutesAgo ?? clock;
    const id = (await one('INSERT INTO pm.conversations (inbox_id, subject_normalized, channel, last_message_at) VALUES ($1, $2, $3, $4) RETURNING id',
      [inboxId, subject.toLowerCase(), channel, at(newest)])).id as string;
    for (const [index, [projectId, source]] of (options.projects ?? []).entries()) {
      await q('INSERT INTO pm.conversation_projects (conversation_id, project_id, source, added_by, created_at) VALUES ($1, $2, $3, $4, $5)',
        [id, projectId, source, source === 'person' ? owner : null, at(newest - index)]);
    }
    if (channel === 'meeting') {
      await q("INSERT INTO pm.meetings (conversation_id, inbox_id, meeting_key, title, starts_at) VALUES ($1, $2, $3, $4, now())", [id, inboxId, `key-${id}`, subject]);
    }
    const mail: Mail[] = [];
    for (const [index, spec] of mails.entries()) {
      const minutes = spec.minutesAgo ?? clock + (mails.length - 1 - index) * 60;
      const messageId = randomUUID();
      await q(`INSERT INTO pm.messages (id, inbox_id, thread_id, channel, status, provider, provider_email_id, internet_message_id, received_at, subject, kind, topic, sort_reason, auth, text_body, new_text)
        VALUES ($1, $2, $3, $4, $5, 'test', $6, $6, $7, $8, $9, $10, $11, $12, $13, $13)`,
      [messageId, inboxId, id, channel, spec.status ?? 'handled', `m-${messageId}`, at(minutes), subject, spec.kind ?? (channel === 'meeting' ? 'meeting_notes' : 'person'),
        spec.topic ?? null, spec.sortReason ?? null, JSON.stringify(spec.auth ?? { trust: 'trusted' }), spec.text ?? 'Hello']);
      const [address, name] = spec.from ?? ['dana@crest.example', 'Dana Wu'];
      await q("INSERT INTO pm.participants (message_id, kind, address, name, position) VALUES ($1, 'from', $2, $3, 0)", [messageId, address, name]);
      for (const [position, filename] of (spec.files ?? []).entries()) {
        await q("INSERT INTO pm.attachments (message_id, position, filename, disposition) VALUES ($1, $2, $3, 'attachment')", [messageId, position, filename]);
      }
      let plan: string | null = null;
      const items: string[] = [];
      if (spec.plan) {
        plan = (await one("INSERT INTO pm.plans (message_id, conversation_id, member_id, mode, status, summary, risky_ask, created_at) VALUES ($1, $2, $3, 'live', 'partial', $4, $5, $6) RETURNING id",
          [messageId, id, agent, spec.read?.summary ?? 'What they want', !!spec.riskyAsk, at(minutes - 1)])).id as string;
        for (const [position, { state, project_id, ...payload }] of spec.plan.entries()) {
          items.push((await one(`INSERT INTO pm.plan_items (plan_id, position, conversation_id, mode, type, intent, project_id, task_id, payload, decision, state)
            VALUES ($1, $2, $3, 'live', $4, 'new_work', $5, $6, $7, 'propose', $8) RETURNING id`,
          [plan, position, id, payload.type, project_id ?? null, payload.task_id ?? null, JSON.stringify({ ...payload, ...(project_id ? { project_id } : {}) }), state ?? 'pending'])).id as string);
        }
      }
      if (spec.read) {
        await q('INSERT INTO pm.triage (message_id, member_id, outcome, summary, question_for_human, category, plan_id, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
          [messageId, agent, spec.read.outcome, spec.read.summary ?? 'What they want', spec.read.question ?? null, spec.read.category ?? null, plan, at(minutes - 1)]);
      }
      const owed: string[] = [];
      for (const [what, toAgent] of [...(spec.owed ?? []).map((w) => [w, false] as const), ...(spec.toAgent ?? []).map((w) => [w, true] as const)]) {
        owed.push((await one("INSERT INTO pm.reply_points (conversation_id, message_id, who, what, kind, to_agent, created_at) VALUES ($1, $2, $3, $4, 'info', $5, $6) RETURNING id",
          [id, messageId, name, what, toAgent, at(minutes - 1)])).id as string);
      }
      if (spec.plan) {
        for (const person of [owner, member]) {
          await q(`INSERT INTO pm.team_member_notifications (user_id, title, message, entity_type, entity_id, category) VALUES ($1, 'Alexa needs you', 'It waits', 'question', $2, 'inbox_decision')`, [person, messageId]);
        }
      }
      mail.push({ id: messageId, plan, items, owed });
    }
    return { id, mail };
  };
  /** Written by the Owner, so they see it whoever it is for. */
  const remind = async (who: string, messageId: string, title: string) => (await one(
    'INSERT INTO pm.reminders (title, owner_id, created_by, source_message_id) VALUES ($1, $2, $3, $4) RETURNING id', [title, who, owner, messageId])).id as string;

  // ── What each of them works with ───────────────────────────────────────
  const inboxes = await import('../src/lib/communications/inbox-service');
  const { markReplied, undoReplied } = await import('../src/lib/communications/inbox-replied');
  const { changeProject, undoChangeProject } = await import('../src/lib/communications/inbox-change-project');
  const { resolveReplyPoint } = await import('../src/lib/communications/inbox-plans');
  const { triageQueue } = await import('../src/lib/communications/triage-context');
  const { openReplies, waitingLines } = await import('../src/lib/communications/live-plan');
  const { resolveMemberAccess } = await import('../src/lib/api/access');
  const { getServiceClient } = await import('../src/lib/api/supabase-service');
  const service = getServiceClient();
  const as = async (memberId: string) => ({ service, access: (await resolveMemberAccess(service, memberId))!, memberId });
  const [olive, max, ada] = [await as(owner), await as(member), await as(admin)];
  const refused = async (work: () => Promise<unknown>) => {
    try { await work(); return 0; } catch (error) { return (error as { status?: number }).status ?? String(error); }
  };
  /** Everything an action on the conversation may touch, to compare before and after. */
  const snapshot = async (id: string) => ({
    messages: await q('SELECT id, status, reviewed_at, reviewed_by, replied_at, replied_by FROM pm.messages WHERE thread_id = $1 ORDER BY id', [id]),
    items: await q('SELECT id, state, project_id, payload, result, resolved_by, resolved_at FROM pm.plan_items WHERE conversation_id = $1 ORDER BY id', [id]),
    points: await q('SELECT id, state, resolved_by, resolved_at FROM pm.reply_points WHERE conversation_id = $1 ORDER BY id', [id]),
    reminders: await q('SELECT r.id, r.status, r.completed_at FROM pm.reminders r JOIN pm.messages m ON m.id = r.source_message_id WHERE m.thread_id = $1 ORDER BY r.id', [id]),
    drafts: await q('SELECT id, copied_at FROM pm.reply_drafts WHERE thread_id = $1 ORDER BY id', [id]),
    projects: await q('SELECT project_id, source, added_by FROM pm.conversation_projects WHERE conversation_id = $1 ORDER BY project_id', [id]),
    shown: await one('SELECT project_id, project_source FROM pm.conversations WHERE id = $1', [id]),
  });
  const state = async (itemId: string) => one('SELECT state, resolved_by, result, project_id, payload FROM pm.plan_items WHERE id = $1', [itemId]);
  const unreadBells = async (messageId: string) => (await q("SELECT user_id FROM pm.team_member_notifications WHERE entity_type = 'question' AND entity_id = $1 AND NOT is_read", [messageId])).length;
  const list = (ctx: typeof olive, options: Partial<Parameters<typeof inboxes.listThreads>[1]> = {}) => inboxes.listThreads(ctx, {
    inboxId: null, projectId: null, tab: 'everything', search: '', limit: 200, offset: 0, ...options,
  });
  const row = async (ctx: typeof olive, id: string) => (await list(ctx)).threads.find((one) => one.id === id)!;
  const newTask = (title: string, more: Row = {}): Row => ({ type: 'create_task', project_id: bloomwell, title, ...more });
  const ask = (question: string): Row => ({ type: 'ask', question });

  // ── Done ───────────────────────────────────────────────────────────────
  {
    const t = await thread('Pricing page', [
      { read: { outcome: 'needs_reply' }, plan: [newTask('Update the plan names'), { ...newTask('Already added'), state: 'accepted' }], owed: ['When is it live?'] },
      { status: 'needs_human', read: { outcome: 'needs_human', question: 'Which plan first?' }, plan: [newTask('Add the yearly price'), { type: 'comment', task_id: betaTask, project_id: bloomwell, text: 'See the page' }, ask('Which plan first?')], owed: ['Who writes it?'], toAgent: ['Can you find the old page?'] },
    ], { projects: [[bloomwell, 'person']] });
    const mine = await remind(owner, t.mail[0].id, 'Reply to Dana about the page');
    const theirs = await remind(member, t.mail[0].id, 'Reply to Dana about pricing');
    const other = await remind(owner, t.mail[0].id, 'Check the page on Friday');
    const before = await snapshot(t.id);
    const waiting = [t.mail[0].items[0], ...t.mail[1].items];

    const seen = await inboxes.threadDetail(olive, t.id);
    check('thread: every waiting suggestion shows, whichever email raised it', same(waitingLines(seen.messages).map((item) => item.id), [t.mail[0].items[0], ...t.mail[1].items.slice(0, 2)]), waitingLines(seen.messages).map((item) => item.label));

    check('done: someone who only reads the inbox is refused (403), and nothing changes', await refused(() => inboxes.markThreadHandled(ada, t.id)) === 403 && same(await snapshot(t.id), before));
    const done = await inboxes.markThreadHandled(olive, t.id);
    const items = await Promise.all(waiting.map(state));
    check('done: every suggestion and the question are set aside, marked with_done, as this person\'s', items.every((item) => item.state === 'dismissed' && item.result.with_done === true && item.resolved_by === owner), items);
    check('done: suggestions_left counts the lines, not the question', done.suggestions_left === 3, done.suggestions_left);
    check('done: what was approved stays approved', (await state(t.mail[0].items[1])).state === 'accepted');
    const points = await q('SELECT state FROM pm.reply_points WHERE conversation_id = $1', [t.id]);
    check('done: every reply owed is closed', points.length === 3 && points.every((point) => point.state === 'resolved'), points);
    check('done: the "needs you" notification clears for everyone', await unreadBells(t.mail[0].id) === 0 && await unreadBells(t.mail[1].id) === 0);
    const open = (await q<Row>("SELECT id FROM pm.reminders WHERE id = ANY($1) AND status = 'open'", [[mine, theirs, other]])).map((r) => r.id).sort();
    check('done: only the person\'s own "Reply to" reminder closes', same(open, [theirs, other].sort()), open);
    const forMax = await row(max, t.id);
    check('done: it is done for a teammate too', !forMax.waits_on_you && forMax.reviewed === true && forMax.suggestion_count === 0 && !forMax.question && !forMax.asked, forMax);

    check('done undo: a teammate cannot take back what this person set aside', (await inboxes.undoThreadHandled(max, t.id, done.undo)).suggestions === 0 && (await state(waiting[0])).state === 'dismissed');
    const undone = await inboxes.undoThreadHandled(olive, t.id, done.undo);
    check('done undo: everything is exactly as it was', same(await snapshot(t.id), before), { undone });
    check('done undo: the notification is back', await unreadBells(t.mail[1].id) > 0);
    const twice = await inboxes.undoThreadHandled(olive, t.id, done.undo);
    check('done undo: a second time changes nothing', twice.reopened === 0 && twice.suggestions === 0 && same(await snapshot(t.id), before), twice);

    // One suggestion a person skipped before Done stays skipped, also through Undo and Reopen.
    await q("UPDATE pm.plan_items SET state = 'dismissed', resolved_by = $2, resolved_at = now() - interval '1 hour' WHERE id = $1", [waiting[0], owner]);
    const second = await inboxes.markThreadHandled(olive, t.id);
    check('done: a suggestion skipped before is not in the receipt', !second.undo.suggestions.includes(waiting[0]) && second.suggestions_left === 2, second);
    const reopened = await inboxes.reopenThread(max, t.id);
    const states = await Promise.all(waiting.map(async (id) => (await state(id)).state));
    check('reopen: a teammate gets the plan back whole, with its question, and not what was skipped before', same(states, ['dismissed', 'pending', 'pending', 'pending']) && reopened.suggestions.length === 2, { states, reopened });
    check('reopen: the replies owed are open again', (await q("SELECT id FROM pm.reply_points WHERE conversation_id = $1 AND state = 'open'", [t.id])).length === 3);
    check('reopen: only the newest email waits on a person', same((await q<Row>("SELECT id FROM pm.messages WHERE thread_id = $1 AND status = 'needs_human'", [t.id])).map((m) => m.id), [t.mail[1].id]));
    check('reopen: while it waits it is refused (409)', await refused(() => inboxes.reopenThread(olive, t.id)) === 409);

    // A receipt a client kept from before Done set anything aside.
    const third = await inboxes.markThreadHandled(olive, t.id);
    const old = await inboxes.undoThreadHandled(olive, t.id, { messages: third.undo.messages, reminders: third.undo.reminders });
    check('done undo: an older receipt still puts the emails back, and leaves what it does not name', old.reopened > 0 && old.suggestions === 0 && (await state(waiting[1])).state === 'dismissed', old);
    const elsewhere = await thread('Another one', [{ status: 'needs_human', read: { outcome: 'task' }, plan: [newTask('Not yours')] }]);
    check('done undo: a suggestion of another conversation is refused (422)', await refused(() => inboxes.undoThreadHandled(olive, t.id, { messages: [], reminders: [], suggestions: elsewhere.mail[0].items })) === 422);
    await inboxes.markThreadHandled(olive, elsewhere.id);
  }

  // ── I replied ──────────────────────────────────────────────────────────
  {
    const t = await thread('Logo files', [
      { read: { outcome: 'needs_reply' }, owed: ['Which format?'], plan: [] },
      { read: { outcome: 'needs_reply' }, owed: ['And the colors?'], toAgent: ['Find the old logo'], plan: [] },
    ]);
    await q("INSERT INTO pm.reply_drafts (thread_id, message_id, requested_by, status, body, drafted_by, completed_at) VALUES ($1, $2, $3, 'ready', 'Hi Dana', $4, now())", [t.id, t.mail[1].id, owner, agent]);
    const mine = await remind(owner, t.mail[1].id, 'Reply to Dana about the logo');
    const theirs = await remind(member, t.mail[1].id, 'Reply to Dana about colors');
    const before = await snapshot(t.id);
    check('replied: before, it needs a reply and says what they asked last', await row(olive, t.id).then((r) => r.needs_reply && r.asked?.what === 'And the colors?'), await row(olive, t.id));
    check('replied: someone who only reads the inbox is refused (403), and nothing changes', await refused(() => markReplied(ada, t.id)) === 403 && same(await snapshot(t.id), before));
    const replied = await markReplied(olive, t.id);
    const after = await snapshot(t.id);
    check('replied: nothing else waits, so the conversation is done', replied.finished && after.messages.every((m) => m.replied_at && m.reviewed_by === owner), after.messages);
    check('replied: the draft counts as used, the own reminder closes, a teammate\'s stays',
      !!after.drafts[0].copied_at && after.reminders.find((r) => r.id === mine)?.status === 'done' && after.reminders.find((r) => r.id === theirs)?.status === 'open', after.reminders);
    check('replied: it waits for nobody', await row(max, t.id).then((r) => !r.waits_on_you && !r.needs_reply && !r.asked));
    check('replied undo: everything is exactly as it was', (await undoReplied(olive, t.id, replied.undo)).undone && same(await snapshot(t.id), before), await snapshot(t.id));
    check('replied undo: a second time changes nothing', !(await undoReplied(olive, t.id, replied.undo)).undone && same(await snapshot(t.id), before));

    const both = await thread('Launch date', [{ read: { outcome: 'needs_reply' }, owed: ['Which day?'], plan: [newTask('Book the launch')] }]);
    const kept = await snapshot(both.id);
    const partly = await markReplied(olive, both.id);
    const now = await row(olive, both.id);
    check('replied: with a suggestion still waiting it is not done, and only the reply settles',
      !partly.finished && partly.undo.handled === null && !now.needs_reply && now.suggestion_count === 1 && !!now.waits_on_you, now);
    check('replied undo: and back', (await undoReplied(olive, both.id, partly.undo)).undone && same(await snapshot(both.id), kept));
    check('replied undo: replies of another conversation are refused (422)', await refused(() => undoReplied(olive, both.id, { ...replied.undo, messages: [], handled: null })) === 422);

    // Somebody writes again: that email is not answered by the earlier reply.
    const older = await thread('Older reading', [{ read: { outcome: 'needs_reply' } }]);
    check('needs reply: the older triage\'s reading counts without a reply point', (await row(olive, older.id)).needs_reply);
    await markReplied(olive, older.id);
    check('replied: which "I replied" clears', !(await row(olive, older.id)).needs_reply);
    const again = randomUUID();
    await q(`INSERT INTO pm.messages (id, inbox_id, thread_id, channel, status, provider, provider_email_id, internet_message_id, received_at, subject, kind, auth, text_body, new_text)
      VALUES ($1, $2, $3, 'email', 'handled', 'test', $4, $4, now(), 'Older reading', 'person', '{"trust":"trusted"}', 'And now?', 'And now?')`, [again, studio, older.id, 'm-again']);
    await q("INSERT INTO pm.triage (message_id, member_id, outcome, summary) VALUES ($1, $2, 'needs_reply', 'They ask again')", [again, agent]);
    check('replied: a newer email that needs one waits again', (await row(olive, older.id)).needs_reply);
  }

  // ── Needs reply follows the newest reading ─────────────────────────────
  {
    const t = await thread('Homepage copy', [
      { read: { outcome: 'needs_reply' }, owed: ['Is it ready?'], plan: [] },
      { read: { outcome: 'no_action', summary: 'They found it themselves.' }, plan: [] },
    ]);
    check('needs reply: an earlier reply still open keeps it', (await row(olive, t.id)).needs_reply);
    await q("UPDATE pm.reply_points SET state = 'resolved', resolved_at = now() WHERE id = $1", [t.mail[0].owed[0]]);
    const settled = await row(olive, t.id);
    check('needs reply: settled by the newer email\'s plan, it clears by itself, with no click', !settled.needs_reply && !settled.waits_on_you, settled);
    check('quiet: and the row says why it needs nothing', settled.quiet_reason === 'They found it themselves.', settled.quiet_reason);

    const click = await thread('Two asks', [{ read: { outcome: 'needs_reply' }, owed: ['One?', 'Two?'], plan: [] }]);
    await resolveReplyPoint(olive, click.mail[0].owed[0]);
    check('resolve: with another reply open it still needs one', (await row(olive, click.id)).needs_reply);
    await resolveReplyPoint(olive, click.mail[0].owed[1]);
    check('resolve: the last one settled clears needs reply', !(await row(olive, click.id)).needs_reply && !!(await one('SELECT replied_at FROM pm.messages WHERE id = $1', [click.mail[0].id])).replied_at);
  }

  // ── Make a plan ────────────────────────────────────────────────────────
  {
    const queue = async () => (await triageQueue(service, [studio], 'plans', 50)).map((m) => m.id);
    const fresh = await thread('Just in', [{ status: 'new', minutesAgo: 1 }]);
    check('plan now: mail that just came in waits out the quiet minutes first', !(await queue()).includes(fresh.mail[0].id));
    const asked = await inboxes.planNow(max, fresh.id);
    const first = await one('SELECT status, requeued_at FROM pm.messages WHERE id = $1', [fresh.mail[0].id]);
    check('plan now: asked for, the agent\'s queue takes it at once', asked.message_id === fresh.mail[0].id && first.status === 'new' && !!first.requeued_at && (await queue()).includes(fresh.mail[0].id), first);
    check('plan now: asking again answers the same', same(await inboxes.planNow(max, fresh.id), asked) && (await queue()).filter((id) => id === fresh.mail[0].id).length === 1);

    const read = await thread('Nothing to do', [{ read: { outcome: 'no_action' }, plan: [{ ...newTask('Left waiting') }] }]);
    await inboxes.markThreadHandled(olive, read.id);
    await q('UPDATE pm.conversations SET muted_at = now(), muted_by = $2 WHERE id = $1', [read.id, owner]);
    await inboxes.planNow(olive, read.id);
    const back = await one('SELECT status, reviewed_at FROM pm.messages WHERE id = $1', [read.mail[0].id]);
    check('plan now: a done and muted conversation is read again', back.status === 'new' && !back.reviewed_at && (await queue()).includes(read.mail[0].id), back);

    const waiting = await thread('Plan it again', [{ status: 'needs_human', read: { outcome: 'task' }, plan: [newTask('Old idea')] }]);
    await inboxes.planNow(olive, waiting.id);
    const old = await state(waiting.mail[0].items[0]);
    check('plan now: what its earlier plan waited on is superseded, as sending it back does', old.state === 'expired' && old.result.superseded?.reason === 'sent_back', old);

    const nobody = await thread('Nobody reads this', [{ status: 'new' }], { inbox: unsorted });
    let why = '';
    try { await inboxes.planNow(olive, nobody.id); } catch (error) { why = `${(error as { status: number }).status} ${(error as Error).message}`; }
    check('plan now: with no agent on the inbox it is refused, with a plain reason', why.startsWith('409 ') && why.length > 20 && !why.includes('undefined'), why);
    check('plan now: someone who only reads the inbox is refused (403)', await refused(() => inboxes.planNow(ada, fresh.id)) === 403);
    for (const id of [fresh.id, read.id, waiting.id, nobody.id]) await inboxes.markThreadHandled(olive, id);
  }

  // ── Another project ────────────────────────────────────────────────────
  {
    const suggestions: Row[] = [
      newTask('Write the brief', { section_id: section, parent_task_id: parentTask, due_date: '2027-01-08' }),
      { type: 'update_task', project_id: bloomwell, task_id: betaTask, changes: { due_date: '2027-01-11' } },
      { type: 'add_reminder', project_id: bloomwell, title: 'Chase Dana' },
      { type: 'create_contact', project_id: bloomwell, name: 'Dana Wu', email: 'dana@crest.example' },
      { ...newTask('Approved already'), state: 'accepted' },
      { type: 'create_task', project_id: solstice, title: 'For Solstice' },
    ];
    const t = await thread('Beta launch', [{ status: 'needs_human', read: { outcome: 'task' }, plan: suggestions }],
      { projects: [[bloomwell, 'inferred'], [solstice, 'inferred']] });
    const [task, move, reminder, contact, approved, elsewhere] = t.mail[0].items;
    const before = await snapshot(t.id);

    check('project: one the person cannot open is refused (403), and nothing changes', await refused(() => changeProject(max, t.id, neoforge)) === 403 && same(await snapshot(t.id), before));
    check('project: someone who only reads the inbox is refused (403)', await refused(() => changeProject(ada, t.id, crest)) === 403 && same(await snapshot(t.id), before));
    const changed = await changeProject(max, t.id, crest);
    const after = await snapshot(t.id);
    check('project: the new one takes the place of the wrong guess, the other stays', after.shown.project_id === crest && same(after.projects.map((p) => p.project_id).sort(), [crest, solstice].sort()), after.projects);
    check('project: the note says what happened, as a person reads it', changed.note === 'Moved it to Crest. I took off “Move Beta launch”, because Crest has no task like that.', changed.note);
    const moved = await Promise.all([task, reminder, contact].map(state));
    check('project: the new task, the reminder and the contact move along', moved.every((item) => item.state === 'pending' && item.project_id === crest && item.payload.project_id === crest), moved);
    check('project: without the old project\'s section and parent task, and nothing else lost',
      !('section_id' in moved[0].payload) && !('parent_task_id' in moved[0].payload) && moved[0].payload.due_date === '2027-01-08' && moved[0].payload.title === 'Write the brief', moved[0].payload);
    const off = await state(move);
    check('project: the change to the old project\'s task comes off', off.state === 'expired' && off.result.superseded?.reason === 'project_changed', off);
    check('project: approved work and another project\'s suggestion stay', (await state(approved)).project_id === bloomwell && (await state(elsewhere)).project_id === solstice);

    // A receipt cannot write anything: only what the change stored comes back.
    const forged = { ...changed.undo, items: changed.undo.items.map((item) => ({ ...item, payload: { type: 'create_task', title: 'Forged' }, project_id: neoforge })) };
    check('project undo: a teammate\'s receipt does nothing for someone else', !(await undoChangeProject(olive, t.id, changed.undo)).undone && same(await snapshot(t.id), after));
    check('project undo: suggestions of another conversation are refused (422)', await refused(() => undoChangeProject(max, t.id, { ...changed.undo, taken_off: [randomUUID()] })) === 422);
    check('project undo: everything is exactly as it was, whatever the receipt claims', (await undoChangeProject(max, t.id, forged)).undone && same(await snapshot(t.id), before), await snapshot(t.id));
    check('project undo: a second time changes nothing', !(await undoChangeProject(max, t.id, changed.undo)).undone && same(await snapshot(t.id), before));

    const again = await changeProject(max, t.id, crest);
    const [crestTask] = await q<Row>("INSERT INTO pm.tasks (project_id, title) VALUES ($1, 'Made on Crest') RETURNING id", [crest]);
    await q("INSERT INTO pm.task_links (message_id, task_id, relation) VALUES ($1, $2, 'created')", [t.mail[0].id, crestTask.id]);
    check('project undo: refused (409) once work on the new project is linked', await refused(() => undoChangeProject(max, t.id, again.undo)) === 409);

    const chosen = await thread('Filed by hand', [{ read: { outcome: 'task' }, plan: [] }], { projects: [[bloomwell, 'person'], [solstice, 'person']] });
    await changeProject(olive, chosen.id, crest);
    const filed = await snapshot(chosen.id);
    check('project: a second project a person chose stays, behind the new one', filed.shown.project_id === crest && filed.projects.some((p) => p.project_id === solstice) && !filed.projects.some((p) => p.project_id === bloomwell), filed.projects);
    const none = await thread('Not filed yet', [{ status: 'new', minutesAgo: 2 }]);
    check('project: a conversation with none is filed', (await changeProject(olive, none.id, crest)).note === 'Filed under Crest.' && (await snapshot(none.id)).shown.project_id === crest);
    for (const id of [t.id, none.id]) await inboxes.markThreadHandled(olive, id);
  }

  // ── What the list and the thread say ───────────────────────────────────
  {
    const unread = await thread('Still not read', [{ status: 'new', minutesAgo: 300 }]);
    const seen = await row(olive, unread.id);
    check('unread: mail no agent read in time waits on you, with since when and why', !!seen.waits_on_you && !!seen.unread && seen.unread.reason.startsWith('I haven\'t read this one'), seen.unread);
    const badge = await inboxes.attentionCount(olive);
    check('unread: the badge counts exactly what the list says waits', badge.total === (await list(olive)).waiting && badge.total > 0, badge);
    check('unread: the thread says the same', same((await inboxes.threadDetail(olive, unread.id)).unread, seen.unread));
    await inboxes.markThreadHandled(max, unread.id);
    const after = await row(olive, unread.id);
    check('unread: done never waits', !after.unread && !after.waits_on_you && (await inboxes.attentionCount(olive)).total === badge.total - 1, after);

    const fakeAuth = { trust: 'trusted', standing: 'suspicious', signals: [{ code: 'lookalike_domain', text: 'The address looks like crest.example.' }], impostor: { who: 'Dana Wu', writes_from: 'crest.example', came_from: 'cresst.example' } };
    const fake = await thread('New bank details', [{ status: 'needs_human', auth: fakeAuth, from: ['dana@cresst.example', 'Dana Wu'], read: { outcome: 'task' }, plan: [newTask('Pay the invoice')], riskyAsk: true }]);
    const honest = await thread('Holiday plans', [{ status: 'needs_human', auth: fakeAuth, from: ['dana@cresst.example', 'Dana Wu'], read: { outcome: 'task' }, plan: [newTask('Note the holidays')] }]);
    const warned = await row(olive, fake.id);
    check('impostor: a sign and a risky ask warn, in the list and the thread', warned.impostor?.label === 'This may not be Dana Wu' && same((await inboxes.threadDetail(olive, fake.id)).impostor, warned.impostor), warned.impostor);
    check('impostor: a sign alone does not', !(await row(olive, honest.id)).impostor && !(await inboxes.threadDetail(olive, honest.id)).impostor);

    // Two older plans of one email still hold something: both show, the new one first.
    const replanned = await thread('Planned three times', [{ status: 'needs_human', read: { outcome: 'task' }, plan: [newTask('First idea', { priority: 'high', section_id: section })] }], { projects: [[bloomwell, 'person']] });
    for (const [title, minutes] of [['Second idea', 20], ['Third idea', 10]] as const) {
      const plan = (await one("INSERT INTO pm.plans (message_id, conversation_id, member_id, mode, status, summary, created_at) VALUES ($1, $2, $3, 'live', 'partial', $4, $5) RETURNING id", [replanned.mail[0].id, replanned.id, agent, title, at(minutes)])).id;
      await q("INSERT INTO pm.plan_items (plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, state) VALUES ($1, 0, $2, 'live', 'create_task', 'new_work', $3, $4, 'propose', 'pending')",
        [plan, replanned.id, bloomwell, JSON.stringify({ type: 'create_task', project_id: bloomwell, title })]);
    }
    const detail = await inboxes.threadDetail(olive, replanned.id);
    const lines = waitingLines(detail.messages);
    check('thread: suggestions of every older plan still waiting show', same(lines.map((item) => item.title), ['First idea', 'Second idea', 'Third idea']), lines.map((item) => item.title));
    check('list: and its count is the same', (await row(olive, replanned.id)).suggestion_count === 3);
    check('thread: a suggestion says its priority and section', lines[0].priority === 'high' && lines[0].section?.name === 'Website', lines[0]);
    check('thread: where it lives, and no habit question for a key', detail.place === 'all' && (await inboxes.threadDetail({ ...olive, scopes: triages }, replanned.id)).habit === null, detail.place);

    const change = await thread('Move the date', [{ status: 'needs_human', read: { outcome: 'task' }, plan: [{ type: 'update_task', project_id: bloomwell, task_id: betaTask, changes: { due_date: '2027-01-11' } }, { type: 'create_contact', project_id: bloomwell, name: 'Remy Holt', email: 'remy@crest.example' }] }]);
    await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [betaTask, member]);
    await q(`UPDATE pm.plan_items SET result = '{"from_chat": true}' WHERE id = $1`, [change.mail[0].items[1]]);
    const [update, contact] = waitingLines((await inboxes.threadDetail(olive, change.id)).messages);
    check('thread: a change says who has the task and where it stands', same(update.target_assignees?.map((a) => a.id), [member]) && !!update.target_status, update);
    check('thread: a line asked for in the chat says so, another does not', contact.from_chat === true && !update.from_chat);
    check('thread: a contact says who', contact.contact?.name === 'Remy Holt' && contact.contact.email === 'remy@crest.example' && contact.label.includes('Remy Holt'), contact);
    for (const id of [fake.id, honest.id, replanned.id, change.id]) await inboxes.markThreadHandled(olive, id);
  }

  // ── Finding things ─────────────────────────────────────────────────────
  {
    const meeting = await thread('Weekly review', [{ read: { outcome: 'no_action' } }], { channel: 'meeting' });
    const files = await thread('Signed copy', [{ read: { outcome: 'no_action' }, files: ['Bloomwell-contract-v3.pdf'] }]);
    const quiet = await thread('Your weekly digest', [{ status: 'ignored', kind: 'marketing', topic: 'newsletter', sortReason: 'A newsletter' }]);
    const ids = (answer: Awaited<ReturnType<typeof list>>) => answer.threads.map((t) => t.id);
    const meetings = await list(olive, { tab: 'meetings' });
    check('filters: Meetings lists meetings only, and counts them', same(ids(meetings), [meeting.id]) && meetings.counts.meetings === 1, { ids: ids(meetings), counts: meetings.counts });
    const withFiles = await list(olive, { tab: 'attachments' });
    check('filters: With attachments lists those with a file, and counts them', same(ids(withFiles), [files.id]) && withFiles.counts.attachments === 1, withFiles.counts);
    check('filters: they narrow another view too', ids(await list(olive, { tab: 'all', state: 'attachments' })).every((id) => id === files.id));
    check('search: a file\'s name finds its conversation', same(ids(await list(olive, { search: 'contract-v3' })), [files.id]));
    const away = await row(olive, quiet.id);
    check('quiet: filtered mail says why, and never waits', away.quiet_reason === 'A newsletter' && !away.waits_on_you, away);
  }

  // ── What the screen shows before the server answers ─────────────────────
  {
    const optimistic = await import('../src/lib/communications/inbox-optimistic');
    const { approvePlan } = await import('../src/lib/communications/inbox-approve');
    type Detail = Awaited<ReturnType<typeof inboxes.threadDetail>>;
    /** What a person sees of it: its state, what waits, its replies owed and its projects. */
    const face = (detail: Detail) => ({
      ...optimistic.detailWaiting(detail), lines: waitingLines(detail.messages).map((item) => [item.id, item.project_name]),
      asked: openReplies(detail.messages).map((point) => point.id), projects: detail.projects.map((p) => [p.id, p.source]),
    });
    const me = { id: owner, name: 'Olive Owner' };
    const stamp = new Date().toISOString();
    /** The list with the change laid over it, as inbox-actions.ts lays it. */
    const shownRow = (answer: Awaited<ReturnType<typeof list>>, move: ReturnType<typeof optimistic.threadMove>) => optimistic.patchThreadRow(optimistic.moveThreadInList(answer, move, null), move);
    const compare = async (label: string, id: string, change: Parameters<typeof optimistic.changeThreadDetail>[1] | ((before: Detail) => Parameters<typeof optimistic.changeThreadDetail>[1]), act: () => Promise<unknown>) => {
      const [before, listed] = [await inboxes.threadDetail(olive, id), await list(olive)];
      const the = typeof change === 'function' ? change(before) : change;
      const [guess, moved] = [optimistic.changeThreadDetail(before, the), shownRow(listed, optimistic.threadMove(before, the))];
      await act();
      const [after, relisted] = [await inboxes.threadDetail(olive, id), await list(olive)];
      check(`screen ${label}: shows at once what the server then answers`, same(face(guess), face(after)), { guess: face(guess), after: face(after) });
      check(`screen ${label}: laid over the answer it changes nothing`, same(face(optimistic.changeThreadDetail(after, the)), face(after)));
      const [mine, theirs] = [moved, relisted].map((answer) => {
        const r = answer.threads.find((one) => one.id === id)!;
        return [answer.waiting, r.waits_on_you, r.suggestion_count, r.needs_reply, r.asked, r.question, r.state];
      });
      check(`screen ${label}: and so does the list's row`, same(mine, theirs), { mine, theirs });
      return before;
    };
    const plan = () => [newTask('Draft the page'), { type: 'comment', project_id: bloomwell, task_id: betaTask, text: 'Seen' }];
    const t = await thread('Seen at once', [{ status: 'needs_human', read: { outcome: 'needs_reply' }, plan: plan(), owed: ['When?'] }], { projects: [[bloomwell, 'person']] });

    let done: Awaited<ReturnType<typeof inboxes.markThreadHandled>>;
    await compare('done', t.id, { kind: 'handled', at: stamp, by: me }, async () => { done = await inboxes.markThreadHandled(olive, t.id); });
    await compare('done undo', t.id, () => ({ kind: 'handled_undo', ...done.undo }), () => inboxes.undoThreadHandled(olive, t.id, done.undo));
    let moved: Awaited<ReturnType<typeof changeProject>>;
    const before = await compare('project', t.id, { kind: 'change_project', project: { id: crest, name: 'Crest', source: 'person' } }, async () => { moved = await changeProject(olive, t.id, crest); });
    await compare('project undo', t.id, () => optimistic.projectChangeUndo(before), () => undoChangeProject(olive, t.id, moved.undo));
    let replied: Awaited<ReturnType<typeof markReplied>>;
    await compare('replied, with a plan waiting', t.id, { kind: 'replied', at: stamp, by: me }, async () => { replied = await markReplied(olive, t.id); });
    await compare('replied undo', t.id, () => ({ kind: 'replied_undo', undo: replied.undo }), () => undoReplied(olive, t.id, replied.undo));
    const approve = (detail: Detail) => ({ kind: 'approve' as const, at: stamp, by: me, patches: waitingLines(detail.messages).map((item) => ({ id: item.id, state: 'accepted' as const })) });
    await compare('approve, a reply still owed', t.id, approve, () => approvePlan(olive, t.id, { items: t.mail[0].items.map((id) => ({ id })), left_out: [] }));
    await compare('replied, the last thing', t.id, { kind: 'replied', at: stamp, by: me }, () => markReplied(olive, t.id));
    const { dismissPlanItem, restorePlanItem } = await import('../src/lib/communications/inbox-plans');
    const single = await thread('Only one', [{ status: 'needs_human', read: { outcome: 'task' }, plan: [newTask('Skip me')] }], { projects: [[bloomwell, 'person']] });
    await compare('skip, the last suggestion', single.id, { kind: 'plan_items', patches: [{ id: single.mail[0].items[0], state: 'dismissed' }] }, () => dismissPlanItem(olive, single.mail[0].items[0]));
    await compare('skip taken back', single.id, { kind: 'plan_items', patches: [{ id: single.mail[0].items[0], state: 'pending' }] }, () => restorePlanItem(olive, single.mail[0].items[0]));
    const last = await thread('Approved whole', [{ status: 'needs_human', read: { outcome: 'task' }, plan: plan() }], { projects: [[bloomwell, 'person']] });
    await compare('approve, nothing else waiting', last.id, approve, () => approvePlan(olive, last.id, { items: last.mail[0].items.map((id) => ({ id })), left_out: [] }));
    check('approve: and it is done', (await row(olive, last.id)).reviewed === true);
  }

  // ── The same number of questions to the database, however long the list ─
  {
    const cost = async (work: () => Promise<unknown>) => { requests = 0; await work(); return requests; };
    await list(olive);
    const short = await cost(() => list(olive));
    const badge = await cost(() => inboxes.attentionCount(olive));
    for (let i = 0; i < 20; i++) {
      await thread(`Batch ${i}`, [{ status: 'needs_human', read: { outcome: 'needs_reply' }, plan: [newTask(`Batch task ${i}`)], owed: [`Question ${i}?`], files: [`batch-${i}.pdf`] }], { projects: [[bloomwell, 'person']] });
    }
    check('list: 20 more conversations, no more requests', await cost(() => list(olive)) === short, { short, now: requests });
    check('badge: the same', await cost(() => inboxes.attentionCount(olive)) === badge, { badge, now: requests });
    console.log(`requests: list ${short}, badge ${badge}`);
  }

  // ── Over the API and MCP ───────────────────────────────────────────────
  {
    const v1 = {
      handled: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/handled/route')).POST,
      handledUndo: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/handled/undo/route')).POST,
      replied: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/replied/route')).POST,
      repliedUndo: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/replied/undo/route')).POST,
      planNow: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/plan-now/route')).POST,
      change: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/change-project/route')).POST,
      changeUndo: routes(await import('../src/app/api/v1/inbox/threads/[threadId]/change-project/undo/route')).POST,
    };
    const scopes = [...triages, 'projects.read', 'tasks.read'];
    const [mine, readOnly, agentKey] = [await key(member, scopes), await key(admin, ['inbound_email.read']), await key(agent, scopes)];
    const t = await thread('Over the API', [{ status: 'needs_human', read: { outcome: 'needs_reply' }, owed: ['When?'], plan: [newTask('Send the date'), { type: 'comment', project_id: bloomwell, task_id: betaTask, text: 'Moved' }] }], { projects: [[bloomwell, 'inferred']] });
    const before = await snapshot(t.id);
    const post = (handler: Handler, secret: string, path: string, body?: unknown) => call(handler, secret, 'POST', `/api/v1/inbox/threads/${t.id}/${path}`, { threadId: t.id }, body);

    for (const [name, handler, path, body] of [['replied', v1.replied, 'replied'], ['plan-now', v1.planNow, 'plan-now'], ['change-project', v1.change, 'change-project', { project_id: crest }]] as const) {
      const [byAgent, byReader] = [await post(handler, agentKey, path, body), await post(handler, readOnly, path, body)];
      check(`api ${name}: an agent is refused as not a person, a key that only reads as not allowed`, byAgent.status === 403 && byAgent.json.error?.details?.reason === 'people_only' && byReader.status === 403, { byAgent, byReader });
    }
    check('api: and none of it changed anything', same(await snapshot(t.id), before));

    const done = await post(v1.handled, mine, 'handled');
    check('api handled: answers suggestions_left and the whole receipt', done.status === 200 && done.json.data.suggestions_left === 2 && done.json.data.undo.suggestions.length === 2 && done.json.data.undo.reply_points.length === 1, done.json);
    check('api handled undo: takes it as it came', (await post(v1.handledUndo, mine, 'handled/undo', done.json.data.undo)).status === 200 && same(await snapshot(t.id), before));
    const replied = await post(v1.replied, mine, 'replied');
    check('api replied: and its undo takes the receipt as it came', replied.status === 200 && replied.json.data.finished === false
      && (await post(v1.repliedUndo, mine, 'replied/undo', replied.json.data.undo)).json.data?.undone === true && same(await snapshot(t.id), before), replied.json);
    const moved = await post(v1.change, mine, 'change-project', { project_id: crest });
    check('api change-project: and its undo takes the receipt as it came', moved.status === 200 && moved.json.data.project.id === crest
      && (await post(v1.changeUndo, mine, 'change-project/undo', moved.json.data.undo)).json.data?.undone === true && same(await snapshot(t.id), before), moved.json);
    check('api change-project: a project the key cannot open is 403', (await post(v1.change, mine, 'change-project', { project_id: neoforge })).status === 403);

    for (const [act, undo, args] of [
      ['mark_inbox_thread_handled', 'undo_inbox_thread_handled', {}],
      ['mark_inbox_thread_replied', 'undo_inbox_thread_replied', {}],
      ['change_inbox_thread_project', 'undo_inbox_thread_project_change', { project_id: crest }],
    ] as const) {
      const did = await tool(mine, act, { thread_id: t.id, ...args });
      const back = did.result.data?.undo ? await tool(mine, undo, { thread_id: t.id, ...did.result.data.undo }) : null;
      check(`mcp ${act}: a person's tool does it, and ${undo} takes the receipt as it came`, did.listed && !!back?.listed && same(await snapshot(t.id), before), { did: did.result, back: back?.result });
      check(`mcp ${act}: never listed for an agent`, !(await tool(agentKey, act, { thread_id: t.id, ...args })).listed && same(await snapshot(t.id), before));
    }
    const planned = await tool(mine, 'plan_inbox_thread_now', { thread_id: t.id });
    check('mcp plan_inbox_thread_now: the email goes back to the agent', planned.listed && planned.result.data?.message_id === t.mail[0].id && (await one('SELECT status FROM pm.messages WHERE id = $1', [t.mail[0].id])).status === 'new', planned.result);
  }

  // ── The code live before its migration (20261228204500_inbox_assistant.sql) ─
  {
    const t = await thread('Before the migration', [{ status: 'needs_human', read: { outcome: 'task' }, plan: [newTask('Still here')], owed: ['When?'] }], { projects: [[bloomwell, 'person']] });
    const answered = await thread('Owed before the migration', [{ status: 'needs_human', read: { outcome: 'needs_reply' }, plan: [], owed: ['How much?'] }], { projects: [[bloomwell, 'person']] });
    await q('ALTER TABLE pm.messages DROP COLUMN replied_at, DROP COLUMN replied_by');
    await q('ALTER TABLE pm.plans DROP COLUMN risky_ask');
    await q('DROP TABLE pm.plan_changes, pm.inbox_habits');
    const outcome = async <T,>(work: () => Promise<T>) => { try { return await work(); } catch (error) { return `failed: ${(error as Error).message}`; } };
    const [listed, badge, detail] = [await outcome(() => row(olive, t.id)), await outcome(() => inboxes.attentionCount(olive)), await outcome(() => inboxes.threadDetail(olive, t.id))];
    check('before the migration: the list, the badge and a thread still read', [listed, badge, detail].every((answer) => !!answer && typeof answer !== 'string'), [listed, badge, detail].filter((answer) => typeof answer === 'string'));
    const done = await outcome(() => inboxes.markThreadHandled(olive, t.id));
    const back = typeof done === 'string' ? done : await outcome(() => inboxes.undoThreadHandled(olive, t.id, done.undo));
    check('before the migration: Done and its Undo work', typeof back !== 'string' && back.suggestions === 1 && (await state(t.mail[0].items[0])).state === 'pending', { done, back });
    const moved = await outcome(() => changeProject(olive, t.id, crest));
    check('before the migration: so does another project', typeof moved !== 'string' && (await state(t.mail[0].items[0])).project_id === crest, moved);
    check('before the migration: and settling the last reply', typeof await outcome(() => resolveReplyPoint(olive, t.mail[0].owed[0])) !== 'string');
    const { dismissPlanItem, restorePlanItem } = await import('../src/lib/communications/inbox-plans');
    const item = t.mail[0].items[0];
    const skipped = await outcome(() => dismissPlanItem(olive, item));
    const again = await outcome(() => restorePlanItem(olive, item));
    check('before the migration: a skip and taking it back', typeof skipped !== 'string' && typeof again !== 'string' && (await state(item)).state === 'pending', { skipped, again });
    const { approvePlan, undoApprove } = await import('../src/lib/communications/inbox-approve');
    const approved = await outcome(() => approvePlan(olive, t.id, { items: [{ id: item }], left_out: [] }));
    check('before the migration: Approve', typeof approved !== 'string' && (await state(item)).state === 'accepted', approved);
    const undone = typeof approved === 'string' ? approved : await outcome(() => undoApprove(olive, t.id, { undo: approved.undo }));
    check('before the migration: and its Undo', typeof undone !== 'string' && (await state(item)).state === 'pending', undone);
    const replied = await outcome(() => markReplied(olive, answered.id));
    check('before the migration: I replied settles what was owed', typeof replied !== 'string' && !(await row(olive, answered.id)).waits_on_you, replied);
  }
}

async function main() {
  const h = await createHarness(check);
  try {
    await scenario(h);
  } catch (error) {
    check('ran without throwing', false, (error as Error).stack ?? error);
  } finally {
    await h.close();
  }
  if (failures.length) {
    console.error(`inbox-threads: ${failures.length} failed, ${passed} passed`);
    for (const failure of failures) console.error(`  FAIL ${failure}`);
    process.exit(1);
  }
  console.log(`inbox-threads: all ${passed} checks passed`);
}

void main();
