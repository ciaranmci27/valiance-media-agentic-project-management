'use client';

import { configuredRelay } from './email/relay';
import { demoInbox, demoInboxSettings } from './inbox-demo';
import type {
  AgentWorkUndo, ClientEmailDomain, InboxPlanItem, ClientSenderAddress, ClientSenderAddressList, InboxReplyDraft, MeetingAddAllResult, MeetingDismissResult, MeetingDismissUndo, InboxSettings, InboxSettingsInput, InboxSettingsList, InboxTab, InboxThreadDetail, InboxThreadList,
  InboxMemberList, InboxMemberRole, InboxMembershipList, MxStatus, MyInboxInput, MyInboxList, PersonalInboxHealth, SetThreadProjectRequest, SetThreadProjectResult,
  OwnDomain, TaskSourceEmails, YourAddress, YourAddressInput, YourAddressList, YourAddressPatchInput,
  InboxFilter, ThreadHandledResult, ThreadHandledUndo, ApprovePlanRequest, ApprovePlanResult, ApprovePlanUndo, PlanChangeReceipt, StartedWork, ThreadProjectChange, ThreadRepliedResult,
} from './inbox-types';
import { INBOX_TABLES, INBOX_UPDATED_EVENT } from './inbox-types';
import { invalidateTables, peekRead, setReadData, type Read } from '@/lib/query-cache';
import { enqueue, findWaiting, cancel, registerOutboxKind, type OutboxEntry, type OutboxOutcome } from '@/lib/action-outbox';
import type { InboxAttention } from './inbox-view';
import type { InboxSenderRule } from './inbox-rules';
import { patchThreadItems, type PlanItemPatch } from './inbox-optimistic';

/**
 * The browser side of the Inbox: session routes in the app, in-memory
 * fixtures in demo mode. Every call resolves to the route's `data` or throws
 * with its `error` message.
 */

import { OFFLINE_MESSAGE } from '@/lib/agent-workspace';
export { OFFLINE_MESSAGE };

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      cache: 'no-store',
      ...init,
      headers: init?.body ? { 'Content-Type': 'application/json', ...init.headers } : init?.headers,
    });
  } catch (error) {
    // An abort is the caller's own doing; anything else never reached the server.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new Error(OFFLINE_MESSAGE);
  }
  const payload = await response.json().catch(() => ({}));
  // The status rides along, so a caller can tell "not yours to read" (403) from a passing failure.
  if (!response.ok) throw Object.assign(new Error(payload.error || 'Request failed'), { status: response.status });
  return payload.data as T;
}

const post = <T,>(path: string, body: unknown = {}) => call<T>(path, { method: 'POST', body: JSON.stringify(body) });
const put = <T,>(path: string, body: unknown) => call<T>(path, { method: 'PUT', body: JSON.stringify(body) });
const patch = <T,>(path: string, body: unknown) => call<T>(path, { method: 'PATCH', body: JSON.stringify(body) });

/** Where a change came from, when a view already refreshed itself for it. */
export interface InboxChangeDetail {
  /** The thread view that made the change and has already reloaded it. */
  threadId?: string;
}

/** Tell the sidebar badge, any open Inbox view and cached inbox reads to refresh. */
export function announceInboxChange(detail: InboxChangeDetail | null = null) {
  invalidateTables(INBOX_TABLES);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<InboxChangeDetail | null>(INBOX_UPDATED_EVENT, { detail }));
}

// ── Acting on the agent's suggestions, through the outbox ────────────────

/**
 * Add, Skip, Undo and Restore on an inbox suggestion, one or many at once,
 * go through the action outbox (lib/action-outbox.ts): the card changes at
 * once, the action survives leaving the page, and the answer patches the
 * open thread in place (its item) instead of reading the thread again.
 */
export const INBOX_PLAN_KIND = 'inbox-plan';
/** One request for many suggestions: { action, ids, edits? } answers { results }. */
export const PLAN_ITEMS_BULK_URL = '/api/workspace/inbox/plan-items/bulk';
/** Items patched in place: the open thread view merges them into what it shows. */
export const INBOX_ITEMS_PATCHED_EVENT = 'pm:inbox-items-patched';

export type PlanItemAction = 'accept' | 'dismiss' | 'undo' | 'restore';
export type { PlanItemPatch };
export interface InboxItemsPatched {
  threadId: string | null;
  items: PlanItemPatch[];
}
export type PlanItemEdits = { project_id?: string; task_id?: string; title?: string; due_date?: string | null; parent_item?: null; parent_task_id?: string | null; suggested_assignee_id?: string | null; remind_on?: string | null; remind_at?: string | null };

/** What an action looks like on the card before the server answers. */
export function optimisticPlanItem(item: InboxPlanItem, action: PlanItemAction, edits: PlanItemEdits = {}): PlanItemPatch {
  if (action === 'accept') {
    return { id: item.id, state: 'accepted', ...(edits.title ? { title: edits.title, label: edits.title } : {}), ...(edits.due_date !== undefined ? { due_date: edits.due_date } : {}) };
  }
  if (action === 'dismiss') return { id: item.id, state: 'dismissed' };
  if (action === 'undo') return { id: item.id, state: 'undone' };
  // Restore: a skip waits again; an undo puts the work back.
  return { id: item.id, state: item.state === 'dismissed' ? 'pending' : 'accepted' };
}

/** The thread with these items changed, wherever they show (pure, in inbox-optimistic.ts). */
export { patchThreadItems };

function threadReadOf(threadId: string): Read<InboxThreadDetail> {
  return { key: `inbox-thread:${threadId}`, tables: INBOX_TABLES, load: () => inboxClient(false).threadDetail(threadId) };
}

/** Puts the server's items into the cached thread and the open view. */
function patchPlanItems(threadId: string | null, items: PlanItemPatch[]) {
  if (!items.length) return;
  if (threadId) {
    const read = threadReadOf(threadId);
    if (peekRead(read)) setReadData(read, (detail) => patchThreadItems(detail!, items));
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<InboxItemsPatched>(INBOX_ITEMS_PATCHED_EVENT, { detail: { threadId, items } }));
  }
}

const patchOf = (entry: OutboxEntry, id: string): PlanItemPatch => ({ id, ...(entry.patch?.[id] ?? {}) } as PlanItemPatch);
const itemOf = (data: unknown): PlanItemPatch | null => {
  const item = (data as { item?: PlanItemPatch } | null)?.item;
  return item && typeof item === 'object' && typeof item.id === 'string' ? item : null;
};
/** What the answer settled beside the item: a group's pieces (children) and its parent, as the thread shows them. */
const alongsideOf = (data: unknown): PlanItemPatch[] => {
  const answer = data as { children?: unknown[]; parent?: unknown } | null;
  return [...(Array.isArray(answer?.children) ? answer.children : []), ...(answer?.parent ? [answer.parent] : [])]
    .map(itemOf).filter((item): item is PlanItemPatch => !!item);
};

registerOutboxKind(INBOX_PLAN_KIND, {
  itemDone: (entry, result) => {
    patchPlanItems(entry.scope ?? null, [itemOf(result) ?? patchOf(entry, result.id), ...alongsideOf(result)]);
  },
  done: (entry, data) => {
    if (entry.bulk) {
      // The items are in place; the list, badge and counts read again.
      announceInboxChange(entry.scope ? { threadId: entry.scope } : null);
      return;
    }
    const item = itemOf(data);
    // Today's routes answer without the item: keep the change on screen, then read the thread again.
    patchPlanItems(entry.scope ?? null, [...entry.targets.map((id) => (item && item.id === id ? item : patchOf(entry, id))), ...alongsideOf(data)]);
    announceInboxChange(item && entry.scope ? { threadId: entry.scope } : null);
  },
  handled: () => announceInboxChange(),
});

/**
 * Acts on suggestions: one id goes to its own route, several to the bulk
 * route in one request. Shows at once; answers how it ended.
 */
export function actOnPlanItems(
  threadId: string, items: readonly InboxPlanItem[], action: PlanItemAction, edits: Record<string, PlanItemEdits> = {},
  /** silent: the caller says how it went in its own toast (Add all), so the outbox does not. */
  options: { silent?: boolean } = {},
): { key: string; result: Promise<OutboxOutcome> } | null {
  if (!items.length) return null;
  const label = action === 'accept' ? (items.length > 1 ? `Add ${items.length}` : 'Add')
    : action === 'dismiss' ? (items.length > 1 ? `Skip ${items.length}` : 'Skip')
      : action === 'undo' ? 'Undo' : 'Restore';
  const patch = Object.fromEntries(items.map((item) => [item.id, optimisticPlanItem(item, action, edits[item.id])]));
  // An Add or a Skip still waiting to go is simply taken back.
  if (items.length === 1 && (action === 'undo' || action === 'restore')) {
    const waiting = findWaiting(items[0].id);
    if (waiting && waiting.targets.length === 1 && (waiting.action === 'accept' || waiting.action === 'dismiss') && cancel(waiting.key)) {
      return { key: waiting.key, result: Promise.resolve({ status: 'cancelled' }) };
    }
  }
  const bulk = items.length > 1 && (action === 'accept' || action === 'dismiss');
  if (!bulk && items.length > 1) {
    // Undo and Restore have no bulk route: one request each, side by side.
    const each = items.map((item) => actOnPlanItems(threadId, [item], action, edits)!);
    return { key: each[0].key, result: Promise.all(each.map((e) => e.result)).then((all) => all.find((o) => o.status === 'failed') ?? all[0]) };
  }
  const id = items[0].id;
  return enqueue({
    kind: INBOX_PLAN_KIND,
    action,
    targets: items.map((item) => item.id),
    scope: threadId,
    label,
    patch,
    ...(options.silent ? { silent: true } : {}),
    ...(bulk
      // The route keys edits by lower-case id.
      ? { url: PLAN_ITEMS_BULK_URL, bulk: true, body: { action, ids: items.map((item) => item.id), ...(Object.keys(edits).length ? { edits: Object.fromEntries(Object.entries(edits).map(([id, e]) => [id.toLowerCase(), e])) } : {}) } }
      : { url: `/api/workspace/inbox/plan-items/${id}/${action}`, body: action === 'accept' ? edits[id] ?? {} : {} }),
  });
}

export interface ThreadQuery {
  inboxId: string | null;
  projectId: string | null;
  /** Only threads linked to this task. */
  taskId?: string | null;
  tab: InboxTab;
  /** Within the view, one state (needs_reply, new, handled, unassigned). */
  state?: InboxFilter | null;
  search: string;
  limit: number;
  offset: number;
}

export function inboxClient(isDemo: boolean) {
  return {
    listThreads(query: ThreadQuery): Promise<InboxThreadList> {
      if (isDemo) return demoInbox.listThreads(query);
      const params = new URLSearchParams({ status: query.tab, limit: String(query.limit), offset: String(query.offset) });
      if (query.inboxId) params.set('inbox_id', query.inboxId);
      if (query.projectId) params.set('project_id', query.projectId);
      if (query.taskId) params.set('task_id', query.taskId);
      if (query.state) params.set('state', query.state);
      if (query.search.trim()) params.set('q', query.search.trim());
      return call(`/api/workspace/inbox/threads?${params}`);
    },
    threadDetail(threadId: string): Promise<InboxThreadDetail> {
      return isDemo ? demoInbox.threadDetail(threadId) : call(`/api/workspace/inbox/threads/${threadId}`);
    },
    setProject(threadId: string, request: SetThreadProjectRequest): Promise<SetThreadProjectResult> {
      return isDemo ? demoInbox.setProject(threadId, request) : post(`/api/workspace/inbox/threads/${threadId}/project`, request);
    },
    /** Add a project beside the thread's others, or confirm one the agent chose. */
    addProject(threadId: string, request: SetThreadProjectRequest): Promise<SetThreadProjectResult> {
      return isDemo ? demoInbox.addProject(threadId, request) : post(`/api/workspace/inbox/threads/${threadId}/projects`, request);
    },
    /** Take a project off the thread (refused while a task on it is linked). */
    removeProject(threadId: string, projectId: string): Promise<{ removed: boolean }> {
      return isDemo
        ? demoInbox.removeProject(threadId, projectId)
        : call(`/api/workspace/inbox/threads/${threadId}/projects/${encodeURIComponent(projectId)}`, { method: 'DELETE' });
    },
    markHandled(threadId: string): Promise<ThreadHandledResult> {
      return isDemo ? demoInbox.markHandled(threadId) : post(`/api/workspace/inbox/threads/${threadId}/handled`);
    },
    /** Undo Done with the receipt it answered. */
    undoHandled(threadId: string, undo: ThreadHandledUndo): Promise<{ reopened: number; reminders: number }> {
      return isDemo
        ? demoInbox.undoHandled(threadId, undo)
        : call(`/api/workspace/inbox/threads/${threadId}/handled`, { method: 'DELETE', body: JSON.stringify(undo) });
    },
    /** Approve what is ticked, set the rest aside, and finish the conversation when nothing else waits. */
    approvePlan(threadId: string, request: ApprovePlanRequest): Promise<ApprovePlanResult> {
      return isDemo ? demoInbox.approvePlan(threadId, request) : post(`/api/workspace/inbox/threads/${threadId}/approve`, request);
    },
    /**
     * Undo an approval with its receipt. When somebody already started on one
     * of its tasks the server asks first: it answers with `started` and
     * changes nothing until told to keep those or take everything back.
     */
    undoApprove(threadId: string, undo: ApprovePlanUndo, started?: 'keep' | 'undo'): Promise<{ undone: string[]; started: StartedWork[] }> {
      return isDemo ? demoInbox.undoApprove(threadId, undo, started)
        : call(`/api/workspace/inbox/threads/${threadId}/approve`, { method: 'DELETE', body: JSON.stringify({ undo, ...(started ? { started } : {}) }) });
    },
    /** "I replied": sent from the person's own mail. */
    markReplied(threadId: string): Promise<ThreadRepliedResult> {
      return isDemo ? demoInbox.markReplied(threadId) : post(`/api/workspace/inbox/threads/${threadId}/replied`);
    },
    undoReplied(threadId: string, undo: ThreadRepliedResult['undo']): Promise<{ undone: boolean }> {
      return isDemo ? demoInbox.undoReplied(threadId, undo)
        : call(`/api/workspace/inbox/threads/${threadId}/replied`, { method: 'DELETE', body: JSON.stringify(undo) });
    },
    /** Make a plan: the agent reads it now, whether it never did or read it as nothing to do. */
    planNow(threadId: string): Promise<{ message_id: string }> {
      return isDemo ? demoInbox.planNow(threadId) : post(`/api/workspace/inbox/threads/${threadId}/plan-now`);
    },
    /** The project changed by the subject: the waiting plan follows it. */
    changeProject(threadId: string, projectId: string): Promise<ThreadProjectChange> {
      return isDemo ? demoInbox.changeProject(threadId, projectId) : post(`/api/workspace/inbox/threads/${threadId}/change-project`, { project_id: projectId });
    },
    undoChangeProject(threadId: string, undo: ThreadProjectChange['undo']): Promise<{ undone: boolean }> {
      return isDemo ? demoInbox.undoChangeProject(threadId, undo)
        : call(`/api/workspace/inbox/threads/${threadId}/change-project`, { method: 'DELETE', body: JSON.stringify(undo) });
    },
    /** What the agent changed on the plan because of a chat message, taken back. */
    undoPlanChange(changeId: string): Promise<PlanChangeReceipt> {
      return isDemo ? demoInbox.undoPlanChange(changeId) : post(`/api/workspace/inbox/plan-changes/${changeId}/undo`);
    },
    /** Yes, always; no, never ask again; null takes the answer back. */
    answerHabit(habitId: string, answer: 'yes' | 'no' | null): Promise<{ id: string; answer: 'yes' | 'no' | null }> {
      return isDemo ? demoInbox.answerHabit(habitId, answer) : post(`/api/workspace/inbox/habits/${habitId}`, { answer });
    },
    /** Reopen a handled thread without a receipt: its newest handled email needs you again. */
    reopenThread(threadId: string): Promise<{ message_id: string }> {
      return isDemo ? demoInbox.reopenThread(threadId) : post(`/api/workspace/inbox/threads/${threadId}/reopen`);
    },
    /** keepalive: sent as the page goes away, so it still arrives. */
    sendBack(threadId: string, messageId: string | null, options: { keepalive?: boolean } = {}): Promise<{ message_id: string }> {
      return isDemo ? demoInbox.sendBack(threadId, messageId)
        : call(`/api/workspace/inbox/threads/${threadId}/send-back`, { method: 'POST', body: JSON.stringify({ message_id: messageId }), ...(options.keepalive ? { keepalive: true } : {}) });
    },
    /** A filtered pitch back to the Inbox: the agent reads it in full, and its sender always from now on. */
    moveToInbox(threadId: string, messageId: string): Promise<{ message_id: string }> {
      return isDemo ? demoInbox.moveToInbox(threadId, messageId) : post(`/api/workspace/inbox/threads/${threadId}/move-to-inbox`, { message_id: messageId });
    },
    acceptPlanItem(itemId: string, edits: { project_id?: string; task_id?: string; title?: string; due_date?: string | null } = {}): Promise<unknown> {
      return isDemo ? demoInbox.resolvePlanItem(itemId, 'accepted') : post(`/api/workspace/inbox/plan-items/${itemId}/accept`, edits);
    },
    dismissPlanItem(itemId: string): Promise<unknown> {
      return isDemo ? demoInbox.resolvePlanItem(itemId, 'dismissed') : post(`/api/workspace/inbox/plan-items/${itemId}/dismiss`);
    },
    undoPlanItem(itemId: string): Promise<{ undone?: boolean; changed_since?: boolean; skipped?: string }> {
      return isDemo ? demoInbox.resolvePlanItem(itemId, 'undone') : post(`/api/workspace/inbox/plan-items/${itemId}/undo`);
    },
    /** Takes back an undo (its work returns) or a skip (the suggestion waits again). */
    async restorePlanItem(itemId: string): Promise<{ restored: boolean; state: string }> {
      if (isDemo) return demoInbox.restorePlanItem(itemId);
      return post(`/api/workspace/inbox/plan-items/${itemId}/restore`);
    },
    /** Undo all: what the agent did with these emails (every one of the thread when null), or only its links to one task. */
    async undoAgentWork(threadId: string, request: { message_ids: string[] | null; task_id?: string | null }): Promise<AgentWorkUndo> {
      if (isDemo) throw new Error('Undo all is off in demo mode');
      return post(`/api/workspace/inbox/threads/${threadId}/agent-work`, { message_ids: request.message_ids, task_id: request.task_id ?? null });
    },
    /** Restore all: what one Undo all took back, put back. */
    async restoreAgentWork(threadId: string, undo: AgentWorkUndo): Promise<{ restored: number; kept: AgentWorkUndo['kept'] }> {
      if (isDemo) throw new Error('Restore is off in demo mode');
      return call(`/api/workspace/inbox/threads/${threadId}/agent-work`, { method: 'DELETE', body: JSON.stringify(undo) });
    },
    undoPlan(planId: string): Promise<unknown> {
      return isDemo ? demoInbox.undoPlan(planId) : post(`/api/workspace/inbox/plans/${planId}/undo`);
    },
    resolveReplyPoint(pointId: string): Promise<unknown> {
      return isDemo ? demoInbox.resolveReplyPoint(pointId) : post(`/api/workspace/inbox/reply-points/${pointId}/resolve`);
    },
    /** Every waiting suggestion of a meeting, added at once. */
    async addAllSuggestions(threadId: string): Promise<MeetingAddAllResult> {
      if (isDemo) throw new Error('Add all is off in demo mode');
      return post(`/api/workspace/inbox/threads/${threadId}/add-all`);
    },
    async nothingToDo(threadId: string): Promise<MeetingDismissResult> {
      if (isDemo) throw new Error('Nothing to do is off in demo mode');
      return post(`/api/workspace/inbox/threads/${threadId}/nothing-to-do`);
    },
    /** Undo "Nothing to do": what it changed goes back. */
    async undoNothingToDo(threadId: string, undo: MeetingDismissUndo): Promise<{ cleared: boolean }> {
      if (isDemo) throw new Error('Nothing to do is off in demo mode');
      return call(`/api/workspace/inbox/threads/${threadId}/nothing-to-do`, { method: 'DELETE', body: JSON.stringify(undo) });
    },
    /** "This is really them" (real) or "Report as fake" (fake) on one email; undo puts back what it changed. */
    async senderCheck(threadId: string, messageId: string, verdict: 'real' | 'fake' | 'undo'): Promise<{ message_ids: string[]; standing: string }> {
      if (isDemo) return demoInbox.senderCheck(threadId, messageId, verdict);
      const path = verdict === 'real' ? 'confirm-sender' : verdict === 'fake' ? 'report-fake' : 'sender-check/undo';
      return post(`/api/workspace/inbox/threads/${threadId}/${path}`, { message_id: messageId });
    },
    async answerQuestion(threadId: string, messageId: string, answer: string): Promise<{ message_id: string }> {
      if (isDemo) return demoInbox.answerQuestion(threadId, messageId, answer);
      return post(`/api/workspace/inbox/threads/${threadId}/answer`, { message_id: messageId, answer });
    },
    async attachmentUrl(attachmentId: string): Promise<{ url: string; filename: string }> {
      if (isDemo) return demoInbox.attachmentUrl(attachmentId);
      return call(`/api/workspace/inbox/attachments/${attachmentId}/url`);
    },
    async linkTask(threadId: string, request: { task_id: string; relation?: 'created' | 'updated' | 'related'; message_id?: string | null }) {
      if (isDemo) return demoInbox.linkTask(threadId, request);
      return post<{ task_id: string; message_id: string; relation: string; project_set: boolean }>(`/api/workspace/inbox/threads/${threadId}/links`, request);
    },
    async unlinkTask(threadId: string, taskId: string) {
      if (isDemo) return demoInbox.unlinkTask(threadId, taskId);
      return call<{ removed: number }>(`/api/workspace/inbox/threads/${threadId}/links?task_id=${encodeURIComponent(taskId)}`, { method: 'DELETE' });
    },
    async requestDraft(threadId: string, instructions = ''): Promise<InboxReplyDraft> {
      if (isDemo) return demoInbox.requestDraft(threadId, instructions);
      return post(`/api/workspace/inbox/threads/${threadId}/draft`, { instructions });
    },
    async markDraftCopied(threadId: string, draftId: string): Promise<InboxReplyDraft | null> {
      if (isDemo) return demoInbox.markDraftCopied(threadId, draftId);
      return post(`/api/workspace/inbox/threads/${threadId}/draft/copied`, { draft_id: draftId });
    },
    async senderRules(): Promise<{ rules: InboxSenderRule[] }> {
      if (isDemo) return demoInbox.senderRules();
      return call('/api/workspace/inbox/sender-rules');
    },
    async createSenderRule(request: { match_kind: 'address' | 'domain'; match_value: string; topic: string | null; action: 'ignore' | 'fyi' | 'always'; reason?: string; thread_id?: string | null; scope?: 'workspace' | 'inbox'; inbox_id?: string | null }) {
      if (isDemo) return demoInbox.createSenderRule(request);
      return post<{ rule: InboxSenderRule; filtered: number }>('/api/workspace/inbox/sender-rules', request);
    },
    async updateSenderRule(ruleId: string, request: { action?: 'ignore' | 'fyi' | 'always'; enabled?: boolean }) {
      if (isDemo) return demoInbox.updateSenderRule(ruleId, request);
      return patch<{ rule: InboxSenderRule }>(`/api/workspace/inbox/sender-rules/${ruleId}`, request);
    },
    async attentionCount(): Promise<InboxAttention> {
      if (isDemo) return demoInbox.attentionCount();
      const { total, urgent, decide, reply } = await call<InboxAttention>('/api/workspace/inbox/count');
      return { total, urgent, decide, reply };
    },
    taskSources(taskId: string): Promise<TaskSourceEmails> {
      return isDemo ? demoInbox.taskSources(taskId) : call(`/api/workspace/tasks/${taskId}/source-emails`);
    },
    listDomains(projectId: string): Promise<ClientEmailDomain[]> {
      return isDemo ? demoInbox.listDomains(projectId) : call(`/api/workspace/projects/${projectId}/email-domains`);
    },
    addDomain(projectId: string, domain: string): Promise<ClientEmailDomain> {
      return isDemo ? demoInbox.addDomain(projectId, domain) : post(`/api/workspace/projects/${projectId}/email-domains`, { domain });
    },
    async removeDomain(projectId: string, domainId: string): Promise<void> {
      if (isDemo) return demoInbox.removeDomain(projectId, domainId);
      await call(`/api/workspace/projects/${projectId}/email-domains/${domainId}`, { method: 'DELETE' });
    },
    listSenders(projectId: string): Promise<ClientSenderAddressList> {
      return isDemo ? demoInbox.listSenders(projectId) : call(`/api/workspace/projects/${projectId}/email-senders`);
    },
    addSender(projectId: string, address: string): Promise<ClientSenderAddress> {
      return isDemo ? demoInbox.addSender(projectId, address) : post(`/api/workspace/projects/${projectId}/email-senders`, { address });
    },
    async removeSender(projectId: string, senderId: string): Promise<void> {
      if (isDemo) return demoInbox.removeSender(projectId, senderId);
      await call(`/api/workspace/projects/${projectId}/email-senders/${senderId}`, { method: 'DELETE' });
    },
  };
}

export function inboxSettingsClient(isDemo: boolean) {
  return {
    list(): Promise<InboxSettingsList> {
      return isDemo ? demoInboxSettings.list() : call('/api/workspace/email-inboxes');
    },
    create(input: InboxSettingsInput): Promise<InboxSettings> {
      return isDemo ? demoInboxSettings.create(input) : post('/api/workspace/email-inboxes', input);
    },
    update(inboxId: string, input: InboxSettingsInput): Promise<InboxSettings> {
      return isDemo ? demoInboxSettings.update(inboxId, input) : put(`/api/workspace/email-inboxes/${inboxId}`, input);
    },
    async relayDomain(): Promise<{ relay_domain: string }> {
      const result = isDemo ? await demoInboxSettings.list() : await call<{ relay_domain: string }>('/api/workspace/email-inboxes/relay-domain');
      return { relay_domain: configuredRelay(result.relay_domain) };
    },
    setRelayDomain(domain: string): Promise<{ relay_domain: string }> {
      return isDemo ? demoInboxSettings.setRelay(domain) : put('/api/workspace/email-inboxes/relay-domain', { domain });
    },
    mx(domain: string): Promise<MxStatus> {
      return isDemo ? demoInboxSettings.mx(domain) : call(`/api/workspace/email-inboxes/mx?domain=${encodeURIComponent(domain)}`);
    },
    /** Someone's personal inbox turned off or on (offboarding). */
    switchPersonal(inboxId: string, enabled: boolean): Promise<PersonalInboxHealth> {
      return isDemo ? demoInboxSettings.switchPersonal(inboxId, enabled) : patch(`/api/workspace/email-inboxes/${inboxId}`, { enabled });
    },
    /** An Owner makes a shared inbox someone's personal inbox. */
    makePersonal(inboxId: string, personId: string): Promise<PersonalInboxHealth> {
      return isDemo ? demoInboxSettings.makePersonal(inboxId, personId) : post(`/api/workspace/email-inboxes/${inboxId}/make-personal`, { person_id: personId });
    },
    /** Whether Owners may read personal inboxes. */
    setPersonalPolicy(ownersRead: boolean): Promise<{ owners_read_personal: boolean }> {
      return isDemo ? demoInboxSettings.setPersonalPolicy(ownersRead) : put('/api/workspace/email-inboxes/personal-policy', { owners_read_personal: ownersRead });
    },
    /** A shared inbox's members (people and groups) and each one's role. */
    members(inboxId: string): Promise<InboxMemberList> {
      return isDemo ? demoInboxSettings.members(inboxId) : call(`/api/workspace/email-inboxes/${inboxId}/members`);
    },
    /** Add a person or group to a shared inbox, or change their role. */
    setMember(inboxId: string, input: { member_id?: string; group_id?: string; role: InboxMemberRole }): Promise<InboxMemberList> {
      return isDemo ? demoInboxSettings.setMember(inboxId, input) : post(`/api/workspace/email-inboxes/${inboxId}/members`, input);
    },
    removeMember(inboxId: string, memberOrGroupId: string): Promise<InboxMemberList> {
      return isDemo ? demoInboxSettings.removeMember(inboxId, memberOrGroupId) : call(`/api/workspace/email-inboxes/${inboxId}/members/${memberOrGroupId}`, { method: 'DELETE' });
    },
    /** Add me: an Owner joins a shared inbox. */
    addMe(inboxId: string, myId: string): Promise<InboxMemberList> {
      return isDemo ? demoInboxSettings.setMember(inboxId, { member_id: myId, role: 'member' }) : post(`/api/workspace/email-inboxes/${inboxId}/members/me`, {});
    },
    /** The shared inboxes you are in. */
    memberships(): Promise<InboxMembershipList> {
      return isDemo ? demoInboxSettings.memberships() : call('/api/workspace/email-inboxes/memberships');
    },
    /** Your own personal inboxes. */
    myInboxes(): Promise<MyInboxList> {
      return isDemo ? demoInboxSettings.myInboxes() : call('/api/workspace/my-inbox');
    },
    createMine(input: MyInboxInput): Promise<InboxSettings> {
      return isDemo ? demoInboxSettings.createMine(input) : post('/api/workspace/my-inbox', input);
    },
    async useWorkspaceRelay(inboxId: string): Promise<InboxSettings> {
      if (isDemo) throw new Error('Relay changes are unavailable in the preview.');
      return put(`/api/workspace/my-inbox/${inboxId}`, { use_workspace_relay: true });
    },
    updateMine(inboxId: string, input: MyInboxInput): Promise<InboxSettings> {
      return isDemo ? demoInboxSettings.updateMine(inboxId, input) : put(`/api/workspace/my-inbox/${inboxId}`, input);
    },
    async removeMine(inboxId: string): Promise<void> {
      if (isDemo) return demoInboxSettings.removeMine(inboxId);
      await call(`/api/workspace/my-inbox/${inboxId}`, { method: 'DELETE' });
    },
    /**
     * Every address mail comes in on, your domains and the inboxes an address
     * can deliver to. `review` also scans recent mail for addresses nobody
     * listed: slow, so only the addresses page asks, once when it opens.
     */
    yourAddresses({ review = false }: { review?: boolean } = {}): Promise<YourAddressList> {
      if (isDemo) return demoInboxSettings.yourAddresses({ review });
      return call(`/api/workspace/email-addresses${review ? '?review=1' : ''}`);
    },
    addYourAddress(input: YourAddressInput): Promise<YourAddress> {
      return isDemo ? demoInboxSettings.addYourAddress(input) : post('/api/workspace/email-addresses', input);
    },
    updateYourAddress(addressId: string, input: YourAddressPatchInput): Promise<YourAddress> {
      return isDemo ? demoInboxSettings.updateYourAddress(addressId, input) : patch(`/api/workspace/email-addresses/${addressId}`, input);
    },
    async removeYourAddress(addressId: string): Promise<void> {
      if (isDemo) return demoInboxSettings.removeYourAddress(addressId);
      await call(`/api/workspace/email-addresses/${addressId}`, { method: 'DELETE' });
    },
    /** Not ours: an address mail arrived on is never suggested again. */
    async ignoreAddress(address: string): Promise<void> {
      if (isDemo) return demoInboxSettings.ignoreAddress(address);
      await post('/api/workspace/email-addresses/ignored', { address });
    },
    addOwnDomain(domain: string): Promise<OwnDomain> {
      return isDemo ? demoInboxSettings.addOwnDomain(domain) : post('/api/workspace/email-domains', { domain });
    },
    async removeOwnDomain(domainId: string): Promise<void> {
      if (isDemo) return demoInboxSettings.removeOwnDomain(domainId);
      await call(`/api/workspace/email-domains/${domainId}`, { method: 'DELETE' });
    },
  };
}
