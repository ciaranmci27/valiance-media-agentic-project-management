/**
 * Changing a conversation's waiting plan because somebody asked in the chat:
 * suggestions to add, waiting ones to change or take off. Nothing here
 * approves anything. Every item is checked exactly as an agent's plan is
 * (plans.ts, prepare) and always waits, and one that is already there is
 * pointed at instead of added twice.
 *
 * Each request leaves one pm.plan_changes row with the values before, so the
 * chat can show what changed and take it back. The row is written first and
 * finished last (plan_id set): a request that stopped in between is taken
 * over by the same request sent again.
 */
import { isChatMessageFor } from '@/lib/chat/asked';
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { resolveMemberAccess } from '@/lib/api/access';
import { ApiError, moduleOff } from '@/lib/api/errors';
import { comms } from './db';
import { commentKey, findSameWork } from './duplicates';
import { ifMissing } from './inbox-handlers';
import { actorOf } from './inbox-plans';
import { assertId, ctxSelect, InboxError, loadTriageableThread, many, one, PLAN_ITEM_VIEW_COLUMNS, presentPlanItems, type InboxContext } from './inbox-service';
import { readIn } from './read-in';
import type { InboxPlanItem, PlanChangeReceipt } from './inbox-types';
import { memberTriagesInbox } from './inbox-visibility';
import { PLAN_RULE_COLUMNS, planViewer, viewerById, withheldIds, type PlanViewer } from './plan-permissions';
import { planItemSchema, type PlanChangesRequest, type PlanItemRequest } from './plan-schemas';
import {
  conversationItems, inboxAgentName, itemRow, loadOpenTasks, messagesOfPlans, moduleOffFor, newestPlan, NOT_IN_PARENT_PROJECT, openChatPlan, overWaiting, parentItemOf, piecesOf, prepare,
  sameValue, settleMessages, supersede, waitingTwin, type PlanActor, type PlanMessage, type Prepared, type StoredItem,
} from './plans';

type Row = Record<string, unknown>;
type Change = PlanChangesRequest['change'][number];

/** What a suggestion was before the change, and what the change made it. */
interface ItemValues { payload: Row; project_id: string | null; from_chat?: boolean }
interface ItemEntry { id: string; before: ItemValues; after: ItemValues }
/** An email the change brought back to Needs you, as it was. */
interface MessageEntry { message_id: string; before: { status: string; reviewed_at: string | null; reviewed_by: string | null } }
/** The plan's summary, rewritten. */
interface SummaryEntry { summary_of: string; before: { summary: string }; after: { summary: string } }
type Entry = ItemEntry | MessageEntry | SummaryEntry;

interface ChangeRow {
  id: string;
  conversation_id: string;
  /** Set once the change is complete. */
  plan_id: string | null;
  added: string[];
  changed: Entry[];
  removed: string[];
  already: string[];
  request_hash: string | null;
  undone_at: string | null;
  chat_message_id: string | null;
  created_at: string;
}

const COLUMNS = 'id, conversation_id, plan_id, added, changed, removed, already, request_hash, undone_at, chat_message_id, created_at';
const isItem = (entry: Entry): entry is ItemEntry => 'id' in entry;
const isMessage = (entry: Entry): entry is MessageEntry => 'message_id' in entry;
const isSummary = (entry: Entry): entry is SummaryEntry => 'summary_of' in entry;

const receiptOf = (row: ChangeRow): PlanChangeReceipt => ({
  id: row.id, thread_id: row.conversation_id, added: row.added, changed: row.changed.filter(isItem).map((entry) => entry.id), removed: row.removed, already: row.already, undone: !!row.undone_at,
});

const invalid = (message: string, reason: string, details: Row = {}) => new ApiError(422, 'VALIDATION_ERROR', message, { reason, ...details });

export interface PlanChangeResult {
  receipt: PlanChangeReceipt;
  /** The suggestions it added, changed, took off or pointed at, as the thread shows them now. */
  items: InboxPlanItem[];
  /** What happened, in sentences the agent can say. */
  notes: string[];
}

/** How long a request may take before the same one sent again takes it over. */
const IN_PROGRESS_MS = 60_000;

/**
 * The chat message that asked. It has to be one this agent answers (or the
 * caller's own), from somebody who may act on this inbox: talking to an agent
 * never changes mail a person could not change themselves.
 */
async function assertAsked(ctx: InboxContext, inboxId: string, chatMessageId: string): Promise<string | null> {
  const message = await one<{ member_id: string | null; agent_id: string | null }>(ctx.service.from('chat_messages').select('member_id, agent_id').eq('id', chatMessageId).maybeSingle());
  // An agent names a message its person sent it lately; a person, one of their own.
  const agent = ctx.access.role === 'agent';
  const asked = agent
    ? (!ctx.access.principal_id || message?.member_id === ctx.access.principal_id) && await isChatMessageFor(ctx.service, { chatMessageId, agentId: ctx.memberId, personId: message?.member_id })
    : message?.member_id === ctx.memberId;
  if (!message || !asked) throw invalid('That chat message is not one somebody sent you in the last day. Leave chat_message_id out if this did not start in the chat', 'chat_message_not_yours');
  if (message.member_id && message.member_id !== ctx.memberId) {
    const access = await resolveMemberAccess(ctx.service, message.member_id);
    if (!access || access.status !== 'active' || !await memberTriagesInbox(ctx.service, message.member_id, access, 'app', inboxId)) {
      throw new InboxError(403, 'The person asking cannot change this email\'s plan', 'asker_cannot_triage');
    }
  }
  return message.member_id;
}

/** What a chat may change on each kind of suggestion, and where the suggestion keeps it. */
const FIELDS: Partial<Record<string, Partial<Record<keyof Change, string>>>> = {
  create_task: { title: 'title', description: 'description', due_date: 'due_date', priority: 'priority', project_id: 'project_id', section_id: 'section_id', suggested_assignee_id: 'suggested_assignee_id' },
  update_task: { description: 'description', due_date: 'due_date', priority: 'priority', project_id: 'project_id' },
  add_reminder: { title: 'title', description: 'notes', remind_on: 'remind_on', remind_at: 'remind_at', project_id: 'project_id' },
  update_reminder: { title: 'title', description: 'notes', remind_on: 'remind_on', remind_at: 'remind_at' },
  comment: { text: 'text' },
  create_contact: { title: 'name', description: 'notes', project_id: 'project_id' },
  create_lead: { title: 'name', description: 'notes' },
  add_context: { text: 'content', project_id: 'project_id' },
  log_interaction: { title: 'title', description: 'description' },
  reply_owed: { text: 'what' },
};

/** The suggestion with the change made to it. */
function changedPayload(item: StoredItem, change: Change): Row {
  const fields = FIELDS[item.type] ?? {};
  const said = Object.entries(change).filter(([key, value]) => key !== 'item_id' && value !== undefined) as [keyof Change, unknown][];
  const patch: Row = {};
  for (const [key, value] of said) {
    const field = fields[key];
    if (!field) throw invalid(`A suggestion of this kind has no ${key.replaceAll('_', ' ')} to change`, 'edit_not_for_this_item', { item_id: item.id, field: key });
    patch[field] = value;
  }
  if (item.type === 'update_task') return { ...item.payload, changes: { ...(item.payload.changes as Row), ...patch } };
  const next: Row = { ...item.payload, ...patch };
  for (const key of ['section_id', 'suggested_assignee_id']) if (next[key] === null) delete next[key];
  if (patch.remind_on === null) next.remind_at = null;
  // Its section is the old project's.
  if (item.type === 'create_task' && next.project_id !== item.payload.project_id && patch.section_id === undefined) delete next.section_id;
  return next;
}

/** What an item is about, without why the agent suggests it. */
function substance(payload: Row): Row {
  const { intent: _intent, addressee: _addressee, addressee_member_id: _member, evidence: _evidence, confidence: _confidence, replaces_item_id: _replaces, ...rest } = payload;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined && value !== null).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** The waiting suggestion an asked-for one repeats, of any kind. */
function alreadyThere(item: PlanItemRequest, stored: StoredItem[]): StoredItem | null {
  const twin = waitingTwin(item, stored);
  if (twin) return twin;
  const waiting = stored.filter((one) => one.type === item.type && one.state === 'pending');
  switch (item.type) {
    case 'add_reminder': return findSameWork(item.title, waiting.filter((one) => sameValue(one.payload.task_id, item.task_id)).map((one) => ({ one, title: String(one.payload.title ?? '') })))?.one ?? null;
    case 'comment': return waiting.find((one) => one.task_id === item.task_id && commentKey(String(one.payload.text ?? '')) === commentKey(item.text)) ?? null;
    case 'create_lead': return waiting.find((one) => commentKey(String(one.payload.name ?? '')) === commentKey(item.name)) ?? null;
    default: return waiting.find((one) => sameValue(substance(one.payload), substance(item))) ?? null;
  }
}

/** One thing to do to the plan, checked and ready to write. */
interface Work { stored: StoredItem[]; adds: Prepared[]; edits: { item: StoredItem; payload: Row; projectId: string | null }[]; removes: StoredItem[]; settled: StoredItem[] }

/** Checks the whole request before anything is written: one thing wrong and nothing changes. */
async function check(actor: PlanActor, viewer: PlanViewer, message: PlanMessage, body: PlanChangesRequest): Promise<Work> {
  const stored = await conversationItems(actor.db, message.thread_id);
  const withheld = await withheldIds(actor.db, viewer, stored);
  const byId = (id: string): StoredItem => {
    const item = stored.find((one) => one.id === id.toLowerCase());
    if (!item || withheld.has(item.id)) throw invalid('That suggestion is not on this conversation', 'not_on_this_conversation', { item_id: id });
    return item;
  };
  const adds = await prepare(actor, message, null, { items: body.add, suspicious: false }, stored);
  const off = adds.map((one) => (one.decision === 'reject' ? moduleOffFor(actor.access, one.item.type) : null)).find((module) => !!module);
  if (off) throw moduleOff(off);

  const settled: StoredItem[] = [];
  const edits: Work['edits'] = [];
  for (const change of body.change) {
    const item = byId(change.item_id);
    if (item.state !== 'pending') {
      settled.push(item);
      continue;
    }
    const parent = parentItemOf(item.payload);
    if (parent !== null && change.project_id && change.project_id !== item.payload.project_id) throw invalid(NOT_IN_PARENT_PROJECT, 'project_does_not_match_parent_item', { item_id: item.id });
    // Two changes to one suggestion in a request add up.
    const before = edits.find((edit) => edit.item.id === item.id);
    const payload = changedPayload({ ...item, payload: before?.payload ?? item.payload }, change);
    const { parent_item: _group, replaces_item_id: _replaces, ...alone } = payload;
    const parsed = planItemSchema.safeParse(alone);
    if (!parsed.success) throw invalid(parsed.error.issues[0]?.message ?? 'That change does not fit this suggestion', 'invalid_change', { item_id: item.id });
    const [checked] = await prepare(actor, message, null, { items: [parsed.data], suspicious: false }, stored);
    const edit = { item, payload, projectId: checked.projectId };
    if (before) Object.assign(before, edit);
    else edits.push(edit);
    // A task moved to another project takes its waiting steps along.
    if (item.type === 'create_task' && parent === null && payload.project_id !== item.payload.project_id) {
      for (const piece of piecesOf(item, stored)) {
        const { section_id: _section, ...rest } = piece.payload;
        edits.push({ item: piece, payload: { ...rest, project_id: payload.project_id }, projectId: payload.project_id as string });
      }
    }
  }
  const removes: StoredItem[] = [];
  for (const id of body.remove) {
    const item = byId(id);
    if (item.state !== 'pending') settled.push(item);
    // A task's steps go with it.
    else for (const row of [item, ...(item.type === 'create_task' ? piecesOf(item, stored) : [])]) if (!removes.includes(row)) removes.push(row);
  }
  return { stored, adds, edits: edits.filter((edit) => !removes.includes(edit.item)), removes, settled };
}

/** Puts a change on record before it is made, or answers the one the same request already made. */
async function claim(ctx: InboxContext, threadId: string, body: PlanChangesRequest, askedBy: string | null): Promise<{ row: ChangeRow; replayed: boolean }> {
  const { idempotency_key: key, ...rest } = body;
  const hash = createHash('sha256').update(JSON.stringify(rest)).digest('hex');
  const { data, error } = await comms(ctx.service).from('plan_changes').insert({
    conversation_id: threadId, member_id: ctx.memberId, asked_by: askedBy, chat_message_id: body.chat_message_id ?? null,
    idempotency_key: key ?? null, request_hash: key ? hash : null,
  }).select(COLUMNS).single();
  if (!error) return { row: data as unknown as ChangeRow, replayed: false };
  if ((error as { code?: string }).code !== '23505' || !key) throw error;
  const prior = await one<ChangeRow & Row>(comms(ctx.service).from('plan_changes').select(COLUMNS).eq('conversation_id', threadId).eq('idempotency_key', key).maybeSingle());
  if (!prior || prior.request_hash !== hash) throw new InboxError(409, 'This idempotency_key was already used for a different change', 'idempotency_conflict');
  if (prior.plan_id) return { row: prior, replayed: true };
  // Not finished: still being made, or cut short. Only one request takes it over.
  if (Date.now() - Date.parse(prior.created_at) < IN_PROGRESS_MS) throw new InboxError(409, 'This change is still being made. Try again in a moment.', 'in_progress');
  const taken = await many<ChangeRow & Row>(comms(ctx.service).from('plan_changes').update({ created_at: new Date().toISOString() })
    .eq('id', prior.id).is('plan_id', null).lte('created_at', prior.created_at).select(COLUMNS));
  if (!taken.length) throw new InboxError(409, 'This change is still being made. Try again in a moment.', 'in_progress');
  return { row: taken[0], replayed: false };
}

/** The next free place at the end of a plan, taken for this item. */
async function append(db: SupabaseClient, threadId: string, planId: string, prepared: Prepared, id: string): Promise<StoredItem> {
  for (let attempt = 0; ; attempt += 1) {
    const last = await one<{ position: number }>(comms(db).from('plan_items').select('position').eq('plan_id', planId).order('position', { ascending: false }).limit(1).maybeSingle());
    const { data, error } = await comms(db).from('plan_items')
      .insert({ id, ...itemRow(prepared, { id: planId, conversationId: threadId, mode: 'live', position: (last?.position ?? -1) + 1 }), result: { from_chat: true } })
      .select('id, plan_id, position, type, state, task_id, project_id, payload, result').single();
    if (!error) return data as unknown as StoredItem;
    // Another change took that place first.
    if ((error as { code?: string }).code !== '23505' || attempt >= 5) throw error;
  }
}

type Made = Pick<ChangeRow, 'added' | 'changed' | 'removed' | 'already'> & { plan_id: string | null; summary_before: string | null };

/**
 * Puts what a change is about to do on its record, before it does it. A
 * change cut short is taken back from there (revert), which leaves alone
 * whatever is on record and was never done.
 */
type Keep = () => Promise<void>;

/** The same request, sent again, took this one over and started afresh: this one stops. */
const takenOver = () => new InboxError(409, 'This change was started again. Read the plan before changing it.', 'in_progress');

const keeper = (db: SupabaseClient, changeId: string, made: Made): Keep => async () => {
  const rows = await many<Row>(comms(db).from('plan_changes').update({ added: made.added, changed: made.changed, removed: made.removed }).eq('id', changeId).select('id'));
  if (!rows.length) throw takenOver();
};
const drop = <T>(list: T[], entry: T) => { const at = list.indexOf(entry); if (at >= 0) list.splice(at, 1); };

/** Adds what was asked for and is not there yet. */
async function addItems(actor: PlanActor, message: PlanMessage, work: Work, body: PlanChangesRequest, made: Made, changeId: string, keep: Keep): Promise<string | null> {
  const { db } = actor;
  const { stored, adds } = work;
  const threadId = message.thread_id;
  const openTasks = await loadOpenTasks(db, [...new Set(adds.flatMap((one) => (one.item.type === 'create_task' ? [one.item.project_id] : [])))]);
  let planId: string | null = null;
  const plan = async () => {
    planId ??= (await newestPlan(actor, threadId))?.id ?? await openChatPlan(actor, message, body.summary ?? 'Added from the chat.');
    return planId;
  };
  // Where each new task landed: a waiting line, or a task already on the board.
  const groups: { old: StoredItem; line: StoredItem }[] = [];
  const landed = new Map<number, { line: StoredItem } | { taskId: string }>();
  const pieceOf = (one: Prepared) => (one.item.type === 'create_task' && typeof one.item.parent_item === 'number' ? one.item.parent_item : null);
  const order = [...adds.entries()].sort(([, a], [, b]) => Number(pieceOf(a) !== null) - Number(pieceOf(b) !== null));
  for (const [index, one] of order) {
    let { item } = one;
    let target: string | null = null;
    let group: StoredItem | null = null;
    const parent = pieceOf(one);
    if (item.type === 'create_task' && parent !== null) {
      const place = landed.get(parent);
      const { parent_item: _index, ...rest } = item;
      if (place && 'line' in place) {
        group = place.line;
        target = group.plan_id;
        item = { ...rest, parent_item: group.position };
      } else item = place ? { ...rest, parent_task_id: place.taskId } : rest;
    }
    const replaced = one.replaces ? stored.find((row) => row.id === one.replaces && row.state === 'pending') : undefined;
    const others = stored.filter((row) => row !== replaced);
    const steps = group ? piecesOf(group, others).map((row) => ({ row, title: String(row.payload.title ?? '') })) : [];
    const twin = item.type === 'create_task' && group ? findSameWork(item.title, steps)?.row ?? null : alreadyThere(item, others);
    if (twin) {
      const over = item.type === 'update_task' || item.type === 'update_reminder' ? overWaiting(item, twin) : null;
      landed.set(index, { line: twin });
      if (over?.different) await editItem(db, twin, { ...twin.payload, ...over.item }, one.projectId, made, keep);
      else if (!made.already.includes(twin.id)) made.already.push(twin.id);
      continue;
    }
    if (item.type === 'create_task' && !group) {
      const { project_id: projectId, parent_task_id: under } = item;
      const open = findSameWork(item.title, openTasks.filter((task) => task.project_id === projectId && sameValue(task.parent_task_id, under)));
      if (open) {
        landed.set(index, { taskId: open.id });
        if (!made.already.includes(open.id)) made.already.push(open.id);
        continue;
      }
    }
    const id = randomUUID();
    made.added.push(id);
    if (replaced) made.removed.push(replaced.id);
    await keep();
    const line = await append(db, threadId, target ?? await plan(), { ...one, item, ...(replaced ? {} : { replaces: undefined }) }, id);
    stored.push(line);
    landed.set(index, { line });
    if (replaced && await supersede(db, replaced, 'updated', { by_item: line.id, change_id: changeId })) {
      replaced.state = 'expired';
      if (replaced.type === 'create_task') groups.push({ old: replaced, line });
    } else if (replaced) drop(made.removed, replaced.id);
  }
  // The steps of a task said anew, and not said again, go with it.
  for (const { old, line } of groups) {
    const pieces = piecesOf(old, stored);
    if (!pieces.length) continue;
    made.removed.push(...pieces.map((piece) => piece.id));
    await keep();
    for (const piece of pieces) {
      if (await supersede(db, piece, 'updated', { by_item: line.id, change_id: changeId })) piece.state = 'expired';
      else drop(made.removed, piece.id);
    }
  }
  return planId;
}

/** Changes one waiting suggestion where it is, unless a person got to it first. */
async function editItem(db: SupabaseClient, item: StoredItem, payload: Row, projectId: string | null, made: Made, keep: Keep): Promise<void> {
  if (sameJson(payload, item.payload)) {
    if (!made.already.includes(item.id)) made.already.push(item.id);
    return;
  }
  const after = { payload, project_id: projectId ?? item.project_id };
  const earlier = made.changed.filter(isItem).find((entry) => entry.id === item.id);
  const entry = { id: item.id, before: earlier?.before ?? { payload: item.payload, project_id: item.project_id, from_chat: item.result.from_chat === true }, after };
  // Beside the earlier one until it is done: whichever of the two it was cut short at is taken back.
  made.changed.push(entry);
  await keep();
  const rows = await many<Row>(comms(db).from('plan_items').update({ payload, project_id: after.project_id, result: { ...item.result, from_chat: true } })
    .eq('id', item.id).eq('state', 'pending').select('id'));
  if (!rows.length) return drop(made.changed, entry as Entry);
  if (earlier) drop(made.changed, earlier as Entry);
  Object.assign(item, after, { result: { ...item.result, from_chat: true } });
}

/** Sentences for the agent, from what is on record: a replay says the same. */
async function notesOf(ctx: InboxContext, receipt: PlanChangeReceipt, items: InboxPlanItem[], settled: number): Promise<string[]> {
  const label = (id: string) => items.find((item) => item.id === id)?.label ?? 'a suggestion';
  const board = receipt.already.filter((id) => !items.some((item) => item.id === id));
  const tasks = board.length ? await many<{ id: string; title: string }>(ctx.service.from('tasks').select('id, title').in('id', board).is('deleted_at', null)) : [];
  return [
    ...receipt.added.map((id) => `Added to the plan: ${label(id)}. It waits for an OK.`),
    ...receipt.changed.map((id) => `Changed in the plan: ${label(id)}. It still waits for an OK.`),
    ...receipt.removed.map((id) => `Taken off the plan: ${label(id)}.`),
    ...receipt.already.filter((id) => !board.includes(id)).map((id) => `Already in the plan: ${label(id)}. Nothing was added.`),
    ...tasks.map((task) => `Already on the board: "${task.title}" (task ${task.id}). Nothing was added.`),
    ...(settled ? [`${settled === 1 ? 'One suggestion was' : `${settled} suggestions were`} already approved or set aside, so ${settled === 1 ? 'it was' : 'they were'} left alone.`] : []),
  ];
}

/** A receipt as this viewer may read it: the lines they are not shown are not in it (a task already on the board is no line). */
async function receiptsFor(db: SupabaseClient, viewer: PlanViewer, receipts: readonly PlanChangeReceipt[]): Promise<PlanChangeReceipt[]> {
  const ids = [...new Set(receipts.flatMap((one) => [...one.added, ...one.changed, ...one.removed, ...one.already]))];
  if (!viewer || !ids.length) return [...receipts];
  const withheld = await withheldIds(db, viewer, await readIn<Row>(ids, (chunk, from, to, count) => ctxSelect(comms(db), 'plan_items', PLAN_RULE_COLUMNS, count).in('id', chunk).order('id').range(from, to)));
  const shown = (list: string[]) => list.filter((id) => !withheld.has(id));
  return receipts.map((one) => ({ ...one, added: shown(one.added), changed: shown(one.changed), removed: shown(one.removed), already: shown(one.already) }));
}

/** Nothing of what was asked is on the plan as they see it. */
const NOTHING_SHOWN = 'Nothing changed on the plan they see.';

async function answer(ctx: InboxContext, viewer: PlanViewer, row: ChangeRow, settled = 0): Promise<PlanChangeResult> {
  const [receipt] = await receiptsFor(ctx.service, viewer, [receiptOf(row)]);
  const ids = [...new Set([...receipt.added, ...receipt.changed, ...receipt.removed, ...receipt.already])];
  const rows = ids.length ? await many<Row>(comms(ctx.service).from('plan_items').select(PLAN_ITEM_VIEW_COLUMNS).in('id', ids)) : [];
  const views = await presentPlanItems(ctx, rows);
  const items = ids.map((id) => views.find((view) => view.id === id)).filter((view): view is InboxPlanItem => !!view);
  const notes = await notesOf(ctx, receipt, items, settled);
  return { receipt, items, notes: notes.length || !viewer ? notes : [NOTHING_SHOWN] };
}

/** Makes a change to the plan waiting on a conversation, because a person asked for it. */
export async function changePlan(ctx: InboxContext, threadId: string, body: PlanChangesRequest, options: { apiKeyId?: string } = {}): Promise<PlanChangeResult> {
  const thread = await loadTriageableThread(ctx, threadId);
  const { service: db } = ctx;
  const askedBy = body.chat_message_id ? await assertAsked(ctx, thread.inbox_id, body.chat_message_id) : ctx.access.role === 'agent' ? ctx.access.principal_id ?? null : ctx.memberId;
  // Whoever asks an agent in the chat reads its answer: it changes and tells only what they are shown.
  const viewer = askedBy && askedBy !== ctx.memberId ? await viewerById(db, askedBy) : await planViewer(ctx);
  // Asked by a person, done by the agent: it only suggests.
  const actor: PlanActor = { ...actorOf(ctx), apiKeyId: options.apiKeyId, asPerson: false };
  const message = await one<PlanMessage & Row>(comms(db).from('messages').select('id, thread_id, inbox_id, subject, channel')
    .eq('thread_id', thread.id).neq('status', 'receiving').order('received_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle());
  if (!message) throw new InboxError(404, 'Thread not found');

  if (body.idempotency_key) {
    // Asked again: answered from the record, before what it changed is checked against itself.
    const prior = await one<ChangeRow & Row>(comms(db).from('plan_changes').select(COLUMNS).eq('conversation_id', thread.id).eq('idempotency_key', body.idempotency_key).maybeSingle());
    if (prior) {
      const { row, replayed } = await claim(ctx, thread.id, body, askedBy);
      if (replayed) return answer(ctx, viewer, row);
      // Cut short last time: what it got to is taken back, and it starts over.
      await revert(ctx, row, await inboxAgentName(db, thread.inbox_id));
      await many(comms(db).from('plan_changes').delete().eq('id', row.id).select('id'));
    }
  }
  const work = await check(actor, viewer, message, body);
  const { row, replayed } = await claim(ctx, thread.id, body, askedBy);
  if (replayed) return answer(ctx, viewer, row);

  const made: Made = { plan_id: null, added: [], changed: [], removed: [], already: [], summary_before: null };
  const keep = keeper(db, row.id, made);
  const agentName = await inboxAgentName(db, thread.inbox_id);
  try {
    for (const edit of work.edits) await editItem(db, edit.item, edit.payload, edit.projectId, made, keep);
    if (work.removes.length) {
      made.removed.push(...work.removes.map((item) => item.id));
      await keep();
    }
    for (const item of work.removes) {
      if (await supersede(db, item, 'removed_in_chat', { change_id: row.id })) item.state = 'expired';
      else drop(made.removed, item.id);
    }
    const planId = await addItems(actor, message, work, body, made, row.id, keep);
    made.plan_id = planId ?? work.edits[0]?.item.plan_id ?? work.removes[0]?.plan_id ?? work.settled[0]?.plan_id
      ?? work.stored.find((item) => made.already.includes(item.id))?.plan_id ?? (await newestPlan(actor, thread.id))?.id ?? await openChatPlan(actor, message, body.summary ?? 'Added from the chat.');
    if (body.summary && made.added.length + made.changed.length + made.removed.length > 0) await rewriteSummary(actor, thread.id, body.summary, made, keep);

    const planOf = (ids: string[]) => work.stored.filter((item) => ids.includes(item.id)).map((item) => item.plan_id);
    const [added, others] = await Promise.all([messagesOfPlans(db, [...new Set(planOf(made.added))]), messagesOfPlans(db, [...new Set(planOf([...made.changed.filter(isItem).map((entry) => entry.id), ...made.removed]))])]);
    // An email already dealt with needs a person again: how it was is kept, so Undo puts it back.
    const quiet = added.length ? await many<{ id: string; status: string; reviewed_at: string | null; reviewed_by: string | null }>(comms(db).from('messages')
      .select('id, status, reviewed_at, reviewed_by').in('id', added)) : [];
    for (const one of quiet) {
      if (['handled', 'ignored'].includes(one.status) || (one.status === 'needs_human' && one.reviewed_at)) {
        made.changed.push({ message_id: one.id, before: { status: one.status, reviewed_at: one.reviewed_at, reviewed_by: one.reviewed_by } });
      }
    }
    if (made.changed.some(isMessage)) await keep();
    await settleMessages(db, thread.id, { reopen: added, messages: others }, agentName);
    const done = await many<ChangeRow & Row>(comms(db).from('plan_changes').update({ ...made }).eq('id', row.id).select(COLUMNS));
    if (!done.length) throw takenOver();
    return await answer(ctx, viewer, done[0], work.settled.length);
  } catch (error) {
    // Half a change is no change: what went through is taken back, and the same request may be sent again.
    try {
      // Taken over, however it stopped, its edits were taken back already, and the same words there now are the other one's.
      const record = await one<{ created_at: string }>(comms(db).from('plan_changes').select('created_at').eq('id', row.id).maybeSingle());
      await revert(ctx, { ...row, ...made, ...(record?.created_at === row.created_at ? {} : { changed: [] }) }, agentName);
      await comms(db).from('plan_changes').delete().eq('id', row.id);
    } catch (revertError) {
      console.error(`[inbox] plan change ${row.id} failed and could not be taken back:`, revertError);
    }
    throw error;
  }
}

/** The plan's summary, when the change makes the old one wrong: the one the card shows, the newest plan's. */
async function rewriteSummary(actor: PlanActor, threadId: string, summary: string, made: Made, keep: Keep): Promise<void> {
  const plan = await newestPlan(actor, threadId);
  if (!plan || plan.summary === summary) return;
  made.summary_before = plan.summary;
  made.changed.push({ summary_of: plan.id, before: { summary: plan.summary }, after: { summary } });
  await keep();
  const { error } = await comms(actor.db).from('plans').update({ summary }).eq('id', plan.id);
  if (error) throw error;
}

/** Puts back what a change did, leaving alone whatever a person settled or somebody changed since. Safe to run twice. */
async function revert(ctx: InboxContext, row: ChangeRow, agentName: string): Promise<void> {
  const { service: db } = ctx;
  const stored = await conversationItems(db, row.conversation_id);
  const find = (id: string) => stored.find((item) => item.id === id);
  const touched = new Set<string>();
  const back = new Set<string>();
  for (const id of row.added) {
    const item = find(id);
    if (!item) continue;
    touched.add(item.plan_id);
    if (item.state === 'pending') await supersede(db, item, 'removed_in_chat', { change_id: row.id });
  }
  for (const id of row.removed) {
    const item = find(id);
    const superseded = item?.result.superseded as Row | undefined;
    if (!item || item.state !== 'expired' || superseded?.change_id !== row.id) continue;
    const { superseded: _gone, ...result } = item.result;
    const { error } = await comms(db).from('plan_items').update({ state: 'pending', resolved_at: null, result }).eq('id', id).eq('state', 'expired');
    if (error) throw error;
    back.add(item.plan_id);
  }
  for (const entry of row.changed.filter(isItem)) {
    const item = find(entry.id);
    if (!item || item.state !== 'pending' || !sameJson(item.payload, entry.after.payload)) continue;
    const { from_chat: _flag, ...result } = item.result;
    const { error } = await comms(db).from('plan_items')
      .update({ payload: entry.before.payload, project_id: entry.before.project_id, result: { ...result, ...(entry.before.from_chat ? { from_chat: true } : {}) } })
      .eq('id', entry.id).eq('state', 'pending');
    if (error) throw error;
  }
  for (const entry of row.changed.filter(isSummary)) {
    const { error } = await comms(db).from('plans').update({ summary: entry.before.summary }).eq('id', entry.summary_of).eq('summary', entry.after.summary);
    if (error) throw error;
  }
  const messages = await messagesOfPlans(db, [...touched]);
  await settleMessages(db, row.conversation_id, { messages, reopen: await messagesOfPlans(db, [...back]) }, agentName);
  // Dealt with before the change, and nothing waits on it now: dealt with again, by whoever did.
  for (const entry of row.changed.filter(isMessage)) {
    const { error } = await comms(db).from('messages').update(entry.before).eq('id', entry.message_id).eq('status', 'handled').is('reviewed_at', null);
    if (error) throw error;
  }
}

/** The same JSON, whatever order its keys come back in. */
function sameJson(a: unknown, b: unknown): boolean {
  const ordered = (value: unknown): unknown => (Array.isArray(value) ? value.map(ordered)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value as Row).filter(([, v]) => v !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)).map(([k, v]) => [k, ordered(v)])) : value);
  return JSON.stringify(ordered(a)) === JSON.stringify(ordered(b));
}

/** Takes a change back. Twice is once. */
export async function undoPlanChange(ctx: InboxContext, changeId: string): Promise<PlanChangeReceipt> {
  const row = await one<ChangeRow & Row>(comms(ctx.service).from('plan_changes').select(COLUMNS).eq('id', assertId(changeId, 'change id')).maybeSingle());
  if (!row) throw new InboxError(404, 'Change not found');
  const thread = await loadTriageableThread(ctx, row.conversation_id);
  const told = async (receipt: PlanChangeReceipt) => (await receiptsFor(ctx.service, await planViewer(ctx), [receipt]))[0];
  if (row.undone_at) return told(receiptOf(row));
  if (!row.plan_id) throw new InboxError(409, 'This change is still being made. Try again in a moment.', 'in_progress');
  await revert(ctx, row, await inboxAgentName(ctx.service, thread.inbox_id));
  const undone_at = new Date().toISOString();
  const { error } = await comms(ctx.service).from('plan_changes').update({ undone_at, undone_by: ctx.memberId }).eq('id', row.id).is('undone_at', null);
  if (error) throw error;
  return told(receiptOf({ ...row, undone_at }));
}

/** What was changed because of these chat messages, by message, in the order it was done: as whoever sent the message may read it. */
export async function receiptsForChatMessages(db: SupabaseClient, chatMessageIds: string[]): Promise<Map<string, PlanChangeReceipt[]>> {
  const receipts = new Map<string, PlanChangeReceipt[]>();
  if (!chatMessageIds.length) return receipts;
  const rows = await many<ChangeRow & Row & { asked_by: string | null }>(comms(db).from('plan_changes').select(`${COLUMNS}, asked_by`).in('chat_message_id', [...new Set(chatMessageIds)]).not('plan_id', 'is', null).order('created_at')).catch(ifMissing([]));
  const told = new Map<string, PlanChangeReceipt>();
  for (const person of new Set(rows.map((row) => row.asked_by))) {
    const theirs = rows.filter((row) => row.asked_by === person).map(receiptOf);
    for (const receipt of await receiptsFor(db, person ? await viewerById(db, person) : null, theirs)) told.set(receipt.id, receipt);
  }
  for (const row of rows) receipts.set(row.chat_message_id!, [...(receipts.get(row.chat_message_id!) ?? []), told.get(row.id)!]);
  return receipts;
}
