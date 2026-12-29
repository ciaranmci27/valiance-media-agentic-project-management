import type { InboxAnswer, InboxFilter, InboxLinkedTask, InboxMessage, InboxPlan, InboxPlanItem, InboxReplyPoint, InboxTab, InboxThreadDetail, InboxThreadList, InboxThreadSummary, ThreadHandledUndo, ThreadProject, ThreadRepliedResult, ThreadState } from './inbox-types';
import { INBOX_TABS, isAgentChoice } from './inbox-types';
import { PROJECT_ITEM_TYPES, TASK_ITEM_TYPES } from './project-change';
import { openQuestion, openReplies, plansOf, waitingLines } from './live-plan';
import { attentionLevel, draftWaiting, messagesNeedingReply, threadFlags, threadInTab, waitingOf, waitsOnYou, type InboxAttention, type MessageState, type ThreadExtras, type ThreadFlags, type WaitingThread } from './inbox-view';

/**
 * What an action on a thread does to it, worked out in the browser the
 * moment it is taken, by the same rules the server reads a thread with
 * (inbox-view.ts). The Inbox lays it over every read it touches (the list
 * and its counts, the sidebar badge, the open thread) until the server's
 * answer holds it. Pure, so it is tested without a browser.
 *
 * Every function here is idempotent: given a read that already shows the
 * change (the server's answer, a realtime refresh), it changes nothing.
 */

export type ThreadChange =
  /** Done: what waited on the agent or a person is handled, every email counts as reviewed, and suggestions and replies owed are set aside. */
  | { kind: 'handled'; at: string; by: Person }
  /** Done taken back with its receipt: each email goes back to its status, unreviewed again where it was, and what it set aside waits again. */
  | ({ kind: 'handled_undo' } & Pick<ThreadHandledUndo, 'messages' | 'suggestions' | 'reply_points'>)
  /** Approved: each line as it reads after, and the conversation is done when nothing else waits. */
  | { kind: 'approve'; patches: readonly PlanItemPatch[]; at: string; by: Person }
  /** "I replied": nobody waits for an answer any more, and the conversation is done when nothing else waits. */
  | { kind: 'replied'; at: string; by: Person }
  /** "I replied" taken back with its receipt. */
  | { kind: 'replied_undo'; undo: ThreadRepliedResult['undo'] }
  /** Another project in place of the one shown first: the waiting plan follows it. */
  | { kind: 'change_project'; project: ThreadProject }
  /** That taken back: the projects and the suggestions as they were (projectChangeUndo). */
  | { kind: 'change_project_undo'; projects: readonly ThreadProject[]; patches: readonly PlanItemPatch[] }
  /** Back to the agent (Send back, Move to the Inbox): the email (the newest by default) is New again. */
  | { kind: 'send_back'; messageId: string | null }
  /** The agent's question answered: the email goes back to the agent with the answer. */
  | { kind: 'answer'; messageId: string; answer: InboxAnswer }
  /** Suggestions added, skipped, undone or restored: each item as it reads after (optimisticPlanItem). */
  | { kind: 'plan_items'; patches: readonly PlanItemPatch[] }
  /** A project the agent chose, confirmed by a person: it ranks first, as theirs. */
  | { kind: 'confirm_project'; project: ThreadProject }
  /** A project taken off the thread. */
  | { kind: 'remove_project'; projectId: string }
  /** A task linked by a person, on the email named (the newest by default). */
  | { kind: 'link_task'; task: InboxLinkedTask; messageId: string | null }
  /** A task unlinked from every email of the thread. */
  | { kind: 'unlink_task'; taskId: string };

type Person = { id: string; name: string } | null;
/** An email as the server marks it once a person said they answered it. */
type Replied = { replied_at?: string | null };

/** One suggestion as it reads after an action, merged over the item. */
export type PlanItemPatch = Partial<InboxPlanItem> & { id: string };

/** The thread with each of its suggestions put through `change`, wherever it shows (each email's plan, and the ones it replaced). */
function changeItems(detail: InboxThreadDetail, change: (item: InboxPlanItem) => InboxPlanItem): InboxThreadDetail {
  const inPlan = (plan: InboxPlan): InboxPlan => {
    const items = plan.items.map(change);
    const earlier = plan.earlier ? inPlan(plan.earlier) : plan.earlier;
    return earlier === plan.earlier && items.every((item, i) => item === plan.items[i]) ? plan : { ...plan, items, ...(earlier ? { earlier } : {}) };
  };
  const messages = detail.messages.map((message) => {
    const plan = message.plan ? inPlan(message.plan) : message.plan;
    return plan === message.plan ? message : { ...message, plan };
  });
  return messages.every((message, i) => message === detail.messages[i]) ? detail : { ...detail, messages };
}

/** The thread with these items changed, wherever they show. */
export function patchThreadItems(detail: InboxThreadDetail, patches: readonly PlanItemPatch[]): InboxThreadDetail {
  if (!patches.length) return detail;
  const byId = new Map(patches.map((p) => [p.id, p] as const));
  return changeItems(detail, (item) => {
    const next = byId.get(item.id);
    return next && Object.entries(next).some(([key, value]) => item[key as keyof InboxPlanItem] !== value) ? { ...item, ...next } : item;
  });
}

/** What a list row shows of a thread besides its state: its projects, linked tasks and waiting suggestions. */
export interface ThreadFacts {
  projects: ThreadProject[];
  task_count: number;
  suggestion_count: number;
}

export function threadFacts(detail: InboxThreadDetail): ThreadFacts {
  return {
    projects: detail.projects,
    task_count: new Set(detail.messages.flatMap((m) => m.linked_tasks.map((t) => t.task_id))).size,
    suggestion_count: waitingLines(detail.messages).length,
  };
}

const projectIds = (projects: readonly { id: string }[]) => projects.map((p) => p.id).join(',');

/** The fields of a thread that its state decides: what lists, chips and badges show. */
export interface ThreadFace {
  state: ThreadState;
  needs_you: boolean;
  needs_reply: boolean;
  has_new: boolean;
  urgent: boolean;
}

/** A thread's move from one face to another: what lists and badges need to follow it. */
export interface ThreadMove {
  threadId: string;
  before: ThreadFace;
  after: ThreadFace;
  /** The row's other facts before and after, when the change touches them. */
  facts?: { before: ThreadFacts; after: ThreadFacts };
  /** Which sorted view it reads as (Updates, FYI, Codes) before and after: a row the list cannot tell. */
  sorting?: { before: ThreadSorting; after: ThreadSorting };
  /** How the one waiting rule (waitsOnYou) reads it before and after: the Needs you group, bold rows and the badge. */
  waiting?: { before: WaitingThread; after: WaitingThread };
  /** What its row's pill reads from besides that. */
  shown?: { before: ThreadShown; after: ThreadShown };
}

/** What a row says of a thread that waits: how much there is to approve, the agent's question, what they asked, and mail nobody read. */
export type ThreadShown = Pick<InboxThreadSummary, 'suggestion_count' | 'question' | 'asked' | 'unread'>;

function detailShown(detail: InboxThreadDetail): ThreadShown {
  const asked = openReplies(detail.messages)[0];
  return {
    suggestion_count: waitingLines(detail.messages).length,
    question: !!openQuestion(detail.messages),
    asked: asked ? { who: asked.who, what: asked.what } : null,
    unread: detail.messages.some((message) => message.status === 'new') ? detail.unread ?? null : null,
  };
}

/** The sorted views a thread can read as, which its list row does not show. */
export type ThreadSorting = Pick<ThreadFlags, 'update' | 'fyi' | 'code'>;

const NOT_SORTED: ThreadSorting = { update: false, fyi: false, code: false };

function messageState(message: InboxMessage): MessageState {
  return {
    status: message.status,
    reviewed_at: message.reviewed_at,
    outcome: message.triage?.outcome ?? null,
    urgent: message.triage?.urgent ?? false,
    trust: message.trust.level,
    kind: message.sorting?.kind ?? null,
    topic: message.sorting?.topic ?? null,
    category: message.triage?.category ?? null,
    // The thread shows each email's latest triage only: one read as work counts as ever work.
    ever_work: message.triage?.category === 'work',
    replied_at: (message as Replied).replied_at,
    ...(message.plan ? { reply_open: openReplies([message]).length > 0 } : {}),
  };
}

/** What an open thread holds beyond its emails. */
function extrasOf(detail: Pick<InboxThreadDetail, 'messages' | 'reply_draft'>): ThreadExtras {
  return {
    draft_ready: draftWaiting(detail.reply_draft ? [detail.reply_draft] : [], detail.messages.map((m) => ({
      received_at: m.received_at, reviewed_at: m.reviewed_at, reviewed_by_person: !!m.reviewed_by,
    }))),
  };
}

/** Which sorted view an open thread reads as, by the server's rule (a written draft waiting keeps it in the Inbox). */
export function detailSorting(detail: Pick<InboxThreadDetail, 'messages' | 'reply_draft'>): ThreadSorting {
  const flags = threadFlags(detail.messages.map(messageState), extrasOf(detail));
  return { update: flags.update, fyi: flags.fyi, code: flags.code };
}

const faceOf = (flags: Pick<ThreadFlags, keyof ThreadFace>): ThreadFace => ({
  state: flags.state, needs_you: flags.needs_you, needs_reply: flags.needs_reply, has_new: flags.has_new, urgent: flags.urgent,
});

/** How the waiting rule reads an open thread: its emails, its draft, waiting suggestions, and a project its reader may confirm. */
export function detailWaiting(detail: InboxThreadDetail): WaitingThread {
  const flags = threadFlags(detail.messages.map(messageState), extrasOf(detail));
  return waitingOf(flags, {
    suggestion_count: waitingLines(detail.messages).length,
    confirm_project: detail.can_triage !== false && isAgentChoice(detail.projects[0]?.source ?? detail.project?.source),
    unread: flags.has_new && !!detail.unread,
  });
}

/** How the waiting rule reads a list row. */
export function rowWaiting(row: InboxThreadSummary): WaitingThread {
  return {
    state: row.state,
    needs_you: row.needs_you,
    needs_reply: row.needs_reply,
    draft_ready: row.draft_ready,
    urgent: row.urgent,
    suggestion_count: row.suggestion_count,
    confirm_project: !!row.confirm_project,
    reviewed: !!row.reviewed,
    in_inbox: (row.place ?? 'all') === 'all',
    unread: !!row.unread,
  };
}

/** How an open thread reads, from its emails. */
export function detailFace(detail: Pick<InboxThreadDetail, 'messages'>): ThreadFace {
  return faceOf(threadFlags(detail.messages.map(messageState)));
}

const sameFace = (a: ThreadFace, b: ThreadFace) =>
  a.state === b.state && a.needs_you === b.needs_you && a.needs_reply === b.needs_reply && a.has_new === b.has_new && a.urgent === b.urgent;

/** The email a send-back acts on: the one named, else the newest (messages are oldest first). */
function sendBackTarget(messages: readonly InboxMessage[], messageId: string | null): string | null {
  return messageId ?? messages[messages.length - 1]?.id ?? null;
}

/**
 * Reopen a handled thread (no receipt): its newest handled email waits on a
 * person again, unreviewed, as the server's reopenThread does. Null while
 * something already waits, or when nothing is handled. Messages oldest first.
 */
export function reopenChange(messages: readonly Pick<InboxMessage, 'id' | 'status'>[]): Extract<ThreadChange, { kind: 'handled_undo' }> | null {
  if (messages.some((message) => message.status === 'new' || message.status === 'needs_human')) return null;
  const target = [...messages].reverse().find((message) => message.status === 'handled');
  return target ? { kind: 'handled_undo', messages: [{ id: target.id, status: 'needs_human', unreviewed: true }] } : null;
}

/** The thread with every email put through `change`, and the state its emails now add up to. */
function changeMessages(detail: InboxThreadDetail, change: (message: InboxMessage) => InboxMessage): InboxThreadDetail {
  const messages = detail.messages.map(change);
  if (messages.every((message, i) => message === detail.messages[i])) return detail;
  const face = detailFace({ messages });
  return { ...detail, messages, state: face.state, urgent: face.urgent };
}

/** The replies owed that `which` picks, moved to a state. */
function settlePoints(message: InboxMessage, which: (point: InboxReplyPoint) => boolean, state: InboxReplyPoint['state']): InboxMessage {
  if (!message.reply_points?.some((point) => point.state !== state && which(point))) return message;
  return { ...message, reply_points: message.reply_points.map((point) => (point.state !== state && which(point) ? { ...point, state } : point)) };
}

const isOpen = (point: InboxReplyPoint) => point.state === 'open';

/** Done, as markThreadHandled leaves the thread: the emails handled and reviewed, what waited set aside. */
function finished(detail: InboxThreadDetail, at: string, by: Person): InboxThreadDetail {
  const left = changeItems(detail, (item) => (item.state === 'pending' ? { ...item, state: 'dismissed' } : item));
  return changeMessages(left, (message) => {
    let next = settlePoints(message, isOpen, 'resolved');
    if (next.status === 'new' || next.status === 'needs_human') next = { ...next, status: 'handled' };
    if (next.status === 'handled' && !next.reviewed_at) next = { ...next, reviewed_at: at, reviewed_by: by };
    return next;
  });
}

/** The same when nothing in it waits for anyone any more: no suggestion, question, reply owed or unread email. */
function finishedIfSettled(detail: InboxThreadDetail, at: string, by: Person): InboxThreadDetail {
  const waits = waitingLines(detail.messages).length > 0 || !!openQuestion(detail.messages)
    || messagesNeedingReply(detail.messages.map(messageState)).length > 0 || detail.messages.some((message) => message.status === 'new');
  return waits ? detail : finished(detail, at, by);
}

const holdsPlan = (message: InboxMessage) => plansOf(message.plan).some((plan) => plan.items.some((item) => item.state === 'pending' || item.state === 'accepting'));

/**
 * Approving or skipping a plan's lines, or moving it to another project, settles an email only
 * its suggestions held, unless the agent asked something on it; taken back,
 * it needs a person again (the server's settleMessages).
 */
function followPlan(before: InboxThreadDetail, after: InboxThreadDetail): InboxThreadDetail {
  if (before === after) return after;
  const held = new Set(before.messages.filter(holdsPlan).map((message) => message.id));
  return changeMessages(after, (message) => {
    const holds = holdsPlan(message);
    if (held.has(message.id) === holds) return message;
    if (holds) return message.status === 'handled' ? { ...message, status: 'needs_human', reviewed_at: null, reviewed_by: null } : message;
    return message.status === 'needs_human' && !openQuestion([message]) ? { ...message, status: 'handled' } : message;
  });
}

/** What a plan line waits to make on a project: these follow the conversation to another one. */
const FOLLOWS_PROJECT: ReadonlySet<string> = new Set(PROJECT_ITEM_TYPES);
const ON_A_TASK: ReadonlySet<string> = new Set(TASK_ITEM_TYPES);

/** A waiting suggestion after its conversation moved from one project to another: it goes along, or lapses when it is about a task there. */
function movedItem(item: InboxPlanItem, from: string, to: ThreadProject): InboxPlanItem {
  if (item.state !== 'pending' || item.project_id !== from) return item;
  if (ON_A_TASK.has(item.type)) return { ...item, state: 'expired' };
  if (!FOLLOWS_PROJECT.has(item.type)) return item;
  const { under_task: _parent, section: _section, ...rest } = item;
  return { ...rest, project_id: to.id, project_name: to.name };
}

/** What puts a changed project back: the thread as it showed before. */
export function projectChangeUndo(before: InboxThreadDetail): Extract<ThreadChange, { kind: 'change_project_undo' }> {
  return {
    kind: 'change_project_undo',
    projects: before.projects,
    patches: before.messages.flatMap((message) => plansOf(message.plan)).flatMap((plan) => plan.items).filter((item) => item.state === 'pending'),
  };
}

/** The open thread as it reads once the change is made. */
export function changeThreadDetail(detail: InboxThreadDetail, change: ThreadChange): InboxThreadDetail {
  switch (change.kind) {
    case 'plan_items': return followPlan(detail, patchThreadItems(detail, change.patches));
    case 'approve': return finishedIfSettled(followPlan(detail, patchThreadItems(detail, change.patches)), change.at, change.by);
    case 'handled': return finished(detail, change.at, change.by);
    case 'handled_undo': {
      const back = new Set(change.suggestions);
      const points = new Set(change.reply_points);
      const restored = back.size ? changeItems(detail, (item) => (back.has(item.id) && item.state === 'dismissed' ? { ...item, state: 'pending' } : item)) : detail;
      return changeMessages(restored, (message) => {
        let next = settlePoints(message, (point) => points.has(point.id) && point.state === 'resolved', 'open');
        // Only an email still as Done left it goes back (the server's rule too).
        const was = change.messages.find((m) => m.id === message.id);
        if (was && next.status === 'handled') {
          if (was.status !== 'handled') next = { ...next, status: was.status };
          if (was.unreviewed && next.reviewed_at) next = { ...next, reviewed_at: null, reviewed_by: null };
        }
        return next;
      });
    }
    case 'replied': {
      const drafted = detail.reply_draft?.status === 'ready' && !detail.reply_draft.copied_at ? { ...detail, reply_draft: { ...detail.reply_draft, copied_at: change.at } } : detail;
      const replied = changeMessages(drafted, (message) => {
        const next = settlePoints(message, (point) => isOpen(point) && !point.to_agent, 'resolved');
        return (next as Replied).replied_at ? next : { ...next, replied_at: change.at };
      });
      return finishedIfSettled(replied, change.at, change.by);
    }
    case 'replied_undo': {
      const { undo } = change;
      const back = undo.handled ? changeThreadDetail(detail, { kind: 'handled_undo', ...undo.handled }) : detail;
      const points = new Set(undo.reply_points);
      return changeMessages(back, (message) => {
        const next = settlePoints(message, (point) => points.has(point.id) && point.state === 'resolved', 'open');
        return undo.messages.includes(message.id) && (next as Replied).replied_at ? { ...next, replied_at: null } : next;
      });
    }
    case 'change_project': {
      const from = detail.projects[0];
      const to = { ...change.project, source: 'person' as const };
      if (from?.id === to.id) return from.source === 'person' ? detail : changeThreadDetail(detail, { kind: 'confirm_project', project: to });
      const projects = [to, ...detail.projects.slice(1).filter((project) => project.id !== to.id)];
      return { ...(from ? followPlan(detail, changeItems(detail, (item) => movedItem(item, from.id, to))) : detail), projects, project: to };
    }
    case 'change_project_undo': {
      const same = detail.projects.length === change.projects.length && detail.projects.every((project, i) => project.id === change.projects[i].id && project.source === change.projects[i].source);
      const back = followPlan(detail, patchThreadItems(detail, change.patches));
      return same ? back : { ...back, projects: [...change.projects], project: change.projects[0] ?? null };
    }
    case 'confirm_project': {
      const first = detail.projects[0];
      if (first?.id === change.project.id && first.source === 'person') return detail;
      const projects = [{ ...change.project, source: 'person' as const }, ...detail.projects.filter((p) => p.id !== change.project.id)];
      return { ...detail, projects, project: projects[0] };
    }
    case 'remove_project': {
      if (!detail.projects.some((p) => p.id === change.projectId)) return detail;
      const projects = detail.projects.filter((p) => p.id !== change.projectId);
      return { ...detail, projects, project: projects[0] ?? null };
    }
    case 'link_task': {
      if (detail.messages.some((m) => m.linked_tasks.some((t) => t.task_id === change.task.task_id))) return detail;
      const target = change.messageId ?? detail.messages[detail.messages.length - 1]?.id;
      return { ...detail, messages: detail.messages.map((m) => (m.id === target ? { ...m, linked_tasks: [...m.linked_tasks, change.task] } : m)) };
    }
    case 'unlink_task': {
      if (!detail.messages.some((m) => m.linked_tasks.some((t) => t.task_id === change.taskId))) return detail;
      return { ...detail, messages: detail.messages.map((m) => (m.linked_tasks.some((t) => t.task_id === change.taskId) ? { ...m, linked_tasks: m.linked_tasks.filter((t) => t.task_id !== change.taskId) } : m)) };
    }
    default: break;
  }
  const target = change.kind === 'send_back' ? sendBackTarget(detail.messages, change.messageId) : change.kind === 'answer' ? change.messageId : null;
  return changeMessages(detail, (message) => {
    if (message.id !== target) return message;
    let next = message;
    if (change.kind === 'answer' && !next.answer) next = { ...next, answer: change.answer };
    if (next.status !== 'new') next = { ...next, status: 'new', reviewed_at: null, reviewed_by: null };
    return next;
  });
}

/** How the thread moves, read from the open thread before the change. */
export function threadMove(detail: InboxThreadDetail, change: ThreadChange): ThreadMove {
  const after = changeThreadDetail(detail, change);
  return {
    threadId: detail.id,
    before: detailFace(detail),
    after: detailFace(after),
    facts: { before: threadFacts(detail), after: threadFacts(after) },
    sorting: { before: detailSorting(detail), after: detailSorting(after) },
    waiting: { before: detailWaiting(detail), after: detailWaiting(after) },
    shown: { before: detailShown(detail), after: detailShown(after) },
  };
}

/** A change a list row can make on its own (Mark handled, Send back), without the open thread. */
export type RowChange = Extract<ThreadChange, { kind: 'handled' } | { kind: 'send_back' }>;

/**
 * How a thread moves when acted on from its list row: the row holds its
 * state but not its emails, so the move is read the way the server would
 * leave it. Done settles everything that waited (suggestions and replies
 * owed are set aside, a ready draft too: a person marked it done after it was
 * written); Send back puts the newest email back to the agent, New. A realtime refresh corrects any
 * detail the row could not know.
 */
export function rowMove(row: InboxThreadSummary, change: RowChange): ThreadMove {
  const before = rowFace(row);
  const waitingBefore = rowWaiting(row);
  const after: ThreadFace = change.kind === 'handled'
    ? { state: row.state === 'ignored' ? 'ignored' : 'handled', needs_you: false, needs_reply: false, has_new: false, urgent: false }
    : { state: 'new', needs_you: false, needs_reply: false, has_new: true, urgent: false };
  const shown: ThreadShown = { suggestion_count: row.suggestion_count, question: row.question, asked: row.asked, unread: row.unread };
  const done = change.kind === 'handled';
  return {
    threadId: row.id,
    before,
    after,
    waiting: {
      before: waitingBefore,
      after: { ...waitingBefore, ...after, draft_ready: done ? false : row.draft_ready, reviewed: done, unread: false, ...(done ? { suggestion_count: 0 } : {}) },
    },
    shown: { before: shown, after: { ...shown, question: false, unread: null, ...(done ? { suggestion_count: 0, asked: null } : {}) } },
  };
}

/** The same move backwards: what Undo lays over the lists until the server answers. */
export function invertMove(move: ThreadMove): ThreadMove {
  return {
    threadId: move.threadId,
    before: move.after,
    after: move.before,
    ...(move.waiting ? { waiting: { before: move.waiting.after, after: move.waiting.before } } : {}),
    ...(move.sorting ? { sorting: { before: move.sorting.after, after: move.sorting.before } } : {}),
    ...(move.shown ? { shown: { before: move.shown.after, after: move.shown.before } } : {}),
  };
}

/**
 * A list with the thread's row showing its new projects, linked task count
 * and waiting suggestion count. Each one changes only while the row still
 * shows what it showed before the action (the server's answer, which holds
 * it, is left alone). A thread losing its last project joins Unassigned.
 */
export function patchThreadRow(list: InboxThreadList, move: ThreadMove): InboxThreadList {
  const facts = move.facts;
  if (!facts) return list;
  const index = list.threads.findIndex((row) => row.id === move.threadId);
  if (index < 0) return list;
  const row = list.threads[index];
  let next: InboxThreadSummary = row;
  const counts = { ...list.counts };
  if (projectIds(facts.before.projects) !== projectIds(facts.after.projects) && projectIds(row.projects) === projectIds(facts.before.projects)) {
    // A row keeps its own project shape (the list's ThreadProject has no address).
    const projects = facts.after.projects.map(({ id, name, source }) => ({ id, name, source }));
    next = { ...next, projects, project: projects[0] ?? null };
    const flags = rowFlags(row, rowFace(row), move.sorting?.before);
    for (const key of INBOX_TABS) {
      const delta = Number(threadInTab(flags, next.project?.id ?? null, key)) - Number(threadInTab(flags, row.project?.id ?? null, key));
      if (delta) counts[key] = Math.max(0, (counts[key] ?? 0) + delta);
    }
  }
  for (const field of ['task_count', 'suggestion_count'] as const) {
    if (facts.before[field] !== facts.after[field] && row[field] === facts.before[field]) next = { ...next, [field]: facts.after[field] };
  }
  if (next === row) return list;
  return { ...list, counts, threads: list.threads.map((t, i) => (i === index ? next : t)) };
}

/** A list row's flags: its state from the face, its sorted views from the thread (the row does not show them). */
function rowFlags(row: InboxThreadSummary, face: ThreadFace, sorting: ThreadSorting = NOT_SORTED): ThreadFlags {
  return {
    ...face,
    ...sorting,
    untrusted: row.untrusted,
    standing: row.standing ?? (row.untrusted ? 'unverified' : 'verified'),
    draft_ready: row.draft_ready,
    reviewed: !!row.reviewed,
    meeting: row.channel === 'meeting',
    has_files: row.attachment_count > 0,
  };
}

const rowFace = (row: InboxThreadSummary): ThreadFace => ({
  state: row.state, needs_you: row.needs_you, needs_reply: row.needs_reply, has_new: row.has_new, urgent: row.urgent,
});

/**
 * A list (one view's first page, or a screen's own longer copy) with the
 * thread moved: its row shows the new state, leaves a view it no longer
 * belongs in, and every view's count follows. A row that is not in the list,
 * or no longer reads as it did before the change, is left alone.
 */
export function moveThreadInList(list: InboxThreadList, move: ThreadMove, tab: InboxTab | null, state: InboxFilter | null = null): InboxThreadList {
  const index = list.threads.findIndex((row) => row.id === move.threadId);
  if (index < 0) return list;
  const row = list.threads[index];
  const wasWaiting = waitsOnYou(rowWaiting(row));
  const waitingNow = move.waiting ? waitsOnYou(move.waiting.after) : wasWaiting;
  const faceMoves = !sameFace(move.before, move.after);
  // Only a row that still reads as it did before the change moves (the server's answer, which holds it, is left alone).
  if (!sameFace(rowFace(row), move.before) || (!faceMoves && wasWaiting === waitingNow)) return list;
  const projectId = row.project?.id ?? null;
  const draftAfter = move.waiting?.after.draft_ready ?? row.draft_ready;
  const before = rowFlags(row, move.before, move.sorting?.before);
  const after = { ...rowFlags(row, move.after, move.sorting?.after), draft_ready: draftAfter };
  const counts = { ...list.counts };
  for (const key of INBOX_TABS) {
    const delta = Number(threadInTab(after, projectId, key)) - Number(threadInTab(before, projectId, key));
    if (delta) counts[key] = Math.max(0, (counts[key] ?? 0) + delta);
  }
  const moved: InboxThreadSummary = {
    ...row,
    ...move.after,
    ...move.shown?.after,
    draft_ready: draftAfter,
    ...(move.waiting ? { confirm_project: move.waiting.after.confirm_project, reviewed: move.waiting.after.reviewed, waits_on_you: waitingNow } : {}),
  };
  const stays = (!tab || threadInTab(after, projectId, tab)) && (!state || threadInTab(after, projectId, state));
  const threads = stays ? list.threads.map((t, i) => (i === index ? moved : t)) : list.threads.filter((_, i) => i !== index);
  const waiting = list.waiting === undefined ? undefined
    : Math.max(0, list.waiting - Number(wasWaiting) + Number(stays && waitingNow));
  return { ...list, threads, counts, total: stays ? list.total : Math.max(0, list.total - 1), ...(waiting === undefined ? {} : { waiting }) };
}

/** The sidebar badge with the thread moved. Only for a count loaded before the change: a later one already holds it. */
export function moveThreadInAttention(attention: InboxAttention, move: ThreadMove): InboxAttention {
  const was = attentionLevel(move.waiting?.before ?? waitingOfFace(move.before));
  const now = attentionLevel(move.waiting?.after ?? waitingOfFace(move.after));
  if (was === now) return attention;
  const next = { ...attention };
  if (was) { next.total = Math.max(0, next.total - 1); next[was] = Math.max(0, next[was] - 1); }
  if (now) { next.total++; next[now]++; }
  return next;
}

function waitingOfFace(face: ThreadFace): WaitingThread {
  return { ...face, draft_ready: false, suggestion_count: 0, confirm_project: false, reviewed: false, in_inbox: true };
}
