/**
 * The assistant's card on a conversation, and the plan in it.
 * - Every kind of suggestion says what it does in plain words.
 * - Ticks and edits: a task and its steps go together, a quiet refresh keeps
 *   what a person did, and an edit gives way when the agent changes its line.
 * - The card in each state: a plan, for somebody who may only read, a doubtful
 *   sender, a question, not read, nothing needed, approved, started, done, a
 *   reply, and work from before plans.
 * - Approve goes once however often it is pressed, shows at once, comes off
 *   when it is refused, and its Undo asks when somebody already started.
 *
 *   npm run -s test:assistant-card
 */
import assert from 'node:assert/strict';
import * as nodeModule from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { AssistantCard as Card } from '../src/components/inbox/assistant/AssistantCard';
import { approve, ask, undoApprove, type Acting } from '../src/components/inbox/assistant/plan-moves';
import { __resetPlanDraftsForTests, changeDraft, draftFor, edited, planDraft, toggled } from '../src/components/inbox/assistant/plan-store';
import { addedWords, filedWords, lineDate, lineDay, lineKind, lineText, lineWords, quietWords, withEdits } from '../src/components/inbox/assistant/plan-words';
import { busyWords, isReplied, readyReply, receiptShown, startedOn, statusWords, threadStatus } from '../src/components/inbox/assistant/status';
import type { PlanActions } from '../src/components/inbox/assistant/types';
import { __resetOutboxForTests } from '../src/lib/action-outbox';
import type { InboxMessage, InboxPlanItem, InboxThreadDetail } from '../src/lib/communications/inbox-types';
import { livePlan } from '../src/lib/communications/live-plan';
import { PLAN_ITEM_KINDS } from '../src/lib/communications/plan-item-kinds';
import { loadRead, peekRead } from '../src/lib/query-cache';
import { inboxThreadRead } from '../src/lib/reads';
import { setAppTimeZone } from '../src/lib/time-zone';

// next/link sits beside the workspace's other copy of React: everything here renders with the app's own.
const REACT = pathToFileURL(nodeModule.createRequire(resolve('package.json')).resolve('react')).href;
type Resolve = (specifier: string, context: unknown) => unknown;
/** In Node since 22.15; the installed types are older. */
const { registerHooks } = nodeModule as unknown as { registerHooks(hooks: { resolve(specifier: string, context: unknown, next: Resolve): unknown }): void };
registerHooks({
  resolve: (specifier, context, next) => (specifier === 'react' ? { url: REACT, format: 'commonjs', shortCircuit: true } : next(specifier, context)),
});
let AssistantCard: typeof Card;

setAppTimeZone('America/New_York');
const AGO = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const item = (id: string, type: string, extra: Partial<InboxPlanItem> = {}): InboxPlanItem => ({
  id, type, state: 'pending', label: `Label ${id}`, title: null, project_id: 'p1', project_name: 'Crest', evidence: null, ...extra,
} as unknown as InboxPlanItem);

function message(id: string, extra: Partial<InboxMessage> = {}): InboxMessage {
  return {
    id, channel: 'email', status: 'needs_human', subject: 'Launch', received_at: AGO(120), sent_at: null,
    from: { name: 'Monica Hale', address: 'monica@crest.example' }, original_sender: null, to: [], cc: [], attachments: [],
    trust: { level: 'trusted', reason: null }, sorting: null, linked_tasks: [], reminders: [], reply_points: [],
    triage: { id: `t-${id}`, outcome: 'needs_human', urgent: false, summary: 'Monica moved the launch.', question_for_human: null, questions: null, suggested_reply: null, category: 'work', member: { id: 'ashley', name: 'Ashley' }, created_at: AGO(118) },
    reviewed_at: null, reviewed_by: null, ...extra,
  } as unknown as InboxMessage;
}
const planned = (items: InboxPlanItem[], extra: Partial<InboxMessage> = {}, id = 'm1') => message(id, {
  plan: { id: `plan-${id}`, status: 'applied', created_at: AGO(118), summary: 'Monica moved the launch.', items } as unknown as InboxMessage['plan'], ...extra,
});
function thread(messages: InboxMessage[], extra: Partial<InboxThreadDetail> = {}): InboxThreadDetail {
  return {
    id: 'thread', channel: 'email', meeting: null, subject: 'Launch', project: null, projects: [], state: 'needs_you', urgent: false, untrusted: false,
    inbox: { id: 'inbox', name: 'Studio', handler: { id: 'ashley', name: 'Ashley' }, sorting_state: 'configured' }, candidates: [], senders: [], summary: null,
    messages, reply_draft: null, ask_agent: { id: 'ashley', name: 'Ashley' }, place: 'all', ...extra,
  } as unknown as InboxThreadDetail;
}

const nothing = () => {};
function actionsFor(detail: InboxThreadDetail, extra: Partial<PlanActions> = {}): PlanActions {
  const plan = livePlan(detail);
  const items = plan.waiting.flatMap((line) => [line.item, ...line.steps]);
  const off = extra.off ?? new Set<string>();
  return {
    threadId: detail.id, plan, canAct: true, off, toggle: nothing, edits: {}, edit: nothing, ticked: items.filter((one) => !off.has(one.id)), approve: nothing, going: false,
    undoApprove: nothing, started: null, leaveStarted: nothing, replied: nothing, answered: isReplied(detail, null), makePlan: nothing, draft: nothing, copied: nothing, answer: nothing,
    senderIs: nothing, retry: nothing, leaveOut: nothing, habit: null, answerHabit: nothing, changeProject: nothing, note: null, busy: busyWords(detail, null), saving: false,
    failures: {}, people: [{ id: 'ashley', name: 'Ashley', agent: true, takesTasks: true }, { id: 'maya', name: 'Maya Lin', agent: false, takesTasks: true }], lit: new Set(), light: nothing, ...extra,
  };
}
const html = (detail: InboxThreadDetail, extra: Partial<PlanActions> = {}, canDraft = true) =>
  renderToStaticMarkup(createElement(AssistantCard, { detail, actions: actionsFor(detail, extra), onHighlight: nothing, onAsk: nothing, canDraft }));
/** What a person reads: the page without its tags. */
const read = (markup: string) => markup.replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/\s+/g, ' ');
const buttons = (markup: string) => [...markup.matchAll(/<button[^>]*>([\s\S]*?)<\/button>/g)].map((found) => read(found[1]).trim()).filter(Boolean);

// -- The words ---------------------------------------------------------------
{
  const says: [InboxPlanItem, string][] = [
    [item('1', 'create_task', { title: 'Order the print run' }), 'Order the print run'],
    [item('2', 'update_task', { target_title: 'Brand guidelines', changes: [{ field: 'due_date', from: '2027-01-04', to: '2027-01-08' }] }), 'Move Brand guidelines'],
    [item('3', 'update_task', { target_title: 'Brand guidelines', changes: [{ field: 'status', from: 'todo', to: 'done' }] }), 'Mark Brand guidelines as done'],
    [item('4', 'update_task', { target_title: 'Brand guidelines', changes: [{ field: 'priority', to: 'high' }] }), 'Make Brand guidelines high priority'],
    [item('5', 'comment', { target_title: 'Brand guidelines' }), 'Comment on Brand guidelines'],
    [item('6', 'attach_file', { target_title: 'Brand guidelines', file_count: 2 }), 'Attach 2 files to Brand guidelines'],
    [item('7', 'attach_file', { target_title: 'Brand guidelines', file_count: 1 }), 'Attach a file to Brand guidelines'],
    [item('8', 'link_task', { target_title: 'Brand guidelines' }), 'Link this to Brand guidelines'],
    [item('9', 'add_reminder', { title: 'Reply to Monica' }), 'Remind you to reply to Monica'],
    [item('10', 'add_reminder', { title: 'Crest invoice' }), 'Remind you: Crest invoice'],
    [item('11', 'update_reminder', { target_title: 'Call Dana', changes: [{ field: 'remind_on', to: '2027-01-08' }] }), 'Move the reminder Call Dana'],
    [item('12', 'complete_reminder', { label: 'Tick off reminder: Call Dana' }), 'Tick off the reminder Call Dana'],
    [item('13', 'create_lead', { lead: { name: 'Priya Nair', company: 'NeoForge' } }), 'Add Priya Nair as a lead'],
    [item('14', 'create_contact', { contact: { name: 'Priya Nair', email: null, company: null } }), 'Save Priya Nair as a contact'],
    [item('15', 'log_interaction', { label: 'Note on lead: Priya Nair' }), 'Add a note to a lead: Priya Nair'],
    [item('16', 'add_context'), 'Keep a note for Crest'],
    [item('17', 'propose_mapping', { label: 'Remember grace@bloomwell.example for Bloomwell' }), 'Remember grace@bloomwell.example for Bloomwell'],
    [item('18', 'mute_conversation'), 'Mute this conversation'],
    [item('19', 'file_project'), 'File this under Crest'],
    [item('20', 'revert_item'), 'Undo an earlier change'],
  ];
  for (const [line, words] of says) assert.equal(lineText(line), words);
  // A kind added later must be given words and an icon here, not fall through to "Change".
  for (const [type, kind] of Object.entries(PLAN_ITEM_KINDS)) if (!kind.apart) assert.notEqual(lineKind(item('x', type)), 'other', `${type} has no icon and words of its own`);

  const both = item('b', 'update_task', { target_title: 'Brand guidelines', changes: [{ field: 'due_date', from: '2027-01-04', to: '2027-01-08' }, { field: 'priority', to: 'high' }] });
  assert.equal(lineWords(both).extra, 'high priority');
  assert.deepEqual(lineDate(both), { field: 'due_date', from: '2027-01-04', to: '2027-01-08', time: null, clearable: false });
  assert.equal(lineDate(item('n', 'add_reminder', { remind_on: null }))?.to, null);
  assert.equal(lineDay('2026-12-28', new Date('2026-12-28T22:00:00Z')), 'Today');
  assert.equal(lineDate(withEdits(both, { due_date: '2027-01-11' }, () => null))?.to, '2027-01-11');
  assert.equal(withEdits(item('w', 'create_task'), { suggested_assignee_id: 'maya' }, () => 'Maya Lin').suggested_assignee?.name, 'Maya Lin');

  assert.equal(addedWords(['task', 'date', 'task', 'task']), '3 tasks added, 1 date moved');
  assert.equal(addedWords(['mute']), '1 change made');
  assert.equal(filedWords([
    item('f', 'file_project', { state: 'done' }), item('l', 'link_task', { state: 'done', target_title: 'Brand guidelines' }), item('a', 'attach_file', { state: 'done', file_count: 2 }),
  ]), 'Filed under Crest, linked to Brand guidelines, saved 2 files');
  assert.equal(filedWords([item('l', 'link_task', { state: 'accepted', target_title: 'Brand guidelines' })]), null, 'What a person approved is added, with its Undo, not filed');
}

// -- Ticks and edits ---------------------------------------------------------
const TASK = item('task', 'create_task', { title: 'Launch page', due_date: '2027-01-08' });
const STEP = item('step', 'create_task', { title: 'Write the copy', parent_item_id: 'task' });
const DATE = item('date', 'update_task', { target_title: 'Brand guidelines', changes: [{ field: 'due_date', from: '2027-01-04', to: '2027-01-08' }] });
{
  const lines = [{ item: TASK, steps: [STEP] }, { item: DATE, steps: [] }];
  assert.deepEqual(toggled([], lines, 'task').sort(), ['step', 'task'], 'Unticking a task unticks its steps');
  assert.deepEqual(toggled(['task', 'step'], lines, 'step'), [], 'Ticking a step ticks its task');
  assert.deepEqual(toggled([], lines, 'step'), ['step'], 'A step can be left out alone');
  assert.deepEqual(toggled(['step', 'task'], lines, 'task'), [], 'Ticking a task brings its steps');

  const edits = edited({}, TASK, { due_date: '2027-01-15' });
  assert.deepEqual(draftFor({ off: ['step', 'gone'], edits }, [TASK, STEP]).edits, { task: { due_date: '2027-01-15' } }, 'A quiet refresh keeps an edit');
  assert.deepEqual([...draftFor({ off: ['step', 'gone'], edits }, [TASK, STEP]).off], ['step'], 'A line that is gone takes its tick with it');
  assert.deepEqual(draftFor({ off: [], edits }, [STEP]).edits, {}, 'and its edit');
  assert.deepEqual(draftFor({ off: [], edits }, [{ ...TASK, due_date: '2027-01-20' }]).edits, {}, 'The agent changed the date since: its new date stands');
  assert.deepEqual(edited(edits, TASK, { due_date: '2027-01-08' }), {}, 'Put back to what the agent said, it is no edit');
}

// -- The card ----------------------------------------------------------------
async function card() {
  ({ AssistantCard } = await import('../src/components/inbox/assistant/AssistantCard'));
  const waiting = thread([planned([TASK, STEP, DATE], { reply_points: [{ id: 'r', who: 'Monica Hale', what: 'Can you send the logo?', kind: 'info', by_when: null, urgent: false, to_agent: false, note: null, state: 'open' }] })]);
  const shown = html(waiting);
  assert.match(read(shown), /Monica moved the launch\..*Launch page.*Write the copy.*Move Brand guidelines.*Monica asked: Can you send the logo\?/);
  assert.equal(shown.match(/role="checkbox"/g)?.length, 3);
  assert.match(shown, /role="checkbox" aria-checked="true" aria-label="Include: Launch page"/);
  assert.deepEqual(buttons(shown).filter((name) => /Approve|Draft|Ask/.test(name)), ['Draft', 'Approve 3', 'Ask Ashley'], 'Draft sits on what they asked, once');
  assert.ok(buttons(html(waiting, { off: new Set(['date']) })).includes('Approve 2'));
  assert.match(html(waiting, { off: new Set(['task', 'step', 'date']) }), /<button[^>]*disabled=""[^>]*>[\s\S]{0,400}Approve/);
  assert.equal(statusWords(waiting), '3 to approve');
  changeDraft('thread', { off: ['date'] });
  assert.equal(statusWords(waiting), '2 to approve', 'The jump button counts what is ticked');
  __resetPlanDraftsForTests();

  // Somebody who may only read: the same plan, nothing to press on it.
  const readOnly = html({ ...waiting, ask_agent: null }, { canAct: false });
  assert.match(read(readOnly), /Launch page.*Move Brand guidelines/);
  assert.doesNotMatch(readOnly, /role="checkbox"/);
  assert.ok(!buttons(readOnly).some((name) => /Approve|Draft|Ask|Undo/.test(name)));

  // Who sent it comes before anything it asks for.
  const doubted = thread([planned([TASK], { trust: { level: 'untrusted', reason: null, standing: 'suspicious' } as unknown as InboxMessage['trust'] })], { impostor: { label: 'This may not be Crest', reason: 'New address' } as unknown as InboxThreadDetail['impostor'] });
  assert.match(read(html(doubted)), /Is it really from Crest\?/);
  assert.deepEqual(buttons(html(doubted)).filter((name) => /fake|real|Approve/.test(name)), ['It’s fake', 'It’s real', 'Approve 1']);
  assert.equal(statusWords(doubted), 'Question');
  // The agent asking the same thing in its own words is not a second question.
  const twice = thread([{ ...doubted.messages[0], triage: { ...doubted.messages[0].triage!, questions: [{ question: 'Is it really from Crest?', why: null, options: [{ label: 'It’s fake' }, { label: 'It’s real' }], recommended: 0 }] } }], { impostor: doubted.impostor });
  assert.equal(buttons(html(twice)).filter((name) => name === 'It’s fake').length, 1);
  const settledSender = thread([planned([TASK], { trust: { level: 'untrusted', reason: null, standing: 'suspicious', check: { verdict: 'real', by: 'Sarah', at: AGO(1) } } as unknown as InboxMessage['trust'] })], { impostor: doubted.impostor });
  assert.doesNotMatch(read(html(settledSender)), /Is it really/);

  const asks = thread([message('m1', { triage: { ...message('m1').triage!, question_for_human: 'Which project?', questions: [{ question: 'Which project is this for?', why: null, options: [{ label: 'Crest' }, { label: 'Bloomwell' }], recommended: 1 }] } })]);
  assert.match(read(html(asks)), /Which project is this for\?/);
  assert.deepEqual(buttons(html(asks)).slice(0, 3), ['Crest', 'Bloomwell', 'Something else']);
  assert.equal(statusWords(asks), 'Question');

  const unread = thread([message('m1', { status: 'new', triage: null })], { state: 'new', unread: { since: AGO(300), reason: 'I haven\'t read this one. I\'m paused.' } });
  assert.match(read(html(unread)), /I haven't read this one\. I'm paused\./);
  assert.ok(buttons(html(unread)).includes('Make a plan'));
  assert.equal(statusWords(unread), 'Not read yet');
  assert.equal(busyWords(unread, null), null, 'Mail nobody reads is not being read');

  // An inbox no agent reads: nothing is claimed about the email.
  const manual = thread([message('m1', { status: 'new', triage: null })], { state: 'new' });
  manual.inbox = { ...manual.inbox, sorting_state: 'off' };
  assert.equal(quietWords(manual), 'Sorting is off.');
  assert.doesNotMatch(read(html(manual)), /Nothing needed|Reading/);

  const quiet = thread([message('m1', { status: 'ignored', triage: null })], { state: 'handled', quiet_reason: 'A receipt. Nothing to do.' });
  assert.match(read(html(quiet)), /A receipt\. Nothing to do\./);
  assert.ok(buttons(html(quiet)).includes('Make a plan'));
  assert.equal(statusWords(quiet), null);

  const accepted = [{ ...TASK, state: 'accepted' as const, task_id: 'task-1' }, { ...DATE, state: 'accepted' as const }];
  const approvedNow = thread([planned(accepted, { status: 'handled', reviewed_at: AGO(1), reviewed_by: { id: 'sarah', name: 'Sarah' } })], { state: 'handled' });
  assert.match(read(html(approvedNow)), /1 task added, 1 date moved/);
  assert.doesNotMatch(read(html(approvedNow)), /not approved/);
  assert.match(html(approvedNow), /href="[^"]*task-1/);
  assert.ok(buttons(html(approvedNow)).includes('Undo'));
  assert.ok(!buttons(html(approvedNow)).some((name) => /Approve/.test(name)));
  assert.equal(threadStatus(approvedNow), null);
  const receipt = receiptShown(approvedNow)!;
  assert.deepEqual(receipt.approved, ['task', 'date']);
  assert.equal(receipt.handled?.messages[0].id, 'm1', 'Approving finished it, so Undo opens it again');

  const begun = thread([planned([{ ...accepted[0], started_by: 'James' }, accepted[1]])]);
  assert.deepEqual(startedOn(begun, receiptShown(begun)!), [{ item_id: 'task', title: 'Launch page', by: 'James' }]);
  const question = html(begun, { started: startedOn(begun, receiptShown(begun)!) });
  assert.match(read(question), /James already started “Launch page”\./);
  assert.deepEqual(buttons(question).slice(-3), ['Undo the rest', 'Undo all', 'Cancel']);

  const done = thread([planned([{ ...TASK, state: 'dismissed' }, { ...DATE, state: 'dismissed' }], { status: 'handled', reviewed_at: AGO(1), reviewed_by: { id: 'sarah', name: 'Sarah' } })], { state: 'handled' });
  assert.match(read(html(done)), /2 suggestions not approved/);
  assert.deepEqual(buttons(html(done)), [], 'Done with nothing approved has no buttons left');

  // A plan from before this page still undoes; so does work from before plans.
  const older = thread([message('m1', { status: 'handled', linked_tasks: [{ task_id: 'old-1', relation: 'created', by: 'agent', title: 'Old task', status: 'todo', project_id: 'p1', project_name: 'Crest' }] })], { state: 'handled' });
  assert.match(read(html(older)), /1 task added/);
  assert.ok(buttons(html(older)).includes('Undo'));
  assert.equal(receiptShown(older), null);

  const reply = { id: 'd1', status: 'ready', instructions: '', body: 'Hi Monica,\n\nHere it is.', failure: null, requested_by: null, drafted_by: null, created_at: AGO(5), completed_at: AGO(4), copied_at: null } as unknown as NonNullable<InboxThreadDetail['reply_draft']>;
  const replyReady = thread([message('m1')], { reply_draft: reply });
  assert.match(read(html(replyReady)), /Here it is\./);
  assert.ok(buttons(html(replyReady)).includes('Copy reply'));
  assert.ok(buttons(html(thread([message('m1')], { reply_draft: { ...reply, copied_at: AGO(1) } }))).includes('I replied'));
  const sentReply = html(replyReady, { answered: isReplied(replyReady, 'm1') });
  assert.ok(!buttons(sentReply).some((name) => /Copy reply|I replied/.test(name)), 'Replied, the reply is no longer something to do');
  assert.equal(isReplied(thread([message('m1'), message('m2')]), 'm1'), false, 'until another email comes in');
  assert.equal(readyReply(thread([message('m1'), message('m2', { received_at: AGO(1) })], { reply_draft: reply })), null, 'A newer email overtakes the reply');
  assert.equal(busyWords(thread([message('m1')], { reply_draft: { ...reply, status: 'requested', body: null } }), null), 'Writing a reply');

  const failed = thread([planned([{ ...TASK, state: 'failed', error: 'The project is closed' }])]);
  assert.match(read(html(failed)), /Launch page.*Did not go through: The project is closed/);
  assert.ok(buttons(html(failed)).includes('Try again'));

  // Busy only while something really is on its way.
  const fresh = thread([message('m1', { status: 'new', triage: null, received_at: AGO(2) })], { state: 'new' });
  assert.equal(busyWords(fresh, null), 'Reading the email');
  assert.equal(busyWords(thread([message('m1', { status: 'new', triage: null, received_at: AGO(90) })], { state: 'new' }), null), null);
  const askedAt = { what: 'plan' as const, at: Date.now(), was: livePlan(quiet).at };
  assert.equal(busyWords(quiet, askedAt), 'Reading the email');
  assert.equal(busyWords(waiting, askedAt), null, 'The plan is in, so nothing is on its way');
}

// -- Approve and Undo ---------------------------------------------------------
async function moves() {
  (globalThis as { window?: unknown }).window = Object.assign(new EventTarget(), { matchMedia: () => ({ matches: true }), localStorage: undefined });
  (globalThis as { document?: unknown }).document = new EventTarget();
  const start = thread([planned([TASK, STEP, DATE])]);
  let served = start;
  const sent: { url: string; method: string; body: Record<string, unknown> }[] = [];
  let answer: (url: string, method: string) => { status: number; data?: unknown; error?: string } = () => ({ status: 200, data: {} });
  let hold: Promise<void> | null = null;
  const fake = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'GET') return Response.json({ data: served });
    sent.push({ url, method, body: JSON.parse(String(init?.body ?? '{}')) });
    if (hold) await hold;
    const { status, ...payload } = answer(url, method);
    return Response.json(payload, { status });
  }) as typeof fetch;
  globalThis.fetch = fake;
  __resetOutboxForTests({ fetch: fake });
  const cached = inboxThreadRead('thread', false);
  await loadRead(cached);
  const on: Acting = { isDemo: false, detail: start, me: { id: 'sarah', name: 'Sarah' }, reload: nothing };
  const plan = livePlan(start);
  const stateOf = (id: string) => peekRead(cached)!.messages[0].plan!.items.find((one) => one.id === id)!.state;
  const reset = async () => { __resetPlanDraftsForTests(); __resetOutboxForTests({ fetch: fake }); sent.length = 0; hold = null; served = start; await loadRead(cached, { force: true }); };

  // Pressed twice: sent once, shown at once, the unticked line set aside.
  let release = nothing;
  hold = new Promise<void>((resolve) => { release = resolve; });
  const after = [{ ...TASK, state: 'accepted' as const, task_id: 'task-1' }, { ...STEP, state: 'accepted' as const }, { ...DATE, state: 'dismissed' as const }];
  const receipt = { approved: ['task', 'step'], left_out: ['date'], handled: null };
  answer = () => { served = thread([planned(after)]); return { status: 200, data: { items: after, failed: [], finished: true, reply_needed: false, undo: receipt } }; };
  const first = approve(on, plan, [{ ...TASK, due_date: '2027-01-15' }, STEP], ['date'], { task: { due_date: '2027-01-15' } });
  const second = approve(on, plan, [TASK, STEP, DATE], [], {});
  assert.equal(stateOf('task'), 'accepted', 'It reads as approved before the server answers');
  assert.equal(stateOf('date'), 'dismissed');
  release();
  await Promise.all([first, second]);
  assert.equal(sent.length, 1, 'A second press never approves twice');
  assert.deepEqual(sent[0].body, { items: [{ id: 'task', edits: { due_date: '2027-01-15' } }, { id: 'step' }], left_out: ['date'] });
  assert.deepEqual(planDraft('thread').receipt, receipt);
  assert.equal(planDraft('thread').approving, false);

  // Undo with that receipt: the lines wait again.
  answer = () => { served = start; return { status: 200, data: { undone: ['task', 'step'], started: [] } }; };
  await undoApprove({ ...on, detail: peekRead(cached)! });
  assert.deepEqual(sent[1], { url: '/api/workspace/inbox/threads/thread/approve', method: 'DELETE', body: { undo: receipt } });
  assert.equal(stateOf('task'), 'pending');
  assert.equal(planDraft('thread').receipt, null);

  // Refused: it comes off, and it can be pressed again.
  await reset();
  answer = () => ({ status: 422, error: 'The project is closed' });
  await approve(on, plan, [TASK], ['step', 'date'], {});
  assert.equal(stateOf('task'), 'pending', 'A refusal puts the plan back');
  assert.equal(planDraft('thread').approving, false);
  assert.equal(planDraft('thread').receipt, null);

  // One line could not go in: it waits, with why.
  await reset();
  answer = () => {
    const items = [{ ...TASK, state: 'accepted' as const }, DATE];
    served = thread([planned([...items, { ...STEP, state: 'accepted' }])]);
    return { status: 200, data: { items, failed: [{ id: 'date', error: 'The task is gone' }], finished: false, reply_needed: false, undo: { approved: ['task'], left_out: [], handled: null } } };
  };
  await approve(on, plan, [TASK, DATE], [], {});
  assert.equal(stateOf('date'), 'pending');
  assert.deepEqual(planDraft('thread').failed, { date: 'The task is gone' });

  // Somebody started since: nothing comes off, the card asks, and the answer goes along.
  answer = (_url, method) => ({ status: 200, data: method === 'DELETE' ? { undone: [], started: [{ item_id: 'task', title: 'Launch page', by: 'James' }] } : {} });
  sent.length = 0;
  await undoApprove({ ...on, detail: peekRead(cached)! });
  assert.equal(stateOf('task'), 'accepted');
  assert.equal(planDraft('thread').started?.[0].by, 'James');
  answer = () => ({ status: 200, data: { undone: [], started: [] } });
  await undoApprove({ ...on, detail: peekRead(cached)! }, 'keep');
  assert.deepEqual(sent.at(-1)?.body, { undo: { approved: ['task'], left_out: [], handled: null }, started: 'keep' });
  assert.equal(planDraft('thread').started, null);

  // Asked twice: one plan.
  await reset();
  await Promise.all([ask(on, 'plan'), ask(on, 'plan')]);
  assert.equal(sent.filter((one) => one.url.endsWith('/plan-now')).length, 1);
  answer = () => ({ status: 409, error: 'Ashley is paused' });
  await reset();
  await ask(on, 'plan');
  assert.equal(planDraft('thread').asked, null, 'Refused, nothing is on its way');
}

void card().then(moves).then(() => { console.log('Assistant card checks passed'); process.exit(0); }, (error) => { console.error(error); process.exit(1); });
