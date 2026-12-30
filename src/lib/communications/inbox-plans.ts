/**
 * What a person does with triage plans in the Inbox: accept a proposal
 * (applied as theirs, optionally edited), dismiss it, undo an applied item or
 * a whole plan, resolve a reply owed. Each checks the person can triage the
 * conversation's inbox, like every other Inbox action.
 *
 * The data is written before the answer; the "needs you" notification
 * follows once the answer is out (once per message per request). The app's
 * routes answer the item as the thread shows it (the *View functions), so
 * the screen patches its copy instead of reading the thread again.
 */
import { z } from 'zod';
import { afterResponseOrNow } from '@/lib/api/after-response';
import { firstInRequest } from '@/lib/api/request-memo';
import { assertId, assertTriagesInbox, InboxError, inboxChannel, loadTriageableThread, many, PLAN_ITEM_VIEW_COLUMNS, presentPlanItems, settleReplyIfDone, type InboxContext } from './inbox-service';
import { comms } from './db';
import { conversationItems, inboxAgentName, loadPlanItem, PlanError, resolveAccept, resolveDismiss, restoreItem, settleMessages, syncWaitingNotification, undoItem, undoPlan, type PlanActor, type PlanItemEdits, type PlanMessage, type ResolvedItem, type SettledAlongside } from './plans';
import { planViewer, shownRows, withheldIds } from './plan-permissions';
import { calendarDate } from '@/lib/schemas/shared';
import type { InboxPlanItem } from './inbox-types';
import { taskPath } from '@/lib/task-path';

type Row = Record<string, unknown>;

/** What still can be settled of this conversation and is not this person's to see: their request settles none of it. */
export async function hiddenLines(ctx: InboxContext, conversationId: string): Promise<Set<string>> {
  const viewer = await planViewer(ctx);
  return viewer ? withheldIds(ctx.service, viewer, await conversationItems(ctx.service, conversationId)) : new Set();
}

/** A person resolving the agent's work: in the app, or through their own key (its scopes then count too). */
export function actorOf(ctx: InboxContext): PlanActor {
  return { db: ctx.service, memberId: ctx.memberId, access: ctx.access, channel: inboxChannel(ctx), scopes: ctx.scopes, asPerson: true };
}

/** The plan's own errors as the Inbox's. */
export async function inboxErrors<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof PlanError) throw new InboxError(error.statusCode, error.message);
    throw error;
  }
}

async function readableItem(ctx: InboxContext, itemId: string) {
  const { item, message } = await inboxErrors(() => loadPlanItem(ctx.service, assertId(itemId, 'item id')));
  // The message names the inbox: no need to read the thread to check it.
  await assertTriagesInbox(ctx, message.inbox_id);
  // A line they are not shown answers as one that never was (plan-permissions.ts).
  const hidden = await hiddenLines(ctx, message.thread_id);
  if (hidden.has(String(item.id))) throw new InboxError(404, 'Plan item not found');
  return { item, message, hidden };
}

/** The message's "needs you" notification follows what still waits: after the answer, once per message per request. */
async function syncAfter(ctx: InboxContext, message: PlanMessage): Promise<void> {
  if (!firstInRequest(`waiting-sync:${message.id}`)) return;
  await afterResponseOrNow('inbox: notification sync', async () =>
    syncWaitingNotification(ctx.service, message, await inboxAgentName(ctx.service, message.inbox_id)));
}

/** What an accept or skip does with its email: settle it now, or keep it for later (bulk). */
type Settle = (ctx: InboxContext, message: PlanMessage) => Promise<void>;

/**
 * The email after one of its suggestions was settled or came back: the last
 * one settled and it no longer reads as waiting for a decision; one that waits
 * again needs a person once more (settleMessages, which syncs its
 * notification too). After the answer: the screen already shows it.
 */
async function settleAfter(ctx: InboxContext, message: PlanMessage, how: 'settled' | 'back' = 'settled'): Promise<void> {
  await afterResponseOrNow('inbox: email settled', async () => settleMessages(ctx.service, message.thread_id,
    how === 'back' ? { reopen: [message.id] } : { messages: [message.id] }, await inboxAgentName(ctx.service, message.inbox_id)));
}

/**
 * What a person may change on a proposal as they accept it (the app and the
 * API). A new task: parent_item null ungroups it (a top-level task in its
 * project), parent_task_id puts it under an open top-level task of the same
 * project (null: top level), suggested_assignee_id gives it to that member
 * (null: the inbox's defaults). A reminder: remind_on and remind_at.
 */
export const acceptPlanItemSchema = z.object({
  project_id: z.uuid().optional(),
  task_id: z.uuid().optional(),
  title: z.string().trim().min(1).max(500).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  parent_item: z.null().optional(),
  parent_task_id: z.uuid().nullable().optional(),
  suggested_assignee_id: z.uuid().nullable().optional(),
  remind_on: calendarDate.nullable().optional(),
  remind_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM (24-hour)').nullable().optional(),
}).strict();

/** Fields a person may change on a proposal before accepting it. */
export type AcceptEdits = PlanItemEdits;

/** What accepting made, for a link on the screen: a task, reminder, comment, lead, contact or note. */
export interface CreatedRecord {
  type: 'task' | 'reminder' | 'comment' | 'lead' | 'contact' | 'lead_interaction' | 'project_context' | 'suggestion';
  id: string;
  url?: string;
}

/** An action's answer in the app: the item as the thread shows it now, and what it made. */
export interface PlanItemOutcome {
  item: InboxPlanItem;
  created?: CreatedRecord;
  /** A group's parent added or skipped: each of its waiting pieces as it is now (error when one could not be added). */
  children?: (PlanItemOutcome & { error?: string })[];
  /** A group's piece added while its parent waited: the parent, added first. */
  parent?: PlanItemOutcome;
}

function createdOf(row: Row, result: Row): CreatedRecord | undefined {
  const id = (key: string) => (typeof result[key] === 'string' ? result[key] as string : null);
  if (id('suggestion_id')) return { type: 'suggestion', id: id('suggestion_id')! };
  if (row.type === 'create_task' && id('task_id')) return { type: 'task', id: id('task_id')!, url: taskPath(id('task_id')!) };
  if (id('reminder_id') && row.type === 'add_reminder') return { type: 'reminder', id: id('reminder_id')!, url: '/reminders' };
  if (id('comment_id')) return { type: 'comment', id: id('comment_id')!, ...(id('task_id') ? { url: taskPath(id('task_id')!) } : {}) };
  if (id('lead_id')) return { type: 'lead', id: id('lead_id')!, url: `/leads/${id('lead_id')}` };
  if (id('contact_id')) return { type: 'contact', id: id('contact_id')!, url: `/contacts/${id('contact_id')}` };
  if (id('interaction_id')) return { type: 'lead_interaction', id: id('interaction_id')! };
  if (id('context_id')) return { type: 'project_context', id: id('context_id')! };
  return undefined;
}

/** The items as the thread shows them now, read fresh. */
async function itemViews(ctx: InboxContext, ids: string[]): Promise<InboxPlanItem[]> {
  const rows = await many<Row>(comms(ctx.service).from('plan_items').select(PLAN_ITEM_VIEW_COLUMNS).in('id', ids));
  const views = await presentPlanItems(ctx, rows);
  return ids.map((id) => views.find((view) => view.id === id)).filter((view): view is InboxPlanItem => !!view);
}

async function acceptResolved(ctx: InboxContext, itemId: string, edits: AcceptEdits, keepWaiting?: ReadonlySet<string>, settle: Settle = settleAfter) {
  const loaded = await readableItem(ctx, itemId);
  let resolved: ResolvedItem;
  try {
    resolved = await inboxErrors(() => resolveAccept(actorOf(ctx), itemId, edits, loaded, new Set([...(keepWaiting ?? []), ...loaded.hidden])));
  } catch (error) {
    // A group's parent may have gone in before its piece failed: what waits on the message still syncs.
    await syncAfter(ctx, loaded.message).catch((syncError) => console.error('[inbox] accept: sync after a failed accept failed:', syncError));
    throw error;
  }
  await settle(ctx, resolved.message);
  return resolved;
}

/** What else the request settled, for the API: each item's id, state and task, and why one could not be added. */
function alongside(settled: SettledAlongside): Row {
  return {
    id: settled.row.id,
    state: settled.row.state,
    task_id: (settled.row.task_id as string | null) ?? null,
    ...(settled.error ? { error: settled.error } : {}),
  };
}

function groupFields(resolved: Pick<ResolvedItem, 'children' | 'parent'>): Row {
  return {
    ...(resolved.children ? { children: resolved.children.map(alongside) } : {}),
    ...(resolved.parent ? { parent: alongside(resolved.parent) } : {}),
  };
}

/** Accept, for the API: what applying did (task_id and the rest), and for a group what else it settled. */
export async function acceptPlanItem(ctx: InboxContext, itemId: string, edits: AcceptEdits = {}): Promise<Row> {
  const resolved = await acceptResolved(ctx, itemId, edits);
  return { ...resolved.result, ...groupFields(resolved) };
}

/** Items a request settled, as the thread shows them now: tasks just made are open and need no read back. */
async function settledViews(ctx: InboxContext, settled: SettledAlongside[]): Promise<(PlanItemOutcome & { error?: string })[]> {
  const fresh = new Set(settled.flatMap(({ row, result }) => (row.type === 'create_task' && typeof result.task_id === 'string' && !result.suggestion_id ? [result.task_id as string] : [])));
  const items = await presentPlanItems(ctx, settled.map((one) => one.row), { freshTasks: fresh });
  return settled.map((one, index) => {
    const created = createdOf(one.row, one.result);
    return { item: items[index], ...(created ? { created } : {}), ...(one.error ? { error: one.error } : {}) };
  });
}

/** Accept, answered as the app needs it: the item as the thread shows it, and what it made. */
export async function acceptPlanItemView(ctx: InboxContext, itemId: string, edits: AcceptEdits = {}, keepWaiting?: ReadonlySet<string>, settle?: Settle): Promise<PlanItemOutcome> {
  const resolved = await acceptResolved(ctx, itemId, edits, keepWaiting, settle);
  const [outcome, ...others] = await settledViews(ctx, [resolved, ...(resolved.parent ? [resolved.parent] : []), ...(resolved.children ?? [])]);
  const parent = resolved.parent ? others.shift() : undefined;
  return { ...outcome, ...(resolved.children ? { children: others } : {}), ...(parent ? { parent } : {}) };
}

async function dismissResolved(ctx: InboxContext, itemId: string, settle: Settle = settleAfter) {
  const loaded = await readableItem(ctx, itemId);
  const resolved = await inboxErrors(() => resolveDismiss(actorOf(ctx), itemId, loaded, { keepWaiting: loaded.hidden }));
  await settle(ctx, resolved.message);
  return resolved;
}

export async function dismissPlanItem(ctx: InboxContext, itemId: string): Promise<{ dismissed: true } & Row> {
  const resolved = await dismissResolved(ctx, itemId);
  return { dismissed: true, ...groupFields(resolved) };
}

/** Dismiss, answered as the app needs it (dismissed: true kept for older screens). */
export async function dismissPlanItemView(ctx: InboxContext, itemId: string, settle?: Settle): Promise<{ dismissed: true; item: InboxPlanItem; children?: PlanItemOutcome[] }> {
  const { row, children } = await dismissResolved(ctx, itemId, settle);
  const [item, ...pieces] = await presentPlanItems(ctx, [row, ...(children ?? []).map((child) => child.row)]);
  return { dismissed: true, item, ...(children ? { children: pieces.map((piece) => ({ item: piece })) } : {}) };
}

export async function undoPlanItem(ctx: InboxContext, itemId: string): Promise<Row> {
  const { message } = await readableItem(ctx, itemId);
  const result = await inboxErrors(() => undoItem(actorOf(ctx), itemId));
  await settleAfter(ctx, message, 'back');
  return result;
}

/** Undo, answered as the app needs it: what undo reported, and the item as it is now. */
export async function undoPlanItemView(ctx: InboxContext, itemId: string): Promise<Row & { item: InboxPlanItem }> {
  const result = await undoPlanItem(ctx, itemId);
  const [item] = await itemViews(ctx, [itemId]);
  return { ...result, item };
}

/** Takes an undo or a skip back: what was undone is restored, a skipped suggestion waits again. */
export async function restorePlanItem(ctx: InboxContext, itemId: string): Promise<Row> {
  const { message } = await readableItem(ctx, itemId);
  const result = await inboxErrors(() => restoreItem(actorOf(ctx), itemId));
  await settleAfter(ctx, message, 'back');
  return result;
}

/** Restore, answered as the app needs it: a group's parent with the pieces that came back with it. */
export async function restorePlanItemView(ctx: InboxContext, itemId: string): Promise<Row & { item: InboxPlanItem }> {
  const result = await restorePlanItem(ctx, itemId);
  const pieces = Array.isArray(result.children) ? result.children as string[] : [];
  const [item, ...children] = await itemViews(ctx, [itemId, ...pieces]);
  return { ...result, item, ...(pieces.length ? { children: children.map((child) => ({ item: child })) } : {}) };
}

/** At most this many items in one bulk request. */
export const BULK_PLAN_ITEMS_MAX = 100;

/** A bulk accept or dismiss: per item, the edits the single accept takes. */
export const bulkPlanItemsSchema = z.object({
  action: z.enum(['accept', 'dismiss']),
  ids: z.array(z.uuid()).min(1).max(BULK_PLAN_ITEMS_MAX),
  edits: z.record(z.string(), acceptPlanItemSchema).optional(),
}).strict();

export type BulkPlanItemResult =
  | ({ id: string; ok: true } & PlanItemOutcome)
  | { id: string; ok: false; status: number; error: string };

/** A group's pieces and parent in an outcome, as the single routes answer them. */
function groupViews(outcome: { children?: PlanItemOutcome[]; parent?: PlanItemOutcome }): Pick<PlanItemOutcome, 'children' | 'parent'> {
  return { ...(outcome.children ? { children: outcome.children } : {}), ...(outcome.parent ? { parent: outcome.parent } : {}) };
}

/** The items an outcome settled beside its own: a group's pieces and parent. */
function settledWith(outcome: { children?: PlanItemOutcome[]; parent?: PlanItemOutcome }): PlanItemOutcome[] {
  return [...(outcome.children ?? []), ...(outcome.parent ? [outcome.parent] : [])];
}

/**
 * Accepts or dismisses many items, one by one, each through the single
 * action (its own access check, its own claim): one that fails is reported
 * and the rest still go. Access is read once for the request (the request
 * memo), and each email settles once, after the last of them.
 */
export async function bulkPlanItems(ctx: InboxContext, body: z.infer<typeof bulkPlanItemsSchema>): Promise<{ results: BulkPlanItemResult[] }> {
  const results: BulkPlanItemResult[] = [];
  // Each email settles once, when all of them went.
  const emails = new Map<string, PlanMessage>();
  const later: Settle = async (_ctx, message) => { emails.set(message.id, message); };
  // A group's parent settles its waiting pieces with it: a piece also asked for is answered from that.
  const settled = new Map<string, PlanItemOutcome>();
  const ids = [...new Set(body.ids.map((value) => value.toLowerCase()))];
  // A piece with its own edits goes after its parent, which leaves it waiting for them.
  const edited = new Set(Object.keys(body.edits ?? {}).map((value) => value.toLowerCase()));
  let order = ids;
  if (body.action === 'accept' && edited.size) {
    const rows = await many<Row>(comms(ctx.service).from('plan_items').select('id, payload').in('id', ids));
    const editedPieces = new Set(rows.filter((row) => typeof ((row.payload ?? {}) as Row).parent_item === 'number')
      .map((row) => String(row.id).toLowerCase()).filter((id) => edited.has(id)));
    order = [...ids.filter((id) => !editedPieces.has(id)), ...ids.filter((id) => editedPieces.has(id))];
  }
  for (const id of order) {
    const already = settled.get(id);
    if (already && (body.action === 'accept' ? already.item.state === 'accepted' : already.item.state === 'dismissed')) {
      results.push({ id, ok: true, item: already.item, ...(already.created ? { created: already.created } : {}) });
      continue;
    }
    try {
      const outcome = body.action === 'accept'
        ? await acceptPlanItemView(ctx, id, body.edits?.[id] ?? {}, edited, later)
        : await dismissPlanItemView(ctx, id, later);
      for (const other of settledWith(outcome)) settled.set(other.item.id.toLowerCase(), other);
      results.push({ id, ok: true, item: outcome.item, ...('created' in outcome && outcome.created ? { created: outcome.created } : {}), ...groupViews(outcome) });
    } catch (error) {
      if (error instanceof InboxError) {
        results.push({ id, ok: false, status: error.status, error: error.message });
        continue;
      }
      const status = (error as { statusCode?: number } | null)?.statusCode;
      if (typeof status === 'number' && status < 500) {
        results.push({ id, ok: false, status, error: (error as Error).message });
        continue;
      }
      console.error('[inbox] bulk: an item failed:', error);
      results.push({ id, ok: false, status: 500, error: 'It did not go through. Try again.' });
    }
  }
  for (const message of emails.values()) await settleAfter(ctx, message);
  return { results };
}

export async function undoWholePlan(ctx: InboxContext, planId: string): Promise<{ items: Row[] }> {
  const id = assertId(planId, 'plan id');
  const { data: plan, error } = await comms(ctx.service).from('plans').select('id, message_id, conversation_id, mode').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!plan || (plan as Row).mode !== 'live') throw new InboxError(404, 'Plan not found');
  await loadTriageableThread(ctx, (plan as Row).conversation_id as string);
  return { items: await inboxErrors(() => undoPlan(actorOf(ctx), id)) };
}

/** Undo a whole plan, answered as the app needs it: what each undo reported, and every item of the plan as it is now. */
export async function undoWholePlanView(ctx: InboxContext, planId: string): Promise<{ items: Row[]; plan_items: InboxPlanItem[] }> {
  const undone = await undoWholePlan(ctx, planId);
  const rows = await many<Row>(comms(ctx.service).from('plan_items').select(PLAN_ITEM_VIEW_COLUMNS)
    .eq('plan_id', assertId(planId, 'plan id')).neq('type', 'ask').order('position'));
  return { ...undone, plan_items: await presentPlanItems(ctx, await shownRows(ctx.service, await planViewer(ctx), rows)) };
}

export async function resolveReplyPoint(ctx: InboxContext, pointId: string): Promise<{ resolved: true }> {
  const id = assertId(pointId, 'reply id');
  const { data: point, error } = await comms(ctx.service).from('reply_points').select('id, conversation_id, message_id, state').eq('id', id).maybeSingle();
  if (error) throw error;
  if (!point) throw new InboxError(404, 'Not found');
  await loadTriageableThread(ctx, (point as Row).conversation_id as string);
  const { error: updateError } = await comms(ctx.service).from('reply_points')
    .update({ state: 'resolved', resolved_by: ctx.memberId, resolved_at: new Date().toISOString() }).eq('id', id);
  if (updateError) throw updateError;
  // The last one a person owed: the conversation no longer reads "Reply needed".
  await settleReplyIfDone(ctx, (point as Row).conversation_id as string);
  if ((point as Row).message_id) {
    const { data: message } = await comms(ctx.service).from('messages').select('id, thread_id, inbox_id, subject').eq('id', (point as Row).message_id as string).maybeSingle();
    if (message) await syncAfter(ctx, message as PlanMessage);
  }
  return { resolved: true };
}
