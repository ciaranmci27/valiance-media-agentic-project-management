/**
 * Lines of an email's plan somebody has no permission for (plan-permissions.ts),
 * on the full schema, in a shared inbox and in a personal one:
 * - the agent's plan is taken as it is, whatever its person may do;
 * - no read shows them such a line, a count of it or a sign of it: the
 *   conversation, the list, the badge, waiting questions, chat receipts, the
 *   notification, over the app and with their own key;
 * - approving one anyway answers as for a line that does not exist, and
 *   Approve and Add all pass it over;
 * - each kind asks what its own screen and route ask, as it is now: taken
 *   away or given back later counts;
 * - an email never needs somebody for lines they are not shown. Done leaves
 *   them to the teammates who may use them.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-plan-permissions.ts
 */
import { randomUUID } from 'node:crypto';
import { checker, ids, inboxWorld, task, type Row } from './inbox-plan-fixture';

const { check, finish } = checker('plan permissions');

async function main() {
  const { q, as, keys, email, call, plan, planned, item, mail, refused, grant } = await inboxWorld();
  const inboxes = await import('../src/lib/communications/inbox-service');
  const { acceptPlanItem, acceptPlanItemView, bulkPlanItems, dismissPlanItemView } = await import('../src/lib/communications/inbox-plans');
  const { approvePlan } = await import('../src/lib/communications/inbox-approve');
  const { approvePlanSchema } = await import('../src/lib/communications/plan-schemas');
  const { waitingLines } = await import('../src/lib/communications/live-plan');
  const { changePlan, receiptsForChatMessages } = await import('../src/lib/communications/plan-changes');
  const { changeProject, undoChangeProject } = await import('../src/lib/communications/inbox-change-project');
  const { settleMessages } = await import('../src/lib/communications/plans');
  const { waitingQuestions, listMessages } = await import('../src/lib/communications/agent-read');
  const { triageContext } = await import('../src/lib/communications/triage-context');
  const acceptRoute = await import('../src/app/api/v1/inbox/plan-items/[id]/accept/route');
  const changeRoute = await import('../src/app/api/v1/inbox/threads/[threadId]/plan-changes/route');
  const threadRoute = await import('../src/app/api/v1/inbox/threads/[threadId]/route');

  // Maya is on the shared inbox too, and may do everything here. Lou has an inbox of his own, sorted by the same agent.
  const personal = randomUUID();
  await q("INSERT INTO pm.inboxes (id, name, address, handler_member_id, owner_member_id, triage_mode) VALUES ($1, 'Lou', 'lou@agency.example', $2, $3, 'plans')", [personal, ids.planner, ids.lou]);
  await q('INSERT INTO pm.inbox_access (inbox_id, member_id) VALUES ($1, $2), ($3, $4), ($1, $5) ON CONFLICT DO NOTHING', [personal, ids.planner, ids.inbox, ids.maya, ids.lou]);
  for (const channel of ['app', 'api'] as const) await grant(ids.maya, ['inbound_email.read', 'inbound_email.triage', 'projects.read', 'projects.read_all', 'tasks.read', 'tasks.create', 'tasks.manage_all', 'contacts.manage', 'leads.manage', 'leads.read_all', 'project_context.manage', 'files.upload'], channel);
  await grant(ids.lou, ['inbound_email.personal'], 'app');
  const louKey = randomUUID();
  await q("INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions) VALUES ('Lou', 'pk_live', encode(sha256(convert_to($1, 'UTF8')), 'hex'), $2, $3, 'scoped')",
    [louKey, ids.lou, ['inbound_email.read', 'inbound_email.triage', 'tasks.read', 'tasks.create', 'projects.read']]);

  const [lead] = await q<{ id: string }>("INSERT INTO pm.leads (name) VALUES ('Harbor Studio') RETURNING id");
  const [mine] = await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, created_by) VALUES ($1, 'Lou''s own task', $2) RETURNING id", [ids.crest, ids.morgan]);
  await q('INSERT INTO pm.task_assignees (task_id, member_id) VALUES ($1, $2)', [mine.id, ids.lou]);

  const shown = async (who: string, conversation: string) => waitingLines((await inboxes.threadDetail(await as(who), conversation)).messages).map((line) => line.id);
  const row = async (who: string, conversation: string) => {
    const list = await inboxes.listThreads(await as(who), { inboxId: null, projectId: null, tab: 'everything', search: '', limit: 100, offset: 0 });
    return list.threads.find((thread) => thread.id === conversation)!;
  };
  const badge = async (who: string) => (await inboxes.attentionCount(await as(who))).total;
  const accept = async (who: string, itemId: string) => refused(async () => acceptPlanItem(await as(who), itemId));
  const bell = async (who: string, message: string) => (await q<{ message: string; is_read: boolean }>("SELECT message, is_read FROM pm.team_member_notifications WHERE user_id = $1 AND entity_type = 'question' AND entity_id = $2", [who, message]))[0];
  const approve = async (who: string, conversation: string, items: string[], leftOut: string[] = []) => approvePlan(await as(who), conversation, approvePlanSchema.parse({ items: items.map((id) => ({ id })), left_out: leftOut }));
  /** Everything a conversation's answer says, as sent. */
  const words = async (who: string, conversation: string) => JSON.stringify([await inboxes.threadDetail(await as(who), conversation), await row(who, conversation)]);

  // ---- Every kind of line, with and without its permission --------------------------------------
  const ALL = ['tasks.create', 'tasks.read', 'tasks.read_assigned', 'tasks.manage_all', 'tasks.manage_assigned', 'files.upload', 'project_context.manage', 'contacts.manage', 'inbound_email.manage', 'leads.manage', 'leads.read_all'];
  type Kind = { name: string; line: (on: { message: string; attachment: string; reminder: string }) => Row; needs: string[]; short?: string[]; made?: false };
  const context = { intent: 'context' };
  const KINDS: Kind[] = [
    { name: 'create_task', line: () => task('Order the samples'), needs: ['tasks.create'] },
    { name: 'create_task with a file', line: (on) => task('File the brief', { attachment_ids: [on.attachment] }), needs: ['tasks.create', 'files.upload'], short: ['tasks.create'], made: false },
    { name: 'create_task under somebody else\'s task', line: () => task('Book the studio', { parent_task_id: ids.launch }), needs: ['tasks.create', 'tasks.manage_all'], short: ['tasks.create'] },
    { name: 'update_task on somebody else\'s task', line: () => ({ type: 'update_task', intent: 'change', task_id: ids.launch, changes: { due_date: '2027-02-09' } }), needs: ['tasks.manage_all'], short: ['tasks.manage_assigned', 'tasks.create'] },
    { name: 'update_task on their own task', line: () => ({ type: 'update_task', intent: 'change', task_id: mine.id, changes: { due_date: '2027-02-10' } }), needs: ['tasks.manage_assigned'] },
    { name: 'comment', line: () => ({ type: 'comment', ...context, task_id: ids.launch, text: 'Dana agrees.' }), needs: ['tasks.read'] },
    { name: 'attach_file', line: (on) => ({ type: 'attach_file', ...context, task_id: ids.launch, attachment_ids: [on.attachment] }), needs: ['files.upload'], made: false },
    { name: 'add_context', line: () => ({ type: 'add_context', ...context, project_id: ids.crest, category: 'constraint', content: 'Nothing ships on a Friday.' }), needs: ['project_context.manage'] },
    { name: 'propose_mapping', line: () => ({ type: 'propose_mapping', ...context, project_id: ids.crest, domain: 'crest-studio.example' }), needs: ['contacts.manage'] },
    { name: 'create_lead', line: () => ({ type: 'create_lead', intent: 'new_business', name: 'Quarry Cafe' }), needs: ['leads.manage'] },
    { name: 'log_interaction', line: () => ({ type: 'log_interaction', ...context, lead_id: lead.id, kind: 'call', title: 'Rang about the menu' }), needs: ['leads.manage', 'leads.read_all'], short: ['leads.manage'] },
    { name: 'create_contact', line: () => ({ type: 'create_contact', ...context, name: 'Rachel Moss', email: 'rachel@crest.example' }), needs: ['contacts.manage'] },
    { name: 'add_reminder', line: () => ({ type: 'add_reminder', intent: 'waiting_on', title: 'Chase the sizes', remind_on: '2027-01-08' }), needs: [] },
    { name: 'update_reminder', line: (on) => ({ type: 'update_reminder', intent: 'change', reminder_id: on.reminder, remind_on: '2027-01-09' }), needs: [] },
    { name: 'complete_reminder', line: (on) => ({ type: 'complete_reminder', intent: 'change', reminder_id: on.reminder }), needs: [] },
  ];
  for (const [where, inbox] of [['shared', ids.inbox], ['personal', personal]] as const) {
    for (const kind of KINDS) {
      const label = `${where}, ${kind.name}`;
      await grant(ids.lou, ALL, 'app', 'deny');
      if (kind.short) await grant(ids.lou, kind.short, 'app');
      const on = await email({ inbox });
      const [attachment] = await q<{ id: string }>("INSERT INTO pm.attachments (message_id, position, filename, content_type, size_bytes, sha256, storage_path, uploaded_at) VALUES ($1, 0, 'brief.pdf', 'application/pdf', 10, repeat('a', 64), $2, now()) RETURNING id", [on.message, `${on.message}/brief.pdf`]);
      const [reminder] = await q<{ id: string }>("INSERT INTO pm.reminders (title, owner_id, created_by, source_message_id, remind_on) VALUES ('Ask Dana', $1, $2, $3, '2027-01-05') RETURNING id", [ids.lou, ids.planner, on.message]);
      const answer = await plan(on.message, { items: [kind.line({ message: on.message, attachment: attachment.id, reminder: reminder.id })] });
      const line = answer.body.data?.items?.[0] as (Row & { id: string }) | undefined;
      check(`${label}: the agent's plan is taken as it is`, answer.status === 201 && line?.state === 'pending', answer.body);
      if (!line) continue;
      if (kind.needs.length) {
        check(`${label}: without the permission it is in no read`, (await shown(ids.lou, on.conversation)).length === 0 && !(await words(ids.lou, on.conversation)).includes(line.id), await shown(ids.lou, on.conversation));
        const thread = await row(ids.lou, on.conversation);
        check(`${label}: nor does the email need them`, thread.suggestion_count === 0 && !thread.needs_you && !thread.waits_on_you && !thread.question, thread);
        const missing = await accept(ids.lou, line.id);
        check(`${label}: approving it answers as for one that is not there`, missing === 404 && missing === await accept(ids.lou, randomUUID()) && (await item(line.id)).state === 'pending', missing);
        check(`${label}: they are not told of it`, !(await bell(ids.lou, on.message)), await bell(ids.lou, on.message));
        if (where === 'shared') check(`${label}: an Owner still sees it`, (await shown(ids.morgan, on.conversation)).join() === line.id && (await row(ids.morgan, on.conversation)).needs_you);
        else check(`${label}: nothing holds the email open`, (await mail(on.message)).status === 'handled', await mail(on.message));
        await grant(ids.lou, kind.needs, 'app');
      }
      check(`${label}: with the permission it waits for them`, (await shown(ids.lou, on.conversation)).join() === line.id && (await row(ids.lou, on.conversation)).suggestion_count === 1);
      if (kind.made === false) continue;
      const status = await accept(ids.lou, line.id);
      check(`${label}: and they can approve it`, status === 200 && (await item(line.id)).state === 'accepted', [status, await item(line.id)]);
    }
  }

  // From here Lou may add tasks and nothing more.
  await grant(ids.lou, ALL, 'app', 'deny');
  await grant(ids.lou, ['tasks.create', 'tasks.read'], 'app');
  const contact = (name: string): Row => ({ type: 'create_contact', ...context, name });

  // ---- A plan with one line that is not theirs -------------------------------------------------
  {
    const before = [await badge(ids.lou), await badge(ids.maya)];
    const on = await email();
    const [job, person] = await planned(on.message, { summary: 'I\'d pack the samples and save Theo Hart as a contact.', items: [task('Pack the samples'), contact('Theo Hart')] });
    check('mixed: they see the one that is theirs, and one is what is counted', (await shown(ids.lou, on.conversation)).join() === job.id && (await row(ids.lou, on.conversation)).suggestion_count === 1);
    const said = await words(ids.lou, on.conversation);
    check('mixed: no word of the other anywhere in what is sent', !said.includes('Theo Hart') && !said.includes(person.id));
    check('mixed: each is told of what they may use', (await bell(ids.lou, on.message))?.message === '1 suggestion to add' && (await bell(ids.maya, on.message))?.message === '2 suggestions to add', [await bell(ids.lou, on.message), await bell(ids.maya, on.message)]);
    const keyed = await call(louKey, threadRoute.GET, 'GET', `/api/v1/inbox/threads/${on.conversation}`, { threadId: on.conversation });
    check('mixed: their own key reads the same', keyed.status === 200 && JSON.stringify(keyed.body).includes(job.id) && !JSON.stringify(keyed.body).includes(person.id), keyed.body);
    const agent = await call(keys.planner, threadRoute.GET, 'GET', `/api/v1/inbox/threads/${on.conversation}`, { threadId: on.conversation });
    const contextRoute = await import('../src/app/api/v1/inbox/messages/[id]/context/route');
    const context = async (key: string) => JSON.stringify((await call(key, contextRoute.GET, 'GET', `/api/v1/inbox/messages/${on.message}/context`, { id: on.message })).body);
    const [forLou, forAgent] = [await context(louKey), await context(keys.planner)];
    check('mixed: all there is to read before planning: their key gets theirs, the agent everything', forLou.includes(job.id) && !forLou.includes('Theo Hart') && !forLou.includes(person.id) && forAgent.includes(person.id) && forAgent.includes('save Theo Hart'), forLou);
    const { inboxNotes, inboxNoteKey } = await import('../src/lib/chat/inbox-context');
    const asking = (who: string) => ({ agent_id: ids.planner, member_id: who, app_context: { kind: 'inbox', id: on.conversation, name: 'An email' } });
    const notes = await inboxNotes((await as(ids.lou)).service, [asking(ids.lou), asking(ids.maya)]);
    const [louNote, mayaNote] = [ids.lou, ids.maya].map((who) => notes.get(inboxNoteKey(asking(who), on.conversation)));
    check('mixed: an agent asked about it in the chat is told what the person asking may use', louNote?.waiting.map((line) => line.id).join() === job.id && louNote.more === 0 && mayaNote?.waiting.length === 2, [louNote, mayaNote]);
    check('mixed: whoever may use all of it reads the agent\'s summary', (await words(ids.maya, on.conversation)).includes('save Theo Hart'));
    check('mixed: the agent that plans the inbox is told all that waits', JSON.stringify(agent.body).includes(person.id), agent.body);
    const lou = await as(ids.lou);
    const asked = async (who: string) => (await waitingQuestions(lou.service, [ids.inbox], 50, (await as(who)).access, who)).find((one) => one.message_id === on.message)?.suggestions_waiting;
    check('mixed: the waiting list counts theirs', await asked(ids.lou) === 1 && await asked(ids.maya) === 2, [await asked(ids.lou), await asked(ids.maya)]);
    const both = await bulkPlanItems(lou, { action: 'accept', ids: [person.id] });
    check('mixed: many at once: it is not there', both.results.length === 1 && !both.results[0].ok && both.results[0].status === 404, both);
    // The screen from before their permission was taken away names both.
    const done = await approve(ids.lou, on.conversation, [job.id, person.id]);
    check('mixed: Approve adds theirs, passes over the other and says nothing of it', done.undo.approved.join() === job.id && done.failed.length === 0 && !JSON.stringify(done).includes(person.id) && (await item(person.id)).state === 'pending', done);
    check('mixed: and the email is done for them', done.finished && !!(await row(ids.lou, on.conversation)).reviewed && !(await row(ids.lou, on.conversation)).waits_on_you && await badge(ids.lou) === before[0], [before, await badge(ids.lou), done, await row(ids.lou, on.conversation)]);
    const theirs = await row(ids.maya, on.conversation);
    check('mixed: a teammate who may still has the other waiting', (await shown(ids.maya, on.conversation)).join() === person.id && theirs.needs_you && !!theirs.waits_on_you && !theirs.reviewed && await badge(ids.maya) === before[1] + 1, [before, await badge(ids.maya), theirs]);
    check('mixed: whose bell still rings, and theirs does not', (await bell(ids.maya, on.message))?.is_read === false && (await bell(ids.lou, on.message))?.is_read === true, [await bell(ids.maya, on.message), await bell(ids.lou, on.message)]);
    const last = await approve(ids.maya, on.conversation, [person.id]);
    check('mixed: once they approve it the email is done for everybody', last.finished && (await mail(on.message)).status === 'handled' && !(await row(ids.maya, on.conversation)).waits_on_you, [last, await mail(on.message)]);
  }

  // ---- A line that is not theirs, dismissed by somebody it is for --------------------------------
  {
    const on = await email();
    const [job, person] = await planned(on.message, { summary: 'I\'d fold the samples and save Orla Finch as a contact.', items: [task('Fold the samples'), contact('Orla Finch')] });
    await bulkPlanItems(await as(ids.maya), { action: 'dismiss', ids: [person.id] });
    const messageRoute = await import('../src/app/api/v1/inbox/messages/[id]/route');
    const contextRoute = await import('../src/app/api/v1/inbox/messages/[id]/context/route');
    const reads = async (key: string) => [
      JSON.stringify((await call(key, messageRoute.GET, 'GET', `/api/v1/inbox/messages/${on.message}`, { id: on.message })).body),
      JSON.stringify((await call(key, contextRoute.GET, 'GET', `/api/v1/inbox/messages/${on.message}/context`, { id: on.message })).body),
      JSON.stringify((await call(key, threadRoute.GET, 'GET', `/api/v1/inbox/threads/${on.conversation}`, { threadId: on.conversation })).body),
    ];
    const [forLou, forAgent] = [await reads(louKey), await reads(keys.planner)];
    check('dismissed: the line is settled, and theirs still waits', (await item(person.id)).state === 'dismissed' && (await item(job.id)).state === 'pending');
    check('dismissed: nor does any summary name it to them after', forLou.every((said) => said.includes('data') && !said.includes('Orla Finch') && !said.includes(person.id)), forLou);
    check('dismissed: the agent still reads what it said', forAgent[1].includes('save Orla Finch'), forAgent[1]);
  }

  // ---- Done, by somebody who cannot see all of it --------------------------------------------
  {
    const on = await email();
    const [job, person] = await planned(on.message, { items: [task('Steam the dresses'), contact('Ines Vale'), { type: 'ask', ...context, question: 'Which launch is this?' }] });
    const done = await inboxes.markThreadHandled(await as(ids.lou), on.conversation);
    check('done: their line and the question are set aside, the hidden one stays, unsaid', done.suggestions_left === 1 && (await item(job.id)).state === 'dismissed' && (await item(person.id)).state === 'pending' && !JSON.stringify(done).includes(person.id), done);
    const theirs = await row(ids.lou, on.conversation);
    check('done: it reads as done for them', !!theirs.reviewed && !theirs.waits_on_you && theirs.suggestion_count === 0 && theirs.state === 'handled', theirs);
    const hers = await row(ids.maya, on.conversation);
    check('done: and waits for the teammate, without the question', hers.needs_you && hers.suggestion_count === 1 && !hers.question && !hers.reviewed, hers);
    await inboxes.undoThreadHandled(await as(ids.lou), on.conversation, done.undo);
    check('done: undo brings their line back and nothing is lost', (await shown(ids.lou, on.conversation)).join() === job.id && (await shown(ids.maya, on.conversation)).length === 2 && (await row(ids.lou, on.conversation)).needs_you && (await mail(on.message)).reviewed_at === null, await mail(on.message));
    await inboxes.markThreadHandled(await as(ids.lou), on.conversation);
    await inboxes.reopenThread(await as(ids.lou), on.conversation);
    check('done: reopening brings it back too', (await shown(ids.lou, on.conversation)).join() === job.id && (await row(ids.lou, on.conversation)).needs_you);
    await inboxes.markThreadHandled(await as(ids.lou), on.conversation);
    await acceptPlanItem(await as(ids.maya), person.id);
    check('done: the teammate\'s approval settles the email', (await mail(on.message)).status === 'handled', await mail(on.message));
  }

  // ---- Every line withheld -------------------------------------------------------------------
  {
    const on = await email();
    const [person] = await planned(on.message, { summary: 'Dana introduces a colleague.', items: [contact('Uma Reed')] });
    const detail = await inboxes.threadDetail(await as(ids.lou), on.conversation);
    check('all withheld: the email reads as one with nothing to approve', detail.state === 'handled' && !(await row(ids.lou, on.conversation)).needs_you && detail.messages[0].status === 'handled' && detail.messages[0].plan?.items.length === 0 && detail.messages[0].triage?.outcome === 'no_action', [detail.state, detail.messages[0].plan, detail.messages[0].triage]);
    const listed = async (who: string, status: string | null) => (await listMessages((await as(who)).service, [ids.inbox], { status, projectId: null }, { offset: 0, limit: 100 }, (await as(who)).access, who)).data.find((one) => one.id === on.message);
    check('all withheld: the list of emails says the same', !(await listed(ids.lou, 'needs_human')) && (await listed(ids.lou, 'handled'))?.status === 'handled' && (await listed(ids.lou, null))?.status === 'handled' && !!(await listed(ids.maya, 'needs_human')), await listed(ids.lou, null));
    const nothing = await approve(ids.lou, on.conversation, [person.id]);
    check('all withheld: Approve does nothing and says nothing', nothing.items.length === 0 && nothing.failed.length === 0 && !nothing.finished && (await item(person.id)).state === 'pending', nothing);
  }

  // ---- Nobody on the inbox may -----------------------------------------------------------------
  {
    const on = await email({ inbox: personal });
    const [job, person] = await planned(on.message, { items: [task('Reply with the sizes'), contact('Bea Lund')] });
    check('personal: it waits for the line that is theirs', (await mail(on.message)).status === 'needs_human' && (await shown(ids.lou, on.conversation)).join() === job.id);
    await acceptPlanItem(await as(ids.lou), job.id);
    check('personal: once that is settled nothing holds it open', (await mail(on.message)).status === 'handled' && (await item(person.id)).state === 'pending', await mail(on.message));
    await grant(ids.lou, ['contacts.manage'], 'app');
    check('personal: given the permission, the other appears', (await shown(ids.lou, on.conversation)).join() === person.id && !!(await row(ids.lou, on.conversation)).waits_on_you);
    await grant(ids.lou, ['contacts.manage'], 'app', 'deny');
  }

  // ---- Taken away after it was planned, and given back ----------------------------------------
  {
    const on = await email();
    const [job] = await planned(on.message, { items: [task('Iron the backdrop')] });
    check('taken away: it waits for them at first', (await shown(ids.lou, on.conversation)).length === 1);
    await grant(ids.lou, ['tasks.create'], 'app', 'deny');
    check('taken away: gone, and approving it is a 404', (await shown(ids.lou, on.conversation)).length === 0 && await accept(ids.lou, job.id) === 404 && !(await row(ids.lou, on.conversation)).needs_you);
    await settleMessages((await as(ids.lou)).service, on.conversation, { messages: [on.message] }, 'Planner');
    check('taken away: their bell stops, a teammate\'s does not', (await bell(ids.lou, on.message)).is_read && !(await bell(ids.maya, on.message)).is_read);
    await grant(ids.lou, ['tasks.create'], 'app');
    check('given back: it is there again', (await shown(ids.lou, on.conversation)).join() === job.id && (await row(ids.lou, on.conversation)).needs_you);
    // Not an Owner, on a plan a company agent made.
    check('company agent: somebody who may approves its plan', await accept(ids.lou, job.id) === 200 && (await item(job.id)).resolved_by === ids.lou);
  }

  // ---- A task with steps ---------------------------------------------------------------------
  {
    const on = await email();
    const [attachment] = await q<{ id: string }>("INSERT INTO pm.attachments (message_id, position, filename, content_type, size_bytes, sha256, storage_path, uploaded_at) VALUES ($1, 0, 'brief.pdf', 'application/pdf', 10, repeat('b', 64), $2, now()) RETURNING id", [on.message, `${on.message}/brief.pdf`]);
    const [group, step, filed] = await planned(on.message, { items: [task('Shoot the lookbook'), task('Book a model', { parent_item: 0 }), task('Read the brief', { parent_item: 0, attachment_ids: [attachment.id] })] });
    const made = await acceptPlanItemView(await as(ids.lou), group.id);
    check('steps: the ones that are theirs go with their task, the other waits, unsaid', made.children?.length === 1 && made.children[0].item.id === step.id && !JSON.stringify(made).includes(filed.id) && (await item(filed.id)).state === 'pending', made);
    const two = await email();
    const [aside, , kept] = await planned(two.message, { items: [task('Print the cards'), task('Pick a paper', { parent_item: 0 }), contact('Kit Marsh')] });
    const [second] = await q<{ id: string }>("INSERT INTO pm.plan_items (plan_id, position, conversation_id, mode, type, intent, project_id, payload, decision, state) SELECT plan_id, 9, conversation_id, 'live', 'create_task', 'new_work', project_id, payload || $2::jsonb, 'propose', 'pending' FROM pm.plan_items WHERE id = $1 RETURNING id",
      [aside.id, JSON.stringify({ title: 'Send the artwork', parent_item: 0, attachment_ids: [attachment.id] })]);
    const skipped = await dismissPlanItemView(await as(ids.lou), aside.id);
    check('steps: skipping a task leaves the hidden step to others', skipped.children?.length === 1 && (await item(second.id)).state === 'pending' && (await item(kept.id)).state === 'pending', skipped);
    const hiddenGroup = await email();
    const [parent, under] = await planned(hiddenGroup.message, { items: [task('Sort the files', { attachment_ids: [] }), task('Name them', { parent_item: 0 })] });
    await q("UPDATE pm.plan_items SET payload = payload || $2::jsonb WHERE id = $1", [parent.id, JSON.stringify({ attachment_ids: [attachment.id] })]);
    check('steps: a step whose waiting task is hidden is hidden with it', (await shown(ids.lou, hiddenGroup.conversation)).length === 0 && await accept(ids.lou, under.id) === 404);
  }

  // ---- Another project ---------------------------------------------------------------------------
  {
    const on = await email();
    const [job, move] = await planned(on.message, { items: [task('Hang the lights'), { type: 'update_task', intent: 'change', task_id: ids.launch, changes: { due_date: '2027-02-12' } }, contact('Wren Pike')] });
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [ids.bloomwell, ids.lou]);
    const moved = await changeProject(await as(ids.lou), on.conversation, ids.bloomwell);
    check('project: what comes off that they are not shown is not named', moved.note === 'Moved it to Bloomwell.' && !JSON.stringify(moved).includes(move.id) && (await item(move.id)).state === 'expired', moved);
    await undoChangeProject(await as(ids.lou), on.conversation, moved.undo);
    check('project: undo brings that back all the same', (await item(move.id)).state === 'pending' && (await item(job.id)).project_id === ids.crest, await item(move.id));
    await q('DELETE FROM pm.project_members WHERE project_id = $1 AND member_id = $2', [ids.bloomwell, ids.lou]);
  }

  // ---- What the chat says of it ----------------------------------------------------------------
  {
    const on = await email();
    await planned(on.message, { items: [task('Fold the leaflets')] });
    const lou = await as(ids.lou);
    const own = await changePlan(lou, on.conversation, { add: [{ type: 'create_contact', intent: 'context', name: 'Sol Vega' }, task('Count the leaflets')], change: [], remove: [] } as never);
    const [hidden] = await q<{ id: string }>("SELECT id FROM pm.plan_items WHERE conversation_id = $1 AND payload->>'name' = 'Sol Vega'", [on.conversation]);
    check('chat: the receipt holds what is theirs, and no word of the other', own.receipt.added.length === 1 && own.items.length === 1 && !JSON.stringify(own).includes('Sol Vega') && !!hidden, own);
    const gone = await refused(() => changePlan(lou, on.conversation, { add: [], change: [], remove: [hidden.id] } as never));
    check('chat: a line they are not shown cannot be named', gone === 422, gone);
    // Lou asks the agent in the chat: what its answer shows is Lou's to see.
    const [connection] = await q<{ id: string }>("INSERT INTO pm.chat_connections (provider, display_name, credentials) VALUES ('telegram', 'Test chat', 'pm1:fixture') RETURNING id");
    const [chat] = await q<{ id: string }>("INSERT INTO pm.chat_messages (connection_id, direction, status, conversation_id, member_id, agent_id, text) VALUES ($1, 'inbound', 'pending', 'c', $2, $3, 'Save her, and add a task') RETURNING id", [connection.id, ids.lou, ids.planner]);
    const asked = await call(keys.planner, changeRoute.POST, 'POST', `/api/v1/inbox/threads/${on.conversation}/plan-changes`, { threadId: on.conversation }, { add: [contact('Noor Ellis'), task('Send the leaflets')], chat_message_id: chat.id });
    const [receipt] = (await receiptsForChatMessages(lou.service, [chat.id])).get(chat.id) ?? [];
    check('chat: nor does the answer in the chat, or what the agent is told to say', receipt?.added.length === 1 && asked.status < 300 && !JSON.stringify([receipt, asked.body]).includes('Noor Ellis'), [receipt, asked]);
  }

  // ---- What a personal assistant is told, and a key that may not --------------------------------
  {
    const on = await email();
    const [job] = await planned(on.message, { items: [task('Label the boxes')] });
    const [message] = await q('SELECT * FROM pm.messages WHERE id = $1', [on.message]);
    const planner = (await as(ids.planner)).access;
    const told = async (person: string | null) => (await triageContext((await as(ids.lou)).service, message as never, 'live', { ...planner, principal_id: person ?? undefined }, ids.planner) as { person_can_approve?: string[] }).person_can_approve;
    const kinds = await told(ids.lou);
    check('assistant: told what its person may approve', !!kinds?.includes('create_task') && kinds.includes('add_reminder') && !kinds.includes('create_contact') && !kinds.includes('create_lead'), kinds);
    check('assistant: nothing for an Owner\'s, nor for a company agent', await told(ids.morgan) === undefined && await told(null) === undefined);
    const narrow = randomUUID();
    await q("INSERT INTO pm.api_keys (name, key_prefix, key_hash, team_member_id, scopes, permissions) VALUES ('Mail only', 'pk_live', encode(sha256(convert_to($1, 'UTF8')), 'hex'), $2, $3, 'scoped')", [narrow, ids.morgan, ['inbound_email.read', 'inbound_email.triage']]);
    const path = `/api/v1/inbox/plan-items/${job.id}/accept`;
    const short = await call(narrow, acceptRoute.POST, 'POST', path, { id: job.id }, {});
    check('key: one without the scope for the thing itself cannot approve it', short.status === 403 && (await item(job.id)).state === 'pending', short.body);
    const full = await call(keys.morgan, acceptRoute.POST, 'POST', path, { id: job.id }, {});
    check('key: one with it can', full.status === 200 && (await item(job.id)).state === 'accepted', full.body);
  }
  finish();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
