import type { InboxAnswer, InboxLinkedTask, InboxMessage, InboxPlanItem, InboxTab, InboxThreadDetail, InboxThreadList, InboxThreadSummary, ThreadProject, ThreadState } from './inbox-types';
import { INBOX_TABS } from './inbox-types';
import { attentionLevel, draftWaiting, threadFlags, threadInTab, type InboxAttention, type MessageState, type ThreadFlags } from './inbox-view';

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
  /** Mark handled: what waited on the agent or a person is handled, and every email counts as reviewed. */
  | { kind: 'handled'; at: string; by: { id: string; name: string } | null }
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

/** One suggestion as it reads after an action, merged over the item. */
export type PlanItemPatch = Partial<InboxPlanItem> & { id: string };

/** The thread with these items changed, wherever they show (each email's plan, and the plan it replaced). */
export function patchThreadItems(detail: InboxThreadDetail, patches: readonly PlanItemPatch[]): InboxThreadDetail {
  if (!patches.length) return detail;
  const byId = new Map(patches.map((p) => [p.id, p] as const));
  let changed = false;
  const patchItems = (items: InboxPlanItem[]) => items.map((item) => {
    const next = byId.get(item.id);
    if (!next) return item;
    changed = true;
    return { ...item, ...next };
  });
  const messages = detail.messages.map((message) => {
    if (!message.plan) return message;
    const plan = { ...message.plan, items: patchItems(message.plan.items), ...(message.plan.earlier ? { earlier: { ...message.plan.earlier, items: patchItems(message.plan.earlier.items) } } : {}) };
    return { ...message, plan };
  });
  return changed ? { ...detail, messages } : detail;
}

/** What a list row shows of a thread besides its state: its projects, linked tasks and waiting suggestions. */
export interface ThreadFacts {
  projects: ThreadProject[];
  task_count: number;
  suggestion_count: number;
}

/** A suggestion still waiting for a person to add or skip, as the server counts them. */
const waitingSuggestion = (item: InboxPlanItem) =>
  (item.state === 'pending' || item.state === 'accepting') && item.type !== 'ask' && item.type !== 'reply_owed';

export function threadFacts(detail: InboxThreadDetail): ThreadFacts {
  return {
    projects: detail.projects,
    task_count: new Set(detail.messages.flatMap((m) => m.linked_tasks.map((t) => t.task_id))).size,
    suggestion_count: detail.messages.reduce((total, m) => total + (m.plan?.items ?? []).filter(waitingSuggestion).length, 0),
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
  };
}

/** Which sorted view an open thread reads as, by the server's rule (a written draft waiting keeps it in the Inbox). */
export function detailSorting(detail: Pick<InboxThreadDetail, 'messages' | 'reply_draft'>): ThreadSorting {
  const draftReady = draftWaiting(detail.reply_draft ? [detail.reply_draft] : [], detail.messages.map((m) => ({
    received_at: m.received_at, reviewed_at: m.reviewed_at, reviewed_by_person: !!m.reviewed_by,
  })));
  const flags = threadFlags(detail.messages.map(messageState), { draft_ready: draftReady });
  return { update: flags.update, fyi: flags.fyi, code: flags.code };
}

const faceOf = (flags: Pick<ThreadFlags, keyof ThreadFace>): ThreadFace => ({
  state: flags.state, needs_you: flags.needs_you, needs_reply: flags.needs_reply, has_new: flags.has_new, urgent: flags.urgent,
});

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

/** The open thread as it reads once the change is made. */
export function changeThreadDetail(detail: InboxThreadDetail, change: ThreadChange): InboxThreadDetail {
  switch (change.kind) {
    case 'plan_items': return patchThreadItems(detail, change.patches);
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
  let changed = false;
  const target = change.kind === 'send_back' ? sendBackTarget(detail.messages, change.messageId) : change.kind === 'answer' ? change.messageId : null;
  const messages = detail.messages.map((message) => {
    let next = message;
    if (change.kind === 'handled') {
      if (next.status === 'new' || next.status === 'needs_human') next = { ...next, status: 'handled' };
      if (next.status === 'handled' && !next.reviewed_at) next = { ...next, reviewed_at: change.at, reviewed_by: change.by };
    } else if (message.id === target) {
      if (change.kind === 'answer' && !next.answer) next = { ...next, answer: change.answer };
      if (next.status !== 'new') next = { ...next, status: 'new', reviewed_at: null, reviewed_by: null };
    }
    if (next !== message) changed = true;
    return next;
  });
  if (!changed) return detail;
  const face = detailFace({ messages });
  return { ...detail, messages, state: face.state, urgent: face.urgent };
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
export function moveThreadInList(list: InboxThreadList, move: ThreadMove, tab: InboxTab | null): InboxThreadList {
  const index = list.threads.findIndex((row) => row.id === move.threadId);
  if (index < 0) return list;
  const row = list.threads[index];
  if (!sameFace(rowFace(row), move.before) || sameFace(move.before, move.after)) return list;
  const projectId = row.project?.id ?? null;
  const before = rowFlags(row, move.before, move.sorting?.before);
  const after = rowFlags(row, move.after, move.sorting?.after);
  const counts = { ...list.counts };
  for (const key of INBOX_TABS) {
    const delta = Number(threadInTab(after, projectId, key)) - Number(threadInTab(before, projectId, key));
    if (delta) counts[key] = Math.max(0, (counts[key] ?? 0) + delta);
  }
  const moved: InboxThreadSummary = { ...row, ...move.after };
  const stays = !tab || threadInTab(after, projectId, tab);
  const threads = stays ? list.threads.map((t, i) => (i === index ? moved : t)) : list.threads.filter((_, i) => i !== index);
  return { ...list, threads, counts, total: stays ? list.total : Math.max(0, list.total - 1) };
}

/** The sidebar badge with the thread moved. Only for a count loaded before the change: a later one already holds it. */
export function moveThreadInAttention(attention: InboxAttention, move: ThreadMove): InboxAttention {
  const was = attentionLevel(rowFlagsOfFace(move.before));
  const now = attentionLevel(rowFlagsOfFace(move.after));
  if (was === now) return attention;
  const next = { ...attention };
  if (was) { next.total = Math.max(0, next.total - 1); next[was] = Math.max(0, next[was] - 1); }
  if (now) { next.total++; next[now]++; }
  return next;
}

function rowFlagsOfFace(face: ThreadFace): ThreadFlags {
  return { ...face, untrusted: false, standing: 'verified', update: false, fyi: false, code: false, draft_ready: false };
}
