/**
 * One live plan per conversation, on the full schema through the real routes:
 * - a newer plan replaces what it names, what repeats a waiting suggestion
 *   with something different, and merges a second change to a task; a plain
 *   repeat is skipped, one already approved is refused, one a person settled
 *   is left alone; withdrawing and settling replies; what is cut short heals;
 * - a suspicious email takes nothing away;
 * - changing the plan from the chat: added once, changed in place, taken off,
 *   always waiting, idempotent, undone exactly; who may ask;
 * - sections and contacts as suggestions.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-plan-changes.ts
 */
import { randomUUID } from 'node:crypto';
import { checker, ids, inboxWorld, task, type Row } from './inbox-plan-fixture';

const { check, finish } = checker('plan changes');

async function main() {
  const world = await inboxWorld();
  const { q, as, keys, email, call, plan, planned, item, waiting, mail, refused, service } = world;
  const morgan = await as(ids.morgan);
  const lou = await as(ids.lou);
  const plans = await import('../src/lib/communications/plans');
  const inboxPlans = await import('../src/lib/communications/inbox-plans');
  const changes = await import('../src/lib/communications/plan-changes');
  const changeRoute = await import('../src/app/api/v1/inbox/threads/[threadId]/plan-changes/route');
  const undoRoute = await import('../src/app/api/v1/inbox/plan-changes/[id]/undo/route');
  const change = (conversation: string, body: Row, key = keys.planner) => call(key, changeRoute.POST, 'POST', `/api/v1/inbox/threads/${conversation}/plan-changes`, { threadId: conversation }, body);
  const superseded = (row: { result: Row }) => (row.result?.superseded ?? {}) as Row;

  // ---- Named: replaces_item_id ------------------------------------------------
  {
    const first = await email();
    const [old] = await planned(first.message, { items: [task('Shoot the lookbook', { due_date: '2027-01-10' })] });
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    const [fresh] = await planned(second.message, { items: [task('Book a studio for the campaign', { replaces_item_id: old.id })] });
    const was = await item(old.id);
    check('replaces: the named suggestion makes way for the new one', was.state === 'expired' && superseded(was).reason === 'updated' && superseded(was).by_item === fresh.id && !!superseded(was).at, was);
    check('replaces: one line waits, not two', (await waiting(first.conversation)).map((row) => row.id).join() === fresh.id);
    check('replaces: the email it was on no longer needs a decision, the new one does', (await mail(first.message)).status === 'handled' && (await mail(second.message)).status === 'needs_human',
      [await mail(first.message), await mail(second.message)]);

    await inboxPlans.acceptPlanItem(morgan, fresh.id);
    const third = await email({ on: first.conversation, minutesAgo: 2 });
    const [late] = await planned(third.message, { items: [task('Book the studio for two days', { replaces_item_id: fresh.id })] });
    check('replaces: one already approved is not made twice, with a plain reason', late.decision === 'reject' && late.state === 'skipped' && /^Already added: 'Book a studio for the campaign'/.test(String(late.decision_reason)), late);

    const [dropped] = await planned(third.message, { items: [task('Print the invitations')] });
    await inboxPlans.dismissPlanItem(morgan, dropped.id);
    const [again] = await planned(third.message, { items: [task('Print two hundred invitations on card', { replaces_item_id: dropped.id })] });
    const kept = await item(dropped.id);
    check('replaces: one a person set aside is left as they left it', again.state === 'pending' && kept.state === 'dismissed' && !again.payload.replaces_item_id, [again, kept]);

    const elsewhere = await email();
    const strange = await plan(elsewhere.message, { items: [task('Something else entirely', { replaces_item_id: again.id })] });
    check('replaces: a suggestion of another conversation is refused, nothing recorded', strange.status === 422 && strange.body.error?.details?.items?.[0]?.reason === 'replaces_item_not_on_this_conversation'
      && (await item(again.id)).state === 'pending' && (await waiting(elsewhere.conversation)).length === 0, strange.body);
  }

  // ---- By itself: a repeat with something different ----------------------------
  {
    const first = await email();
    const [old] = await planned(first.message, { items: [task('Write the launch press release', { due_date: '2027-01-10', priority: 'high', description: 'One page.' })] });
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    const [same] = await planned(second.message, { items: [task('Write launch press release', { due_date: '2027-01-10' })] });
    check('repeat: the same again is skipped', same.decision === 'reject' && /^Already suggested/.test(String(same.decision_reason)) && (await item(old.id)).state === 'pending', same);
    const [moved] = await planned(second.message, { items: [task('Write the launch press release', { due_date: '2027-01-20', suggested_assignee_id: ids.maya })] });
    const was = await item(old.id);
    check('repeat: another date and person take its place', moved.state === 'pending' && was.state === 'expired' && superseded(was).reason === 'updated', [moved, was]);
    check('repeat: what the new one leaves out stays', moved.payload.due_date === '2027-01-20' && moved.payload.priority === 'high' && moved.payload.description === 'One page.' && moved.payload.suggested_assignee_id === ids.maya, moved.payload);

    for (const [field, value] of [['description', 'Two pages.'], ['priority', 'urgent'], ['section_id', ids.crestSection]] as const) {
      const [before] = await waiting(first.conversation);
      const [next] = await planned(second.message, { items: [task('Write the launch press release', { [field]: value })] });
      check(`repeat: a different ${field} takes its place`, next.state === 'pending' && next.payload[field] === value && (await item(before.id)).state === 'expired', next);
    }
    check('repeat: still one line', (await waiting(first.conversation)).length === 1);
  }

  // ---- Steps come along ------------------------------------------------------
  {
    const first = await email();
    const [parent, copy, photos] = await planned(first.message, { items: [task('Build the landing page'), task('Write the copy', { parent_item: 0 }), task('Choose the photos', { parent_item: 0 })] });
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    const fresh = await planned(second.message, { items: [task('Build the landing page', { due_date: '2027-02-02' }), task('Write the copy', { parent_item: 0, priority: 'high' })] });
    const lines = await waiting(first.conversation);
    const at = Number(fresh.find((one) => one.payload.title === 'Build the landing page')?.position);
    check('steps: the update keeps every step, once, under the new line', lines.length === 3 && lines.filter((one) => one.payload.parent_item === at).map((one) => one.payload.title).sort().join() === 'Choose the photos,Write the copy', lines.map((one) => one.payload));
    check('steps: the old lines all made way', (await Promise.all([parent, copy, photos].map((one) => item(one.id)))).every((one) => one.state === 'expired'));

    const third = await email({ on: first.conversation, minutesAgo: 3 });
    await planned(third.message, { items: [task('Build a one-page site', { replaces_item_id: fresh[0].id }), task('Sketch the page', { parent_item: 0 })] });
    const restated = await waiting(first.conversation);
    check('steps: a named task said anew with its steps drops the old steps', restated.map((one) => one.payload.title).join() === 'Build a one-page site,Sketch the page', restated.map((one) => one.payload.title));
  }

  // ---- A second change to a task or a reminder merges --------------------------
  {
    const first = await email();
    const update = (changes_: Row) => ({ type: 'update_task', intent: 'change', task_id: ids.launch, changes: changes_ });
    const [old] = await planned(first.message, { items: [update({ due_date: '2027-02-08' })] });
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    const [merged] = await planned(second.message, { items: [update({ priority: 'high' })] });
    check('update: a second change to the task takes the first one along', merged.state === 'pending' && (await item(old.id)).state === 'expired'
      && JSON.stringify(merged.payload.changes) === JSON.stringify({ due_date: '2027-02-08', priority: 'high' }), merged.payload);
    const [same] = await planned(second.message, { items: [update({ due_date: '2027-02-08' })] });
    check('update: the same change again is skipped', same.decision === 'reject' && (await waiting(first.conversation)).length === 1, same);

    const [reminder] = await q<{ id: string }>("INSERT INTO pm.reminders (title, owner_id, created_by, source_message_id, remind_on) VALUES ('Call Dana', $1, $2, $3, '2027-01-05') RETURNING id", [ids.morgan, ids.planner, first.message]);
    const move = (fields: Row) => ({ type: 'update_reminder', intent: 'change', reminder_id: reminder.id, ...fields });
    const [call1] = await planned(second.message, { items: [move({ remind_on: '2027-01-08' })] });
    const [call2] = await planned(second.message, { items: [move({ title: 'Call Dana about the shoot' })] });
    check('update: a second change to a reminder likewise', (await item(call1.id)).state === 'expired' && call2.payload.remind_on === '2027-01-08' && call2.payload.title === 'Call Dana about the shoot', call2.payload);
  }

  // ---- Withdrawn, and replies settled -------------------------------------------
  {
    const first = await email();
    const [gone, , stays] = await planned(first.message, { items: [task('Rent a tent'), task('Measure the garden', { parent_item: 0 }), task('Hire the band')] });
    const [owed] = await planned(first.message, { items: [{ type: 'reply_owed', intent: 'reply_owed', who: 'Dana', what: 'Is June possible?', kind: 'info' }] });
    const point = (owed.result as Row).point_id as string;
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    await planned(second.message, { withdraw_item_ids: [gone.id], settled_reply_ids: [point] });
    check('withdraw: what no longer holds goes, with its steps, and nothing else', superseded(await item(gone.id)).reason === 'withdrawn' && (await waiting(first.conversation)).map((one) => one.id).join() === stays.id);
    const [reply] = await q<{ state: string }>('SELECT state FROM pm.reply_points WHERE id = $1', [point]);
    check('settled: a reply they no longer need is no longer owed', reply.state === 'resolved', reply);
    await planned(second.message, { withdraw_item_ids: [stays.id] });
    check('withdraw: with the last one gone the email needs nobody', (await mail(first.message)).status === 'handled' && (await mail(first.message)).outcome !== 'needs_human', await mail(first.message));
    const quiet = await plan(second.message, { withdraw_item_ids: [stays.id] });
    check('withdraw: one already settled is passed over quietly', quiet.status === 201, quiet.body);
    const strange = await plan(second.message, { withdraw_item_ids: [randomUUID()] });
    const strangeReply = await plan(second.message, { settled_reply_ids: [randomUUID()] });
    check('withdraw: an unknown suggestion or reply is refused', strange.status === 422 && strangeReply.status === 422, [strange.body, strangeReply.body]);
  }

  // ---- A question taken back ------------------------------------------------------
  {
    const first = await email();
    const [ask] = await planned(first.message, { items: [{ type: 'ask', intent: 'context', question: 'Is this for Crest or Bloomwell?' }] });
    check('question: it holds the email', (await mail(first.message)).status === 'needs_human');
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    await planned(second.message, { withdraw_item_ids: [ask.id] });
    check('question: answered by a later email, it holds nothing', (await item(ask.id)).state === 'expired' && (await mail(first.message)).status === 'handled', await mail(first.message));
  }

  // ---- An email that may not be from who it says ------------------------------------
  {
    const first = await email();
    const [real] = await planned(first.message, { items: [task('Pay the venue deposit', { due_date: '2027-01-10' })] });
    const fake = await email({ on: first.conversation, minutesAgo: 5, auth: { trust: 'untrusted', dkim: 'fail' } });
    await planned(fake.message, { withdraw_item_ids: [real.id], items: [task('Pay the venue deposit', { due_date: '2027-03-10' }), task('Send the deposit by wire', { replaces_item_id: real.id })] });
    const still = await item(real.id);
    check('suspicious: it takes nothing away and changes nothing', still.state === 'pending' && still.payload.due_date === '2027-01-10', still);
  }

  // ---- Cut short, then sent again -----------------------------------------------------
  {
    const first = await email();
    const [old] = await planned(first.message, { items: [task('Draft the newsletter', { due_date: '2027-01-10' })] });
    const second = await email({ on: first.conversation, minutesAgo: 5 });
    await q(`CREATE FUNCTION pm.test_stop() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.state = 'expired' THEN RAISE EXCEPTION 'stopped here'; END IF; RETURN NEW; END $$`);
    await q('CREATE TRIGGER test_stop BEFORE UPDATE ON pm.plan_items FOR EACH ROW EXECUTE FUNCTION pm.test_stop()');
    const body = { idempotency_key: 'cut-short', items: [task('Draft the newsletter', { due_date: '2027-01-15' })] };
    const stopped = await plan(second.message, body);
    const between = await waiting(first.conversation);
    await q('DROP TRIGGER test_stop ON pm.plan_items');
    check('cut short: the old one is not lost before the new one stands', stopped.status === 500 && between.some((one) => one.id === old.id) && between.length === 2, [stopped.status, between.length]);
    const retried = await plan(second.message, body);
    const after = await waiting(first.conversation);
    check('cut short: the same request again leaves exactly the new one', retried.status === 200 && after.length === 1 && after[0].payload.due_date === '2027-01-15' && (await mail(first.message)).status === 'handled', [retried.status, after]);

    // The process died instead: nobody retries with the key, and the next plan settles it.
    await q("UPDATE pm.plan_items SET state = 'pending', result = '{}' WHERE id = $1", [old.id]);
    const third = await email({ on: first.conversation, minutesAgo: 2 });
    await planned(third.message, { items: [] });
    check('cut short: any later plan settles what was left', (await waiting(first.conversation)).length === 1 && (await item(old.id)).state === 'expired');

    // Somebody approves the old one while the new one takes its place.
    const [now] = await waiting(first.conversation);
    const [newer] = await q<{ id: string }>(`INSERT INTO pm.plan_items (plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, state)
      SELECT plan_id, 50, conversation_id, 'live', type, intent, project_id, payload || jsonb_build_object('replaces_item_id', id), 'propose', 'pending' FROM pm.plan_items WHERE id = $1 RETURNING id`, [now.id]);
    await q("UPDATE pm.plan_items SET state = 'accepting' WHERE id = $1", [now.id]);
    await plans.settleReplaced(service, first.conversation);
    const lost = await item(newer.id);
    check('race: approved at the same moment, the newer copy is not a second task', lost.state === 'skipped' && /approved meanwhile/.test(lost.decision_reason), lost);
  }

  // ---- A plan stored before these fields existed still replays ----------------------------
  {
    const { planSchema } = await import('../src/lib/communications/plan-schemas');
    const body = planSchema.parse({ summary: 'As before', items: [task('Same as ever')] });
    const { createHash } = await import('node:crypto');
    const before = createHash('sha256').update(JSON.stringify([body.mode, body.summary, null, body.urgent, body.suspicious, [], body.items])).digest('hex');
    check('replay: the hash of a plan that uses none of it is unchanged', plans.planHash(body) === before);
    check('replay: using it changes the hash', plans.planHash({ ...body, risky_ask: true }) !== before && plans.planHash({ ...body, withdraw_item_ids: [randomUUID()] }) !== before);
    const risky = await email();
    const stored = await plan(risky.message, { risky_ask: true });
    check('risky ask: kept on the plan', stored.body.data.plan.risky_ask === true, stored.body.data.plan);
  }

  // ---- Sections -----------------------------------------------------------------------------
  {
    const mailIn = await email();
    const wrong = await plan(mailIn.message, { items: [task('In a section of another client', { section_id: ids.bloomwellSection })] });
    check('section: another project\'s section is refused', wrong.status === 422 && wrong.body.error?.details?.items?.[0]?.reason === 'section_not_in_project', wrong.body);
    const [inIt, moved, deleted] = await planned(mailIn.message, { items: [task('Plan the shoot day', { section_id: ids.crestSection }), task('Order sample boxes', { section_id: ids.crestSection }), task('Brief the florist', { section_id: ids.crestSection })] });
    const added = await inboxPlans.acceptPlanItem(morgan, inIt.id);
    const sectionOf = async (taskId: unknown) => (await q<{ initiative_id: string | null; project_id: string }>('SELECT initiative_id, project_id FROM pm.tasks WHERE id = $1', [taskId]))[0];
    check('section: the task is made in it', (await sectionOf(added.task_id)).initiative_id === ids.crestSection);
    const there = await inboxPlans.acceptPlanItem(morgan, moved.id, { project_id: ids.bloomwell });
    const place = await sectionOf(there.task_id);
    const row = await item(moved.id);
    check('section: a project changed at approval leaves the old section behind', place.initiative_id === null && place.project_id === ids.bloomwell, place);
    check('project: the line is stored on the project it went to, with what was suggested', row.project_id === ids.bloomwell && (row.result.suggested as Row)?.project_id === ids.crest && (row.result.suggested as Row)?.section_id === ids.crestSection, row);
    await q('UPDATE pm.initiatives SET deleted_at = now() WHERE id = $1', [ids.crestSection]);
    const without = await inboxPlans.acceptPlanItem(morgan, deleted.id);
    check('section: one gone since does not stop the task', (await sectionOf(without.task_id)).initiative_id === null);
    await q('UPDATE pm.initiatives SET deleted_at = NULL WHERE id = $1', [ids.crestSection]);
  }

  // ---- A change to a task, edited at approval --------------------------------------------------
  {
    const mailIn = await email();
    const [target] = await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, created_by, due_date) VALUES ($1, 'Ship the samples', $2, '2027-02-01') RETURNING id", [ids.crest, ids.morgan]);
    const [move] = await planned(mailIn.message, { items: [{ type: 'update_task', intent: 'change', task_id: target.id, changes: { due_date: '2027-02-08' } }] });
    await inboxPlans.acceptPlanItem(morgan, move.id, { due_date: '2027-02-11', project_id: ids.bloomwell });
    const [now] = await q<{ due: string; project_id: string }>('SELECT due_date::text AS due, project_id FROM pm.tasks WHERE id = $1', [target.id]);
    const row = await item(move.id);
    check('edit: the date and project a person picked are what the task gets', now.due === '2027-02-11' && now.project_id === ids.bloomwell, now);
    check('edit: kept among the changes, with what was suggested, on its new project', JSON.stringify(row.payload.changes) === JSON.stringify({ due_date: '2027-02-11', project_id: ids.bloomwell })
      && row.payload.due_date === undefined && (row.result.suggested as Row).due_date === '2027-02-08' && row.project_id === ids.bloomwell, row);
  }

  // ---- A contact -----------------------------------------------------------------------------
  {
    const mailIn = await email();
    const person = (name: string, extra: Row = {}) => ({ type: 'create_contact', intent: 'context', name, ...extra });
    const [rachel, known, bare] = await planned(mailIn.message, { items: [person('Rachel Moss', { email: 'Rachel@Crest.example', company: 'Crest', project_id: ids.crest }), person('Theo Hart', { email: 'theo_h@crest.example', project_id: ids.crest }), person('Ines Vale')] });
    check('contact: it waits for an OK', rachel.state === 'pending' && rachel.decision === 'propose', rachel);
    const denied = await refused(() => inboxPlans.acceptPlanItem(lou, rachel.id));
    check('contact: without permission to manage contacts it is not there for them, and it goes on waiting', denied === 404 && (await item(rachel.id)).state === 'pending', denied);
    const saved = await inboxPlans.acceptPlanItemView(morgan, rachel.id);
    const contact = async (contactId: unknown) => (await q<{ name: string; email: string; deleted_at: string | null; links: number }>('SELECT name, email, deleted_at, (SELECT count(*)::int FROM pm.project_contacts pc WHERE pc.contact_id = c.id) AS links FROM pm.contacts c WHERE id = $1', [contactId]))[0];
    const one = await contact(saved.created?.id);
    check('contact: saved, on the project, and linked to', one?.name === 'Rachel Moss' && one.email === 'rachel@crest.example' && one.links === 1 && saved.created?.type === 'contact' && saved.created.url === `/contacts/${saved.created.id}`, [one, saved.created]);
    await inboxPlans.undoPlanItem(morgan, rachel.id);
    check('contact: undo puts it in Trash', !!(await contact(saved.created?.id)).deleted_at);
    await inboxPlans.restorePlanItem(morgan, rachel.id);
    check('contact: restore brings it back', !(await contact(saved.created?.id)).deleted_at);

    // Written with other capitals, and with a wildcard character that must not match somebody else.
    await q("INSERT INTO pm.contacts (name, email, created_by) VALUES ('Not Theo', 'theoxh@crest.example', $1)", [ids.morgan]);
    const [theo] = await q<{ id: string }>("INSERT INTO pm.contacts (name, email, created_by) VALUES ('Theo H.', 'Theo_H@Crest.example', $1) RETURNING id", [ids.morgan]);
    const reused = await inboxPlans.acceptPlanItem(morgan, known.id);
    check('contact: somebody already saved is used, and put on the project', reused.contact_id === theo.id && (await contact(theo.id)).links === 1, reused);
    await inboxPlans.undoPlanItem(morgan, known.id);
    const after = await contact(theo.id);
    check('contact: undo leaves them saved and takes them off the project', !after.deleted_at && after.links === 0, after);
    const plain = await inboxPlans.acceptPlanItem(morgan, bare.id);
    check('contact: without a project it is only saved', (await contact(plain.contact_id)).links === 0);

    const [again] = await planned((await email({ on: mailIn.conversation, minutesAgo: 5 })).message, { items: [person('Uma Reed', { email: 'uma@crest.example' })] });
    const [repeat] = await planned((await email({ on: mailIn.conversation, minutesAgo: 4 })).message, { items: [person('U. Reed', { email: 'uma@crest.example' })] });
    check('contact: the same person is suggested once', again.state === 'pending' && repeat.decision === 'reject', repeat);
  }

  // ---- From the chat ---------------------------------------------------------------------------
  {
    const mailIn = await email();
    const [shoot, prop] = await planned(mailIn.message, { items: [task('Shoot the lookbook', { due_date: '2027-01-10' }), task('Buy the props')] });
    const more = await change(mailIn.conversation, { add: [task('Draft the retail newsletter'), { type: 'add_reminder', intent: 'waiting_on', title: 'Ask Dana for sizes', remind_on: '2027-01-04' }], change: [{ item_id: shoot.id, due_date: '2027-01-17', title: 'Shoot the spring lookbook' }], remove: [prop.id], summary: 'Dana wants a lookbook.', idempotency_key: 'chat-1' });
    const receipt = more.body.data?.receipt;
    check('chat: one request adds, changes and takes off', more.status === 200 && receipt.added.length === 2 && receipt.changed.join() === shoot.id && receipt.removed.join() === prop.id && receipt.undone === false, more.body);
    const changed = await item(shoot.id);
    check('chat: the changed line stays where it is, marked as asked for', changed.state === 'pending' && changed.payload.due_date === '2027-01-17' && changed.payload.title === 'Shoot the spring lookbook' && changed.result.from_chat === true, changed);
    const added = await item(receipt.added[0]);
    check('chat: what is added waits, whoever asked, on the plan already there', added.state === 'pending' && added.decision === 'propose' && added.result.from_chat === true && (await q('SELECT count(*)::int AS n FROM pm.plans WHERE conversation_id = $1', [mailIn.conversation]))[0].n === 1, added);
    check('chat: what is taken off says why', superseded(await item(prop.id)).reason === 'removed_in_chat');
    check('chat: the answer has the lines and sentences to say', more.body.data.items.length === 4 && more.body.data.notes.length === 4 && more.body.data.notes.every((note: string) => note.endsWith('.')), more.body.data.notes);
    const same = await change(mailIn.conversation, { add: [task('Draft the retail newsletter'), { type: 'add_reminder', intent: 'waiting_on', title: 'Ask Dana for sizes', remind_on: '2027-01-04' }], change: [{ item_id: shoot.id, due_date: '2027-01-17', title: 'Shoot the spring lookbook' }], remove: [prop.id], summary: 'Dana wants a lookbook.', idempotency_key: 'chat-1' });
    check('chat: the same request again answers the same and changes nothing', same.body.data?.receipt.id === receipt.id && same.body.data.notes.join() === more.body.data.notes.join() && (await waiting(mailIn.conversation)).length === 3, same.body);
    check('chat: the same key for something else is 409', (await change(mailIn.conversation, { remove: [shoot.id], idempotency_key: 'chat-1' })).status === 409);

    const twice = await change(mailIn.conversation, { add: [task('Draft retail newsletter', { due_date: '2027-03-01' })] });
    check('chat: asking for what waits adds nothing and points at it', twice.body.data?.receipt.added.length === 0 && twice.body.data.receipt.already.join() === receipt.added[0] && /Already in the plan/.test(twice.body.data.notes[0]), twice.body);
    const board = await change(mailIn.conversation, { add: [task('Launch the spring collection')] });
    check('chat: a task already on the board is named, not added', board.body.data?.receipt.added.length === 0 && board.body.data.notes[0].includes(ids.launch) && /Already on the board: "Launch the spring collection"/.test(board.body.data.notes[0]), board.body);

    const undone = await call(keys.planner, undoRoute.POST, 'POST', `/api/v1/inbox/plan-changes/${receipt.id}/undo`, { id: receipt.id });
    const back = await item(shoot.id);
    const [summary] = await q<{ summary: string }>('SELECT summary FROM pm.plans WHERE conversation_id = $1', [mailIn.conversation]);
    check('chat undo: everything is as it was', undone.body.data?.undone === true && back.payload.due_date === '2027-01-10' && back.payload.title === 'Shoot the lookbook' && back.result.from_chat === undefined
      && (await waiting(mailIn.conversation)).map((one) => one.id).sort().join() === [shoot.id, prop.id].sort().join() && summary.summary === 'What Dana asks.', [undone.body, back, summary]);
    check('chat undo: twice is once', (await changes.undoPlanChange(morgan, receipt.id)).undone === true && (await waiting(mailIn.conversation)).length === 2);

    const sectioned = { add: [task('Hang the shop lights', { section_id: ids.crestSection })], idempotency_key: 'chat-2' };
    const before = await change(mailIn.conversation, sectioned);
    await q('UPDATE pm.initiatives SET deleted_at = now() WHERE id = $1', [ids.crestSection]);
    const replay = await change(mailIn.conversation, sectioned);
    await q('UPDATE pm.initiatives SET deleted_at = NULL WHERE id = $1', [ids.crestSection]);
    check('chat: asked again, it answers even when what it named has gone since', replay.status === 200 && replay.body.data.receipt.id === before.body.data?.receipt.id, replay.body);
    await changes.undoPlanChange(morgan, before.body.data.receipt.id);

    // What a person settled since stays.
    const later = (await change(mailIn.conversation, { add: [task('Rent two lights')], change: [{ item_id: shoot.id, priority: 'high' }] })).body.data.receipt;
    await inboxPlans.acceptPlanItem(morgan, later.added[0]);
    await inboxPlans.acceptPlanItem(morgan, shoot.id);
    await changes.undoPlanChange(morgan, later.id);
    check('chat undo: what was approved since stays approved', (await item(later.added[0])).state === 'accepted' && (await item(shoot.id)).state === 'accepted' && (await item(shoot.id)).payload.priority === 'high');
    const settled = await change(mailIn.conversation, { change: [{ item_id: shoot.id, priority: 'low' }] });
    check('chat: an approved line is left alone, and it says so', settled.status === 200 && settled.body.data.receipt.changed.length === 0 && /left alone/.test(settled.body.data.notes.join()), settled.body);
  }

  // ---- From the chat: groups, merges, checks ---------------------------------------------------
  {
    const mailIn = await email();
    const [page] = await planned(mailIn.message, { items: [task('Build the store page'), { type: 'update_task', intent: 'change', task_id: ids.launch, changes: { due_date: '2027-02-08' } }] });
    const [, move] = await waiting(mailIn.conversation);
    const step = await change(mailIn.conversation, { add: [task('Build the store page'), task('Write the store page copy', { parent_item: 0 })] });
    const stepRow = await item(step.body.data?.receipt.added[0]);
    check('chat: a step goes under the line that waits', step.body.data?.receipt.added.length === 1 && stepRow.payload.parent_item === (page as Row).position && step.body.data.receipt.already.join() === page.id, [step.body.data?.receipt, stepRow?.payload]);
    const stepAgain = await change(mailIn.conversation, { add: [task('Build the store page'), task('Write store page copy', { parent_item: 0 })] });
    check('chat: the same step again is pointed at', stepAgain.body.data?.receipt.added.length === 0 && stepAgain.body.data.receipt.already.length === 2, stepAgain.body);
    const under = await change(mailIn.conversation, { add: [task('Launch the spring collection'), task('Check the stock counts', { parent_item: 0 })] });
    check('chat: a step of a task on the board goes under that task', (await item(under.body.data?.receipt.added[0]))?.payload.parent_task_id === ids.launch, under.body);
    const merged = await change(mailIn.conversation, { add: [{ type: 'update_task', intent: 'change', task_id: ids.launch, changes: { priority: 'high' } }] });
    check('chat: a second change to a task joins the one that waits', merged.body.data?.receipt.changed.join() === move.id && JSON.stringify((await item(move.id)).payload.changes) === JSON.stringify({ due_date: '2027-02-08', priority: 'high' }), merged.body);

    const bad = async (body: Row) => (await change(mailIn.conversation, body)).body.error?.details;
    check('chat: a field the line does not have is refused', (await bad({ change: [{ item_id: move.id, title: 'No' }] }))?.reason === 'edit_not_for_this_item');
    check('chat: another project\'s section is refused', (await bad({ change: [{ item_id: page.id, section_id: ids.bloomwellSection }] }))?.items?.[0]?.reason === 'section_not_in_project', await bad({ change: [{ item_id: page.id, section_id: ids.bloomwellSection }] }));
    const one = (await waiting(mailIn.conversation)).length;
    const half = await change(mailIn.conversation, { add: [task('Fine by itself')], remove: [randomUUID()] });
    check('chat: one thing wrong and nothing changes', half.status === 422 && (await waiting(mailIn.conversation)).length === one, half.body);
    const moved = await change(mailIn.conversation, { change: [{ item_id: page.id, project_id: ids.bloomwell }] });
    check('chat: a task moved to another project takes its steps', moved.body.data?.receipt.changed.length === 2 && (await item(step.body.data.receipt.added[0])).project_id === ids.bloomwell, moved.body);
    const off = await change(mailIn.conversation, { remove: [page.id] });
    check('chat: a task taken off takes its steps', off.body.data?.receipt.removed.length === 2, off.body);
    await changes.undoPlanChange(morgan, off.body.data.receipt.id);
    check('chat undo: and brings them back', (await waiting(mailIn.conversation)).length === one);

    // A write that fails half way leaves the plan as it was, and the key free.
    await q('CREATE TRIGGER test_stop BEFORE UPDATE ON pm.plan_items FOR EACH ROW WHEN (NEW.state = \'expired\') EXECUTE FUNCTION pm.test_stop()');
    const halfway = await change(mailIn.conversation, { change: [{ item_id: page.id, priority: 'urgent' }], remove: [move.id], idempotency_key: 'half' });
    await q('DROP TRIGGER test_stop ON pm.plan_items');
    check('chat: a failure half way takes the first half back', halfway.status === 500 && (await item(page.id)).payload.priority === undefined && (await q("SELECT 1 FROM pm.plan_changes WHERE idempotency_key = 'half'")).length === 0, [halfway.status, (await item(page.id)).payload]);
    check('chat: and the same request then goes through', (await change(mailIn.conversation, { change: [{ item_id: page.id, priority: 'urgent' }], remove: [move.id], idempotency_key: 'half' })).body.data?.receipt.removed.length === 1);

    // Everything it does is on its record first, so one whose process died can be taken back.
    await q(`CREATE FUNCTION pm.test_on_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM pm.plan_changes c WHERE c.conversation_id = NEW.conversation_id AND c.plan_id IS NULL
        AND (to_jsonb(c.added) || to_jsonb(c.removed) || to_jsonb(c.changed))::text LIKE '%' || NEW.id || '%') THEN RAISE EXCEPTION 'not on record'; END IF;
      RETURN NEW; END $$`);
    await q('CREATE TRIGGER test_on_record BEFORE INSERT OR UPDATE ON pm.plan_items FOR EACH ROW EXECUTE FUNCTION pm.test_on_record()');
    const died = { add: [task('Order the banner'), task('Sew the banner', { parent_item: 0 }), task('Restock the shelves', { replaces_item_id: page.id })], change: [], idempotency_key: 'died' };
    const base = await waiting(mailIn.conversation);
    const ran = await change(mailIn.conversation, died);
    await q('DROP TRIGGER test_on_record ON pm.plan_items');
    check('chat: each step is on record before it is made', ran.status === 200 && ran.body.data.receipt.added.length >= 3 && ran.body.data.receipt.removed.includes(page.id), ran.body);
    await q("UPDATE pm.plan_changes SET plan_id = NULL, created_at = date_trunc('second', now()) - interval '5 minutes' WHERE idempotency_key = 'died'");
    const over = await change(mailIn.conversation, died);
    check('chat: the same request after its process died starts over, and says what it did', over.status === 200 && over.body.data.receipt.added.length === ran.body.data.receipt.added.length && over.body.data.receipt.removed.length === ran.body.data.receipt.removed.length && over.body.data.receipt.already.length === 0
      && (await waiting(mailIn.conversation)).filter((one) => one.payload.title === 'Order the banner').length === 1, over.body);
    await changes.undoPlanChange(morgan, over.body.data.receipt.id);
    check('chat: and its Undo puts everything back', JSON.stringify((await waiting(mailIn.conversation)).map((one) => one.id).sort()) === JSON.stringify(base.map((one) => one.id).sort()));

    // A slow request, stopped by the same one sent again after that one finished, leaves its work alone.
    const summaryNow = async () => (await q<{ summary: string }>('SELECT summary FROM pm.plans WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT 1', [mailIn.conversation]))[0].summary;
    for (const [when, stopAt] of [
      ['at its last write', (table: string, sent: Row) => table === 'plan_changes' && 'plan_id' in sent],
      ['before its summary', (table: string, sent: Row) => table === 'plan_changes' && JSON.stringify(sent.changed ?? '').includes('summary_of')],
      ['by a lost connection', (table: string, sent: Row) => table === 'plans' && 'summary' in sent],
    ] as const) {
      const line = await change(mailIn.conversation, { add: [task(`Photograph the window ${when}`)] });
      const target = line.body.data.receipt.added[0];
      const slow = { change: [{ item_id: target, priority: 'urgent' }], add: [task(`Dress the window ${when}`)], summary: `Two window jobs wait ${when}.`, idempotency_key: `slow ${when}` };
      const realFetch = globalThis.fetch;
      let again: Awaited<ReturnType<typeof change>> | null = null;
      globalThis.fetch = async (input, init) => {
        if (!again && init?.method === 'PATCH' && stopAt(new URL(String(input)).pathname.split('/').pop()!, JSON.parse(String(init.body)))) {
          globalThis.fetch = realFetch;
          await q("UPDATE pm.plan_changes SET created_at = date_trunc('second', now()) - interval '5 minutes' WHERE idempotency_key = $1", [slow.idempotency_key]);
          again = await change(mailIn.conversation, slow);
          if (when === 'by a lost connection') throw new TypeError('fetch failed');
        }
        return realFetch(input, init);
      };
      const stopped = await change(mailIn.conversation, slow);
      globalThis.fetch = realFetch;
      const second = again as Awaited<ReturnType<typeof change>> | null;
      check(`chat: a slow request taken over ${when} stops, and says so`, second?.status === 200 && (when === 'by a lost connection' ? stopped.status === 500 : stopped.status === 409 && stopped.body.error?.details?.reason === 'in_progress'), [second?.status, stopped.status, stopped.body]);
      check(`chat: and what the second one did ${when} stays`, (await item(target)).payload.priority === 'urgent' && await summaryNow() === slow.summary
        && (await waiting(mailIn.conversation)).filter((one) => one.payload.title === slow.add[0].title).length === 1, [(await item(target)).payload, await summaryNow()]);
    }
  }

  // ---- A conversation already dealt with, one never planned, one still to read ------------------
  {
    const done = await email();
    const [only] = await planned(done.message, { items: [task('Send the price list')] });
    await inboxPlans.acceptPlanItem(morgan, only.id);
    const { markThreadHandled } = await import('../src/lib/communications/inbox-service');
    await markThreadHandled(morgan, done.conversation);
    const before = await mail(done.message);
    const asked = await change(done.conversation, { add: [task('Update the price list for summer sizes')] });
    check('handled: something new waits, so it needs a person again', (await mail(done.message)).status === 'needs_human' && (await mail(done.message)).reviewed_at === null, await mail(done.message));
    await changes.undoPlanChange(morgan, asked.body.data.receipt.id);
    const after = await mail(done.message);
    check('handled: undone, it is dealt with as before', after.status === 'handled' && String(after.reviewed_at) === String(before.reviewed_at), [before, after]);

    const bare = await email({ status: 'handled' });
    const first = await change(bare.conversation, { add: [task('Archive the old banners')], summary: 'Tidy the banners.' });
    const [made] = await q<{ summary: string; mode: string }>('SELECT summary, mode FROM pm.plans WHERE conversation_id = $1', [bare.conversation]);
    check('no plan yet: one is made, with the summary given', first.body.data?.receipt.added.length === 1 && made.summary === 'Tidy the banners.' && made.mode === 'live' && (await mail(bare.message)).status === 'needs_human', [first.body, made]);
    const unread = await email();
    await change(unread.conversation, { add: [task('Order more hangers')] });
    check('still to read: the agent goes on to read it', (await mail(unread.message)).status === 'new', await mail(unread.message));
  }

  // ---- Who may ask ------------------------------------------------------------------------------
  {
    const mailIn = await email();
    await planned(mailIn.message, { items: [task('Fold the leaflets')] });
    const [connection] = await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, display_name, credentials) VALUES ('telegram', 'Test chat', 'pm1:fixture') RETURNING id");
    const says = async (member: string, agent = ids.planner) => (await q<{ id: string }>("INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, text) VALUES ($1, 'inbound', 'pending', 'c', $2, $3, 'Add a task') RETURNING id", [connection.id, member, agent]))[0].id;
    const fromMorgan = await says(ids.morgan);
    const ok = await change(mailIn.conversation, { add: [task('Post the leaflets')], chat_message_id: fromMorgan });
    const [row] = await q<{ asked_by: string; member_id: string }>('SELECT asked_by, member_id FROM pm.plan_changes WHERE id = $1', [ok.body.data?.receipt.id]);
    check('asked: who asked and who did it are kept', row?.asked_by === ids.morgan && row.member_id === ids.planner, [ok.body, row]);
    const receipts = await changes.receiptsForChatMessages(service, [fromMorgan, randomUUID()]);
    check('asked: the chat finds the change by its message', receipts.size === 1 && receipts.get(fromMorgan)?.[0].id === ok.body.data.receipt.id);
    check('asked: somebody who cannot act on the inbox cannot have the agent do it', (await change(mailIn.conversation, { add: [task('Burn the leaflets')], chat_message_id: await says(ids.sam) })).status === 403);
    check('asked: a message to another agent is not this one\'s', (await change(mailIn.conversation, { add: [task('Burn the leaflets')], chat_message_id: await says(ids.maya, ids.james) })).status === 422);
    check('access: a key without triage is refused', (await change(mailIn.conversation, { add: [task('Burn the leaflets')] }, keys.noTriage)).status === 403);
    const sam = await as(ids.sam);
    check('access: a person without the inbox is refused, to change and to undo', (await refused(() => changes.changePlan(sam, mailIn.conversation, { add: [], change: [], remove: [randomUUID()] }))) >= 403 && (await refused(() => changes.undoPlanChange(sam, ok.body.data.receipt.id))) >= 403);
    const other = await email({ inbox: ids.otherInbox });
    check('access: another inbox is refused', (await refused(() => changes.changePlan(lou, other.conversation, { add: [], change: [], remove: [randomUUID()] }))) >= 403);
    const { planItemSchema } = await import('../src/lib/communications/plan-schemas');
    const outOfReach = await refused(() => changes.changePlan(lou, mailIn.conversation, { add: [planItemSchema.parse(task('On a project Lou cannot open', { project_id: ids.bloomwell }))], change: [], remove: [] }));
    check('access: a project out of reach is refused, nothing added', outOfReach === 422 && (await waiting(mailIn.conversation)).length === 2, outOfReach);
  }

  // ---- The code live before its migration (20261228204500_inbox_assistant.sql) -------------------
  {
    await q('ALTER TABLE pm.plans DROP COLUMN risky_ask');
    const first = await email();
    check('before the migration: a plan still goes in', (await planned(first.message, { items: [task('Count the hangers')] })).length === 1);
    const risky = await email();
    check('before the migration: one that asks for something risky too', (await planned(risky.message, { risky_ask: true, items: [task('Check the new bank details')] })).length === 1);
  }
  finish();
}

main().catch((error) => {
  console.error(error);
  finish();
  process.exit(1);
});
