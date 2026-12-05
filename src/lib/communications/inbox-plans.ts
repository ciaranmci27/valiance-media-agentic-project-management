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
import { assertId, assertTriagesInbox, InboxError, inboxChannel, loadTriageableThread, many, PLAN_ITEM_VIEW_COLUMNS, presentPlanItems, type InboxContext } from './inbox-service';
import { comms } from './db';
import { inboxAgentName, loadPlanItem, PlanError, resolveAccept, resolveDismiss, restoreItem, syncWaitingNotification, undoItem, undoPlan, type PlanActor, type PlanMessage } from './plans';
import type { PlanItemRequest } from './plan-schemas';
import type { InboxPlanItem } from './inbox-types';

type Row = Record<string, unknown>;

/** A person resolving the agent's work: in the app, or through their own key (its scopes then count too). */
function actorOf(ctx: InboxContext): PlanActor {
  return { db: ctx.service, memberId: ctx.memberId, access: ctx.access, channel: inboxChannel(ctx), scopes: ctx.scopes, asPerson: true };
}

/** The plan's own errors as the Inbox's. */
async function inboxErrors<T>(work: () => Promise<T>): Promise<T> {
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
  return { item, message };
}

/** The message's "needs you" notification follows what still waits: after the answer, once per message per request. */
async function syncAfter(ctx: InboxContext, message: PlanMessage): Promise<void> {
  if (!firstInRequest(`waiting-sync:${message.id}`)) return;
  await afterResponseOrNow('inbox: notification sync', async () =>
    syncWaitingNotification(ctx.service, message, await inboxAgentName(ctx.service, message.inbox_id)));
}

/** What a person may change on a proposal as they accept it (the app and the API). */
export const acceptPlanItemSchema = z.object({
  project_id: z.uuid().optional(),
  task_id: z.uuid().optional(),
  title: z.string().trim().min(1).max(500).optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
}).strict();

/** Fields a person may change on a proposal before accepting it. */
export interface AcceptEdits {
  project_id?: string;
  task_id?: string;
  title?: string;
  due_date?: string | null;
}

/** What accepting made, for a link on the screen: a task, reminder, comment, lead or note. */
export interface CreatedRecord {
  type: 'task' | 'reminder' | 'comment' | 'lead' | 'lead_interaction' | 'project_context' | 'suggestion';
  id: string;
  url?: string;
}

/** An action's answer in the app: the item as the thread shows it now, and what it made. */
export interface PlanItemOutcome {
  item: InboxPlanItem;
  created?: CreatedRecord;
}

function createdOf(row: Row, result: Row): CreatedRecord | undefined {
  const taskUrl = (taskId: string) => {
    const projectId = (row.project_id as string | null) ?? ((row.payload ?? {}) as Row).project_id;
    return typeof projectId === 'string' ? `/projects/${projectId}?task=${taskId}` : undefined;
  };
  const id = (key: string) => (typeof result[key] === 'string' ? result[key] as string : null);
  if (id('suggestion_id')) return { type: 'suggestion', id: id('suggestion_id')! };
  if (row.type === 'create_task' && id('task_id')) return { type: 'task', id: id('task_id')!, url: taskUrl(id('task_id')!) };
  if (id('reminder_id') && row.type === 'add_reminder') return { type: 'reminder', id: id('reminder_id')!, url: '/reminders' };
  if (id('comment_id')) return { type: 'comment', id: id('comment_id')!, ...(id('task_id') ? { url: taskUrl(id('task_id')!) } : {}) };
  if (id('lead_id')) return { type: 'lead', id: id('lead_id')!, url: `/leads/${id('lead_id')}` };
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

async function acceptResolved(ctx: InboxContext, itemId: string, edits: AcceptEdits) {
  const loaded = await readableItem(ctx, itemId);
  const resolved = await inboxErrors(() => resolveAccept(actorOf(ctx), itemId, edits as Partial<PlanItemRequest>, loaded));
  await syncAfter(ctx, resolved.message);
  return resolved;
}

export async function acceptPlanItem(ctx: InboxContext, itemId: string, edits: AcceptEdits = {}): Promise<Row> {
  return (await acceptResolved(ctx, itemId, edits)).result;
}

/** Accept, answered as the app needs it: the item as the thread shows it, and what it made. */
export async function acceptPlanItemView(ctx: InboxContext, itemId: string, edits: AcceptEdits = {}): Promise<PlanItemOutcome> {
  const { result, row } = await acceptResolved(ctx, itemId, edits);
  // A task it just made is open: it need not be read back.
  const fresh = row.type === 'create_task' && typeof result.task_id === 'string' && !result.suggestion_id ? new Set([result.task_id as string]) : undefined;
  const [item] = await presentPlanItems(ctx, [row], { freshTasks: fresh });
  const created = createdOf(row, result);
  return { item, ...(created ? { created } : {}) };
}

async function dismissResolved(ctx: InboxContext, itemId: string) {
  const loaded = await readableItem(ctx, itemId);
  const resolved = await inboxErrors(() => resolveDismiss(actorOf(ctx), itemId, loaded));
  await syncAfter(ctx, resolved.message);
  return resolved;
}

export async function dismissPlanItem(ctx: InboxContext, itemId: string): Promise<{ dismissed: true }> {
  await dismissResolved(ctx, itemId);
  return { dismissed: true };
}

/** Dismiss, answered as the app needs it (dismissed: true kept for older screens). */
export async function dismissPlanItemView(ctx: InboxContext, itemId: string): Promise<{ dismissed: true; item: InboxPlanItem }> {
  const { row } = await dismissResolved(ctx, itemId);
  const [item] = await presentPlanItems(ctx, [row]);
  return { dismissed: true, item };
}

export async function undoPlanItem(ctx: InboxContext, itemId: string): Promise<Row> {
  const { message } = await readableItem(ctx, itemId);
  const result = await inboxErrors(() => undoItem(actorOf(ctx), itemId));
  await syncAfter(ctx, message);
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
  await syncAfter(ctx, message);
  return result;
}

/** Restore, answered as the app needs it. */
export async function restorePlanItemView(ctx: InboxContext, itemId: string): Promise<Row & { item: InboxPlanItem }> {
  const result = await restorePlanItem(ctx, itemId);
  const [item] = await itemViews(ctx, [itemId]);
  return { ...result, item };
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

/**
 * Accepts or dismisses many items, one by one, each through the single
 * action (its own access check, its own claim): one that fails is reported
 * and the rest still go. Access is read once for the request (the request
 * memo), and each message's notification syncs once, after the answer.
 */
export async function bulkPlanItems(ctx: InboxContext, body: z.infer<typeof bulkPlanItemsSchema>): Promise<{ results: BulkPlanItemResult[] }> {
  const results: BulkPlanItemResult[] = [];
  for (const id of [...new Set(body.ids.map((value) => value.toLowerCase()))]) {
    try {
      const outcome = body.action === 'accept'
        ? await acceptPlanItemView(ctx, id, body.edits?.[id] ?? {})
        : await dismissPlanItemView(ctx, id);
      results.push({ id, ok: true, item: outcome.item, ...('created' in outcome && outcome.created ? { created: outcome.created } : {}) });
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
  return { ...undone, plan_items: await presentPlanItems(ctx, rows) };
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
  if ((point as Row).message_id) {
    const { data: message } = await comms(ctx.service).from('messages').select('id, thread_id, inbox_id, subject').eq('id', (point as Row).message_id as string).maybeSingle();
    if (message) await syncAfter(ctx, message as PlanMessage);
  }
  return { resolved: true };
}
