/**
 * Approve, for a conversation's one plan: every line a person kept is added
 * as theirs, every line they unticked is set aside, and when nothing else
 * waits the conversation is done. One request, one receipt, one Undo.
 *
 * Undo puts the suggestions back to waiting, as the agent wrote them, and
 * what they made in Trash. When somebody else already works on one of the
 * tasks it changes nothing and says who, until it is told what to do.
 */
import { z } from 'zod';
import { afterResponseOrNow } from '@/lib/api/after-response';
import { ApiError } from '@/lib/api/errors';
import { comms } from './db';
import { isMissingSchema } from './inbox-handlers';
import { actorOf, hiddenLines, inboxErrors } from './inbox-plans';
import { assertId, handledUndoSchema, InboxError, inboxReaches, loadTriageableThread, many, markThreadHandled, PLAN_ITEM_VIEW_COLUMNS, presentPlanItems, undoThreadHandled, type InboxContext } from './inbox-service';
import type { ApprovePlanResult, ApprovePlanUndo, StartedWork } from './inbox-types';
import type { approvePlanSchema } from './plan-schemas';
import { planViewer, withheldIds } from './plan-permissions';
import { backToWaiting, conversationItems, decisionHolds, heldForOthers, inboxAgentName, loadPlanItem, messagesOfPlans, parentItemOf, resolveAccept, resolveDismiss, settleMessages, startedWork, undoItem, ungroupPieces, waitingPieces, type PlanItemEdits } from './plans';

type Row = Record<string, unknown>;
type ApprovePlanBody = z.infer<typeof approvePlanSchema>;

const lower = (ids: string[]) => [...new Set(ids.map((id) => id.toLowerCase()))];

/** The named items as stored, each checked to be on this conversation's live plan. */
async function itemsOn(ctx: InboxContext, threadId: string, ids: string[]): Promise<Map<string, Row>> {
  const rows = ids.length
    ? await many<Row>(comms(ctx.service).from('plan_items').select('*').eq('conversation_id', threadId).eq('mode', 'live').in('id', ids))
    : [];
  const found = new Map(rows.map((row) => [row.id as string, row]));
  if (ids.some((id) => !found.has(id))) throw new InboxError(422, 'Those suggestions are not in this conversation', 'not_on_this_conversation');
  return found;
}

/** Why one line did not go through, in words for the person. */
function failure(error: unknown): string {
  if (error instanceof InboxError || (error instanceof ApiError && error.statusCode < 500)) return error.message;
  console.error('[inbox] approve: an item failed:', error);
  return 'It did not go through. Try again.';
}

/** What of a conversation still waits, once an approval (or "I replied") went through. */
export async function stillWaiting(ctx: InboxContext, threadId: string): Promise<{ plan: boolean; reply: boolean; other: boolean }> {
  const db = comms(ctx.service);
  const emails = (marks: string) => many<Row & { triage?: (Parameters<typeof decisionHolds>[0] & Row)[] }>(db.from('messages')
    .select(`id, status, reviewed_at, ${marks}triage(id, plan_id, outcome, question_for_human, questions, created_at)`).eq('thread_id', threadId));
  const [items, points, messages] = await Promise.all([
    conversationItems(ctx.service, threadId),
    many<Row>(db.from('reply_points').select('id').eq('conversation_id', threadId).eq('state', 'open').eq('to_agent', false).limit(1)),
    // Before its migration nothing says who replied.
    emails('replied_at, ').catch((error) => {
      if (!isMissingSchema(error)) throw error;
      return emails('');
    }),
  ]);
  const waiting = items.filter((item) => item.state === 'pending' || item.state === 'accepting');
  // As this person sees it: what they are not shown is for others to settle.
  const hidden = await withheldIds(ctx.service, await planViewer(ctx), waiting);
  const held = await heldForOthers(ctx.service, waiting.map((item) => ({ ...item, conversation_id: threadId })), hidden);
  let reply = points.length > 0;
  let other = false;
  for (const message of messages) {
    const latest = [...(message.triage ?? [])].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id)))[0];
    // One the agent has still to read, or one that asks something no plan holds.
    if (message.status === 'new' || message.status === 'receiving') other = true;
    else if (message.status === 'needs_human' && !message.reviewed_at && !held.has(String(message.id)) && decisionHolds(latest, items)) other = true;
    // An older triage owes its reply itself; a plan's are its reply points.
    else if (latest && !latest.plan_id && latest.outcome === 'needs_reply' && message.status === 'handled' && !message.reviewed_at && !message.replied_at) reply = true;
  }
  return { plan: waiting.some((item) => !hidden.has(item.id)), reply, other };
}

/**
 * Approves the kept lines, each with the person's changes, and sets the
 * unticked ones aside. Each line goes through the single action (its own
 * claim, its own access check), so one that fails is reported and the rest
 * still go. Sent again, what this person already settled this way counts as
 * settled: a retry answers the same and adds nothing twice.
 */
export async function approvePlan(ctx: InboxContext, threadId: string, body: ApprovePlanBody): Promise<ApprovePlanResult> {
  const thread = await loadTriageableThread(ctx, threadId);
  const actor = actorOf(ctx);
  const edits = new Map<string, PlanItemEdits>(body.items.map((item) => [item.id.toLowerCase(), item.edits ?? {}]));
  const named = { kept: [...edits.keys()], left: lower(body.left_out) };
  if (named.left.some((id) => edits.has(id))) throw new InboxError(422, 'A suggestion is either approved or left out, not both', 'approved_and_left_out');
  const rows = await itemsOn(ctx, thread.id, [...named.kept, ...named.left]);
  // One that is not this person's to see any more is passed over, unsaid: it waits for whoever may use it.
  const hidden = await hiddenLines(ctx, thread.id);
  const [kept, left] = [named.kept, named.left].map((ids) => ids.filter((id) => !hidden.has(id)));

  const approved: string[] = [];
  const setAside: string[] = [];
  const failed: ApprovePlanResult['failed'] = [];
  const groupOf = (row: Row) => {
    const parent = parentItemOf(row.payload);
    return parent === null ? null : [...rows.values()].find((one) => one.plan_id === row.plan_id && one.position === parent) ?? null;
  };
  // A task's steps are lines of their own here: none is added that the person did not see ticked.
  const steps = new Set((await many<Row>(comms(ctx.service).from('plan_items').select('id, payload')
    .eq('conversation_id', thread.id).eq('mode', 'live').eq('type', 'create_task').eq('state', 'pending')))
    .filter((row) => parentItemOf(row.payload) !== null).map((row) => String(row.id)));
  // Tasks before their steps, wherever they sit in the request.
  const order = [...kept.filter((id) => parentItemOf(rows.get(id)!.payload) === null), ...kept.filter((id) => parentItemOf(rows.get(id)!.payload) !== null)];
  const movedTo = new Map<string, string>();
  for (const id of order) {
    const row = rows.get(id)!;
    if (row.state === 'accepted' && row.resolved_by === ctx.memberId) {
      approved.push(id);
      continue;
    }
    const parent = groupOf(row);
    const changes: PlanItemEdits = { ...edits.get(id) };
    // Its task was left out: it stands on its own, as Ungroup makes it. Moved with its task, it goes along.
    if (parent && left.includes(parent.id as string)) changes.parent_item = null;
    else if (parent && !changes.project_id && movedTo.has(parent.id as string)) changes.project_id = movedTo.get(parent.id as string);
    try {
      const resolved = await inboxErrors(async () => resolveAccept(actor, id, changes, await loadPlanItem(ctx.service, id), steps));
      approved.push(id);
      const project = (resolved.row.payload as Row).project_id;
      if (row.type === 'create_task' && typeof project === 'string') movedTo.set(id, project);
      // A step whose task still waited took the task with it: that one was approved too.
      if (resolved.parent && !approved.includes(resolved.parent.row.id as string)) approved.push(resolved.parent.row.id as string);
    } catch (error) {
      failed.push({ id, error: failure(error) });
    }
  }
  for (const id of left) {
    const row = rows.get(id)!;
    if (setAside.includes(id)) continue;
    if (row.state === 'dismissed' && row.resolved_by === ctx.memberId) {
      setAside.push(id);
      continue;
    }
    try {
      // A kept step that could not be added waits on by itself, rather than going with the task left out.
      if (row.type === 'create_task') {
        const stranded = (await waitingPieces(ctx.service, row)).filter((piece) => edits.has(piece.id as string));
        if (stranded.length) await ungroupPieces(ctx.service, stranded);
      }
      const resolved = await inboxErrors(async () => resolveDismiss(actor, id, await loadPlanItem(ctx.service, id), { leftOut: true, keepWaiting: hidden }));
      setAside.push(id, ...(resolved.children ?? []).map((child) => child.row.id as string));
    } catch (error) {
      failed.push({ id, error: failure(error) });
    }
  }

  const settled = [...approved, ...setAside];
  const waits = await stillWaiting(ctx, thread.id);
  const finished = !failed.length && settled.length > 0 && !waits.plan && !waits.reply && !waits.other;
  const handled = finished ? (await markThreadHandled(ctx, thread.id)).undo : null;
  await follow(ctx, thread.id, thread.inbox_id, settled, finished ? 'bells' : 'settle');
  const views = settled.length
    ? await presentPlanItems(ctx, await many<Row>(comms(ctx.service).from('plan_items').select(PLAN_ITEM_VIEW_COLUMNS).in('id', settled)))
    : [];
  return {
    items: settled.map((id) => views.find((view) => view.id === id)).filter((view): view is NonNullable<typeof view> => !!view),
    failed,
    finished,
    reply_needed: waits.reply,
    undo: { approved, left_out: setAside, handled },
  };
}

/** The messages these items belong to say what still waits on them, and their notifications follow. */
async function follow(ctx: InboxContext, threadId: string, inboxId: string, itemIds: string[], how: 'settle' | 'bells' | 'reopen'): Promise<void> {
  if (!itemIds.length) return;
  const rows = await many<{ plan_id: string }>(comms(ctx.service).from('plan_items').select('plan_id').in('id', itemIds));
  const messages = await messagesOfPlans(ctx.service, [...new Set(rows.map((row) => row.plan_id))]);
  const work = async () => settleMessages(ctx.service, threadId, how === 'reopen' ? { reopen: messages } : { messages }, await inboxAgentName(ctx.service, inboxId));
  // Finished already: only the notifications are left, and those can follow the answer.
  if (how === 'bells') await afterResponseOrNow('inbox: notification sync', work);
  else await work();
}

/** An approval's receipt sent back, and what to do with tasks somebody already works on. */
export const undoApproveSchema = z.object({
  undo: z.object({
    approved: z.array(z.uuid()).max(200),
    left_out: z.array(z.uuid()).max(200),
    handled: handledUndoSchema.nullable(),
  }).strict(),
  started: z.enum(['keep', 'undo']).optional(),
}).strict();

/**
 * Takes an approval back with its receipt: what it added goes to Trash (or
 * back to how it was) and every suggestion, left out ones too, waits again.
 * Only what still is as this person's approval left it changes. Somebody
 * else already on one of the tasks: nothing changes and `started` names them,
 * until the request says to keep those or undo everything.
 */
export async function undoApprove(ctx: InboxContext, threadId: string, body: { undo: ApprovePlanUndo; started?: 'keep' | 'undo' }): Promise<{ undone: string[]; started: StartedWork[] }> {
  const thread = await loadTriageableThread(ctx, threadId);
  const actor = actorOf(ctx);
  const ids = lower(body.undo.approved.map((id) => assertId(id, 'item id')));
  const leftIds = lower(body.undo.left_out.map((id) => assertId(id, 'item id')));
  const rows = await itemsOn(ctx, thread.id, [...ids, ...leftIds]);
  const mine = (id: string, states: string[]) => {
    const row = rows.get(id)!;
    return states.includes(row.state as string) && row.resolved_by === ctx.memberId ? [row] : [];
  };
  // "undone" is one an earlier try took back and did not get to put back to waiting.
  const approved = ids.flatMap((id) => mine(id, ['accepted', 'undone']));
  const leftOut = leftIds.flatMap((id) => mine(id, ['dismissed']));

  const started = await startedWork(ctx.service, approved, ctx.memberId);
  if (started.size && !body.started) return { undone: [], started: [...started.values()] };
  const keep = new Set<string>();
  if (body.started === 'keep') {
    for (const id of started.keys()) {
      keep.add(id);
      // A step somebody works on keeps the task it sits under.
      const row = rows.get(id)!;
      const parent = parentItemOf(row.payload);
      const above = parent === null ? undefined : approved.find((one) => one.plan_id === row.plan_id && one.position === parent);
      if (above) keep.add(above.id as string);
    }
  }

  const undone: string[] = [];
  const undo = async (row: Row) => {
    let current = row;
    if (row.state === 'accepted') {
      // Gone from this person's reach since: not theirs to take back any more.
      if (typeof row.project_id === 'string' && !inboxReaches(ctx, row.project_id)) return;
      const result = await inboxErrors(() => undoItem(actor, row.id as string, { evenStarted: true }));
      if (!result.undone) return;
      current = { ...row, state: 'undone' };
    }
    if (await backToWaiting(ctx.service, current)) undone.push(row.id as string);
  };
  // Steps before their tasks, the newest first.
  const steps = approved.filter((row) => parentItemOf(row.payload) !== null);
  for (const row of [...steps, ...approved.filter((one) => !steps.includes(one)).reverse()]) if (!keep.has(row.id as string)) await undo(row);
  for (const row of leftOut) await undo(row);
  if (body.undo.handled) await undoThreadHandled(ctx, thread.id, body.undo.handled);
  await follow(ctx, thread.id, thread.inbox_id, undone.length ? undone : [...ids, ...leftIds], 'reopen');
  return { undone, started: [] };
}
