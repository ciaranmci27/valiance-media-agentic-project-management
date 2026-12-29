/**
 * Instant Inbox and agent actions: the read cache's optimistic changes
 * (src/lib/query-cache.ts) and what a thread or question action does to
 * every read before the server answers.
 * - A change shows on every cached read it touches at once, stays over an
 *   answer that lands while the write is on its way (a realtime refresh),
 *   comes off on a failed write, and once the write is in never lies over
 *   a newer answer (no double count).
 * - Mark handled, Send back and an answer move the thread: its state, the
 *   list it leaves, every view's count and the sidebar badge, and nothing
 *   twice when the server's answer already holds it.
 * - A question decided in place reads as decided (out of every count); taken
 *   off, it leaves the open list; Decided gets it once.
 *
 *   npm run -s test:inbox-instant
 */
import { appendInboxPage, currentInboxPage } from '../src/components/inbox/inbox-page';
import { addOptimistic, beginSeq, invalidateTables, loadRead, optimistic, peekRead, withOptimistic, type Read } from '../src/lib/query-cache';
import { changeThreadDetail, detailFace, invertMove, reopenChange, moveThreadInAttention, moveThreadInList, patchThreadRow, rowMove, rowWaiting, threadMove } from '../src/lib/communications/inbox-optimistic';
import { waitsOnYou } from '../src/lib/communications/inbox-view';
import { agentChanges, detailWithAgent, teamWithAgent, treeWithAgent } from '../src/lib/agent-optimistic';
import type { AgentDetail } from '../src/lib/agent-workspace';
import type { AgentTreeNode } from '../src/lib/api/agent-hierarchy';
import type { TeamMember } from '../src/lib/types';
import { tabCounts, threadFlags } from '../src/lib/communications/inbox-view';
import type { InboxMessage, InboxThreadDetail, InboxThreadList, InboxThreadSummary, InboxTabCounts } from '../src/lib/communications/inbox-types';
import { INBOX_TABS } from '../src/lib/communications/inbox-types';
import type { QuestionView } from '../src/lib/questions';

let passed = 0;
const failures: string[] = [];
function check(label: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else failures.push(detail === undefined ? label : `${label}: ${JSON.stringify(detail)?.slice(0, 800)}`);
}

/** A read whose server answers what the test sets, when the test says. */
function server<T>(key: string, value: T) {
  let current = value;
  const pending: Array<() => void> = [];
  const read: Read<T> = {
    key,
    tables: ['rows'],
    load: () => {
      const answer = current;
      return new Promise<T>((resolve) => pending.push(() => resolve(answer)));
    },
  };
  return {
    read,
    set: (next: T) => { current = next; },
    answerAll: () => { pending.splice(0).forEach((answer) => answer()); },
  };
}

function message(id: string, status: InboxMessage['status'], outcome: 'needs_human' | 'needs_reply' | 'task' | null, extra: Partial<InboxMessage> = {}): InboxMessage {
  return {
    id, status, reviewed_at: null, reviewed_by: null,
    triage: outcome ? { outcome, urgent: false, category: 'work' } : null,
    trust: { level: 'trusted' }, sorting: null, answer: null, linked_tasks: [], plan: null,
    ...extra,
  } as unknown as InboxMessage;
}

function detailOf(id: string, messages: InboxMessage[]): InboxThreadDetail {
  const face = detailFace({ messages });
  return { id, messages, state: face.state, urgent: face.urgent, projects: [], project: null } as unknown as InboxThreadDetail;
}

function rowOf(detail: InboxThreadDetail, project: string | null = 'p1'): InboxThreadSummary {
  const flags = threadFlags(detail.messages.map((m) => ({ status: m.status, reviewed_at: m.reviewed_at, outcome: m.triage?.outcome ?? null, urgent: m.triage?.urgent ?? false, trust: 'trusted' as const })));
  return {
    id: detail.id, project: project ? { id: project, name: 'P', source: 'address' } : null, projects: [], untrusted: false, draft_ready: false,
    state: flags.state, needs_you: flags.needs_you, needs_reply: flags.needs_reply, has_new: flags.has_new, urgent: flags.urgent,
  } as unknown as InboxThreadSummary;
}

function listOf(rows: InboxThreadSummary[]): InboxThreadList {
  const counts = tabCounts(rows.map((row) => ({
    project_id: row.project?.id ?? null,
    flags: { state: row.state, needs_you: row.needs_you, needs_reply: row.needs_reply, has_new: row.has_new, urgent: row.urgent, untrusted: false, standing: 'verified', update: false, fyi: false, code: false, draft_ready: false, reviewed: false, meeting: false, has_files: false },
  })));
  return { inboxes: [], threads: rows, total: rows.length, counts, latest_code: null };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

async function cacheChanges() {
  // A count (a badge) and its change: minus one, but only on an answer from before the change.
  const badge = server('badge', 5);
  const loading = loadRead(badge.read);
  badge.answerAll();
  await loading;
  const change = { applies: (key: string) => key === 'badge', apply: (data: unknown, _key: string, before: boolean) => (before ? (data as number) - 1 : data) };

  let fail!: (error: Error) => void;
  const failing = optimistic(change, () => new Promise<void>((_, reject) => { fail = reject; }));
  check('the change shows on the cached read at once, before the write answers', peekRead(badge.read) === 4, peekRead(badge.read));
  // A realtime refresh lands while the write is on its way, read before the write committed.
  invalidateTables(['rows']);
  const refresh = loadRead(badge.read);
  badge.answerAll();
  await refresh;
  check('a refresh that lands meanwhile, from after the click, is shown as the server says (never counted twice)', peekRead(badge.read) === 5, peekRead(badge.read));
  fail(new Error('Server said no'));
  const failed = await failing.then(() => null, (error: Error) => error.message);
  check('a failed write rejects with its error', failed === 'Server said no', failed);
  check('a failed write takes the change off', peekRead(badge.read) === 5, peekRead(badge.read));

  // Idempotent list change: survives a refresh, and is never applied twice once the server holds it.
  const list = server<string[]>('open', ['a', 'b']);
  const first = loadRead(list.read);
  list.answerAll();
  await first;
  let finish!: () => void;
  const removeA = { applies: (key: string) => key === 'open', apply: (data: unknown) => (data as string[]).filter((x) => x !== 'a') };
  const writing = optimistic(removeA, () => new Promise<void>((resolve) => { finish = resolve; }));
  check('the item leaves the list at once', JSON.stringify(peekRead(list.read)) === '["b"]', peekRead(list.read));
  invalidateTables(['rows']);
  const echo = loadRead(list.read);
  list.answerAll(); // the server has not done it yet: the refresh still holds a
  await echo;
  check('a refresh from before the write lands does not bring the item back', JSON.stringify(peekRead(list.read)) === '["b"]', peekRead(list.read));
  list.set(['b', 'c']);
  finish();
  await writing;
  const after = loadRead(list.read, { force: true });
  list.answerAll();
  await after;
  check('once the write is in, the newer answer shows as it is', JSON.stringify(peekRead(list.read)) === '["b","c"]', peekRead(list.read));

  // A screen's own copy sees the same changes, and a rolled-back one no longer.
  const handle = addOptimistic({ applies: (key) => key === 'own-copy', apply: (data) => (data as string[]).filter((x) => x !== 'y') });
  check('a screen\'s own copy gets the change laid over it', JSON.stringify(withOptimistic('own-copy', ['y', 'z'])) === '["z"]');
  handle.rollback();
  check('and loses it on rollback', JSON.stringify(withOptimistic('own-copy', ['y', 'z'])) === '["y","z"]');
  await tick();
}

function threadMoves() {
  const at = '2026-12-06T10:00:00Z';
  const needsYou = detailOf('t1', [message('m1', 'handled', 'task', { reviewed_at: at }), message('m2', 'needs_human', 'needs_human')]);
  const first = { key: 'mail-a', seq: 5, data: listOf([rowOf(needsYou)]) };
  first.data.latest_code = { thread_id: needsYou.id, code: '000000', sender: null, received_at: at };
  check('Changing mailbox hides the previous rows, counts and code before a response', currentInboxPage(first, 'mail-b') === null);
  check('Refreshing the same mailbox keeps its current response', currentInboxPage(first, 'mail-a') === first);
  const next = { key: 'mail-b', seq: 6, data: listOf([]) };
  check('An append cannot carry mail or a code between inboxes', appendInboxPage(first, next) === next);
  const combined = appendInboxPage(first, { ...next, key: first.key });
  check('Same mailbox pagination keeps its code, rows and sequence', combined.data.latest_code === first.data.latest_code && combined.data.threads.length === 1 && combined.seq === 5);
  const handled = changeThreadDetail(needsYou, { kind: 'handled', at, by: null });
  check('Mark handled: every waiting email is handled and reviewed', handled.messages.every((m) => m.status === 'handled' && m.reviewed_at), handled.messages);
  check('Mark handled: the thread reads handled', handled.state === 'handled', handled.state);
  check('Mark handled twice is the same as once', changeThreadDetail(handled, { kind: 'handled', at, by: null }) === handled);

  const replyOwed = detailOf('t2', [message('m3', 'handled', 'needs_reply')]);
  check('a reply owed reads needs reply before', replyOwed.state === 'needs_reply', replyOwed.state);
  check('Mark handled clears needs reply', changeThreadDetail(replyOwed, { kind: 'handled', at, by: null }).state === 'handled');

  const sentBack = changeThreadDetail(replyOwed, { kind: 'send_back', messageId: null });
  check('Send back: the newest email is New again and the thread waits on the agent', sentBack.messages[0].status === 'new' && sentBack.state === 'new', sentBack);
  const answered = changeThreadDetail(needsYou, { kind: 'answer', messageId: 'm2', answer: { text: 'Yes', by: null, at } });
  check('An answer: the email goes back to the agent with it, and the thread no longer needs you', answered.messages[1].status === 'new' && answered.messages[1].answer?.text === 'Yes' && answered.state === 'new', answered.messages[1]);

  // The list: three threads, one needing you, in the Needs you view and the Inbox.
  const other = detailOf('t3', [message('m9', 'needs_human', 'needs_human')]);
  const rows = [rowOf(needsYou), rowOf(replyOwed), rowOf(other)];
  const move = threadMove(needsYou, { kind: 'handled', at, by: null });
  const needsYouView = listOf(rows.filter((row) => row.needs_you));
  const movedNeedsYou = moveThreadInList(needsYouView, move, 'needs_you');
  check('Needs you view: the handled thread leaves it at once', movedNeedsYou.threads.map((t) => t.id).join() === 't3' && movedNeedsYou.total === 1, movedNeedsYou.threads.map((t) => t.id));
  check('Needs you view: its count drops by one', movedNeedsYou.counts.needs_you === needsYouView.counts.needs_you - 1, movedNeedsYou.counts);

  const inbox = listOf(rows);
  const movedInbox = moveThreadInList(inbox, move, 'all');
  const row = movedInbox.threads.find((t) => t.id === 't1');
  check('Inbox view: the thread stays, its chip reads handled', row?.state === 'handled' && !row.needs_you, row);
  const expected: InboxTabCounts = { ...inbox.counts, needs_you: inbox.counts.needs_you - 1, handled: inbox.counts.handled + 1 };
  check('every view count follows the move, and only those that change', INBOX_TABS.every((tab) => movedInbox.counts[tab] === expected[tab]), { got: movedInbox.counts, expected });
  check('the server\'s answer, already handled, is left as it is (no double count)', moveThreadInList(movedInbox, move, 'all') === movedInbox);
  check('a list without the thread is left as it is', moveThreadInList(listOf([rows[2]]), move, 'all').counts.needs_you === 1);

  const badge = { total: 3, urgent: 0, decide: 2, reply: 1 };
  const badgeAfter = moveThreadInAttention(badge, move);
  check('the sidebar badge drops the thread from its level', badgeAfter.total === 2 && badgeAfter.decide === 1 && badgeAfter.reply === 1, badgeAfter);
  check('a thread that moves from needs reply to new leaves the badge too', moveThreadInAttention(badge, threadMove(replyOwed, { kind: 'send_back', messageId: null })).reply === 0);

  // Undo on the open thread's Mark handled toast: its receipt puts each email back as it was, at once.
  const receipt = [{ id: 'm2', status: 'needs_human' as const, unreviewed: true }];
  const undone = changeThreadDetail(handled, { kind: 'handled_undo', messages: receipt });
  check('Undo Mark handled: the email waits again, unreviewed, and the thread needs you', undone.messages[1].status === 'needs_human'
    && undone.messages[1].reviewed_at === null && undone.state === 'needs_you', undone.messages[1]);
  check('Undo Mark handled: an email it did not change stays as it was', undone.messages[0] === handled.messages[0]);
  check('Undo Mark handled twice is the same as once', changeThreadDetail(undone, { kind: 'handled_undo', messages: receipt }) === undone);
  const undoMove = threadMove(handled, { kind: 'handled_undo', messages: receipt });
  check('Undo Mark handled: the list row and the badge come back with it', undoMove.after.state === 'needs_you'
    && moveThreadInAttention({ total: 2, urgent: 0, decide: 1, reply: 1 }, undoMove).decide === 2, undoMove.after);
  // Reopen, on a thread opened already handled (no receipt): its newest handled email needs you again; nothing else moves.
  const reopening = reopenChange(handled.messages);
  const reopened = reopening ? changeThreadDetail(handled, reopening) : handled;
  check('Reopen: the newest handled email needs you again, unreviewed, and the thread needs you',
    reopened.messages[1].status === 'needs_human' && reopened.messages[1].reviewed_at === null && reopened.state === 'needs_you', reopened.messages[1]);
  check('Reopen: the earlier emails stay as they are', reopened.messages[0] === handled.messages[0]);
  check('Reopen is offered only while nothing waits', reopenChange(needsYou.messages) === null && reopenChange(reopened.messages) === null);
  check('Reopen with nothing handled does nothing', reopenChange([{ id: 'x', status: 'ignored' }]) === null);
  check('Reopen: the list row and the badge come back with it', threadMove(handled, reopening!).after.state === 'needs_you');
}

/** Acting on list rows (the bulk bar and a row's menu): the row, the Needs you count and Undo. */
function listRowMoves() {
  const at = '2026-12-07T10:00:00Z';
  const waits = (row: InboxThreadSummary) => waitsOnYou(rowWaiting(row));
  const needsYou = rowOf(detailOf('r1', [message('m1', 'needs_human', 'needs_human')]));
  // Sorted by the agent, with two suggestions left to add or skip: it waits though it reads handled.
  const suggested = { ...rowOf(detailOf('r2', [message('m2', 'handled', 'task')])), suggestion_count: 2, reviewed: false, place: 'all' } as InboxThreadSummary;
  const done = rowOf(detailOf('r3', [message('m3', 'handled', 'task', { reviewed_at: at })]));
  const list = { ...listOf([needsYou, suggested, done]), waiting: 2 };
  check('rows: a decision and waiting suggestions wait on you; a reviewed thread does not', waits(needsYou) && waits(suggested) && !waits(done));

  const handledMove = rowMove(needsYou, { kind: 'handled', at, by: null });
  const handled = moveThreadInList(list, handledMove, 'all');
  const row = handled.threads.find((t) => t.id === 'r1');
  check('Mark handled from the list: the row reads handled and leaves Needs you at once', row?.state === 'handled' && !row.waits_on_you && handled.waiting === 1, { row, waiting: handled.waiting });
  check('Mark handled again on the server\'s answer changes nothing', moveThreadInList(handled, handledMove, 'all') === handled);
  const undone = moveThreadInList(handled, invertMove(handledMove), 'all');
  check('Undo puts the row and the Needs you count back', undone.threads.find((t) => t.id === 'r1')?.state === 'needs_you' && undone.waiting === 2
    && undone.counts.needs_you === list.counts.needs_you, { waiting: undone.waiting, counts: undone.counts });

  const suggestedMove = rowMove(suggested, { kind: 'handled', at, by: null });
  const reviewed = moveThreadInList(list, suggestedMove, 'all');
  check('Mark handled on waiting suggestions: reviewed, out of Needs you, still in the Inbox', reviewed.waiting === 1 && reviewed.total === 3
    && reviewed.threads.find((t) => t.id === 'r2')?.reviewed === true && !waits(reviewed.threads.find((t) => t.id === 'r2')!), reviewed.threads[1]);
  const badge = { total: 2, urgent: 0, decide: 2, reply: 0 };
  check('and the sidebar badge drops it', moveThreadInAttention(badge, suggestedMove).total === 1 && moveThreadInAttention(moveThreadInAttention(badge, suggestedMove), invertMove(suggestedMove)).total === 2);

  const narrowed = { ...listOf([needsYou]), waiting: 1 };
  const left = moveThreadInList(narrowed, handledMove, 'all', 'needs_you');
  check('a list narrowed to a state drops a row that no longer matches it', left.threads.length === 0 && left.total === 0 && left.waiting === 0, left);
  const sentBack = moveThreadInList(list, rowMove(suggested, { kind: 'send_back', messageId: null }), 'all');
  check('Send back from the list: the row waits on the agent, not on you', sentBack.threads.find((t) => t.id === 'r2')?.state === 'new' && sentBack.waiting === 1, sentBack.waiting);
}

async function questionMoves() {
  const { openQuestionsAfter, decidedQuestionsAfter, decidedView } = await import('../src/lib/needs-you-actions');
  const open = { id: 'q1', status: 'open', kind: 'question', can_answer: true, can_cancel: true } as unknown as QuestionView;
  const other = { ...open, id: 'q2' } as QuestionView;
  const decided = decidedView(open, 'me', { choice: 'yes' });
  const inPlace = openQuestionsAfter([open, other], decided, 'in-place');
  check('decided in place: the question stays where it shows, read as answered (out of every open count)', inPlace[0].status === 'answered' && inPlace.filter((q) => q.status === 'open').length === 1, inPlace);
  check('decided in place, on the server\'s own answer, changes nothing', openQuestionsAfter(inPlace, decided, 'in-place')[0] === inPlace[0]);
  const removed = openQuestionsAfter([open, other], decided, true);
  check('taken off: the question leaves the open list', removed.map((q) => q.id).join() === 'q2', removed);
  const decidedList = decidedQuestionsAfter([], decided);
  check('Decided gets the decision once', decidedList.length === 1 && decidedQuestionsAfter(decidedList, decided).length === 1);
}

function rowChanges() {
  const pending = (id: string) => ({ id, type: 'create_task', state: 'pending' });
  const p1 = { id: 'p1', name: 'Website', source: 'inferred' as const };
  const p2 = { id: 'p2', name: 'Retainer', source: 'address' as const };
  const thread = {
    ...detailOf('t5', [
      message('m1', 'handled', 'task', { reviewed_at: '2026-12-06T10:00:00Z', linked_tasks: [{ task_id: 'k1', relation: 'created', by: 'agent' }], plan: { id: 'plan', items: [pending('i1'), pending('i2'), { id: 'ask', type: 'ask', state: 'pending' }] } } as unknown as Partial<InboxMessage>),
    ]),
    projects: [p1, p2], project: p1,
  } as InboxThreadDetail;
  const row = { ...rowOf(thread), projects: [p1, p2], project: p1, task_count: 1, suggestion_count: 2 } as InboxThreadSummary;
  const list = listOf([row]);

  const skip = threadMove(thread, { kind: 'plan_items', patches: [{ id: 'i1', state: 'dismissed' }] });
  const skipped = patchThreadRow(list, skip);
  check('a skipped suggestion takes one off the row\'s waiting count at once (asks are not counted)', skipped.threads[0].suggestion_count === 1, skipped.threads[0].suggestion_count);
  check('the server\'s answer, already one fewer, is left as it is', patchThreadRow(skipped, skip) === skipped);

  const linked = threadMove(thread, { kind: 'link_task', messageId: null, task: { task_id: 'k2', relation: 'related', by: 'person', title: 'T', status: 'todo', project_id: 'p1', project_name: 'Website' } });
  check('a linked task shows on the row\'s task count', patchThreadRow(list, linked).threads[0].task_count === 2);
  const unlinked = threadMove(thread, { kind: 'unlink_task', taskId: 'k1' });
  check('an unlinked task leaves the thread and the row\'s count', changeThreadDetail(thread, { kind: 'unlink_task', taskId: 'k1' }).messages[0].linked_tasks.length === 0 && patchThreadRow(list, unlinked).threads[0].task_count === 0);

  const confirmed = changeThreadDetail(thread, { kind: 'confirm_project', project: p2 });
  check('a confirmed project ranks first, as the person\'s', confirmed.project?.id === 'p2' && confirmed.projects[0].source === 'person' && confirmed.projects.length === 2, confirmed.projects);
  check('confirming it again changes nothing', changeThreadDetail(confirmed, { kind: 'confirm_project', project: p2 }) === confirmed);
  const onlyP1 = { ...thread, projects: [p1], project: p1 } as InboxThreadDetail;
  const rowP1 = listOf([{ ...row, projects: [p1], project: p1 }]);
  const removed = patchThreadRow(rowP1, threadMove(onlyP1, { kind: 'remove_project', projectId: 'p1' }));
  check('removing the last project leaves the row unfiled and in Unassigned at once', removed.threads[0].project === null && removed.counts.unassigned === rowP1.counts.unassigned + 1, { project: removed.threads[0].project, counts: removed.counts });
}

function agentChangesCheck() {
  const team = [{ id: 'a1', status: 'active', agent_paused_at: null }, { id: 'a2', status: 'active', agent_paused_at: null }] as TeamMember[];
  const paused = teamWithAgent(team, 'a1', { pausedAt: '2026-12-06T10:00:00Z' });
  check('a paused agent\'s card reads paused at once, the others are untouched', !!paused[0].agent_paused_at && paused[1] === team[1]);
  check('the row realtime brings, already paused, is left as it is', teamWithAgent(paused, 'a1', { pausedAt: '2026-12-06T10:00:05Z' }) === paused);
  const retired = teamWithAgent(team, 'a2', { retiredAt: '2026-12-06T10:00:00Z' });
  check('a retired agent reads suspended on its card', retired[1].status === 'suspended');
  const detail = { agent: { id: 'a2', status: 'active', retired_at: null, paused_at: null } } as unknown as AgentDetail;
  const retiredDetail = detailWithAgent(detail, { retiredAt: '2026-12-06T10:00:00Z' });
  check('its profile reads retired', !!retiredDetail.agent.retired_at && retiredDetail.agent.status === 'suspended');
  check('restoring it reads active again', detailWithAgent(retiredDetail, { retiredAt: null }).agent.status === 'active');
  const pendingPause = agentChanges('a2', { pausedAt: '2026-12-06T10:00:00Z' }).find(change => change.applies('agent-detail:a2'))!;
  check('a refused profile stays unavailable even during a pending pause', pendingPause.apply(null, 'agent-detail:a2', false) === null);
  const tree = { agents: [{ id: 'a2', retired_at: null } as AgentTreeNode], max_levels: 3 };
  check('the org chart moves it to Retired', !!treeWithAgent(tree, 'a2', { retiredAt: '2026-12-06T10:00:00Z' }).agents[0].retired_at);
}

/** Review findings: sorted views, screens' own copies after a write, and a second action before the first returns. */
async function reviewFixes() {
  // 1. Send to agent on a notification thread in Updates: it stays an update, so it stays in the Updates view.
  const at = '2026-12-06T10:00:00Z';
  const notification = detailOf('t7', [message('n1', 'handled', 'task', { reviewed_at: at, sorting: { kind: 'notification', topic: null } } as unknown as Partial<InboxMessage>)]);
  const row = rowOf(notification);
  const updates: InboxThreadList = { inboxes: [], threads: [row], total: 1, latest_code: null,
    counts: { ...Object.fromEntries(INBOX_TABS.map((tab) => [tab, 0])), updates: 1, everything: 1 } as InboxTabCounts };
  const sentBack = moveThreadInList(updates, threadMove(notification, { kind: 'send_back', messageId: null }), 'updates');
  check('Updates view: a notification sent back to the agent stays in Updates', sentBack.threads.length === 1 && sentBack.counts.updates === 1, { threads: sentBack.threads.length, counts: sentBack.counts });
  check('Updates view: it never counts as handled in the Inbox, before or after', sentBack.counts.handled === 0 && sentBack.counts.all === 0, sentBack.counts);

  // 2. A committed change lies over a screen's own copy read before its write, never one read after.
  const handle = addOptimistic({ applies: (key) => key === 'own:thread', apply: (data) => ({ ...(data as object), state: 'handled' }) });
  const readBefore = beginSeq();
  handle.commit();
  const readAfter = beginSeq();
  check('a copy read before the write is in still shows the change', (withOptimistic('own:thread', { state: 'new' }, readBefore) as { state: string }).state === 'handled');
  check('a copy read after the write is in shows the server as it is (a new email, a new plan)', (withOptimistic('own:thread', { state: 'needs_you' }, readAfter) as { state: string }).state === 'needs_you');

  // 3. Answer, then Mark handled before the answer returns: the badge drops once, and the row follows to handled.
  const { threadChanges } = await import('../src/lib/communications/inbox-actions');
  const badge = server('inbox-attention', { total: 2, urgent: 0, decide: 2, reply: 0 });
  const loadingBadge = loadRead(badge.read);
  badge.answerAll();
  await loadingBadge;
  const thread = detailOf('t8', [message('q1', 'needs_human', 'needs_human')]);
  const listRead = server<InboxThreadList>('inbox-threads:live:::::', listOf([rowOf(thread)]));
  const loadingList = loadRead(listRead.read);
  listRead.answerAll();
  await loadingList;
  const answer = threadChanges(false, thread, { kind: 'answer', messageId: 'q1', answer: { text: 'Yes', by: null, at } }).map(addOptimistic);
  const handled = threadChanges(false, thread, { kind: 'handled', at, by: null }).map(addOptimistic);
  const shownBadge = peekRead(badge.read) as { total: number };
  const shownRow = (peekRead(listRead.read) as InboxThreadList).threads[0];
  check('two actions on one thread before either returns drop the badge once', shownBadge.total === 1, shownBadge);
  check('and the row reads handled, not stuck at new', shownRow.state === 'handled', shownRow.state);
  [...answer, ...handled].forEach((h) => h.rollback());
}

async function main() {
  await cacheChanges();
  await reviewFixes();
  threadMoves();
  rowChanges();
  listRowMoves();
  agentChangesCheck();
  await questionMoves();
  if (failures.length) {
    console.error(`inbox instant: ${passed} checks passed, ${failures.length} failed:\n - ${failures.join('\n - ')}`);
    process.exit(1);
  }
  console.log(`inbox instant: ${passed} checks passed`);
  process.exit(0);
}

void main();
