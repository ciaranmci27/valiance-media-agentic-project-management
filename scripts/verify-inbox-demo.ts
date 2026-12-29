/**
 * The demo Inbox (src/lib/communications/inbox-demo*.ts): every state the
 * Inbox can show has a sample email in it, what the emails point at exists in
 * the demo workspace, and every action leaves the list, the counts, the badge
 * and the open conversation saying the same thing, with an Undo that puts it
 * all back. Pure logic; nothing touches a database.
 *
 *   npx tsx --tsconfig tsconfig.mcp-test.json scripts/verify-inbox-demo.ts
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { demoAttachmentUrl, demoInbox, demoPlanChange } from '@/lib/communications/inbox-demo';
import { DEMO_THREADS, EMILY, NEOFORGE, TASKS, dayWords, shiftDay, type DemoThreadKey } from '@/lib/communications/inbox-demo-data';
import { conversationStatus, isPlanLine, livePlan } from '@/lib/communications/live-plan';
import { rowWaiting } from '@/lib/communications/inbox-optimistic';
import { waitsOnYou } from '@/lib/communications/inbox-view';
import { INBOX_UPDATED_EVENT, type InboxPlanItem, type InboxTab, type InboxThreadDetail } from '@/lib/communications/inbox-types';
import { demoContacts, demoProjectSections, demoProjects, demoTasks, demoTeam } from '@/lib/demo-data';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)}`);
}

// What the agent finishes on its own is announced the way the app hears it.
let announced = 0;
const page = new EventTarget();
page.addEventListener(INBOX_UPDATED_EVENT, () => { announced++; });
Object.assign(globalThis, { window: page });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Longer than the demo's agent takes to read an email or write a reply. */
const AGENT_MS = 1700;

const list = (tab: InboxTab = 'everything', search = '') => demoInbox.listThreads({ inboxId: null, projectId: null, tab, search, limit: 200, offset: 0 });
const open = (key: DemoThreadKey) => demoInbox.threadDetail(DEMO_THREADS[key]);
const row = async (key: DemoThreadKey) => (await list()).threads.find((one) => one.id === DEMO_THREADS[key])!;
const status = async (key: DemoThreadKey) => conversationStatus(await row(key));
const titleOf = (item: InboxPlanItem) => item.title ?? item.target_title ?? item.lead?.name ?? item.contact?.name ?? item.label;
const waitingLines = (detail: InboxThreadDetail) => livePlan(detail).waiting.flatMap(({ item, steps }) => [item, ...steps]);
const waitingTitles = async (key: DemoThreadKey) => waitingLines(await open(key)).map(titleOf);
const lineNamed = async (key: DemoThreadKey, title: RegExp) => waitingLines(await open(key)).find((item) => title.test(titleOf(item)))!;
/** What a person sees of a conversation, without the moments things happened at. Nothing, null and false read the same. */
const picture = async (key: DemoThreadKey) => {
  const detail = await open(key);
  const face = await row(key);
  return JSON.stringify([
    face.state, face.waits_on_you, face.suggestion_count, face.needs_reply, face.draft_ready, face.question, face.reviewed, face.place, face.summary, face.asked, detail.project,
    detail.projects, detail.messages.map((m) => [m.status, !!m.reviewed_at, m.triage?.summary, m.plan?.items ?? null, m.reply_points?.map((point) => point.state), m.linked_tasks.map((link) => link.task_id), m.trust]),
  ], (_, value) => value || undefined);
};
async function refused(work: Promise<unknown>): Promise<boolean> {
  return work.then(() => false, () => true);
}

/** The list, its counts, the badge and each open conversation agree. */
async function agrees(after: string) {
  const everything = await list();
  const inbox = await list('all');
  const wrong: string[] = [];
  for (const one of everything.threads) {
    const detail = await demoInbox.threadDetail(one.id);
    const live = livePlan(detail);
    if (one.suggestion_count !== live.count) wrong.push(`${one.subject}: ${one.suggestion_count} in the list, ${live.count} open`);
    if (one.state !== detail.state || one.place !== detail.place || one.summary !== detail.summary) wrong.push(`${one.subject}: the list and the page differ`);
    if (one.waits_on_you !== waitsOnYou({ ...rowWaiting(one), unread: !!one.unread })) wrong.push(`${one.subject}: waits_on_you`);
    if (one.question !== !!live.questionOn) wrong.push(`${one.subject}: question`);
  }
  const waiting = everything.threads.filter((one) => one.waits_on_you).length;
  const badge = await demoInbox.attentionCount();
  if (badge.total !== waiting || badge.urgent + badge.decide + badge.reply !== waiting) wrong.push(`badge ${badge.total}, list ${waiting}`);
  if (inbox.total !== inbox.counts.all || inbox.threads.length !== inbox.total) wrong.push('the Inbox count');
  if ((['all', 'fyi', 'updates', 'codes', 'ignored'] as const).reduce((sum, tab) => sum + everything.counts[tab], 0) !== everything.total) wrong.push('every email is in one place');
  if (everything.threads.slice(0, waiting).some((one) => !one.waits_on_you)) wrong.push('what waits comes first');
  check(`${after}: the list, counts, badge and page agree`, wrong.length === 0, wrong);
}

async function states() {
  const { threads } = await list();
  const at = (key: DemoThreadKey) => threads.find((one) => one.id === DEMO_THREADS[key])!;
  const details = Object.fromEntries(await Promise.all((Object.keys(DEMO_THREADS) as DemoThreadKey[]).map(async (key) => [key, await open(key)] as const))) as Record<DemoThreadKey, InboxThreadDetail>;

  const david = livePlan(details.david);
  check('a plan: David’s has 6 lines, a task with two steps first', conversationStatus(at('david')) === 'plan' && david.count === 6 && david.waiting[0].steps.length === 2, david.count);
  check('a plan: a task, a date that moves, a lead and a reminder', ['create_task', 'update_task', 'create_lead', 'add_reminder'].every((type) => david.waiting.some(({ item }) => item.type === type)));
  check('a plan: what the agent did on its own shows beside it', david.added.some((item) => item.type === 'attach_file') && david.added.some((item) => item.type === 'file_project'));
  const monica = livePlan(details.monica);
  check('an updated plan: Monica changed the date again', monica.updated && monica.count === 1 && details.monica.messages.length === 3, monica);
  check('an updated plan: the line it replaced is kept, and does not wait', details.monica.messages[1].plan!.items.some((item) => item.replaced && item.state === 'expired'));
  check('a question for a person beside a plan', monica.asked[0]?.what === 'Does the new date change the cost?' && at('monica').asked?.who === 'Monica', at('monica').asked);
  check('an agent’s question, urgent', conversationStatus(at('andre')) === 'question' && at('andre').urgent && details.andre.messages[0].triage?.questions?.[0].options.length === 2);
  check('a reply that is ready', conversationStatus(at('rachel')) === 'reply' && !!details.rachel.reply_draft?.body);
  check('an impostor who asks for money', at('crestAccounts').impostor?.label === 'This may not be Crest' && conversationStatus(at('crestAccounts')) === 'question', at('crestAccounts').impostor);
  check('an impostor: says where Crest writes from', details.crestAccounts.impostor?.reason === 'Crest writes from crestfinancial.com. This came from crestfinancial-billing.com and asks you to change where money goes.', details.crestAccounts.impostor);
  check('only the impostor carries the warning', threads.filter((one) => one.impostor).length === 1);
  check('mail nobody read, and why', conversationStatus(at('lisa')) === 'unread' && at('lisa').unread?.reason === 'I haven\'t read this one. It came in while I was paused.' && !!at('lisa').waits_on_you, at('lisa').unread);
  check('mail that needs nothing says why', conversationStatus(at('priya')) === null && at('priya').place === 'all' && at('priya').quiet_reason === 'Nothing needed. It’s a pitch from a studio you haven’t worked with.', at('priya').quiet_reason);
  const sow = livePlan(details.statementOfWork);
  check('an approved plan somebody started on', !!at('statementOfWork').reviewed && sow.count === 0 && sow.added.some((item) => item.started_by === EMILY.name));
  check('a project the agent picked, to confirm', !!at('brandFiles').confirm_project && !!at('brandFiles').waits_on_you && at('brandFiles').projects.length === 2);
  check('a file that was not kept', details.brandFiles.messages[0].attachments.some((file) => !file.available && file.skipped_reason === 'over_size_cap'));
  check('an email a teammate forwarded shows who wrote it', at('statementOfWork').sender?.name === 'Monica Reeves' && details.statementOfWork.messages[0].forwarded_by?.name === 'Sarah Chen');
  check('a meeting with notes, a transcript and people', details.walkthrough.channel === 'meeting' && ['notes', 'transcript'].every((kind) => details.walkthrough.messages.some((m) => m.meeting_package === kind)) && details.walkthrough.meeting!.attendees.length === 4);
  check('a meeting: someone new to save as a contact', livePlan(details.walkthrough).waiting.some(({ item }) => item.type === 'create_contact' && item.contact?.name === 'Tom Alvarez'));
  check('a meeting where nothing came up', details.checkin.channel === 'meeting' && conversationStatus(at('checkin')) === null && !!at('checkin').quiet_reason);
  check('a long email with an earlier one under it', details.omar.messages.length === 2 && details.omar.messages[1].new_text!.length > 1000);
  check('Updates: a receipt and a calendar answer', at('receipt').place === 'updates' && at('calendar').place === 'updates');
  check('Filtered: a pitch and a newsletter, each with why', at('pitch').place === 'ignored' && at('newsletter').place === 'ignored' && !!at('pitch').quiet_reason && !!at('newsletter').quiet_reason?.startsWith('Filtered by your rule'));
  check('FYI: one', at('away').place === 'fyi' && !!at('away').quiet_reason);
  check('Codes: one, never read, with nobody to ask', at('code').place === 'codes' && details.code.ask_agent === null && !details.code.messages[0].triage);
  check('everyone else has an agent to ask', Object.entries(details).every(([key, detail]) => key === 'code' || !!detail.ask_agent));

  // What the emails point at is real.
  const items = Object.values(details).flatMap((detail) => detail.messages.flatMap((m) => (m.plan?.items ?? []).map((item) => ({ item, detail }))));
  const tasks = new Map(demoTasks.map((task) => [task.id, task]));
  check('every task a line or a link names is in the workspace, under its own title', items.every(({ item }) => !item.task_id || (tasks.get(item.task_id)?.title === titleOf(item) && tasks.get(item.task_id)?.project_id === item.project_id))
    && Object.values(details).every((detail) => detail.messages.every((m) => m.linked_tasks.every((link) => tasks.get(link.task_id)?.title === link.title))));
  check('every date that moves says from the task’s own date, to a later one', items.filter(({ item }) => item.type === 'update_task').length === 4
    && items.every(({ item }) => item.type !== 'update_task' || (item.changes![0].from === tasks.get(item.task_id!)!.due_date && item.changes![0].to! > item.changes![0].from!)));
  check('every section, project and person is in the workspace', items.every(({ item }) => (!item.section || demoProjectSections.some((one) => one.id === item.section!.id && one.name === item.section!.name && one.project_id === item.project_id))
    && (!item.project_id || demoProjects.some((one) => one.id === item.project_id && one.name === item.project_name)) && (!item.suggested_assignee || demoTeam.some((one) => one.id === item.suggested_assignee!.id && one.name === item.suggested_assignee!.name))));
  check('every known sender is that contact', Object.values(details).every((detail) => detail.messages.every((m) => !m.from?.contact_id || demoContacts.some((one) => one.id === m.from!.contact_id && one.email === m.from!.address && one.name === m.from!.name))));
  check('every line’s words are in its conversation, exactly', items.every(({ item, detail }) => !item.evidence || detail.messages.some((m) => m.new_text!.includes(item.evidence!))), items.filter(({ item, detail }) => item.evidence && !detail.messages.some((m) => m.new_text!.includes(item.evidence!))).map(({ item }) => item.evidence));
  check('new work is due from today on', items.every(({ item }) => item.state !== 'pending' || !item.due_date || item.due_date >= new Date(Date.now() - 86_400_000).toISOString().slice(0, 10)));
  const ids = items.map(({ item }) => item.id).concat(Object.values(details).flatMap((detail) => detail.messages.map((m) => m.id)));
  check('every id is its own', new Set(ids).size === ids.length);
  check('no em dash in any sample', !JSON.stringify(details).includes('\u2014'));

  // Files open.
  const files = Object.values(details).flatMap((detail) => detail.messages.flatMap((m) => m.attachments));
  for (const file of files.filter((one) => one.available)) {
    const url = demoAttachmentUrl(file.id);
    const bytes = url.startsWith('/') ? (existsSync(join('public', url)) ? readFileSync(join('public', url)) : null) : Buffer.from(await (await fetch(url)).arrayBuffer());
    const starts = file.kind === 'pdf' ? '%PDF-' : file.kind === 'image' ? '<svg' : '';
    check(`the file ${file.filename} opens, at the size it says`, !!bytes && bytes.length === file.size_bytes && bytes.toString('latin1').startsWith(starts), [bytes?.length, file.size_bytes]);
  }
  check('files: pictures, PDFs, a sheet and transcripts', ['image', 'pdf'].every((kind) => files.some((one) => one.kind === kind)) && files.some((one) => one.content_type === 'text/csv') && files.some((one) => /Transcript\.txt$/.test(one.filename)));
  check('files: one that was not kept does not open', await refused(demoInbox.attachmentUrl(files.find((one) => !one.available)!.id)));

  // Search and the filters.
  const found = async (words: string) => (await list('everything', words)).threads.map((one) => one.id);
  check('search finds what was said in a meeting', (await found('book the room')).includes(DEMO_THREADS.walkthrough));
  check('search finds a file by its name', (await found('hostwell-receipt')).join() === DEMO_THREADS.receipt);
  const only = async (state: 'meetings' | 'attachments') => (await demoInbox.listThreads({ inboxId: null, projectId: null, tab: 'everything', state, search: '', limit: 200, offset: 0 })).threads;
  check('the filter shows meetings, and mail with files', (await only('meetings')).length === 2 && (await only('attachments')).every((one) => one.attachment_count > 0));
  const about = await demoInbox.listThreads({ inboxId: null, projectId: null, taskId: TASKS.guidelines, tab: 'everything', search: '', limit: 200, offset: 0 });
  check('a task shows the mail about it, the same in both places', about.total === 2 && (await demoInbox.taskSources(TASKS.guidelines)).link_count === 2, about.total);
}

async function approving() {
  const before = await picture('david');
  const lines = waitingLines(await open('david'));
  const shoot = lines.find((item) => /photo shoot/.test(titleOf(item)))!;
  const guidelines = lines.find((item) => item.type === 'update_task')!;
  const later = shiftDay(guidelines.changes![0].to!, 2);
  const result = await demoInbox.approvePlan(DEMO_THREADS.david, {
    items: lines.filter((item) => item !== shoot).map((item) => ({ id: item.id, ...(item === guidelines ? { edits: { due_date: later } } : {}) })), left_out: [shoot.id],
  });
  const after = await row('david');
  check('approve: what was ticked goes in, with its new date, and the conversation is done', result.finished && !result.reply_needed && result.undo.approved.length === 5 && !!after.reviewed && !after.waits_on_you
    && result.items.find((item) => item.id === guidelines.id)?.changes?.[0].to === later, result);
  check('approve: what was unticked is set aside', livePlan(await open('david')).left.map((item) => item.id).join() === shoot.id);
  await agrees('approve');
  const again = await demoInbox.approvePlan(DEMO_THREADS.david, { items: [{ id: guidelines.id }], left_out: [] });
  check('approve twice: the second one changes nothing and says so', again.failed.length === 1 && again.undo.approved.length === 0);
  await demoInbox.undoApprove(DEMO_THREADS.david, result.undo);
  check('undo approve: everything is as it was, the old date too', await picture('david') === before);

  // A reply is owed, so approving does not finish it.
  const monica = await picture('monica');
  const move = waitingLines(await open('monica'));
  const kept = await demoInbox.approvePlan(DEMO_THREADS.monica, { items: move.map(({ id }) => ({ id })), left_out: [] });
  check('approve with a reply owed: it stays, as Reply needed', !kept.finished && kept.reply_needed && kept.undo.handled === null && await status('monica') === 'reply_needed', kept);
  check('approve: the email is on the task it changed', (await demoInbox.taskSources(TASKS.helpCenterLaunch)).link_count === 1);
  await agrees('approve with a reply owed');
  const replied = await demoInbox.markReplied(DEMO_THREADS.monica);
  check('I replied: nothing else waits, so it is done', replied.finished && await status('monica') === null && !!(await row('monica')).reviewed);
  await agrees('replied');
  await demoInbox.undoReplied(DEMO_THREADS.monica, replied.undo);
  check('undo replied: the reply is owed again', await status('monica') === 'reply_needed');
  await demoInbox.undoApprove(DEMO_THREADS.monica, kept.undo);
  check('undo both: Monica’s plan waits as before', await picture('monica') === monica);

  // A step brings its task along.
  const step = await demoInbox.approvePlan(DEMO_THREADS.david, { items: [{ id: shoot.id }], left_out: [] });
  check('approve a step: its task goes in with it, and the rest waits', step.undo.approved.length === 2 && !step.finished && (await row('david')).suggestion_count === 4, step.undo);
  await demoInbox.undoApprove(DEMO_THREADS.david, step.undo);
  check('undo a step: as before', await picture('david') === before);

  // Somebody started.
  const sow = livePlan(await open('statementOfWork')).added.filter(isPlanLine).filter((item) => item.type === 'create_task').map((item) => item.id);
  const receipt = { approved: sow, left_out: [], handled: null };
  const asked = await demoInbox.undoApprove(DEMO_THREADS.statementOfWork, receipt);
  check('undo when someone started: it asks, and changes nothing', asked.undone.length === 0 && asked.started.length === 1 && asked.started[0].by === EMILY.name && (await row('statementOfWork')).suggestion_count === 0, asked);
  const rest = await demoInbox.undoApprove(DEMO_THREADS.statementOfWork, receipt, 'keep');
  check('undo the rest: the started one stays', rest.undone.length === 1 && (await row('statementOfWork')).suggestion_count === 1 && livePlan(await open('statementOfWork')).added.some((item) => item.started_by));
  const all = await demoInbox.undoApprove(DEMO_THREADS.statementOfWork, receipt, 'undo');
  check('undo all: both wait again', all.undone.length === 1 && (await row('statementOfWork')).suggestion_count === 2);
  await agrees('undo all');

  // One line at a time.
  const lead = await lineNamed('david', /Dana/);
  await demoInbox.resolvePlanItem(lead.id, 'dismissed');
  check('skip one line: one fewer waits', (await row('david')).suggestion_count === 5);
  await demoInbox.restorePlanItem(lead.id);
  check('restore it: it waits again', await picture('david') === before);
}

async function done() {
  const before = await picture('omar');
  const result = await demoInbox.markHandled(DEMO_THREADS.omar);
  check('done: says how many suggestions were set aside, and nothing waits', result.suggestions_left === 4 && await status('omar') === null && livePlan(await open('omar')).left.length === 4, result);
  await agrees('done');
  await demoInbox.undoHandled(DEMO_THREADS.omar, result.undo!);
  check('undo done: exactly as it was', await picture('omar') === before);

  const rachel = await picture('rachel');
  const settled = await demoInbox.markHandled(DEMO_THREADS.rachel);
  check('done with a reply owed: the reply is closed', settled.undo!.reply_points!.length === 1 && !(await row('rachel')).waits_on_you && (await row('rachel')).asked === null);
  await demoInbox.undoHandled(DEMO_THREADS.rachel, settled.undo!);
  check('undo it: the reply is ready again', await picture('rachel') === rachel);
  const sent = await demoInbox.markReplied(DEMO_THREADS.rachel);
  check('I replied: the written reply no longer waits', sent.finished && sent.undo.messages.length === 1 && await status('rachel') === null);
  await demoInbox.undoReplied(DEMO_THREADS.rachel, sent.undo);
  const resent = await demoInbox.markReplied(DEMO_THREADS.rachel);
  check('undo replied forgets it was sent, so saying it again counts', resent.undo.messages.join() === sent.undo.messages.join());
  await demoInbox.undoReplied(DEMO_THREADS.rachel, resent.undo);
  check('undo replied: the reply is ready again', await picture('rachel') === rachel);
}

async function replies() {
  const rachel = await open('rachel');
  await demoInbox.markDraftCopied(rachel.id, rachel.reply_draft!.id);
  check('a copied reply: still owed until you say you sent it', await status('rachel') === 'reply_needed');
  const asked = await demoInbox.requestDraft(rachel.id, 'Make it shorter');
  check('draft: it says it is writing', asked.status === 'requested' && (await open('rachel')).reply_draft?.status === 'requested');
  check('draft: asking again meanwhile is the same draft', (await demoInbox.requestDraft(rachel.id)).id === asked.id);
  const heard = announced;
  await wait(AGENT_MS);
  const written = (await open('rachel')).reply_draft!;
  check('draft: written, shorter, and announced', written.status === 'ready' && !!written.body && written.body.length < rachel.reply_draft!.body!.length && announced > heard && await status('rachel') === 'reply', written);
  await agrees('a draft');

  await demoInbox.requestDraft(DEMO_THREADS.monica);
  await wait(AGENT_MS);
  const to = (await lineNamed('monica', /Go live/)).changes![0].to!;
  check('draft: names the date the plan moves to', !!(await open('monica')).reply_draft?.body?.includes(dayWords(to)));
  check('draft: a plan still comes first', await status('monica') === 'plan');
}

async function reading() {
  const heard = announced;
  await demoInbox.planNow(DEMO_THREADS.lisa);
  const meanwhile = await row('lisa');
  check('make a plan: it reads as being read, and no longer as missed', meanwhile.has_new && !meanwhile.unread && !meanwhile.waits_on_you && await status('lisa') === null, meanwhile);
  await wait(AGENT_MS);
  check('make a plan: Lisa’s order is planned, and announced', (await waitingTitles('lisa')).join() === 'Order 500 business cards with the new logo' && await status('lisa') === 'plan' && announced > heard, await waitingTitles('lisa'));
  await demoInbox.planNow(DEMO_THREADS.priya);
  await wait(AGENT_MS);
  check('make a plan on mail that needed nothing', (await waitingTitles('priya')).length === 2 && (await row('priya')).quiet_reason === null);
  const omarLines = (await row('omar')).suggestion_count;
  await demoInbox.planNow(DEMO_THREADS.omar);
  await wait(AGENT_MS);
  check('make a plan where one waits: the same plan, nothing twice', (await row('omar')).suggestion_count === omarLines);
  check('a code is never read', await refused(demoInbox.planNow(DEMO_THREADS.code)));
  await agrees('make a plan');

  // Done while it reads: the plan does not come back.
  await demoInbox.planNow(DEMO_THREADS.checkin);
  await demoInbox.markHandled(DEMO_THREADS.checkin);
  const closed = await picture('checkin');
  await wait(AGENT_MS);
  check('done while it reads: it stays done, with no late plan', await picture('checkin') === closed && !!(await row('checkin')).reviewed);

  const andre = (await open('andre')).messages[0];
  await demoInbox.answerQuestion(DEMO_THREADS.andre, andre.id, 'Yes, it’s ours');
  check('answer: back with the agent', (await row('andre')).has_new && !(await row('andre')).question && (await open('andre')).messages[0].answer?.text === 'Yes, it’s ours');
  await wait(AGENT_MS);
  check('answer: it plans the fix', await status('andre') === 'plan' && (await waitingTitles('andre'))[0] === 'Fix the homepage error');
  await agrees('an answer');

  const pitch = (await open('pitch')).messages[0];
  await demoInbox.moveToInbox(DEMO_THREADS.pitch, pitch.id);
  await wait(AGENT_MS);
  check('move to the Inbox: there, read in full, and its sender is let through', (await row('pitch')).place === 'all' && (await demoInbox.senderRules()).rules.some((rule) => rule.match_value === 'kyle@rankfaster.example' && rule.action === 'always'));
  check('move to the Inbox: only filtered mail moves', await refused(demoInbox.moveToInbox(DEMO_THREADS.david, (await open('david')).messages[0].id)));
  await agrees('move to the Inbox');
}

async function senders() {
  const before = await picture('crestAccounts');
  const { messages: [message] } = await open('crestAccounts');
  const rules = (await demoInbox.senderRules()).rules.length;
  const fake = await demoInbox.senderCheck(DEMO_THREADS.crestAccounts, message.id, 'fake');
  check('it’s fake: reported, filtered from now on, and nothing waits', fake.standing === 'suspicious' && !(await row('crestAccounts')).waits_on_you && (await demoInbox.senderRules()).rules.length === rules + 1);
  await agrees('reported as fake');
  await demoInbox.senderCheck(DEMO_THREADS.crestAccounts, message.id, 'undo');
  check('undo it’s fake: the question waits again, and the rule is gone', await picture('crestAccounts') === before && (await demoInbox.senderRules()).rules.length === rules);
  await demoInbox.senderCheck(DEMO_THREADS.crestAccounts, message.id, 'real');
  await wait(AGENT_MS);
  const real = await row('crestAccounts');
  check('it’s real: no warning, and a plan', !real.impostor && real.standing === 'known' && await status('crestAccounts') === 'plan', real.impostor);
  await demoInbox.senderCheck(DEMO_THREADS.crestAccounts, message.id, 'undo');
  check('undo it’s real: the warning is back', await picture('crestAccounts') === before);

  const omar = (await open('omar')).messages[1];
  const planned = (await row('omar')).suggestion_count;
  const made = await demoInbox.createSenderRule({ match_kind: 'address', match_value: 'omar@neoforge.io', topic: null, action: 'ignore', thread_id: DEMO_THREADS.omar });
  check('a sender rule filters the open mail of this conversation', made.filtered === 1 && (await open('omar')).messages.find((m) => m.id === omar.id)?.status === 'ignored' && made.rule.label === 'Mail from omar@neoforge.io', made);
  await demoInbox.moveToInbox(DEMO_THREADS.omar, omar.id);
  await wait(AGENT_MS);
  check('moved back: the same plan waits again, nothing twice', (await row('omar')).suggestion_count === planned);
}

async function projects() {
  const before = await picture('david');
  const change = await demoInbox.changeProject(DEMO_THREADS.david, NEOFORGE);
  const moved = waitingLines(await open('david'));
  check('another project: the plan follows, without the old project’s task', change.note === 'Moved it to NeoForge. I took off “Move Brand guidelines document”, because NeoForge has no task like that.'
    && moved.length === 5 && moved.filter((item) => item.type === 'create_task').every((item) => item.project_id === NEOFORGE), change.note);
  await agrees('another project');
  await demoInbox.undoChangeProject(DEMO_THREADS.david, change.undo);
  check('undo another project: exactly as it was', await picture('david') === before);

  await demoInbox.addProject(DEMO_THREADS.brandFiles, { project_id: (await row('brandFiles')).project!.id });
  check('confirm the project: it no longer waits', !(await row('brandFiles')).confirm_project && !(await row('brandFiles')).waits_on_you);

  const linked = await demoInbox.linkTask(DEMO_THREADS.priya, { task_id: TASKS.innerPages });
  check('link a task: the email takes its project when it had none', linked.project_set && linked.relation === 'related' && (await row('priya')).project?.id === NEOFORGE && (await row('priya')).task_count === 1);
  check('unlink it', (await demoInbox.unlinkTask(DEMO_THREADS.priya, TASKS.innerPages)).removed === 1 && (await row('priya')).task_count === 0);
}

async function chat() {
  const before = await picture('david');
  const launch = await lineNamed('david', /spring launch/);
  const later = await demoPlanChange(DEMO_THREADS.david, { say: 'Move it all a week later' });
  const shifted = await lineNamed('david', /spring launch/);
  check('chat, a week later: every date moves, and the plan says Updated', later.receipt?.changed.length === 5 && shifted.due_date === shiftDay(launch.due_date!, 7) && livePlan(await open('david')).updated
    && !!(await row('david')).summary?.includes(dayWords(shifted.due_date)), later);
  await agrees('a week later');
  const undone = await demoInbox.undoPlanChange(later.receipt!.id);
  check('chat undo: exactly as it was', undone.undone && await picture('david') === before);

  const gone = await demoPlanChange(DEMO_THREADS.david, { say: 'Skip the photo shoot' });
  check('chat, skip one: off the plan, and never “not approved”', gone.receipt?.removed.length === 1 && !(await waitingTitles('david')).some((title) => /shoot/.test(title)) && livePlan(await open('david')).left.length === 0);
  await demoInbox.undoPlanChange(gone.receipt!.id);
  check('chat undo a removal: it waits again', await picture('david') === before);

  const emily = await demoPlanChange(DEMO_THREADS.david, { say: 'Give it all to Emily' });
  const habit = (await open('david')).habit;
  check('chat, give it to someone: every task, and the third time it asks about a habit', waitingLines(await open('david')).filter((item) => item.type === 'create_task').every((item) => item.suggested_assignee?.id === EMILY.id)
    && habit?.evidence.length === 3 && habit.text === 'You’ve given Emily the last 3 Crest tasks. Do this every time?', habit);
  await demoInbox.answerHabit(habit!.id, 'no');
  check('habit: answered, it is not asked again', (await open('david')).habit === null);
  await demoInbox.answerHabit(habit!.id, null);
  check('habit: taken back, it asks', (await open('david')).habit?.id === habit!.id);
  await demoInbox.undoPlanChange(emily.receipt!.id);
  check('chat undo a person: as before, with no habit to ask about', await picture('david') === before && (await open('david')).habit === null);

  const omar = await row('omar');
  const there = await demoPlanChange(DEMO_THREADS.omar, { say: 'Add a task', quote: 'The headline still feels long' });
  check('chat, words already planned: it points at the line and adds nothing', there.receipt?.already.join() === (await lineNamed('omar', /headlines/)).id && there.receipt.added.length === 0 && (await row('omar')).suggestion_count === omar.suggestion_count, there);
  const words = 'The third is waiting on the customer’s legal team';
  const added = await demoPlanChange(DEMO_THREADS.omar, { say: 'Add a task', quote: words });
  const titled = (await waitingTitles('omar')).at(-1);
  check('chat, a task from picked words: a proper title, not the words', added.receipt?.added.length === 1 && titled === 'Ask Omar about the third case study', titled);
  const twice = await demoPlanChange(DEMO_THREADS.omar, { say: 'Add a task', quote: words });
  check('chat, the same again: not twice', twice.receipt?.added.length === 0 && twice.receipt.already.join() === added.receipt!.added.join());
  const reminded = await demoPlanChange(DEMO_THREADS.omar, { say: 'Remind me', quote: 'The headline still feels long' });
  check('chat, a reminder about a line already there', reminded.receipt?.added.length === 1 && (await waitingTitles('omar')).at(-1) === 'check on “Write two shorter headlines”');
  const contact = await demoPlanChange(DEMO_THREADS.david, { say: 'Save as a contact', quote: 'Dana Lee at Acme Labs wants to talk about a similar project' });
  check('chat, someone already in the plan', contact.answer === 'Dana Lee is already in the plan, as a lead.' && contact.receipt?.already.length === 1, contact);
  const saved = await demoPlanChange(DEMO_THREADS.omar, { say: 'Save as a contact', quote: 'I’ll send the invite, and Andre will join for the first half.' });
  check('chat, someone new', saved.receipt?.added.length === 1 && (await waitingTitles('omar')).at(-1) === 'Andre Williams');
  const comment = await demoPlanChange(DEMO_THREADS.david, { say: 'Comment on Brand guidelines document', quote: 'the brand guidelines pushed to the' });
  const noted = waitingLines(await open('david')).at(-1);
  check('chat, a comment on a task', comment.receipt?.added.length === 1 && noted?.type === 'comment' && noted.task_id === TASKS.guidelines);
  await demoInbox.undoPlanChange(comment.receipt!.id);

  const cost = await demoPlanChange(DEMO_THREADS.monica, { say: 'Does this change the cost?' });
  check('chat, a question: an answer, and no change', cost.receipt === null && cost.answer.startsWith('No.'));
  const careful = await demoPlanChange(DEMO_THREADS.crestAccounts, { say: 'Add a task', quote: 'Please update our remittance details.' });
  check('chat, on an impostor’s words: it leaves it alone', careful.receipt === null && (await row('crestAccounts')).suggestion_count === 0);
  const moved = await demoPlanChange(DEMO_THREADS.david, { say: 'This is for NeoForge' });
  check('chat, another project', (await row('david')).project?.id === NEOFORGE && moved.receipt?.removed.length === 1 && moved.answer.startsWith('Moved it to NeoForge.'));
  await demoInbox.undoPlanChange(moved.receipt!.id);
  check('chat undo another project', await picture('david') === before);
  const code = await demoPlanChange(DEMO_THREADS.code, { say: 'Make a plan' });
  check('chat, on a code: nothing is read or planned', code.receipt === null && (await row('code')).suggestion_count === 0 && (await row('code')).place === 'codes');
  const lost = await demoPlanChange(DEMO_THREADS.david, { say: 'Sing me a song' });
  check('chat, something it does not know: it says so', lost.receipt === null && lost.answer.startsWith('This is a demo'));

  // After Done, a line asked for in the chat waits on its own.
  const finished = await demoInbox.markHandled(DEMO_THREADS.david);
  const closed = await picture('david');
  const late = await demoPlanChange(DEMO_THREADS.david, { say: 'Remind me to send David the launch plan' });
  check('chat, after it was done: only the new line waits', (await waitingTitles('david')).join() === 'send David the launch plan' && !!(await row('david')).waits_on_you, late.answer);
  await agrees('a line after done');
  await demoInbox.undoPlanChange(late.receipt!.id);
  check('chat undo after done: it is done again', await picture('david') === closed);
  await demoInbox.undoHandled(DEMO_THREADS.david, finished.undo!);
  check('and David’s plan is still whole', await picture('david') === before);
  await agrees('the chat');
}

async function main() {
  await agrees('to begin with');
  await states();
  await approving();
  await done();
  await chat();
  await projects();
  await senders();
  await replies();
  await reading();
  if (failures.length) {
    console.error(`inbox-demo: ${failures.length} failed\n  ${failures.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`inbox-demo: ${passed} checks passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
