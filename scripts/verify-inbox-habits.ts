/**
 * Habits the Inbox asks about, on the full schema:
 * - three tasks in a row given to the same other person, or three of one
 *   kind left out in a row, make a question; two, a break in between, a
 *   changed date, a plain dismissal or old choices do not;
 * - asked once: the same row wherever it is shown, one a day, never again
 *   after a no, two windows at once ask one;
 * - yes writes a rule agents on the project read, and taking the answer back
 *   takes that rule back and nobody else's; who may.
 *
 * Run: npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-inbox-habits.ts
 */
import { checker, ids, inboxWorld, task, type Row } from './inbox-plan-fixture';

const { check, finish } = checker('inbox habits');

async function main() {
  const { q, as, keys, email, call, planned, refused } = await inboxWorld();
  const morgan = await as(ids.morgan);
  const lou = await as(ids.lou);
  const sam = await as(ids.sam);
  const { approvePlan } = await import('../src/lib/communications/inbox-approve');
  const { approvePlanSchema } = await import('../src/lib/communications/plan-schemas');
  const { dismissPlanItem } = await import('../src/lib/communications/inbox-plans');
  const { habitQuestion, answerHabit } = await import('../src/lib/communications/inbox-habits');
  const habitRoute = await import('../src/app/api/v1/inbox/habits/[id]/route');

  /** Forgets every question and choice so far, so each case starts clean. */
  const clean = async () => {
    await q('DELETE FROM pm.inbox_habits');
    await q("UPDATE pm.plan_items SET resolved_at = now() - interval '90 days' WHERE resolved_at IS NOT NULL");
    await q('DELETE FROM pm.project_context');
  };
  let count = 0;
  /** One email whose one suggestion Morgan approves with these edits. */
  const give = async (edits: Row, extra: Row = {}, who = morgan) => {
    const mail = await email();
    const [item] = await planned(mail.message, { items: [task(`Job number ${String.fromCharCode(65 + (count % 26))}${count++} for the shop`, { suggested_assignee_id: ids.james, ...extra })] });
    const done = await approvePlan(who, mail.conversation, approvePlanSchema.parse({ items: [{ id: item.id, edits }] }));
    if (done.failed.length) throw new Error(JSON.stringify(done.failed));
    return { ...mail, item: item.id };
  };
  /** One email where Morgan keeps the task and leaves the other suggestion out (or keeps it too). */
  const leave = async (suggestion: Row, keep = false) => {
    const mail = await email();
    const [job, other] = await planned(mail.message, { items: [task(`Errand number ${String.fromCharCode(65 + (count % 26))}${count++} in town`), suggestion] });
    const done = await approvePlan(morgan, mail.conversation, approvePlanSchema.parse(keep ? { items: [{ id: job.id }, { id: other.id }] } : { items: [{ id: job.id }], left_out: [other.id] }));
    if (done.failed.length) throw new Error(JSON.stringify(done.failed));
    return { ...mail, item: other.id };
  };
  const contact = (): Row => ({ type: 'create_contact', intent: 'context', name: `Person ${count}`, email: `person${count}@crest.example`, project_id: ids.crest });
  const toMaya = { suggested_assignee_id: ids.maya };
  const here = await email();
  const ask = (who = morgan, conversation = here.conversation, project = ids.crest) => habitQuestion(who, conversation, project);
  const rows = () => q<{ id: string; answer: string | null; context_id: string | null; conversation_id: string }>('SELECT id, answer, context_id, conversation_id FROM pm.inbox_habits');

  // ---- Given to somebody else ------------------------------------------------------
  await give(toMaya);
  await give(toMaya);
  check('assignee: two are not a habit', await ask() === null);
  const third = await give(toMaya);
  const question = await ask();
  check('assignee: three in a row are asked about, in words', question?.text === "You've given Maya the last 3 Crest tasks. Do this every time?" && question.evidence.length === 3 && question.evidence.every((line) => line.startsWith('Job number')), question);
  check('assignee: shown again it is the same question', (await ask())?.id === question?.id && (await rows()).length === 1);
  check('assignee: not on another conversation the same day', await ask(morgan, third.conversation) === null);
  check('assignee: not on another project, nor to somebody else', await ask(morgan, here.conversation, ids.bloomwell) === null && await ask(await as(ids.maya)) === null);

  // ---- Yes, and taking it back --------------------------------------------------------
  {
    await answerHabit(morgan, question!.id, 'yes');
    const notes = await q<{ id: string; content: string; category: string; is_active: boolean; pinned: boolean }>('SELECT id, content, category, is_active, pinned FROM pm.project_context WHERE project_id = $1', [ids.crest]);
    check('yes: one rule for every agent on the project, pinned', notes.length === 1 && notes[0].is_active && notes[0].pinned && /go to Maya Torres, unless the message names someone else\.$/.test(notes[0].content), notes);
    check('yes: the question is gone', await ask() === null && (await rows())[0].answer === 'yes');
    const { pinnedEntries } = await import('../src/lib/api/project-brief');
    const pinned = (await pinnedEntries(morgan.service, [ids.crest], 5, 30)).byProject.get(ids.crest) ?? [];
    check('yes: agents on the project get the rule in their context', pinned.some((entry) => entry.content.includes('go to Maya Torres')), pinned);
    await answerHabit(morgan, question!.id, 'yes');
    check('yes: twice writes one rule', (await q('SELECT 1 FROM pm.project_context')).length === 1);
    await answerHabit(morgan, question!.id, null);
    const off = (await q<{ is_active: boolean }>('SELECT is_active FROM pm.project_context'))[0];
    check('back: the rule is off and the same question is open again', !off.is_active && (await ask())?.id === question!.id, off);
    await answerHabit(morgan, question!.id, 'yes');
    const on = await q<{ is_active: boolean }>('SELECT is_active FROM pm.project_context');
    check('back: yes again switches the same rule on', on.length === 1 && on[0].is_active);

    await answerHabit(morgan, question!.id, 'no');
    check('no: the rule goes', !(await q<{ is_active: boolean }>('SELECT is_active FROM pm.project_context'))[0].is_active);
    await q("UPDATE pm.inbox_habits SET asked_at = now() - interval '3 days'");
    for (let i = 0; i < 3; i += 1) await give(toMaya);
    check('no: never asked again, whatever comes after', await ask() === null && (await rows()).length === 1);
  }

  // ---- Somebody else's rule -------------------------------------------------------------
  {
    await clean();
    await q("INSERT INTO pm.project_context (project_id, category, content, source, is_active, created_at) VALUES ($1, 'constraint', 'New tasks from this project''s emails and meetings go to Maya Torres, unless the message names someone else.', 'human', true, now() - interval '9 days')", [ids.crest]);
    for (let i = 0; i < 3; i += 1) await give(toMaya);
    const asked = await ask();
    await answerHabit(morgan, asked!.id, 'yes');
    check('same rule: not written twice', (await q('SELECT 1 FROM pm.project_context')).length === 1);
    await answerHabit(morgan, asked!.id, null);
    check('same rule: taking the answer back leaves the one that was there', (await q<{ is_active: boolean }>('SELECT is_active FROM pm.project_context'))[0].is_active);
  }

  // ---- What breaks it ---------------------------------------------------------------------
  {
    await clean();
    await give(toMaya); await give(toMaya); await give({}); await give(toMaya);
    check('break: one left as suggested in between', await ask() === null);
    await clean();
    await give(toMaya); await give({ suggested_assignee_id: ids.lou }); await give(toMaya);
    check('break: one given to a third person', await ask() === null);
    await clean();
    for (let i = 0; i < 3; i += 1) await give({ due_date: `2027-01-1${i}` });
    check('dates: never a habit', await ask() === null);
    await clean();
    for (let i = 0; i < 3; i += 1) await give({}, toMaya);
    check('assignee: the agent already suggesting them is no choice', await ask() === null);
    await clean();
    for (let i = 0; i < 3; i += 1) await give(toMaya);
    await q("UPDATE pm.plan_items SET resolved_at = now() - interval '61 days' WHERE resolved_at > now() - interval '80 days'");
    check('old: choices older than 60 days do not count', await ask() === null);
    await clean();
    for (let i = 0; i < 3; i += 1) await give(toMaya);
    await q("UPDATE pm.team_members SET status = 'suspended' WHERE id = $1", [ids.maya]).catch(() => q("UPDATE pm.team_members SET status = 'inactive' WHERE id = $1", [ids.maya]));
    check('gone: a person who can take no tasks is not asked about', await ask() === null);
    await q("UPDATE pm.team_members SET status = 'active' WHERE id = $1", [ids.maya]);
    check('gone: back, they are', (await ask())?.text.includes('Maya') === true);
  }

  // ---- Left out -----------------------------------------------------------------------------
  {
    await clean();
    await leave(contact()); await leave(contact());
    check('left out: two are not a habit', await ask() === null);
    await leave(contact());
    const asked = await ask();
    check('left out: three in a row are asked about', asked?.text === "You've left out the last 3 contacts from Crest. Stop suggesting them?" && asked.evidence.every((line) => line.startsWith('Person')), asked);
    await answerHabit(morgan, asked!.id, 'yes');
    check('left out: yes writes the rule', /^Do not suggest saving contacts/.test((await q<{ content: string }>('SELECT content FROM pm.project_context'))[0].content));
    await clean();
    await leave(contact()); await leave(contact()); await leave(contact(), true); await leave(contact());
    check('left out: one kept in between breaks it', await ask() === null);
    await clean();
    for (let i = 0; i < 3; i += 1) {
      const mail = await email();
      const [one] = await planned(mail.message, { items: [contact()] });
      count += 1;
      await dismissPlanItem(morgan, one.id);
    }
    check('left out: dismissed one at a time is no habit', await ask() === null);
    await clean();
    for (let i = 0; i < 3; i += 1) await leave({ type: 'add_reminder', intent: 'waiting_on', title: `Check on parcel ${count}`, remind_on: '2027-01-04', project_id: ids.crest });
    check('left out: reminders have their own words', (await ask())?.text === "You've left out the last 3 reminders from Crest. Stop suggesting them?");
  }

  // ---- One a day, one row ------------------------------------------------------------------------
  {
    await clean();
    // Contacts first: the tasks kept next to them are as suggested, and would break the row of three.
    for (let i = 0; i < 3; i += 1) await leave(contact());
    for (let i = 0; i < 3; i += 1) await give(toMaya);
    const both = await Promise.all([ask(), ask(), ask()]);
    const shown = new Set(both.filter((one) => !!one).map((one) => one!.id));
    check('race: windows opened at once ask one question', (await rows()).length === 1 && shown.size === 1, both);
    const next = await email();
    check('day: a second habit waits for tomorrow', await ask(morgan, next.conversation) === null && (await rows()).length === 1);
    await q("UPDATE pm.inbox_habits SET asked_at = now() - interval '25 hours'");
    const later = await ask(morgan, next.conversation);
    const after = await rows();
    check('unanswered: a day later it is the same row, on the conversation at hand', after.length === 1 && after[0].id === later?.id && after[0].conversation_id === next.conversation, [later, after]);
    await answerHabit(morgan, later!.id, 'no');
    await q("UPDATE pm.inbox_habits SET asked_at = now() - interval '25 hours'");
    const second = await ask(morgan, next.conversation);
    check('day: then the other one', second?.text.includes('contacts') === true && (await rows()).length === 2, second);

    // Choices that already made a question make no other, whatever that question was.
    await q("DELETE FROM pm.inbox_habits WHERE answer IS NOT NULL");
    await q("UPDATE pm.inbox_habits SET value = 'comment', answer = 'no', asked_at = now() - interval '2 days'");
    const reused = await ask(morgan, next.conversation);
    check('used: choices already asked about are not used again', reused?.text.includes('Maya') === true, reused);
    await q("UPDATE pm.inbox_habits SET answer = 'no', asked_at = now() - interval '2 days'");
    check('used: so nothing is left to ask', await ask(morgan, next.conversation) === null);
  }

  // ---- Who may ---------------------------------------------------------------------------------------
  {
    await clean();
    for (let i = 0; i < 3; i += 1) await give(toMaya, {}, lou);
    check('access: who may not write project rules is not asked', await ask(lou) === null);
    for (let i = 0; i < 3; i += 1) await give(toMaya);
    const asked = await ask();
    check('access: nobody else answers a person\'s question', await refused(() => answerHabit(lou, asked!.id, 'yes')) === 404 && await refused(() => answerHabit(sam, asked!.id, 'yes')) === 404);
    const path = `/api/v1/inbox/habits/${asked!.id}`;
    const agent = await call(keys.planner, habitRoute.POST, 'POST', path, { id: asked!.id }, { answer: 'yes' });
    check('API: agents never answer it', agent.status === 403 && (await rows())[0].answer === null, agent.body);
    check('API: a key without triage is refused', (await call(keys.noTriage, habitRoute.POST, 'POST', path, { id: asked!.id }, { answer: 'yes' })).status === 403);
    const own = await call(keys.morgan, habitRoute.POST, 'POST', path, { id: asked!.id }, { answer: 'no' });
    check('API: a person\'s own key does', own.status === 200 && own.body.data.answer === 'no', own.body);
  }
  finish();
}

main().catch((error) => {
  console.error(error);
  finish();
  process.exit(1);
});
