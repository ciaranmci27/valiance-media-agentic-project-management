/**
 * Approve and its Undo, for a conversation's one plan, on the full schema:
 * - what is ticked is added with the person's edits, what is not is set
 *   aside, one that fails stops nothing, and a retry adds nothing twice;
 * - done when nothing else waits, and not before: a reply owed, a question,
 *   another suggestion, an email the agent has still to read;
 * - with everything approved and a reply owed, no decision is needed;
 * - Undo puts the suggestions back to waiting and their records in Trash,
 *   and says so first when somebody else already started;
 * - who may, over the app's service and the API.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-inbox-approve.ts
 */
import { checker, ids, inboxWorld, task, type Row } from './inbox-plan-fixture';

const { check, finish } = checker('inbox approve');

async function main() {
  const { q, as, keys, email, call, planned, item, waiting, mail, refused, grant } = await inboxWorld();
  const morgan = await as(ids.morgan);
  const lou = await as(ids.lou);
  const sam = await as(ids.sam);
  const { approvePlan, undoApprove } = await import('../src/lib/communications/inbox-approve');
  const { approvePlanSchema } = await import('../src/lib/communications/plan-schemas');
  const inboxPlans = await import('../src/lib/communications/inbox-plans');
  const { listThreads } = await import('../src/lib/communications/inbox-service');
  const approveRoute = await import('../src/app/api/v1/inbox/threads/[threadId]/approve/route');
  const undoRoute = await import('../src/app/api/v1/inbox/threads/[threadId]/approve/undo/route');
  const approve = (who: typeof morgan, conversation: string, items: (string | { id: string; edits: Row })[], leftOut: string[] = []) =>
    approvePlan(who, conversation, approvePlanSchema.parse({ items: items.map((one) => (typeof one === 'string' ? { id: one } : one)), left_out: leftOut }));
  const taskRow = async (taskId: unknown) => (await q<{ title: string; parent_task_id: string | null; project_id: string; due: string | null; deleted_at: string | null }>(
    'SELECT title, parent_task_id, project_id, due_date::text AS due, deleted_at FROM pm.tasks WHERE id = $1', [taskId]))[0];
  const tasksFrom = async (title: string) => (await q<{ n: number }>('SELECT count(*)::int AS n FROM pm.tasks WHERE title = $1 AND deleted_at IS NULL', [title]))[0].n;
  const start = (taskId: unknown, member: string, kind = 'status') => q("INSERT INTO pm.task_events (task_id, member_id, via, kind) VALUES ($1, $2, 'app', $3)", [taskId, member, kind]);

  // ---- Everything ticked, one left out, edits ------------------------------------
  {
    const first = await email();
    const [site, copy, photos, print] = await planned(first.message, { items: [
      task('Build the lookbook page', { suggested_assignee_id: ids.james }), task('Write the page copy', { parent_item: 0 }), task('Pick the page photos', { parent_item: 0 }), task('Print the lookbook'),
    ] });
    // The step comes first in the request: its task still goes first.
    const done = await approve(morgan, first.conversation, [copy.id, photos.id, { id: site.id, edits: { due_date: '2027-01-20', suggested_assignee_id: ids.maya } }], [print.id]);
    const made = await item(site.id);
    const page = await taskRow(made.task_id);
    check('approve: what is ticked is added, with the edits', done.failed.length === 0 && page.due === '2027-01-20' && done.undo.approved.length === 3, done);
    check('approve: steps go under their task', (await taskRow((await item(copy.id)).task_id)).parent_task_id === made.task_id && (await taskRow((await item(photos.id)).task_id)).parent_task_id === made.task_id);
    check('approve: what the agent suggested is kept for what was changed', (made.result.suggested as Row)?.suggested_assignee_id === ids.james && (made.result.suggested as Row)?.due_date === null && Object.keys(made.result.suggested as Row).length === 2
      && (await item(copy.id)).result.suggested === undefined, made.result);
    const aside = await item(print.id);
    check('approve: what is not ticked is set aside, and says so', aside.state === 'dismissed' && aside.result.left_out === true && done.undo.left_out.join() === print.id, aside);
    check('approve: with nothing else waiting the conversation is done', done.finished && !!done.undo.handled && !done.reply_needed && (await mail(first.message)).status === 'handled' && !!(await mail(first.message)).reviewed_at, done);

    const again = await approve(morgan, first.conversation, [copy.id, photos.id, { id: site.id, edits: { due_date: '2027-01-20' } }], [print.id]);
    check('approve: sent again it answers the same and adds nothing', again.failed.length === 0 && again.undo.approved.length === 3 && again.undo.left_out.length === 1 && await tasksFrom('Build the lookbook page') === 1, again);

    const undone = await undoApprove(morgan, first.conversation, { undo: done.undo });
    const back = await item(site.id);
    check('undo: every suggestion waits again, left out ones too', undone.started.length === 0 && undone.undone.length === 4 && (await waiting(first.conversation)).length === 4, undone);
    check('undo: as the agent wrote them', back.payload.suggested_assignee_id === ids.james && (back.payload.due_date ?? null) === null && back.result.suggested === undefined && back.task_id === null && back.resolved_by === null
      && (await item(copy.id)).payload.parent_item === 0 && (await item(print.id)).result.left_out === undefined, back);
    check('undo: what they made is in Trash', !!(await taskRow(made.task_id)).deleted_at);
    check('undo: the conversation needs a decision again', (await mail(first.message)).status === 'needs_human' && !(await mail(first.message)).reviewed_at, await mail(first.message));
    const twice = await undoApprove(morgan, first.conversation, { undo: done.undo });
    check('undo: twice changes nothing', twice.undone.length === 0 && (await waiting(first.conversation)).length === 4, twice);
    const anew = await approve(morgan, first.conversation, [site.id, copy.id, photos.id, print.id]);
    check('undo: and it can be approved again', anew.finished && anew.undo.approved.length === 4 && await tasksFrom('Build the lookbook page') === 1, anew);
  }

  // ---- A task left out with a step kept; a task moved with its steps ---------------
  {
    const first = await email();
    const [group, step] = await planned(first.message, { items: [task('Plan the pop-up shop'), task('Find a street corner', { parent_item: 0 })] });
    const done = await approve(morgan, first.conversation, [step.id], [group.id]);
    const row = await item(step.id);
    check('groups: a kept step of a task left out stands on its own', done.undo.approved.join() === step.id && (await item(group.id)).state === 'dismissed' && (await taskRow(row.task_id)).parent_task_id === null, [done, row]);
    await undoApprove(morgan, first.conversation, { undo: done.undo });
    check('groups: undone, it is a step again', (await item(step.id)).payload.parent_item === 0 && (await item(group.id)).state === 'pending');

    const half = await approve(morgan, first.conversation, [group.id]);
    check('groups: a step nobody mentioned goes on waiting', half.undo.approved.join() === group.id && (await item(step.id)).state === 'pending' && !half.finished, half);

    const second = await email();
    const [shop, sign] = await planned(second.message, { items: [task('Open the pop-up shop', { section_id: ids.crestSection }), task('Paint the shop sign', { parent_item: 0 })] });
    const moved = await approve(morgan, second.conversation, [{ id: shop.id, edits: { project_id: ids.bloomwell } }, sign.id]);
    check('groups: a task moved to another project takes its steps', moved.failed.length === 0 && (await taskRow((await item(sign.id)).task_id)).project_id === ids.bloomwell && (await item(shop.id)).project_id === ids.bloomwell, moved);
    await undoApprove(morgan, second.conversation, { undo: moved.undo });
    check('groups: undone, both are back on their project', (await item(shop.id)).project_id === ids.crest && (await item(sign.id)).project_id === ids.crest && (await item(shop.id)).payload.section_id === ids.crestSection);
  }

  // ---- One that fails -----------------------------------------------------------------
  {
    const first = await email();
    const [fine, gone, person] = await planned(first.message, { items: [task('Steam the samples'), { type: 'update_task', intent: 'change', task_id: ids.launch, changes: { due_date: '2027-02-09' } }, { type: 'create_contact', intent: 'context', name: 'Rachel Moss', email: 'rachel@crest.example' }] });
    await q('UPDATE pm.tasks SET deleted_at = now() WHERE id = $1', [ids.launch]);
    const done = await approve(morgan, first.conversation, [gone.id, fine.id, person.id]);
    await q('UPDATE pm.tasks SET deleted_at = NULL WHERE id = $1', [ids.launch]);
    check('fails: one does not stop the rest, and it says why', done.failed.length === 1 && done.failed[0].id === gone.id && done.failed[0].error.length > 5 && done.undo.approved.length === 2, done);
    check('fails: it goes on waiting, so the conversation is not done', !done.finished && done.undo.handled === null && (await item(gone.id)).state === 'pending' && (await mail(first.message)).status === 'needs_human', await mail(first.message));

    const others = await email();
    const [theirs] = await planned(others.message, { items: [task('Belongs elsewhere')] });
    check('fails: a suggestion of another conversation stops it before anything', await refused(() => approve(morgan, first.conversation, [gone.id, theirs.id])) === 422 && (await item(theirs.id)).state === 'pending');
    check('fails: approved and left out at once is refused', await refused(() => approve(morgan, first.conversation, [gone.id], [gone.id])) === 422);
  }

  // ---- Not done yet -------------------------------------------------------------------
  {
    const first = await email();
    const [list, owed] = await planned(first.message, { items: [task('Send the stock list'), { type: 'reply_owed', intent: 'reply_owed', who: 'Dana', what: 'When does stock land?', kind: 'info' }] });
    const done = await approve(morgan, first.conversation, [list.id]);
    const after = await mail(first.message);
    check('reply owed: not done, and it says a reply is needed', !done.finished && done.reply_needed && done.undo.handled === null, done);
    check('reply owed: no decision is needed any more, only the reply', after.status === 'handled' && !after.reviewed_at && after.outcome === 'needs_reply', after);
    const listed = await listThreads(morgan, { inboxId: null, projectId: null, tab: 'everything', search: '', limit: 50, offset: 0 });
    const flags = listed.threads.find((thread) => thread.id === first.conversation);
    check('reply owed: the thread reads as Needs reply', flags?.needs_you === false && flags.needs_reply, flags);
    const undone = await undoApprove(morgan, first.conversation, { undo: done.undo });
    check('reply owed: undone, the decision is back and the reply is still owed', undone.undone.length === 1 && (await mail(first.message)).status === 'needs_human'
      && (await q<{ state: string }>('SELECT state FROM pm.reply_points WHERE id = $1', [(owed.result as Row).point_id]))[0].state === 'open', await mail(first.message));

    const asking = await email();
    const [easy] = await planned(asking.message, { items: [task('Tidy the swatch drawer'), { type: 'ask', intent: 'context', question: 'Is this for Crest or Bloomwell?' }] });
    const partly = await approve(morgan, asking.conversation, [easy.id]);
    check('question: an open one keeps it waiting for a decision', !partly.finished && !partly.reply_needed && (await mail(asking.message)).status === 'needs_human', partly);

    const two = await email();
    const [one] = await planned(two.message, { items: [task('Label the boxes')] });
    const unread = await email({ on: two.conversation, minutesAgo: 1 });
    const early = await approve(morgan, two.conversation, [one.id]);
    check('unread: an email the agent has still to read keeps it open', !early.finished && (await mail(unread.message)).status === 'new' && (await mail(two.message)).status === 'handled', early);
  }

  // ---- Somebody already started ----------------------------------------------------------
  {
    const first = await email();
    const [wrap, seal, ribbon] = await planned(first.message, { items: [task('Wrap the gift boxes'), task('Seal the envelopes'), task('Order ribbon')] });
    const done = await approve(morgan, first.conversation, [wrap.id, seal.id, ribbon.id]);
    const wrapped = (await item(wrap.id)).task_id;
    await start(wrapped, ids.morgan);
    await start(wrapped, ids.planner, 'comment');
    const { startedWork } = await import('../src/lib/communications/plans');
    const now = async () => startedWork(morgan.service, await q('SELECT * FROM pm.plan_items WHERE id = ANY($1)', [[wrap.id, seal.id, ribbon.id]]), ids.morgan);
    check('started: the approver and agents do not count', (await now()).size === 0);
    await start(wrapped, ids.maya);
    const told = await undoApprove(morgan, first.conversation, { undo: done.undo });
    check('started: nothing changes, and it names who and what', told.undone.length === 0 && told.started.length === 1 && told.started[0].by === 'Maya' && told.started[0].title === 'Wrap the gift boxes' && told.started[0].item_id === wrap.id
      && (await item(seal.id)).state === 'accepted' && !!(await mail(first.message)).reviewed_at, told);
    const viaApi = await call(keys.morgan, undoRoute.POST, 'POST', `/api/v1/inbox/threads/${first.conversation}/approve/undo`, { threadId: first.conversation }, { undo: done.undo });
    check('started: over the API it is 409 work_started with the same', viaApi.status === 409 && viaApi.body.error?.details?.reason === 'work_started' && viaApi.body.error.details.started[0].by === 'Maya', viaApi.body);
    const kept = await undoApprove(morgan, first.conversation, { undo: done.undo, started: 'keep' });
    check('started: keep undoes the rest', kept.undone.length === 2 && (await item(wrap.id)).state === 'accepted' && !(await taskRow(wrapped)).deleted_at && (await item(seal.id)).state === 'pending', kept);
    const all = await undoApprove(morgan, first.conversation, { undo: done.undo, started: 'undo' });
    check('started: undo takes theirs too', all.undone.join() === wrap.id && !!(await taskRow(wrapped)).deleted_at && (await item(wrap.id)).state === 'pending', all);

    // What starting looks like.
    const ways: [string, (taskId: unknown) => Promise<unknown>][] = [
      ['a comment', (taskId) => q("INSERT INTO pm.task_comments (task_id, user_id, text) VALUES ($1, $2, 'On it')", [taskId, ids.james])],
      ['a ticked step', (taskId) => start(taskId, ids.james, 'subtask')],
      ['a file', (taskId) => q("INSERT INTO pm.task_files (task_id, kind, url, name, added_by) VALUES ($1, 'link', 'https://files.example/a', 'Draft', $2)", [taskId, ids.james])],
      ['logged time', async (taskId) => {
        const [entry] = await q<{ id: string }>('INSERT INTO pm.project_time_entries (project_id, member_id, end_time) VALUES ($1, $2, now()) RETURNING id', [ids.crest, ids.james]);
        await q('INSERT INTO pm.time_entry_tasks (time_entry_id, task_id) VALUES ($1, $2)', [entry.id, taskId]);
      }],
    ];
    for (const [name, work] of ways) {
      const mailIn = await email();
      const [one] = await planned(mailIn.message, { items: [task(`Job with ${name}`)] });
      const receipt = await approve(morgan, mailIn.conversation, [one.id]);
      const before = await undoApprove(morgan, mailIn.conversation, { undo: { ...receipt.undo, approved: [] } });
      await work((await item(one.id)).task_id);
      const answer = await undoApprove(morgan, mailIn.conversation, { undo: receipt.undo });
      check(`started: ${name} counts`, before.started.length === 0 && answer.started[0]?.by === 'James' && answer.undone.length === 0, answer);
    }

    // On a task that was there before, only what came after the approval counts.
    const change = await email();
    const [target] = await q<{ id: string }>("INSERT INTO pm.tasks (project_id, title, created_by, due_date) VALUES ($1, 'Update the size chart', $2, '2027-02-01') RETURNING id", [ids.crest, ids.morgan]);
    await start(target.id, ids.maya);
    const [move] = await planned(change.message, { items: [{ type: 'update_task', intent: 'change', task_id: target.id, changes: { due_date: '2027-02-08' } }] });
    const receipt = await approve(morgan, change.conversation, [move.id]);
    const early = await undoApprove(morgan, change.conversation, { undo: receipt.undo });
    check('started: work from before the approval does not count', early.started.length === 0 && early.undone.join() === move.id && (await taskRow(target.id)).due === '2027-02-01', early);
    const second = await approve(morgan, change.conversation, [move.id]);
    await q("INSERT INTO pm.task_events (task_id, member_id, via, kind, at) VALUES ($1, $2, 'app', 'status', now() + interval '5 seconds')", [target.id, ids.maya]);
    check('started: work after it does', (await undoApprove(morgan, change.conversation, { undo: second.undo })).started[0]?.by === 'Maya');

    // The single Undo: a person taking back their own new task that nobody started on is never warned.
    const single = await email();
    const [alone] = await planned(single.message, { items: [task('Iron the tablecloths')] });
    const added = await inboxPlans.acceptPlanItem(morgan, alone.id);
    await q("UPDATE pm.tasks SET description = 'Changed by hand', updated_at = now() WHERE id = $1", [added.task_id]);
    const took = await inboxPlans.undoPlanItem(morgan, alone.id) as unknown as Row;
    check('single undo: a new task nobody started on goes without a warning', !took.changed_since && !took.started_by && !!(await taskRow(added.task_id)).deleted_at, took);
  }

  // ---- What changed since is left alone ----------------------------------------------------
  {
    const first = await email();
    const [one, two] = await planned(first.message, { items: [task('Count the hangers'), task('Dust the shelves')] });
    const done = await approve(morgan, first.conversation, [one.id], [two.id]);
    // Somebody else took the left out one up again and approved it.
    await inboxPlans.restorePlanItem(lou, two.id);
    await inboxPlans.acceptPlanItem(lou, two.id);
    const undone = await undoApprove(morgan, first.conversation, { undo: done.undo });
    check('undo: what somebody else settled since stays theirs', undone.undone.join() === one.id && (await item(two.id)).state === 'accepted' && (await item(two.id)).resolved_by === ids.lou, undone);
    await inboxPlans.acceptPlanItem(lou, one.id);
    const late = await undoApprove(morgan, first.conversation, { undo: done.undo });
    check('undo: an old receipt does not take back what somebody else approved again', late.undone.length === 0 && (await item(one.id)).state === 'accepted' && (await item(one.id)).resolved_by === ids.lou, late);
  }

  // ---- Two at once -----------------------------------------------------------------------------
  {
    const first = await email();
    const [one] = await planned(first.message, { items: [task('Reserve the van')] });
    const both = await Promise.allSettled([approve(morgan, first.conversation, [one.id]), approve(lou, first.conversation, [one.id])]);
    check('race: two people approve at once and one task is made', await tasksFrom('Reserve the van') === 1, both);
    const winners = both.filter((result) => result.status === 'fulfilled' && result.value.undo.approved.length === 1);
    check('race: one of them has the receipt', winners.length === 1, both);
  }

  // ---- Who may ------------------------------------------------------------------------------------
  {
    const first = await email();
    const [job, person, away] = await planned(first.message, { items: [task('Pack the samples'), { type: 'create_contact', intent: 'context', name: 'Theo Hart' }, task('For a project Lou cannot open', { project_id: ids.bloomwell })] });
    check('access: a person without the inbox may not, nor undo', await refused(() => approve(sam, first.conversation, [job.id])) >= 403 && await refused(() => undoApprove(sam, first.conversation, { undo: { approved: [job.id], left_out: [], handled: null } })) >= 403);
    const other = await email({ inbox: ids.otherInbox });
    check('access: another inbox may not be touched', await refused(() => approve(lou, other.conversation, [job.id])) >= 403);
    const partly = await approve(lou, first.conversation, [job.id, person.id, away.id]);
    check('access: each line needs its own permission: the task goes, the contact and the far project wait, unsaid', partly.undo.approved.join() === job.id && partly.failed.length === 0 && partly.finished && !JSON.stringify(partly).includes(person.id) && !JSON.stringify(partly).includes(away.id) && (await mail(first.message)).status === 'needs_human'
      && (await item(person.id)).state === 'pending' && (await item(away.id)).state === 'pending' && (await q('SELECT count(*)::int AS n FROM pm.contacts WHERE name = $1', ['Theo Hart']))[0].n === 0, partly);

    const path = `/api/v1/inbox/threads/${first.conversation}/approve`;
    const params = { threadId: first.conversation };
    const agent = await call(keys.planner, approveRoute.POST, 'POST', path, params, { items: [{ id: away.id }] });
    const agentUndo = await call(keys.planner, undoRoute.POST, 'POST', `${path}/undo`, params, { undo: partly.undo });
    check('API: agents never approve, nor undo a person\'s approval', agent.status === 403 && agentUndo.status === 403 && (await item(away.id)).state === 'pending', [agent.body, agentUndo.body]);
    check('API: a key without triage is refused', (await call(keys.noTriage, approveRoute.POST, 'POST', path, params, { items: [{ id: away.id }] })).status === 403);
    check('API: nothing ticked and nothing left out is refused', (await call(keys.morgan, approveRoute.POST, 'POST', path, params, { items: [], left_out: [] })).status === 422);
    const person2 = await call(keys.morgan, approveRoute.POST, 'POST', path, params, { items: [{ id: away.id }], left_out: [person.id] });
    check('API: a person\'s own key approves, and gets the receipt', person2.status === 200 && person2.body.data.finished === true && person2.body.data.undo.approved.join() === away.id, person2.body);
    const back = await call(keys.morgan, undoRoute.POST, 'POST', `${path}/undo`, params, { undo: person2.body.data?.undo });
    check('API: and takes it back', back.status === 200 && back.body.data.undone.length === 2 && (await mail(first.message)).status === 'needs_human', back.body);
    await grant(ids.lou, ['tasks.create'], 'app', 'deny');
    const without = await approve(await as(ids.lou), first.conversation, [away.id]);
    check('access: without permission to add tasks nothing is added', without.failed.length === 0 && without.undo.approved.length === 0 && (await item(away.id)).state === 'pending', without);
  }
  finish();
}

main().catch((error) => {
  console.error(error);
  finish();
  process.exit(1);
});
