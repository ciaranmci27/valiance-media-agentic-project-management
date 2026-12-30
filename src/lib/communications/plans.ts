/**
 * Triage plans: an agent's plan for one message, decided item by item by the
 * policy (triage-policy.ts), stored, and applied.
 *
 * - submitPlan: validates every item (a bad one rejects the whole plan,
 *   nothing written), decides each, stores the plan and its items, and in
 *   live mode applies what may apply, records the triage the Inbox and the
 *   summary feed read, and notifies the people who can act when something
 *   waits on them. Shadow plans store the decisions and apply nothing.
 *   Idempotent on (message, mode, key): the same body replays (resuming an
 *   interrupted live plan), a different one conflicts.
 * - acceptItem / dismissItem: a person resolves a proposal; accepting applies
 *   it as theirs.
 * - undoItem / undoPlan: puts back what applied items did.
 *
 * Every write goes through the same helpers as the rest of the app
 * (createTaskAs, createReminder, addTaskFile, link_message_task,
 * file_message_project), so scope, access and soft delete hold here too.
 */
import { createHash } from 'node:crypto';
import { PROPOSAL_DAYS, RESTORABLE_TYPES } from './plan-item-kinds';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import type { ModuleId } from '@/lib/modules/registry';
import { accessAllows, accessAllowsProject, resolveMemberAccess } from '@/lib/api/access';
import { ApiError, moduleOff, notFound } from '@/lib/api/errors';
import { createTaskAs } from '@/lib/api/create-task';
import { createReminder } from '@/lib/api/reminders';
import { settleTemplateTasks, takeBackFollowers } from '@/lib/api/template-runs';
import { assistantJobOrigin, checkAssistantJob, decidesForThemself } from '@/lib/api/assistant-jobs';
import { withRequestMemo } from '@/lib/api/request-memo';
import { callerHolds, type AgentCaller } from '@/lib/api/agent-owners';
import { assistantSwitchesOff } from '@/lib/api/assistant';
import { upsertNotification } from '@/lib/api/notifications';
import { addProjectContact, insertComment, patchTask, removeProjectContact } from '@/lib/supabase/queries';
import { DEFAULT_ITEM_COLOR } from '@/lib/brand';
import { moveToTrash, restoreFromTrash } from '@/lib/supabase/trash';
import { addTaskFile, type TaskFilesContext } from '@/lib/task-files/service';
import { assertAssistantThread } from './assistant-mail';
import { comms } from './db';
import { inboxPeopleIds, memberTriagesInbox } from './inbox-visibility';
import { readIn } from './read-in';
import { PLAN_RULE_COLUMNS, refusalFor, usableByAny, viewerById, withheldIds } from './plan-permissions';
import { normalizeAddress, isHostname } from './email/addresses';
import { defaultAssigneeIds, defaultAssigneesForProject, defaultProjectForMessage, inboxDecisionRecipients, inboxDefaults, isMissingSchema } from './inbox-handlers';
import { messageFacts, type MessageFacts } from './speaker';
import { requeuedSince } from './requeued';
import { decideItem, standingFor, type Decision, type PolicyItem } from './triage-policy';
import { commentKey, findSameWork } from './duplicates';
import { asksDecision } from './inbox-decisions';
import type { PlanItemRequest, PlanRequest } from './plan-schemas';
import type { InboxQuestion, StartedWork } from './inbox-types';

type Row = Record<string, unknown>;

/** Who applies items: the agent (its key), or a person resolving a proposal. */
export interface PlanActor {
  db: SupabaseClient;
  memberId: string;
  access: AccessContext;
  channel: 'api' | 'app';
  /** API only: the key's scopes. */
  scopes?: string[];
  /** API only: the key, for the audit line of a task suggestion. */
  apiKeyId?: string;
  /** A person did it: their filing is theirs (source person), whatever the message's scope. */
  asPerson: boolean;
}

export interface PlanMessage {
  id: string;
  thread_id: string;
  inbox_id: string;
  subject: string | null;
  /** 'meeting' for a meeting package (its subject is "Meeting transcript: <title> (<date>)"). */
  channel?: string | null;
}

/** Where a task a plan added came from, in words the task shows. */
function sourceNote(message: PlanMessage): string {
  if (message.channel === 'meeting') {
    const title = (message.subject ?? '').replace(/^Meeting (transcript|summary): /, '').trim();
    return title ? `From the meeting "${title}"` : 'From a meeting';
  }
  return message.subject ? `From the email "${message.subject}"` : 'From an email';
}

export class PlanError extends ApiError {}

function unprocessable(message: string, details?: unknown) {
  return new PlanError(422, 'VALIDATION_ERROR', message, details);
}

const STATE_OF: Record<Decision, string> = { apply: 'applying', apply_unsure: 'applying', propose: 'pending', reject: 'skipped' };

/** Items that write to a module a workspace can switch off. With it off they are skipped: never offered, never applied. */
const ITEM_MODULE: Partial<Record<string, ModuleId>> = { create_lead: 'sales', log_interaction: 'sales', create_contact: 'contacts' };

/** The switched-off module an item would write to, if any. */
export function moduleOffFor(access: AccessContext, type: string): ModuleId | null {
  const needed = ITEM_MODULE[type];
  return needed && !isModuleEnabled(access, needed) ? needed : null;
}

/** The inbox link a notification and a summary point at. */
export function inboxLink(message: PlanMessage): string {
  return `/inbox?thread=${message.thread_id}&message=${message.id}`;
}

/** The same plan, however its optional fields are spelled, hashes the same. */
export function planHash(body: PlanRequest): string {
  return createHash('sha256').update(JSON.stringify([
    body.mode, body.summary, body.thread_summary ?? null, body.urgent, body.suspicious, [...body.flags].sort(), body.items,
    // Only when used, so a plan stored before these existed still replays.
    ...(body.risky_ask || body.withdraw_item_ids.length || body.settled_reply_ids.length
      ? [{ risky_ask: body.risky_ask, withdraw: [...body.withdraw_item_ids].sort(), settled: [...body.settled_reply_ids].sort() }] : []),
  ])).digest('hex');
}

/** The workspace owner: whose tasks and reminders the agent's are, as its configuration has it today. */
async function ownerId(db: SupabaseClient): Promise<string | null> {
  const { data, error } = await db.from('team_members').select('id').eq('role', 'owner').eq('status', 'active').order('created_at').limit(1);
  if (error) throw error;
  return ((data ?? []) as { id: string }[])[0]?.id ?? null;
}

// ---------------------------------------------------------------------------
// Facts for the policy
// ---------------------------------------------------------------------------

export interface TaskFacts { id: string; title: string; project_id: string; parent_task_id: string | null; status: string; due_date: string | null; priority: string; description: string; agentMade: boolean; personTouched: boolean; assignees: string[] }

/** What the policy, undo and a meeting's "Nothing to do" need to know about tasks: who made them, and whether a person touched them since. */
export async function loadTasks(db: SupabaseClient, ids: string[]): Promise<Map<string, TaskFacts>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const [{ data: tasks, error }, { data: events, error: eventError }, { data: assignees, error: assigneeError }] = await Promise.all([
    db.from('tasks').select('id, title, project_id, parent_task_id, status, due_date, priority, description, created_by').in('id', unique).is('deleted_at', null),
    db.from('task_events').select('task_id, member_id').in('task_id', unique).not('member_id', 'is', null),
    db.from('task_assignees').select('task_id, member_id').in('task_id', unique),
  ]);
  if (error) throw error;
  if (eventError) throw eventError;
  if (assigneeError) throw assigneeError;
  const memberIds = [...new Set([
    ...((tasks ?? []) as Row[]).map((task) => task.created_by as string | null),
    ...((events ?? []) as { member_id: string }[]).map((event) => event.member_id),
  ].filter((id): id is string => !!id))];
  const { data: members, error: memberError } = memberIds.length
    ? await db.from('team_members').select('id, role').in('id', memberIds)
    : { data: [], error: null };
  if (memberError) throw memberError;
  const roleOf = new Map(((members ?? []) as { id: string; role: string }[]).map((m) => [m.id, m.role]));
  const touched = new Set(((events ?? []) as { task_id: string; member_id: string }[])
    .filter((event) => roleOf.get(event.member_id) !== 'agent').map((event) => event.task_id));
  return new Map(((tasks ?? []) as Row[]).map((task) => [task.id as string, {
    id: task.id as string,
    title: (task.title as string) ?? '',
    project_id: task.project_id as string,
    parent_task_id: (task.parent_task_id as string | null) ?? null,
    status: task.status as string,
    due_date: (task.due_date as string | null) ?? null,
    priority: task.priority as string,
    description: (task.description as string) ?? '',
    agentMade: roleOf.get(task.created_by as string) === 'agent',
    personTouched: touched.has(task.id as string),
    assignees: ((assignees ?? []) as { task_id: string; member_id: string }[]).filter((a) => a.task_id === task.id).map((a) => a.member_id),
  }]));
}

/** The member is active and can open the project, on either channel, as assigning them work needs. */
async function canTakeWork(db: SupabaseClient, memberId: string, projectId: string): Promise<boolean> {
  const access = await resolveMemberAccess(db, memberId);
  return !!access && access.status === 'active'
    && (accessAllowsProject(access, projectId, 'app') || accessAllowsProject(access, projectId, 'api'));
}

/** The project an item acts on: named, or its task's. */
function itemProject(item: PlanItemRequest, tasks: Map<string, TaskFacts>): string | null {
  switch (item.type) {
    case 'create_task': case 'file_project': case 'add_context': case 'propose_mapping': return item.project_id;
    case 'reply_owed': case 'create_contact': return item.project_id ?? null;
    case 'update_task': return item.changes.project_id ?? tasks.get(item.task_id)?.project_id ?? null;
    case 'comment': case 'attach_file': case 'link_task': return tasks.get(item.task_id)?.project_id ?? null;
    case 'add_reminder': return item.task_id ? tasks.get(item.task_id)?.project_id ?? null : item.project_id ?? null;
    default: return null;
  }
}

function itemTaskId(item: PlanItemRequest): string | null {
  return 'task_id' in item && typeof item.task_id === 'string' ? item.task_id : null;
}

export interface Prepared {
  item: PlanItemRequest;
  projectId: string | null;
  taskId: string | null;
  decision: Decision;
  reason: string;
  /** The waiting suggestion this one takes the place of. */
  replaces?: string;
}

/** A plan item as stored, with what settling and comparing one needs. */
export interface StoredItem {
  id: string;
  plan_id: string;
  position: number;
  type: string;
  state: string;
  task_id: string | null;
  project_id: string | null;
  payload: Row;
  result: Row;
}

const STORED_COLUMNS = 'id, plan_id, position, type, state, task_id, project_id, payload, result';

/** Every live item of a conversation, the newest first: its one plan is what of these still waits. */
export async function conversationItems(db: SupabaseClient, conversationId: string): Promise<StoredItem[]> {
  const { data, error } = await comms(db).from('plan_items').select(STORED_COLUMNS).eq('conversation_id', conversationId).eq('mode', 'live')
    .order('created_at', { ascending: false }).order('position').limit(1000);
  if (error) throw error;
  return ((data ?? []) as Row[]).map((row) => ({ ...row, payload: row.payload ?? {}, result: row.result ?? {} }) as unknown as StoredItem);
}

/** How long the same comment from the same agent on a task counts as a repeat. */
const REPEAT_COMMENT_HOURS = 24;

interface OpenTask { id: string; title: string; project_id: string; parent_task_id: string | null }

interface DuplicateContext {
  /** Open tasks of the projects a create_task names: one query. */
  openTasks: OpenTask[];
  /** The conversation's live items, the newest first. */
  stored: StoredItem[];
  /** The newest comment this agent left in the last day, by task. */
  lastComment: Map<string, string>;
}

/** The open tasks of these projects a new task could repeat. */
export async function loadOpenTasks(db: SupabaseClient, projectIds: string[]): Promise<OpenTask[]> {
  if (!projectIds.length) return [];
  const { data, error } = await db.from('tasks').select('id, title, project_id, parent_task_id').in('project_id', projectIds).neq('status', 'done').is('deleted_at', null)
    // One page (PostgREST answers at most 1000 rows): the most recently touched, where a repeat is likeliest.
    .order('updated_at', { ascending: false }).limit(1000);
  if (error) throw error;
  return (data ?? []) as OpenTask[];
}

/**
 * What a plan's items could repeat: the open tasks of the projects it adds
 * tasks to, what this conversation already suggests, and the agent's latest
 * comment on each task it comments on.
 */
async function loadDuplicateContext(actor: PlanActor, stored: StoredItem[], items: PlanItemRequest[]): Promise<DuplicateContext> {
  const { db, memberId } = actor;
  const projectIds = [...new Set(items.flatMap((item) => (item.type === 'create_task' ? [item.project_id] : [])))];
  const commentTaskIds = [...new Set(items.flatMap((item) => (item.type === 'comment' ? [item.task_id] : [])))];
  const since = new Date(Date.now() - REPEAT_COMMENT_HOURS * 3_600_000).toISOString();
  const [openTasks, comments] = await Promise.all([
    loadOpenTasks(db, projectIds),
    commentTaskIds.length
      ? db.from('task_comments').select('task_id, text, created_at').in('task_id', commentTaskIds).eq('user_id', memberId)
        .is('deleted_at', null).gte('created_at', since).order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (comments.error) throw comments.error;
  const lastComment = new Map<string, string>();
  for (const row of (comments.data ?? []) as { task_id: string; text: string }[]) {
    if (!lastComment.has(row.task_id)) lastComment.set(row.task_id, row.text);
  }
  return { openTasks, stored, lastComment };
}

/** Where a new task sits: under a task in this plan (parent_item), under an open task, or at the top of its project. */
function parentKey(row: { parent_task_id?: string | null; parent_item?: number }): string | null {
  return typeof row.parent_item === 'number' ? `item:${row.parent_item}` : row.parent_task_id ?? null;
}

/** The same value, a field left out reading as empty. */
export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** A waiting suggestion, new tasks only, as titles are compared. */
const asTitled = (item: StoredItem) => ({
  item, title: String(item.payload.title ?? ''), project_id: String(item.payload.project_id ?? ''), parent_task_id: (item.payload.parent_task_id as string | null) ?? null,
});

/** The waiting pieces of a waiting group. */
export const piecesOf = (parent: StoredItem, stored: StoredItem[]): StoredItem[] =>
  stored.filter((one) => one.plan_id === parent.plan_id && one.type === 'create_task' && one.state === 'pending' && parentItemOf(one.payload) === parent.position);

/** What makes a repeat of a new task worth showing: any of these said, and said differently. */
const TASK_DETAILS = ['due_date', 'suggested_assignee_id', 'description', 'priority', 'section_id'] as const;
const REMINDER_DETAILS = ['title', 'notes', 'remind_on', 'remind_at'] as const;

/**
 * A new version of a waiting suggestion over that one: what it says wins,
 * what it leaves out stays as it was. `different` when it says anything new,
 * `carried` when it keeps something only the waiting one said.
 */
export function overWaiting<T extends PlanItemRequest>(item: T, waiting: StoredItem): { item: T; different: boolean; carried: boolean } {
  const said = (value: unknown) => value !== undefined;
  const merge = (fields: readonly string[], next: Row, before: Row) => ({
    different: fields.some((key) => said(next[key]) && !sameValue(next[key], before[key])),
    kept: Object.fromEntries(fields.filter((key) => !said(next[key]) && said(before[key]) && before[key] !== null).map((key) => [key, before[key]])),
  });
  if (item.type === 'update_task') {
    const before = (waiting.payload.changes ?? {}) as Row;
    const next = item.changes as Row;
    const fields = [...new Set([...Object.keys(before), ...Object.keys(next)])];
    const { different } = merge(fields, next, before);
    // A date taken away (null) is a change of its own, so it is kept too.
    const kept = Object.fromEntries(Object.entries(before).filter(([key, value]) => said(value) && !said(next[key])));
    return { item: { ...item, changes: { ...kept, ...next } }, different, carried: Object.keys(kept).length > 0 };
  }
  if (item.type === 'create_task') {
    const { different, kept } = merge(TASK_DETAILS, item as Row, waiting.payload);
    // A subtask is always in its parent's section.
    if (parentKey(item)) delete kept.section_id;
    const files = [...new Set([...((waiting.payload.attachment_ids as string[] | undefined) ?? []), ...(item.attachment_ids ?? [])])];
    const tags = item.tags ?? (waiting.payload.tags as string[] | undefined);
    const newFile = (item.attachment_ids ?? []).some((id) => !((waiting.payload.attachment_ids as string[] | undefined) ?? []).includes(id));
    return {
      item: { ...item, ...kept, ...(files.length ? { attachment_ids: files } : {}), ...(tags ? { tags } : {}) },
      different: different || newFile,
      carried: Object.keys(kept).length > 0 || files.length > (item.attachment_ids ?? []).length,
    };
  }
  if (item.type === 'update_reminder') {
    const { different } = merge(REMINDER_DETAILS, item as Row, waiting.payload);
    const kept = Object.fromEntries(REMINDER_DETAILS.filter((key) => !said((item as Row)[key]) && said(waiting.payload[key])).map((key) => [key, waiting.payload[key]]));
    return { item: { ...item, ...kept }, different, carried: Object.keys(kept).length > 0 };
  }
  return { item, different: true, carried: false };
}

/** The waiting suggestion an item repeats, whatever the two say in detail: the same task named, or the same thing changed or saved. */
export function waitingTwin(item: PlanItemRequest, stored: StoredItem[]): StoredItem | null {
  const waiting = stored.filter((one) => one.type === item.type && one.state === 'pending');
  switch (item.type) {
    // A waiting piece of a group is compared only within that group.
    case 'create_task': return findSameWork(item.title, waiting.filter((one) => parentItemOf(one.payload) === null).map(asTitled)
      .filter((one) => one.project_id === item.project_id && parentKey(one) === parentKey(item)))?.item ?? null;
    case 'update_task': return waiting.find((one) => one.task_id === item.task_id) ?? null;
    case 'update_reminder': return waiting.find((one) => one.payload.reminder_id === item.reminder_id) ?? null;
    case 'create_contact': return waiting.find((one) => (item.email && one.payload.email
      ? one.payload.email === item.email
      : commentKey(String(one.payload.name ?? '')) === commentKey(item.name))) ?? null;
    default: return null;
  }
}

/** Why a merged suggestion waits although the new half alone would have applied. */
const MERGED_REASON = 'It builds on a suggestion that waits for your OK, so it waits too.';

/** What an item becomes once it takes a waiting one's place. */
type Outcome = Pick<Prepared, 'decision' | 'reason'> & Partial<Pick<Prepared, 'item' | 'replaces'>>;

function inPlaceOf(item: PlanItemRequest, decided: { decision: Decision; reason: string }, target: StoredItem): Outcome & { item: PlanItemRequest } {
  const over = overWaiting(item, target);
  // Nothing a waiting suggestion says is applied unseen because a newer message was trusted more.
  return { ...(over.carried && decided.decision !== 'propose' ? { decision: 'propose' as const, reason: MERGED_REASON } : decided), item: over.item, replaces: target.id };
}

/**
 * Repeats, and newer versions. A suggestion that names the one it replaces,
 * or that repeats a waiting one with something different, takes its place;
 * a plain repeat (of one waiting, or of one earlier in this plan) is skipped,
 * so nobody sees it twice. A new task that repeats an open one, or one this
 * plan makes, waits for a person with a reason naming it, whatever the policy
 * decided. A comment that repeats the agent's latest one on the task within a
 * day is skipped. What the policy already rejects stays so.
 *
 * `amends` is false for a message that may not be from who it says: it adds
 * suggestions, and takes none away.
 */
function duplicateDecision(item: PlanItemRequest, decided: { decision: Decision; reason: string }, context: DuplicateContext, earlier: Prepared[], amends: boolean): Outcome {
  if (decided.decision === 'reject') return decided;
  const taken = new Set(earlier.flatMap((one) => (one.replaces ? [one.replaces] : [])));
  const named = item.replaces_item_id ? context.stored.find((one) => one.id === item.replaces_item_id) : undefined;
  if (item.type === 'create_task' && named?.type === 'create_task' && ['accepting', 'accepted', 'done'].includes(named.state)) {
    return { decision: 'reject', reason: `Already added: '${String(named.payload.title ?? '').slice(0, 200)}'. Change that task instead.` };
  }
  const target = amends && named?.state === 'pending' && named.type !== 'ask' && !taken.has(named.id) ? named : null;
  const place = target ? { replaces: target.id } : {};
  if (item.type === 'comment') {
    if (decided.decision === 'propose') return { ...decided, ...place };
    const last = context.lastComment.get(item.task_id);
    return last !== undefined && commentKey(last) === commentKey(item.text)
      ? { decision: 'reject', reason: 'Same as the comment already left on this task in the last day.' }
      : { ...decided, ...place };
  }
  const others = target ? context.stored.filter((one) => one.id !== target.id) : context.stored;
  const twin = waitingTwin(item, others);
  if (item.type !== 'create_task') {
    if (target || !twin) return { ...decided, ...place };
    if (item.type === 'create_contact') return { decision: 'reject', reason: `Already suggested: '${String(twin.payload.name ?? '').slice(0, 200)}'.` };
    if (!overWaiting(item, twin).different) return { decision: 'reject', reason: 'Already suggested: the same change waits for an OK.' };
    return amends && !taken.has(twin.id) ? inPlaceOf(item, decided, twin) : decided;
  }
  if (twin) {
    if (!target && amends && !taken.has(twin.id) && overWaiting(item, twin).different) return inPlaceOf(item, decided, twin);
    return { decision: 'reject', reason: `Already suggested: '${String(twin.payload.title ?? '')}'.` };
  }
  // A piece of a group is compared with its siblings in the group, a subtask
  // with its siblings, a task with the project's other top-level tasks.
  const key = parentKey(item);
  const alike = (row: { project_id: string; parent_task_id?: string | null; parent_item?: number }) => row.project_id === item.project_id && parentKey(row) === key;
  const siblings = earlier.flatMap((p) => (p.item.type === 'create_task' && alike(p.item) ? [{ title: p.item.title, waits: p.decision === 'propose' }] : []));
  const waiting = findSameWork(item.title, siblings.filter((s) => s.waits));
  if (waiting) return { decision: 'reject', reason: `Already suggested: '${waiting.title}'.` };
  const inPlan = findSameWork(item.title, siblings.filter((s) => !s.waits));
  if (inPlan) return { decision: 'propose', reason: `Looks like '${inPlan.title}', also in this plan.`, ...place };
  const openTask = findSameWork(item.title, context.openTasks.filter(alike));
  if (openTask) return { decision: 'propose', reason: `Looks like '${openTask.title}', already open.`, ...place };
  return { ...decided, ...place };
}

/**
 * A group that takes another's place takes its waiting steps along: a step
 * said again replaces the old one, and one not said again comes with it, so
 * an update never loses a step. Only an agent that named the group it
 * replaces and listed its steps means the rest to go (settleReplaced takes
 * those off with their parent).
 */
function carrySteps(prepared: Prepared[], stored: StoredItem[]): void {
  for (const [index, parent] of [...prepared.entries()]) {
    if (parent.item.type !== 'create_task' || !parent.replaces || parent.decision === 'reject') continue;
    const target = stored.find((one) => one.id === parent.replaces);
    const old = target ? piecesOf(target, stored) : [];
    if (!old.length) continue;
    const steps = prepared.filter((one) => one.item.type === 'create_task' && one.item.parent_item === index && one.decision !== 'reject');
    const matched = new Set<string>();
    for (const step of steps) {
      const same = step.replaces ? null : findSameWork((step.item as { title: string }).title, old.filter((one) => !matched.has(one.id)).map(asTitled));
      if (step.replaces) matched.add(step.replaces);
      if (!same) continue;
      matched.add(same.item.id);
      Object.assign(step, inPlaceOf(step.item, step, same.item));
    }
    if (parent.item.replaces_item_id && steps.length) continue;
    const { parent_item: group, parent_task_id: under, project_id: projectId } = parent.item;
    for (const piece of old.filter((one) => !matched.has(one.id))) {
      const { parent_item: _old, ...payload } = piece.payload;
      prepared.push({
        item: { ...payload, project_id: projectId, ...(under ? { parent_task_id: under } : { parent_item: group ?? index }) } as PlanItemRequest,
        projectId, taskId: null, decision: 'propose', reason: PARENT_WAITS_REASON, replaces: piece.id,
      });
    }
  }
}

/** Why a piece of a group goes no further than its parent. */
const PARENT_SKIPPED_REASON = 'Its parent task was not added.';
const PARENT_WAITS_REASON = 'Its parent task waits for your OK, so this waits with it.';

/**
 * A group's piece is never more applied than its parent: skipped when the
 * parent is, a suggestion when the parent is one. It may be more careful
 * than its parent (a suggestion under an applied task).
 */
function groupDecisions(prepared: Prepared[]): void {
  for (const child of prepared) {
    if (child.item.type !== 'create_task' || typeof child.item.parent_item !== 'number') continue;
    const parent = prepared[child.item.parent_item];
    if (!parent || child.decision === 'reject') continue;
    if (parent.decision === 'reject') Object.assign(child, { decision: 'reject', reason: PARENT_SKIPPED_REASON });
    else if (parent.decision === 'propose' && child.decision !== 'propose') {
      Object.assign(child, { decision: 'propose', reason: child.decision === 'apply_unsure' ? child.reason : PARENT_WAITS_REASON });
    }
  }
}

async function conversationMessages(db: SupabaseClient, conversationId: string): Promise<string[]> {
  const { data, error } = await comms(db).from('messages').select('id').eq('thread_id', conversationId);
  if (error) throw error;
  return ((data ?? []) as { id: string }[]).map((row) => row.id);
}

/** Why a suggestion somebody asked for in the chat waits. */
const CHAT_REASON = 'Asked for in the chat.';

/**
 * Checks every item and decides it. Any invalid item rejects the plan (422
 * with each problem). With no facts the items were asked for in the chat
 * (plan-changes.ts): they are checked the same way and always wait.
 */
export async function prepare(actor: PlanActor, message: PlanMessage, facts: MessageFacts | null, body: Pick<PlanRequest, 'items' | 'suspicious'>, stored: StoredItem[]): Promise<Prepared[]> {
  const { db, access, channel } = actor;
  const items = body.items;
  const problems: { index: number; reason: string }[] = [];

  // Earlier items a revert names: on this inbox, with the task each touched.
  const revertIds = items.flatMap((item) => (item.type === 'revert_item' ? [item.plan_item_id] : []));
  const { data: revertRows, error: revertError } = revertIds.length
    ? await comms(db).from('plan_items').select('id, type, state, task_id, conversation_id').in('id', revertIds)
    : { data: [], error: null };
  if (revertError) throw revertError;
  const revertConversations = [...new Set(((revertRows ?? []) as Row[]).map((row) => row.conversation_id as string))];
  const { data: revertInboxRows, error: revertInboxError } = revertConversations.length
    ? await comms(db).from('conversations').select('id, inbox_id').in('id', revertConversations)
    : { data: [], error: null };
  if (revertInboxError) throw revertInboxError;
  const inboxOf = new Map(((revertInboxRows ?? []) as { id: string; inbox_id: string }[]).map((row) => [row.id, row.inbox_id]));
  const reverts = new Map<string, Row & { inbox_id?: string }>(((revertRows ?? []) as Row[]).map((row) => [row.id as string, { ...row, inbox_id: inboxOf.get(row.conversation_id as string) }]));

  const taskIds = [
    ...items.flatMap((item) => (itemTaskId(item) ? [itemTaskId(item)!] : [])),
    ...items.flatMap((item) => (item.type === 'create_task' && item.parent_task_id ? [item.parent_task_id] : [])),
    ...((revertRows ?? []) as Row[]).map((row) => row.task_id as string | null).filter((id): id is string => !!id),
  ];
  const tasks = await loadTasks(db, taskIds);

  const projectIds = [...new Set(items.flatMap((item) => {
    const named = [item.type === 'update_task' ? item.changes.project_id : undefined, 'project_id' in item ? item.project_id : undefined];
    return named.filter((id): id is string => typeof id === 'string');
  }).concat([...tasks.values()].map((task) => task.project_id)))];
  const { data: projectRows, error: projectError } = projectIds.length
    ? await db.from('projects').select('id, status, archived_at').in('id', projectIds).is('deleted_at', null)
    : { data: [], error: null };
  if (projectError) throw projectError;
  const projects = new Map(((projectRows ?? []) as { id: string; status: string; archived_at: string | null }[]).map((p) => [p.id, p]));
  // Projects a guest belongs to: guests may be the client's own people.
  const { data: guestRows, error: guestError } = projectIds.length
    ? await db.from('project_members').select('project_id, member:team_members!inner(role)').in('project_id', projectIds).eq('member.role', 'guest')
    : { data: [], error: null };
  if (guestError) throw guestError;
  const guestProjects = new Set(((guestRows ?? []) as { project_id: string }[]).map((row) => row.project_id));

  // The message's scope for each project, as the database decides it.
  const sources = new Map<string, string | null>();
  for (const projectId of projects.keys()) {
    const { data, error } = await comms(db).rpc('scope_source', { p_message_id: message.id, p_project_id: projectId });
    if (error) throw error;
    sources.set(projectId, (data as string | null) ?? null);
  }

  // Attachments must be this message's; asked for in the chat, the conversation's.
  const attachmentIds = items.flatMap((item) => ('attachment_ids' in item && item.attachment_ids ? item.attachment_ids : []));
  const { data: attachmentRows, error: attachmentError } = attachmentIds.length
    ? await comms(db).from('attachments').select('id').in('message_id', facts ? [message.id] : await conversationMessages(db, message.thread_id)).in('id', attachmentIds)
    : { data: [], error: null };
  if (attachmentError) throw attachmentError;
  const ownAttachments = new Set(((attachmentRows ?? []) as { id: string }[]).map((row) => row.id));

  // Reminders an item edits, leads it logs on, points it amends.
  const reminderIds = items.flatMap((item) => ('reminder_id' in item ? [item.reminder_id] : []));
  const { data: reminderRows, error: reminderError } = reminderIds.length
    ? await db.from('reminders').select('id, source_message_id').in('id', reminderIds).is('deleted_at', null)
    : { data: [], error: null };
  if (reminderError) throw reminderError;
  // Only a reminder an email of this conversation set: a message never edits anyone else's.
  const threadMessages = new Set(reminderIds.length ? await conversationMessages(db, message.thread_id) : []);
  const reminders = new Set(((reminderRows ?? []) as { id: string; source_message_id: string | null }[])
    .filter((row) => !!row.source_message_id && threadMessages.has(row.source_message_id)).map((row) => row.id));
  const salesOn = isModuleEnabled(access, 'sales');
  const leadIds = salesOn ? items.flatMap((item) => (item.type === 'log_interaction' ? [item.lead_id] : [])) : [];
  const { data: leadRows, error: leadError } = leadIds.length
    ? await db.from('leads').select('id').in('id', leadIds).is('deleted_at', null)
    : { data: [], error: null };
  if (leadError) throw leadError;
  const leads = new Set(((leadRows ?? []) as { id: string }[]).map((row) => row.id));
  const pointIds = items.flatMap((item) => (item.type === 'reply_owed' && item.point_id ? [item.point_id] : []));
  const { data: pointRows, error: pointError } = pointIds.length
    ? await comms(db).from('reply_points').select('id').eq('conversation_id', message.thread_id).in('id', pointIds)
    : { data: [], error: null };
  if (pointError) throw pointError;
  const points = new Set(((pointRows ?? []) as { id: string }[]).map((row) => row.id));
  // A personal assistant whose person switched off "Create tasks for me" or
  // "Remind me": those items are problems, so nothing is half applied.
  const switchedOff = await assistantSwitchesOff(db, actor.memberId, access);
  const duplicates = facts ? await loadDuplicateContext(actor, stored, items) : null;
  // The section a new task goes in, by its project.
  const sectionIds = [...new Set(items.flatMap((item) => (item.type === 'create_task' && item.section_id ? [item.section_id] : [])))];
  const { data: sectionRows, error: sectionError } = sectionIds.length
    ? await db.from('initiatives').select('id, project_id').in('id', sectionIds).is('deleted_at', null)
    : { data: [], error: null };
  if (sectionError) throw sectionError;
  const sectionProject = new Map(((sectionRows ?? []) as { id: string; project_id: string }[]).map((row) => [row.id, row.project_id]));
  // Who a new task is suggested for must be an active member.
  const suggestedIds = [...new Set(items.flatMap((item) => (item.type === 'create_task' && item.suggested_assignee_id ? [item.suggested_assignee_id] : [])))];
  const { data: memberRows, error: memberError } = suggestedIds.length
    ? await db.from('team_members').select('id, status').in('id', suggestedIds)
    : { data: [], error: null };
  if (memberError) throw memberError;
  const activeMembers = new Set(((memberRows ?? []) as { id: string; status: string | null }[]).filter((row) => (row.status ?? 'active') === 'active').map((row) => row.id));
  // A personal inbox's person instructing their agent: held to their own permissions and reach, as their Add would be.
  const speakerAccess = facts?.inboxPerson && facts.senderMemberId ? await resolveMemberAccess(db, facts.senderMemberId) : null;
  const speakerReach = new Map<number, boolean>();
  if (speakerAccess && facts?.senderMemberId) {
    const person = { access: speakerAccess, memberId: facts.senderMemberId, channel: 'app' as const };
    for (const [index, item] of items.entries()) speakerReach.set(index, (await reachOf(db, person, item)) === 'ok' && !await refusalFor(db, person, { type: item.type, payload: item }));
  } else if (facts?.inboxPerson) {
    // Their access could not be read: nothing applies on their word alone.
    items.forEach((_, index) => speakerReach.set(index, false));
  }

  const prepared: Prepared[] = [];
  items.forEach((item, index) => {
    const problem = (reason: string) => problems.push({ index, reason });
    const taskId = itemTaskId(item);
    if (taskId && !tasks.has(taskId)) problem('task_not_found');
    const projectId = itemProject(item, tasks);
    if (projectId && !projects.has(projectId)) problem('project_not_found');
    if (projectId && projects.has(projectId) && !accessAllowsProject(access, projectId, channel)) problem('project_scope_denied');
    if ('attachment_ids' in item && item.attachment_ids?.some((id) => !ownAttachments.has(id))) problem('attachment_not_on_this_message');
    if ('reminder_id' in item && !reminders.has(item.reminder_id)) problem('reminder_not_on_this_conversation');
    if (item.type === 'log_interaction' && salesOn && !leads.has(item.lead_id)) problem('lead_not_found');
    if (item.type === 'reply_owed' && item.point_id && !points.has(item.point_id)) problem('reply_point_not_on_this_conversation');
    if (item.type === 'create_task' && switchedOff.has('create_tasks')) problem('assistant_switch_off_create_tasks');
    if (item.type === 'add_reminder' && switchedOff.has('remind_me')) problem('assistant_switch_off_remind_me');
    if (item.type === 'revert_item') {
      const target = reverts.get(item.plan_item_id);
      if (!target || target.inbox_id !== message.inbox_id) problem('plan_item_not_found');
    }
    if (item.type === 'propose_mapping') {
      if (item.address && !normalizeAddress(item.address)) problem('address_invalid');
      if (item.domain && !isHostname(item.domain)) problem('domain_invalid');
    }
    if (item.type === 'add_reminder' && item.task_id && item.project_id && tasks.get(item.task_id)?.project_id !== item.project_id) {
      problem('project_does_not_match_task');
    }
    // A group's piece goes under another new task of this plan: a top-level one, in the same project.
    if (item.type === 'create_task' && item.parent_item !== undefined) {
      const parent = items[item.parent_item];
      if (item.parent_task_id) problem('parent_item_and_parent_task_id');
      else if (item.parent_item === index || !parent || parent.type !== 'create_task') problem('parent_item_invalid');
      else if (parent.parent_item !== undefined || parent.parent_task_id) problem('parent_item_has_parent');
      else if (parent.project_id !== item.project_id) problem('project_does_not_match_parent_item');
    }
    if (item.type === 'create_task' && item.section_id && sectionProject.get(item.section_id) !== item.project_id) problem('section_not_in_project');
    if (item.replaces_item_id && !stored.some((one) => one.id === item.replaces_item_id)) problem('replaces_item_not_on_this_conversation');
    if (item.type === 'create_task' && item.suggested_assignee_id && !activeMembers.has(item.suggested_assignee_id)) problem('suggested_assignee_not_found');
    // A subtask goes under an open, top-level task of the same project.
    if (item.type === 'create_task' && item.parent_task_id) {
      const parent = tasks.get(item.parent_task_id);
      if (!parent) problem('parent_task_not_found');
      else if (parent.project_id !== item.project_id) problem('project_does_not_match_parent_task');
      else if (parent.parent_task_id) problem('parent_task_is_a_subtask');
      else if (parent.status === 'done') problem('parent_task_done');
    }

    const task = taskId ? tasks.get(taskId) : undefined;
    const project = projectId ? projects.get(projectId) : undefined;
    // Moving a task: its current project must be in reach and in scope too.
    const moveFrom = item.type === 'update_task' && item.changes.project_id && task && item.changes.project_id !== task.project_id ? task.project_id : null;
    if (moveFrom && !accessAllowsProject(access, moveFrom, channel)) problem('project_scope_denied');
    const changes = item.type === 'update_task' ? Object.keys(item.changes).filter((key) => (item.changes as Row)[key] !== undefined) : undefined;
    const revertTarget = item.type === 'revert_item' ? reverts.get(item.plan_item_id) : undefined;
    const revertTask = revertTarget?.task_id ? tasks.get(revertTarget.task_id as string) : undefined;
    const policyItem: PolicyItem = {
      type: item.type,
      intent: item.intent,
      addressee: item.addressee,
      confidence: item.confidence,
      hasProject: !!projectId,
      projectSource: projectId && !(moveFrom && !sources.get(moveFrom)) ? sources.get(projectId) ?? null : null,
      projectStatus: project ? (project.archived_at ? 'archived' : project.status as 'active' | 'completed' | 'archived') : null,
      projectHasGuests: !!projectId && guestProjects.has(projectId),
      changes,
      // A reminder with no date applies as unsure at most.
      undated: item.type === 'add_reminder' ? !item.remind_on : undefined,
      changesPersonSet: task ? !task.agentMade || task.personTouched : undefined,
      // A revert of something a person approved, or worked on since, waits for them.
      targetUntouched: item.type === 'revert_item'
        ? (revertTarget?.state === 'accepted' ? false : revertTask ? revertTask.agentMade && !revertTask.personTouched : true)
        : task ? task.agentMade && !task.personTouched : undefined,
      teammateOwnReview: !!task && facts?.speaker === 'teammate' && !!facts.senderMemberId && task.assignees.includes(facts.senderMemberId),
      speakerReach: speakerReach.get(index),
    };
    // An item for a module that is switched off (Leads, Contacts) is recorded as
    // skipped, so the plan still shows what the agent saw while nothing reaches it.
    const decided: { decision: Decision; reason: string } = moduleOffFor(access, item.type)
      ? { decision: 'reject', reason: 'module_off' }
      : facts ? decideItem({ ...facts, suspicious: body.suspicious }, policyItem) : { decision: 'propose', reason: CHAT_REASON };
    const earlierInPlan = prepared.filter((p) => p.decision !== 'reject');
    const outcome = facts && duplicates
      ? duplicateDecision(item, decided, duplicates, earlierInPlan, amendsPlan(facts, body.suspicious))
      : { ...decided, ...(item.replaces_item_id ? { replaces: item.replaces_item_id } : {}) };
    prepared.push({ item, projectId, taskId, ...outcome });
  });
  if (problems.length) {
    throw unprocessable('Some items cannot be used as they are: nothing was recorded.', { reason: 'invalid_items', items: problems });
  }
  carrySteps(prepared, stored);
  groupDecisions(prepared);
  return prepared;
}

/** A message that may not be from who it says only adds suggestions: it never takes one away, nor says a reply is no longer owed. */
function amendsPlan(facts: MessageFacts, suspicious: boolean): boolean {
  return !suspicious && standingFor(facts) !== 'suspicious';
}

// ---------------------------------------------------------------------------
// Applying one item
// ---------------------------------------------------------------------------

function filesContext(actor: PlanActor, assistant: AgentCaller | null): TaskFilesContext {
  return {
    db: actor.db, access: actor.access, memberId: actor.memberId, channel: actor.channel, scopes: actor.scopes,
    assistantActions: assistant ? ['inbox.read'] : undefined,
  };
}

const callerOf = (actor: PlanActor, assistant: AgentCaller | null): AgentCaller => assistant ?? { memberId: actor.memberId, access: actor.access, scopes: actor.channel === 'app' ? null : actor.scopes ?? [] };

async function link(actor: PlanActor, message: PlanMessage, taskId: string, relation: 'created' | 'updated' | 'related') {
  const { data, error } = await comms(actor.db).rpc('link_message_task', {
    p_message_id: message.id, p_task_id: taskId, p_relation: relation, p_member_id: actor.memberId, p_as_person: actor.asPerson,
  });
  if (error) throw error;
  return data as Row;
}

const planDenied = () => new PlanError(403, 'FORBIDDEN', 'The original assistant cannot apply this plan.');

function samePlanOrigin(row: Row, actor: PlanActor, origin: Row) {
  if (row.assistant_person_id !== origin.assistant_person_id || row.assistant_key_id !== origin.assistant_key_id
    || (origin.assistant_person_id && row.member_id !== actor.memberId)) throw planDenied();
}

/** Keep the proposing key's authority separate from the accepting person's. */
async function planAssistant(db: SupabaseClient, message: PlanMessage, origin: Row, items: PlanItemRequest[]): Promise<AgentCaller | null> {
  // The item read already checked who proposed it. Only skip the extra
  // lookup for a confirmed non-personal author with no assistant binding.
  const proposer = origin.proposer as { delegate_of: string | null } | null;
  if (!origin.assistant_person_id && !origin.assistant_key_id && proposer?.delegate_of === null) return null;
  const assistant = await checkAssistantJob(db, origin.member_id as string | null, origin, 'POST',
    '/api/v1/inbox/messages/{id}/plan', { items });
  if (!assistant) return null;
  if (!await withRequestMemo(() => memberTriagesInbox(db, assistant.memberId, assistant.access, 'api', message.inbox_id))) throw planDenied();
  await assertAssistantThread(db, assistant.access, message.thread_id);
  return assistant;
}

/** A live section of this project. */
async function sectionInProject(db: SupabaseClient, sectionId: string, projectId: string): Promise<boolean> {
  const { data, error } = await db.from('initiatives').select('id').eq('id', sectionId).eq('project_id', projectId).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  return !!data;
}

/** Saving a contact needs what POST /api/v1/contacts needs. */
function savesContacts(actor: PlanActor): boolean {
  return callerHolds(callerOf(actor, null), 'contacts.manage');
}

const CONTACT_DENIED = 'Saving a contact needs permission to manage contacts';

function assertSavesContacts(actor: PlanActor): void {
  if (!savesContacts(actor)) throw new PlanError(403, 'FORBIDDEN', CONTACT_DENIED, { reason: 'missing_permission', permission: 'contacts.manage' });
}

/** The live contact with this email, however it is written. */
async function contactByEmail(db: SupabaseClient, email: string): Promise<string | null> {
  const { data, error } = await db.from('contacts').select('id, email').ilike('email', email.replace(/[\\%_]/g, '\\$&')).is('deleted_at', null).order('created_at').limit(1);
  if (error) throw error;
  return ((data ?? []) as { id: string }[])[0]?.id ?? null;
}

/** Puts a contact on a project; null when they already were. */
async function linkContact(db: SupabaseClient, contactId: string, projectId: string): Promise<string | null> {
  const { data, error } = await db.from('project_contacts').select('id').eq('project_id', projectId).eq('contact_id', contactId).maybeSingle();
  if (error) throw error;
  if (data) return null;
  try {
    return (await addProjectContact(db, projectId, contactId, 'Stakeholder', null, false)).id;
  } catch (linkError) {
    // Added by someone else at the same moment: as it should be.
    if ((linkError as { code?: string }).code === '23505') return null;
    throw linkError;
  }
}

/** Applies one item; returns what it did (ids created, values replaced) for undo. */
export async function applyItem(actor: PlanActor, message: PlanMessage, item: PlanItemRequest, existing: Row = {}, source?: Row): Promise<Row> {
  const off = moduleOffFor(actor.access, item.type);
  if (off) throw moduleOff(off);
  const { db, memberId } = actor;
  if (!source && existing.plan_id) {
    const loaded = existing.plan as Row | undefined;
    if (loaded?.message_id === message.id && loaded.id === existing.plan_id && 'member_id' in loaded) source = loaded;
  }
  if (!source && existing.plan_id) {
    const { data, error } = await comms(db).from('plans').select('member_id, assistant_key_id, assistant_person_id')
      .eq('id', existing.plan_id as string).eq('message_id', message.id).single();
    if (error) throw error;
    source = data as Row;
  }
  if (!source && actor.access.principal_id) {
    source = { ...await assistantJobOrigin(db, actor.access, actor.apiKeyId), member_id: memberId };
  }
  // Their own assistant's suggestion, approved by them: theirs to do. Anybody else's OK stays within the assistant's limits.
  const forThemself = !!source && actor.asPerson && await decidesForThemself(db, actor.access, source.member_id as string | null, source);
  const assistant = source && !forThemself ? await planAssistant(db, message, source, [item]) : null;
  // Whose assistant suggested it: what nobody else is named for is theirs.
  const principal = assistant?.access.principal_id ?? (forThemself ? memberId : null);
  if (assistant) {
    if (!actor.asPerson) {
      if (memberId !== assistant.memberId || actor.apiKeyId !== source?.assistant_key_id) throw planDenied();
      actor = { ...actor, access: assistant.access, scopes: assistant.scopes ?? [] };
    }
    if (await reachOf(db, { ...assistant, channel: 'api' }, item, assistant) !== 'ok') throw planDenied();
  }
  const { access } = actor;
  const owner = principal ?? await ownerId(db);
  // The inbox's defaults, used only where an item leaves the field out; unset, the Owner as before.
  const defaults = await inboxDefaults(db, message.inbox_id);
  // A retry of this item: what an earlier try already did, and since when to look.
  const prior = (existing.result ?? {}) as Row;
  const since = (existing.created_at as string | undefined) ?? new Date(0).toISOString();
  const save = async (partial: Row) => {
    if (!existing.id) return;
    const { error } = await comms(db).from('plan_items').update({ result: { ...prior, ...partial }, task_id: (partial.task_id as string | undefined) ?? null }).eq('id', existing.id as string);
    if (error) throw error;
  };
  switch (item.type) {
    case 'create_task': {
      // A retry never makes a second task (or suggestion): the id is saved the moment it exists.
      if (prior.suggestion_id) return { ...prior, task_id: null };
      let taskId = (prior.task_id as string | undefined) ?? null;
      if (!taskId) {
        const canAssignOthers = accessAllows(access, 'tasks.manage_all', actor.channel) && (!assistant || callerHolds(assistant, 'tasks.manage_all'));
        // Who does it: a person adding it gives it to the member the agent suggested, when that member
        // can open the project. Otherwise (and always when the agent applies it) the inbox's default
        // assignees who can open the project, else the Owner.
        const suggested = actor.asPerson && canAssignOthers && item.suggested_assignee_id
          && await canTakeWork(db, item.suggested_assignee_id, item.project_id) ? [item.suggested_assignee_id] : null;
        const people = suggested ?? (await defaultAssigneesForProject(db, defaults, item.project_id)) ?? (owner ? [owner] : null);
        const assignee = people && canAssignOthers ? people : undefined;
        const body = {
          project_id: item.project_id,
          // A subtask takes its parent's section. One gone since leaves the task without a section, never unmade.
          ...(item.parent_task_id ? { parent_task_id: item.parent_task_id }
            : item.section_id && await sectionInProject(db, item.section_id, item.project_id) ? { initiative_id: item.section_id } : {}),
          title: item.title,
          description: item.description ?? '',
          ...(item.due_date !== undefined ? { due_date: item.due_date } : {}),
          ...(item.priority ? { priority: item.priority } : {}),
          ...(item.tags?.length ? { tags: item.tags } : {}),
          ...(assignee ? { assignee_ids: assignee } : {}),
          source_note: sourceNote(message),
        };
        // Whether an email's tasks wait is the inbox's own switch (triage-policy), not the agent's
        // create policy: that one covers the tasks it adds anywhere else.
        const created = await createTaskAs({ supabase: db, memberId, access, canAssignOthers, channel: actor.channel }, body);
        taskId = created.id as string;
        await save({ task_id: taskId });
      }
      const task = { id: taskId };
      await link(actor, message, task.id, 'created');
      const files: string[] = [];
      for (const attachmentId of item.attachment_ids ?? []) {
        const { file } = await addTaskFile(filesContext(actor, assistant), task.id, { email_attachment_id: attachmentId });
        files.push(file.id);
      }
      return { task_id: task.id, task_file_ids: files, suggested_assignee_id: item.suggested_assignee_id ?? null };
    }
    case 'update_task': {
      const { data: before, error } = await db.from('tasks').select('id, project_id, due_date, priority, description, status').eq('id', item.task_id).is('deleted_at', null).single();
      if (error) throw error;
      const changes = Object.fromEntries(Object.entries(item.changes).filter(([, value]) => value !== undefined));
      if (changes.project_id && changes.project_id !== before.project_id) {
        const { count } = await db.from('task_dependencies').select('task_id', { count: 'exact', head: true }).eq('task_id', item.task_id);
        if (count) throw unprocessable('This task has blockers in its project, so it is moved by hand.', { reason: 'task_has_blockers' });
      }
      const previous = Object.fromEntries(Object.keys(changes).map((key) => [key, (before as Row)[key] ?? null]));
      await patchTask(db, item.task_id, changes);
      const followed = 'due_date' in changes || 'status' in changes ? await settleTemplateTasks(db, callerOf(actor, assistant), [item.task_id]) : [];
      await link(actor, message, item.task_id, 'updated');
      return { task_id: item.task_id, before: previous, after: changes, ...(followed.length ? { followed } : {}) };
    }
    case 'comment': {
      const { data: same } = existing.id
        ? await db.from('task_comments').select('id').eq('task_id', item.task_id).eq('user_id', memberId).eq('text', item.text)
          .is('deleted_at', null).gte('created_at', since).limit(1)
        : { data: [] };
      const comment = ((same ?? []) as { id: string }[])[0] ?? await insertComment(db, item.task_id, memberId, item.text);
      await link(actor, message, item.task_id, 'updated');
      return { comment_id: comment.id, task_id: item.task_id };
    }
    case 'attach_file': {
      const files: string[] = [];
      for (const attachmentId of item.attachment_ids) {
        const { file } = await addTaskFile(filesContext(actor, assistant), item.task_id, { email_attachment_id: attachmentId });
        files.push(file.id);
      }
      await link(actor, message, item.task_id, 'updated');
      return { task_id: item.task_id, task_file_ids: files };
    }
    case 'add_reminder': {
      const { data: earlier } = await db.from('reminders').select('id').eq('source_message_id', message.id).eq('title', item.title).is('deleted_at', null).limit(1);
      const found = ((earlier ?? []) as { id: string }[])[0];
      // Personal reminders stay with that person. Shared inboxes use the default assignee or the Owner.
      const reminderOwner = principal ?? ((await defaultAssigneeIds(db, defaults)) ?? [])[0] ?? owner;
      const fallbackProject = !item.task_id && !item.project_id ? await defaultProjectForMessage(db, defaults, message.id) : null;
      let reminderProject: string | null = null;
      if (fallbackProject && accessAllowsProject(access, fallbackProject, actor.channel)) {
        const { data: inScope, error: scopeError } = await comms(db).rpc('scope_source', { p_message_id: message.id, p_project_id: fallbackProject });
        if (scopeError) throw scopeError;
        if (assistant && inScope && await reachOf(db, { ...assistant, channel: 'api' },
          { ...item, project_id: fallbackProject }, assistant) !== 'ok') throw planDenied();
        reminderProject = inScope ? fallbackProject : null;
      }
      // Only shared inbox defaults may fall back to the workspace Owner.
      const reminder = found ?? await createReminder(db, access, memberId, {
        title: item.title,
        notes: item.notes,
        remind_on: item.remind_on ?? null,
        remind_at: item.remind_at ?? null,
        task_id: item.task_id ?? null,
        project_id: item.task_id ? null : item.project_id ?? reminderProject,
        ...(reminderOwner && reminderOwner !== memberId && access.role === 'agent' ? { owner_id: reminderOwner } : {}),
        source_message_id: message.id,
      }, actor.channel, { fallbackOwnerId: principal ? undefined : owner ?? undefined });
      return { reminder_id: (reminder as { id: string }).id };
    }
    case 'update_reminder':
    case 'complete_reminder': {
      const { data: before, error } = await db.from('reminders').select('id, title, notes, remind_on, remind_at, status').eq('id', item.reminder_id).is('deleted_at', null).single();
      if (error) throw error;
      const patch: Row = item.type === 'complete_reminder'
        ? { status: 'done', completed_by: memberId }
        : Object.fromEntries(Object.entries({ title: item.title, notes: item.notes, remind_on: item.remind_on, remind_at: item.remind_at }).filter(([, v]) => v !== undefined));
      if (patch.remind_on === null) patch.remind_at = null;
      const { error: updateError } = await db.from('reminders').update(patch).eq('id', item.reminder_id).is('deleted_at', null);
      if (updateError) throw updateError;
      return { reminder_id: item.reminder_id, before: Object.fromEntries(Object.keys(patch).filter((k) => k !== 'completed_by').map((k) => [k, (before as Row)[k] ?? null])) };
    }
    case 'link_task':
      await link(actor, message, item.task_id, item.relation);
      return { task_id: item.task_id, relation: item.relation };
    case 'file_project': {
      const { data, error } = await comms(db).rpc('file_message_project', {
        p_message_id: message.id, p_project_id: item.project_id, p_member_id: memberId, p_as_person: actor.asPerson,
      });
      if (error) throw error;
      return { project_id: item.project_id, source: data };
    }
    case 'reply_owed': {
      const fields = {
        conversation_id: message.thread_id,
        message_id: message.id,
        plan_item_id: (existing.id as string | undefined) ?? null,
        project_id: item.project_id ?? null,
        who: item.who,
        what: item.what,
        kind: item.kind,
        to_agent: item.to_agent ?? false,
        note: item.note ?? null,
        by_when: item.by_when ?? null,
        urgent: item.urgent ?? false,
      };
      if (item.point_id) {
        const { data: before, error } = await comms(db).from('reply_points').select('*').eq('id', item.point_id).single();
        if (error) throw error;
        const { error: updateError } = await comms(db).from('reply_points').update({ ...fields, state: 'open', resolved_at: null, resolved_by: null }).eq('id', item.point_id);
        if (updateError) throw updateError;
        return { point_id: item.point_id, before };
      }
      const { data: same } = existing.id
        ? await comms(db).from('reply_points').select('id').eq('plan_item_id', existing.id as string).limit(1)
        : { data: [] };
      const found = ((same ?? []) as { id: string }[])[0];
      if (found) return { point_id: found.id };
      const { data, error } = await comms(db).from('reply_points').insert(fields).select('id').single();
      if (error) throw error;
      return { point_id: (data as { id: string }).id };
    }
    case 'revert_item':
      return { reverted: item.plan_item_id, undone: await undoItem(actor, item.plan_item_id) };
    case 'mute_conversation': {
      const { error } = await comms(db).from('conversations').update({ muted_at: new Date().toISOString(), muted_by: memberId }).eq('id', message.thread_id);
      if (error) throw error;
      return { conversation_id: message.thread_id };
    }
    case 'add_context': {
      const { data: same } = await db.from('project_context').select('id').eq('project_id', item.project_id).eq('content', item.content).eq('is_active', true).limit(1);
      const found = ((same ?? []) as { id: string }[])[0];
      if (found) return { context_id: found.id };
      const { data, error } = await db.from('project_context')
        .insert({ project_id: item.project_id, category: item.category, content: item.content, source: 'agent', is_active: true })
        .select('id').single();
      if (error) throw error;
      return { context_id: (data as { id: string }).id };
    }
    case 'propose_mapping': {
      const table = item.address ? 'client_addresses' : 'client_domains';
      const value = item.address ? { address: normalizeAddress(item.address) } : { domain: item.domain };
      // trash-checked: client addresses and client domains have no Trash.
      const { data, error } = await comms(db).from(table).upsert({ project_id: item.project_id, ...value, created_by: memberId }, {
        onConflict: item.address ? 'project_id,address' : 'domain,project_id', ignoreDuplicates: true,
      }).select('id');
      if (error) throw error;
      return { table, id: ((data ?? []) as { id: string }[])[0]?.id ?? null };
    }
    case 'create_lead': {
      const { data: same } = existing.id
        ? await db.from('leads').select('id').eq('name', item.name).eq('created_by', memberId).is('deleted_at', null).gte('created_at', since).limit(1)
        : { data: [] };
      const found = ((same ?? []) as { id: string }[])[0];
      if (found) return { lead_id: found.id };
      const { data, error } = await db.from('leads').insert({
        name: item.name, email: item.email ?? '', company: item.company ?? '', notes: item.notes ?? '',
        source: item.source ?? 'other', created_by: memberId,
      }).select('id').single();
      if (error) throw error;
      return { lead_id: (data as { id: string }).id };
    }
    case 'create_contact': {
      assertSavesContacts(actor);
      let contactId = (prior.contact_id as string | undefined) ?? null;
      let reused = prior.reused === true;
      if (!contactId) {
        const known = item.email ? await contactByEmail(db, item.email) : null;
        // Without an email only this item's own earlier try counts as the same person.
        const { data: same } = !known && !item.email && existing.id
          ? await db.from('contacts').select('id').eq('name', item.name).eq('created_by', memberId).is('deleted_at', null).gte('created_at', since).limit(1)
          : { data: [] };
        contactId = known ?? ((same ?? []) as { id: string }[])[0]?.id ?? null;
        reused = !!known;
      }
      if (!contactId) {
        const { data, error } = await db.from('contacts').insert({
          name: item.name, email: item.email ?? '', phone: item.phone ?? '', company: item.company ?? '', notes: item.notes ?? '',
          color: DEFAULT_ITEM_COLOR, created_by: memberId,
        }).select('id').single();
        if (error) throw error;
        contactId = (data as { id: string }).id;
      }
      // Saved before it is linked: a retry never saves the person twice, nor takes them for someone who was already there.
      await save({ contact_id: contactId, reused });
      const linkId = item.project_id ? await linkContact(db, contactId, item.project_id) : null;
      return { contact_id: contactId, reused, ...(linkId ?? prior.project_contact_id ? { project_contact_id: linkId ?? prior.project_contact_id, project_id: item.project_id } : {}) };
    }
    case 'log_interaction': {
      const { data: same } = existing.id
        ? await db.from('lead_interactions').select('id').eq('lead_id', item.lead_id).eq('title', item.title).eq('created_by', memberId)
          .is('deleted_at', null).gte('created_at', since).limit(1)
        : { data: [] };
      const found = ((same ?? []) as { id: string }[])[0];
      if (found) return { interaction_id: found.id };
      const { data, error } = await db.from('lead_interactions').insert({
        lead_id: item.lead_id, type: item.kind, title: item.title, description: item.description ?? '',
        scheduled_at: item.scheduled_at ?? null, created_by: memberId,
      }).select('id').single();
      if (error) throw error;
      return { interaction_id: (data as { id: string }).id };
    }
    case 'ask':
      return {};
  }
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

/** What starting on a task leaves behind in its history (a comment, a file and logged time are read from their own tables). */
const STARTED_KINDS = ['status', 'subtask', 'review'];

/**
 * The tasks these items made or changed that somebody other than `exceptId`
 * already works on: they moved its status, commented, logged time, ticked or
 * added a step, or added a file. For a task a suggestion only changed, that
 * is since it was approved. Agents do not count: what they did is taken back
 * with the task. By item id.
 */
export async function startedWork(db: SupabaseClient, items: Pick<Row, string>[], exceptId: string): Promise<Map<string, StartedWork>> {
  const applied = items.flatMap((item) => {
    const taskId = (item.task_id as string | null) ?? (((item.result ?? {}) as Row).task_id as string | undefined) ?? null;
    return ['create_task', 'update_task'].includes(item.type as string) && ['done', 'accepted'].includes(item.state as string) && taskId ? [{ item, taskId }] : [];
  });
  if (!applied.length) return new Map();
  const own = [...new Set(applied.map((one) => one.taskId))];
  const { data: taskRows, error: taskError } = await db.from('tasks').select('id, title, parent_task_id').or(`id.in.(${own.join(',')}),parent_task_id.in.(${own.join(',')})`).is('deleted_at', null);
  if (taskError) throw taskError;
  const tasks = (taskRows ?? []) as { id: string; title: string; parent_task_id: string | null }[];
  const ids = tasks.map((task) => task.id);
  if (!ids.length) return new Map();
  const [events, comments, files, time] = await Promise.all([
    db.from('task_events').select('task_id, member_id, at').in('task_id', ids).in('kind', STARTED_KINDS).not('member_id', 'is', null),
    db.from('task_comments').select('task_id, user_id, created_at').in('task_id', ids).is('deleted_at', null),
    db.from('task_files').select('task_id, added_by, created_at').in('task_id', ids).is('deleted_at', null),
    db.from('time_entry_tasks').select('task_id, created_at, entry:project_time_entries!inner(member_id, deleted_at)').in('task_id', ids),
  ]);
  for (const read of [events, comments, files, time]) if (read.error) throw read.error;
  const entryOf = (row: Row) => (Array.isArray(row.entry) ? row.entry[0] : row.entry) as { member_id: string | null; deleted_at: string | null } | undefined;
  const work = [
    ...((events.data ?? []) as Row[]).map((row) => ({ task: row.task_id, by: row.member_id, at: row.at })),
    ...((comments.data ?? []) as Row[]).map((row) => ({ task: row.task_id, by: row.user_id, at: row.created_at })),
    ...((files.data ?? []) as Row[]).map((row) => ({ task: row.task_id, by: row.added_by, at: row.created_at })),
    ...((time.data ?? []) as unknown as Row[]).filter((row) => !entryOf(row)?.deleted_at).map((row) => ({ task: row.task_id, by: entryOf(row)?.member_id, at: row.created_at })),
  ].filter((one) => !!one.by && one.by !== exceptId) as { task: string; by: string; at: string }[];
  if (!work.length) return new Map();
  const { data: members, error: memberError } = await db.from('team_members').select('id, name, role').in('id', [...new Set(work.map((one) => one.by))]);
  if (memberError) throw memberError;
  const people = new Map(((members ?? []) as { id: string; name: string; role: string }[]).filter((member) => member.role !== 'agent').map((member) => [member.id, member.name.trim().split(/\s+/)[0] || 'Someone']));
  // A subtask somebody added is work on its task; one the same plan made answers for itself.
  const answersFor = (taskId: string) => tasks.filter((task) => task.id === taskId || (task.parent_task_id === taskId && !own.includes(task.id))).map((task) => task.id);
  const started = new Map<string, StartedWork>();
  for (const { item, taskId } of applied) {
    const since = item.type === 'update_task' && typeof item.resolved_at === 'string' ? Date.parse(item.resolved_at) : 0;
    const mine = answersFor(taskId);
    const first = work.filter((one) => mine.includes(one.task) && people.has(one.by) && Date.parse(one.at) > since).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))[0];
    if (first) started.set(item.id as string, { item_id: item.id as string, title: tasks.find((task) => task.id === taskId)?.title ?? '', by: people.get(first.by)! });
  }
  return started;
}

/**
 * Puts back what an applied item did. Returns what it could not
 * (changed_since): a task a person changed since, or, when a person takes a
 * new task back, one somebody else already works on (started_by).
 * evenStarted: they were asked, and want it gone anyway.
 */
export async function undoItem(actor: PlanActor, itemId: string, { evenStarted = false }: { evenStarted?: boolean } = {}): Promise<Row> {
  const { db, memberId } = actor;
  const { data: row, error } = await comms(db).from('plan_items').select('*, plan:plans!inner(message_id)').eq('id', itemId).single();
  if (error) throw error;
  const item = row as unknown as Row & { type: string; state: string; result: Row; payload: Row; plan: { message_id: string } };
  if (!['done', 'accepted'].includes(item.state)) return { skipped: `not applied (${item.state})` };
  // Undoing writes to the same module; with it off the item stays as it is.
  if (moduleOffFor(actor.access, item.type)) return { skipped: 'module_off' };
  const result = item.result ?? {};
  const notes: Row = {};
  switch (item.type) {
    case 'create_task': {
      // A suggestion still waiting is declined; one a person already reviewed stays as they left it.
      if (result.suggestion_id) {
        const { data: declined, error: declineError } = await db.from('task_suggestions')
          .update({ status: 'declined', reviewed_by: memberId, reviewed_at: new Date().toISOString() })
          .eq('id', result.suggestion_id as string).in('status', ['pending', 'needs_info']).select('id');
        if (declineError) throw declineError;
        if (!(declined ?? []).length) notes.changed_since = true;
        break;
      }
      if (!actor.asPerson) {
        const facts = (await loadTasks(db, [result.task_id as string])).get(result.task_id as string);
        if (facts?.personTouched) {
          notes.changed_since = true;
          break;
        }
      } else if (!evenStarted) {
        const started = (await startedWork(db, [item], memberId)).get(itemId);
        if (started) {
          Object.assign(notes, { changed_since: true, started_by: started.by });
          break;
        }
      }
      await moveToTrash(db, 'tasks', result.task_id as string, memberId);
      break;
    }
    case 'comment':
      await moveToTrash(db, 'task_comments', result.comment_id as string, memberId);
      break;
    case 'attach_file':
      for (const fileId of (result.task_file_ids as string[] | undefined) ?? []) await moveToTrash(db, 'task_files', fileId, memberId);
      break;
    case 'add_reminder':
      await moveToTrash(db, 'reminders', result.reminder_id as string, memberId);
      break;
    case 'update_reminder':
    case 'complete_reminder': {
      const { error: updateError } = await db.from('reminders').update(result.before as Row).eq('id', result.reminder_id as string).is('deleted_at', null);
      if (updateError) throw updateError;
      break;
    }
    case 'update_task': {
      const after = (result.after ?? {}) as Row;
      const { data: now, error: nowError } = await db.from('tasks').select('*').eq('id', result.task_id as string).is('deleted_at', null).maybeSingle();
      if (nowError) throw nowError;
      // A task in Trash is left there: a person put it there since.
      if (!now) {
        notes.changed_since = true;
        break;
      }
      const unchanged = Object.entries(after).every(([key, value]) => ((now as Row)[key] ?? null) === (value ?? null));
      if (!unchanged) {
        notes.changed_since = true;
        break;
      }
      // What moved with it goes back first. Anything changed again since is left for the run's own dates to sort out.
      const caller = callerOf(actor, null);
      await takeBackFollowers(db, caller, (result.followed ?? []) as { run_id: string; change_id: string }[]);
      await patchTask(db, result.task_id as string, result.before as Row);
      if ('due_date' in after || 'status' in after) await settleTemplateTasks(db, caller, [result.task_id as string]);
      break;
    }
    case 'link_task': {
      const { error: deleteError } = await comms(db).from('task_links').delete()
        .eq('task_id', result.task_id as string).eq('relation', result.relation as string).eq('message_id', item.plan.message_id);
      if (deleteError) throw deleteError;
      break;
    }
    case 'reply_owed': {
      // An amended point goes back to what it was; a new one is resolved.
      const before = result.before as Row | undefined;
      const patch = before
        ? Object.fromEntries(['message_id', 'plan_item_id', 'project_id', 'who', 'what', 'kind', 'to_agent', 'note', 'by_when', 'urgent', 'state', 'resolved_by', 'resolved_at']
          .map((key) => [key, before[key] ?? null]))
        : { state: 'resolved', resolved_by: memberId, resolved_at: new Date().toISOString() };
      const { error: updateError } = await comms(db).from('reply_points').update(patch).eq('id', result.point_id as string);
      if (updateError) throw updateError;
      break;
    }
    case 'mute_conversation': {
      const { error: updateError } = await comms(db).from('conversations').update({ muted_at: null, muted_by: null }).eq('id', result.conversation_id as string);
      if (updateError) throw updateError;
      break;
    }
    case 'add_context': {
      const { error: updateError } = await db.from('project_context').update({ is_active: false }).eq('id', result.context_id as string);
      if (updateError) throw updateError;
      break;
    }
    case 'create_lead':
      await moveToTrash(db, 'leads', result.lead_id as string, memberId);
      break;
    case 'create_contact':
      if (!savesContacts(actor)) return { skipped: 'no_permission' };
      // Someone who was already in Contacts stays: only the project this put them on goes.
      if (!result.reused) await moveToTrash(db, 'contacts', result.contact_id as string, memberId);
      else if (result.project_contact_id) await removeProjectContact(db, result.project_contact_id as string);
      break;
    case 'log_interaction':
      await moveToTrash(db, 'lead_interactions', result.interaction_id as string, memberId);
      break;
    default:
      // Filing, mappings, questions and reverts are not undone here: a person removes a project or mapping themselves.
      return { skipped: `${item.type} is not undone` };
  }
  if (notes.changed_since) return notes;
  const { error: stateError } = await comms(db).from('plan_items').update({ state: 'undone', resolved_by: memberId, resolved_at: new Date().toISOString() }).eq('id', itemId);
  if (stateError) throw stateError;
  return { undone: true };
}

/** What stays on a suggestion that waits again: only that it was asked for in the chat. */
const keptResult = (result: unknown): Row => (((result ?? {}) as Row).from_chat ? { from_chat: true } : {});

/**
 * A suggestion taken back (undone, or left out) waits again, exactly as the
 * agent suggested it: the person's own changes go with the approval. False
 * when it moved on meanwhile.
 */
export async function backToWaiting(db: SupabaseClient, row: Row): Promise<boolean> {
  const { left_out: _left, with_done: _done, ...result } = (row.result ?? {}) as Row;
  const applied = row.state !== 'dismissed';
  const suggested = result.waited as { payload: Row; project_id: string | null; task_id: string | null } | undefined;
  const { data, error } = await comms(db).from('plan_items').update({
    state: 'pending', error: null, resolved_by: null, resolved_at: null, result: applied ? keptResult(result) : result,
    ...(!applied ? {} : suggested ? { payload: suggested.payload, project_id: suggested.project_id, task_id: suggested.task_id }
      // The task it made is gone, so the next approval makes a new one.
      : row.type === 'create_task' ? { task_id: null } : {}),
  }).eq('id', row.id as string).eq('state', row.state as string).select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Item types an undo can put back as they were: what it moved to Trash comes back, a link is tied again (plan-item-kinds.ts). */
export const RESTORABLE = RESTORABLE_TYPES;

/**
 * Takes an undo or a skip back. An undone item's records come back from
 * Trash (a link is tied again) and it reads as done again: "accepted" by
 * this person when it had waited for an OK. A skipped suggestion waits
 * again. Edits, reminder changes and replies owed are not redone here.
 */
export async function restoreItem(actor: PlanActor, itemId: string): Promise<Row> {
  const { db, memberId } = actor;
  const { data: row, error } = await comms(db).from('plan_items').select('*, plan:plans!inner(message_id)').eq('id', itemId).single();
  if (error) throw error;
  const item = row as unknown as Row & { type: string; state: string; decision: string; result: Row; plan: { message_id: string } };
  if (item.state === 'dismissed') {
    if (!await backToWaiting(db, item)) throw new PlanError(409, 'CONFLICT', 'That one changed meanwhile.');
    // A group's parent brings back the pieces skipped with it (the same moment, the same person).
    if (item.type !== 'create_task' || parentItemOf(item.payload) !== null || typeof item.resolved_at !== 'string') return { restored: true, state: 'pending' };
    const { data: skipped, error: skippedError } = await comms(db).from('plan_items').select('id, state, payload, result, task_id, project_id, resolved_by, resolved_at')
      .eq('plan_id', item.plan_id as string).eq('type', 'create_task').eq('state', 'dismissed');
    if (skippedError) throw skippedError;
    const pieces = ((skipped ?? []) as Row[]).filter((row) => parentItemOf(row.payload) === item.position
      && row.resolved_by === item.resolved_by && Date.parse(row.resolved_at as string) === Date.parse(item.resolved_at as string));
    for (const piece of pieces) await backToWaiting(db, piece);
    return { restored: true, state: 'pending', ...(pieces.length ? { children: pieces.map((piece) => piece.id as string) } : {}) };
  }
  if (item.state !== 'undone') throw new PlanError(409, 'CONFLICT', 'Only an undone or skipped item can be put back.');
  if (!RESTORABLE.has(item.type)) throw new PlanError(409, 'CONFLICT', 'That change cannot be put back from here. Make it again by hand.');
  const result = item.result ?? {};
  if (result.suggestion_id) throw new PlanError(409, 'CONFLICT', 'That suggestion was declined. Make the task again by hand.');
  const restore = async (table: Parameters<typeof restoreFromTrash>[1], id: unknown) => {
    if (typeof id === 'string') await restoreFromTrash(db, table, id, memberId);
  };
  switch (item.type) {
    case 'create_task': await restore('tasks', result.task_id); break;
    case 'comment': await restore('task_comments', result.comment_id); break;
    case 'attach_file': for (const fileId of (result.task_file_ids as string[] | undefined) ?? []) await restore('task_files', fileId); break;
    case 'add_reminder': await restore('reminders', result.reminder_id); break;
    case 'create_lead': await restore('leads', result.lead_id); break;
    case 'create_contact':
      assertSavesContacts(actor);
      if (!result.reused) await restore('contacts', result.contact_id);
      else if (result.project_contact_id) {
        const linkId = await linkContact(db, result.contact_id as string, result.project_id as string);
        if (linkId) Object.assign(result, { project_contact_id: linkId });
      }
      break;
    case 'log_interaction': await restore('lead_interactions', result.interaction_id); break;
    case 'link_task': {
      const { error: linkError } = await comms(db).from('task_links')
        .insert({ message_id: item.plan.message_id, task_id: result.task_id, relation: result.relation, linked_by: memberId });
      // Tied again meanwhile: already as it should be.
      if (linkError && (linkError as { code?: string }).code !== '23505') throw linkError;
      break;
    }
  }
  const proposed = item.decision === 'propose';
  const { error: stateError } = await comms(db).from('plan_items').update({
    state: proposed ? 'accepted' : 'done',
    result,
    resolved_by: proposed ? memberId : null,
    resolved_at: proposed ? new Date().toISOString() : null,
  }).eq('id', itemId).eq('state', 'undone');
  if (stateError) throw stateError;
  return { restored: true, state: proposed ? 'accepted' : 'done' };
}

// ---------------------------------------------------------------------------
// Submitting a plan
// ---------------------------------------------------------------------------

export interface SubmittedPlan {
  plan: Row;
  items: Row[];
  replayed: boolean;
}

async function readPlan(db: SupabaseClient, planId: string): Promise<SubmittedPlan> {
  const [{ data: plan, error }, { data: items, error: itemError }] = await Promise.all([
    comms(db).from('plans').select('*').eq('id', planId).single(),
    comms(db).from('plan_items').select('*').eq('plan_id', planId).order('position'),
  ]);
  if (error) throw error;
  if (itemError) throw itemError;
  const visible = { ...(plan as Row) };
  delete visible.request_hash;
  delete visible.assistant_key_id;
  delete visible.assistant_person_id;
  return { plan: visible, items: (items ?? []) as Row[], replayed: false };
}

/** What a live plan's triage row says, for the Inbox and the summary feed. */
function triageOf(body: PlanRequest, items: Row[]) {
  const live = (state: string) => items.some((i) => i.state === state);
  const ask = items.find((i) => i.type === 'ask' && i.state === 'pending');
  const question = ask ? `${(ask.payload as Row).question}${(ask.payload as Row).default ? ` Default: ${(ask.payload as Row).default}` : ''}` : null;
  const proposals = items.some((i) => i.state === 'pending' && i.type !== 'ask');
  const owed = items.some((i) => i.type === 'reply_owed' && ['done', 'applying'].includes(i.state as string));
  const outcome = ask || proposals ? 'needs_human' : owed ? 'needs_reply' : items.some((i) => i.type === 'create_task' && live('done')) ? 'task' : 'no_action';
  return {
    outcome,
    status: ask || proposals ? 'needs_human' : 'handled',
    // Only a real question (an ask item): what else waits is read from the plan items themselves.
    question,
    triage: { outcome, urgent: body.urgent, summary: body.summary, question_for_human: question, suggested_reply: null, thread_summary: body.thread_summary ?? null },
  };
}

/**
 * Everyone who can act on the inbox: the workspace Owners and the people
 * granted it; for a personal inbox its owner and the people granted it, and
 * the Owners only while they may read personal inboxes (inbox-visibility.ts).
 */
async function inboxPeople(db: SupabaseClient, inboxId: string): Promise<string[]> {
  return inboxPeopleIds(db, inboxId);
}

/** What of these waiting items at least one person on the inbox may use. An inbox with nobody on it yet waits as it always did. */
export async function waitsForSomeone<T extends Row>(db: SupabaseClient, inboxId: string, waiting: T[]): Promise<T[]> {
  if (!waiting.length) return waiting;
  const people = await inboxPeople(db, inboxId);
  return people.length ? usableByAny(db, people, waiting) : waiting;
}

/** The first name of the agent that handles an inbox, for what people read. */
export async function inboxAgentName(db: SupabaseClient, inboxId: string): Promise<string> {
  const { data: inbox } = await comms(db).from('inboxes').select('handler_member_id').eq('id', inboxId).maybeSingle();
  const handler = (inbox as { handler_member_id: string | null } | null)?.handler_member_id;
  if (!handler) return '';
  const { data: member } = await db.from('team_members').select('name').eq('id', handler).maybeSingle();
  return ((member as { name?: string } | null)?.name ?? '').split(/\s+/)[0];
}

/** How long a proposal waits before it lapses quietly, and a question or a reply owed. */
export { PROPOSAL_DAYS };
export const WAITING_DAYS = 30;

/**
 * Lapses what has waited too long: proposals after PROPOSAL_DAYS, questions
 * and replies owed after WAITING_DAYS. Their messages' notifications follow.
 * Run daily with retention.
 */
export async function expireWaiting(db: SupabaseClient): Promise<{ proposals: number; questions: number; replies: number }> {
  const before = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const now = new Date().toISOString();
  const [proposals, questions, replies] = await Promise.all([
    comms(db).from('plan_items').update({ state: 'expired', resolved_at: now }).eq('state', 'pending').neq('type', 'ask').lt('created_at', before(PROPOSAL_DAYS)).select('plan_id'),
    comms(db).from('plan_items').update({ state: 'expired', resolved_at: now }).eq('state', 'pending').eq('type', 'ask').lt('created_at', before(WAITING_DAYS)).select('plan_id'),
    comms(db).from('reply_points').update({ state: 'expired', resolved_at: now }).eq('state', 'open').lt('updated_at', before(WAITING_DAYS)).select('message_id'),
  ]);
  for (const result of [proposals, questions, replies]) if (result.error) throw result.error;
  const planIds = [...new Set([...(proposals.data ?? []), ...(questions.data ?? [])].map((row) => (row as { plan_id: string }).plan_id))];
  const { data: planRows, error } = planIds.length ? await comms(db).from('plans').select('message_id').in('id', planIds) : { data: [], error: null };
  if (error) throw error;
  const messageIds = [...new Set([
    ...((planRows ?? []) as { message_id: string }[]).map((row) => row.message_id),
    ...((replies.data ?? []) as { message_id: string | null }[]).map((row) => row.message_id).filter((id): id is string => !!id),
  ])];
  if (messageIds.length) {
    const { data: messages, error: messageError } = await comms(db).from('messages').select('id, thread_id, inbox_id, subject, channel').in('id', messageIds);
    if (messageError) throw messageError;
    for (const message of (messages ?? []) as PlanMessage[]) await syncWaitingNotification(db, message, await inboxAgentName(db, message.inbox_id));
  }
  return { proposals: (proposals.data ?? []).length, questions: (questions.data ?? []).length, replies: (replies.data ?? []).length };
}

/** One unread notification per message while something on it waits on a person; read once nothing does. */
export async function syncWaitingNotification(db: SupabaseClient, message: PlanMessage, agentName: string): Promise<void> {
  const { data: plans, error } = await comms(db).from('plans').select('id').eq('message_id', message.id).eq('mode', 'live');
  if (error) throw error;
  const planIds = ((plans ?? []) as { id: string }[]).map((p) => p.id);
  // A message no plan handled is the older triage's: its notifications are not ours to touch.
  if (!planIds.length) return;
  const [{ data: pending, error: pendingError }, { data: owed, error: owedError }] = await Promise.all([
    // Being accepted still waits until it is done.
    comms(db).from('plan_items').select(PLAN_RULE_COLUMNS).in('plan_id', planIds).in('state', ['pending', 'accepting']),
    comms(db).from('reply_points').select('what').eq('message_id', message.id).eq('state', 'open').eq('to_agent', false),
  ]);
  if (pendingError) throw pendingError;
  if (owedError) throw owedError;
  const items = (pending ?? []) as unknown as (Row & { type: string; payload: Row })[];
  const replies = (owed ?? []).length;
  /** Nothing on it waits: for one person, or for anybody. */
  const settle = async (person?: string) => {
    const query = db.from('team_member_notifications').update({ is_read: true })
      .eq('entity_type', 'question').eq('entity_id', message.id).eq('is_read', false);
    const { error: readError } = await (person ? query.eq('user_id', person) : query);
    if (readError) throw readError;
  };
  if (!items.length && !replies) return settle();
  // The inbox's decision recipient when it names one (as POST /notifications audience owner), else everyone who can act on it.
  const recipients = (await inboxDecisionRecipients(db, message.inbox_id)) ?? await inboxPeople(db, message.inbox_id);
  for (const person of recipients) {
    // Each is told of what they may use, and of nothing else.
    const withheld = await withheldIds(db, await viewerById(db, person), items);
    const mine = items.filter((item) => !withheld.has(String(item.id)));
    const asks = mine.filter((item) => item.type === 'ask');
    const proposals = mine.length - asks.length;
    if (!mine.length && !replies) {
      await settle(person);
      continue;
    }
    // A receipt: the decision itself is the inbox's to show.
    await upsertNotification(db, {
      userId: person,
      title: `${agentName || 'Your agent'} needs you on "${(message.subject ?? 'an email').slice(0, 80)}"`,
      message: [
        asks.length ? (asks[0].payload.question as string) : null,
        proposals ? `${proposals} suggestion${proposals === 1 ? '' : 's'} to add` : null,
        replies ? `${replies} repl${replies === 1 ? 'y' : 'ies'} owed` : null,
      ].filter(Boolean).join(' · ').slice(0, 300),
      link: inboxLink(message),
      entityType: 'question',
      entityId: message.id,
      category: 'inbox_decision',
    });
  }
}

/** A group's piece: the index of its parent item in the plan, or null. */
export function parentItemOf(payload: unknown): number | null {
  const value = ((payload ?? {}) as Row).parent_item;
  return typeof value === 'number' ? value : null;
}

/** The item as applyItem takes it: a group's piece goes under its parent's task (null: a top-level task). */
function underParent(payload: PlanItemRequest, parentTaskId: string | null): PlanItemRequest {
  if (payload.type !== 'create_task') return payload;
  const { parent_item: _group, ...rest } = payload;
  return parentTaskId ? { ...rest, parent_task_id: parentTaskId } : rest;
}

/** Why a group's piece did not apply when its parent made no task. */
const PARENT_FAILED_ERROR = 'Its parent task was not added, so this was not either.';

async function applyPending(actor: PlanActor, message: PlanMessage, planId: string, source: Row): Promise<void> {
  const { data: rows, error } = await comms(actor.db).from('plan_items').select('*').eq('plan_id', planId).in('state', ['applying', 'failed']).order('position');
  if (error) throw error;
  const mark = async (row: Row, fields: Row) => {
    const { error: updateError } = await comms(actor.db).from('plan_items').update(fields).eq('id', row.id as string);
    if (updateError) throw updateError;
  };
  const apply = async (row: Row, item: PlanItemRequest) => {
    try {
      const result = await applyItem(actor, message, item, row, source);
      const taskId = (result.task_id as string | undefined) ?? (row.task_id as string | null);
      await mark(row, { state: 'done', result, error: null, task_id: taskId ?? null });
    } catch (applyError) {
      const text = applyError instanceof Error ? applyError.message : (applyError as { message?: string })?.message ?? String(applyError);
      await mark(row, { state: 'failed', error: text.slice(0, 1000) });
    }
  };
  // Parents first, wherever they sit in the plan: a group's pieces go under the task their parent made.
  const all = (rows ?? []) as Row[];
  const pieces = all.filter((row) => row.type === 'create_task' && parentItemOf(row.payload) !== null);
  for (const row of all.filter((one) => !pieces.includes(one))) await apply(row, row.payload as PlanItemRequest);
  if (!pieces.length) return;
  // The parents as they stand now, this run's and an earlier try's alike.
  const { data: parentRows, error: parentError } = await comms(actor.db).from('plan_items').select('position, state, task_id, result')
    .eq('plan_id', planId).in('position', [...new Set(pieces.map((row) => parentItemOf(row.payload)!))]);
  if (parentError) throw parentError;
  const parents = new Map(((parentRows ?? []) as Row[]).map((row) => [row.position as number, row]));
  for (const row of pieces) {
    const parent = parents.get(parentItemOf(row.payload)!);
    const parentTask = parent && ['done', 'accepted'].includes(parent.state as string) && !((parent.result ?? {}) as Row).suggestion_id ? parent.task_id as string | null : null;
    if (!parentTask) await mark(row, { state: 'failed', error: PARENT_FAILED_ERROR });
    else await apply(row, underParent(row.payload as PlanItemRequest, parentTask));
  }
}

/** The inbox's Apply automatically setting; off before the column exists (a database not yet migrated). */
export async function inboxAutoApply(db: SupabaseClient, inboxId: string): Promise<boolean> {
  const { data, error } = await comms(db).from('inboxes').select('auto_apply').eq('id', inboxId).maybeSingle();
  if (error) {
    if (isMissingSchema(error)) return false;
    throw error;
  }
  return (data as { auto_apply?: boolean } | null)?.auto_apply === true;
}

/** A live plan still being applied, by another request, if one started in the last few minutes. */
const APPLYING_GRACE_MS = 5 * 60_000;

/** The columns a plan's items are stored with. */
export function itemRow(p: Prepared, plan: { id: string; conversationId: string; mode: 'live' | 'shadow'; position: number }): Row {
  const { replaces_item_id: _named, ...item } = p.item;
  return {
    plan_id: plan.id,
    position: plan.position,
    conversation_id: plan.conversationId,
    mode: plan.mode,
    type: p.item.type,
    intent: p.item.intent,
    project_id: p.projectId,
    task_id: p.taskId,
    addressee: p.item.addressee,
    addressee_member_id: p.item.addressee_member_id ?? null,
    // Kept only when it does take that one's place: settleReplaced acts on it.
    payload: p.replaces && p.decision !== 'reject' ? { ...item, replaces_item_id: p.replaces } : item,
    evidence: p.item.evidence ?? null,
    confidence: p.item.confidence,
    decision: p.decision,
    decision_reason: p.reason.slice(0, 500),
    // An applied question waits for its answer.
    state: plan.mode === 'shadow' ? 'skipped' : p.item.type === 'ask' && p.decision !== 'reject' ? 'pending' : STATE_OF[p.decision],
  };
}

export async function submitPlan(actor: PlanActor, message: PlanMessage, body: PlanRequest, agentName: string): Promise<SubmittedPlan> {
  const { db } = actor;
  // The inbox decides: only an inbox switched to plans applies a plan. Anything
  // else (the older triage's inboxes, a shadow inbox) records it as shadow.
  const { data: inbox, error: inboxError } = await comms(db).from('inboxes').select('triage_mode').eq('id', message.inbox_id).single();
  if (inboxError) throw inboxError;
  // A meeting is always planned live: its items wait as suggestions, whatever the inbox's mode.
  const { data: channelRow, error: channelError } = await comms(db).from('messages').select('channel').eq('id', message.id).single();
  if (channelError) throw channelError;
  const planLive = (inbox as { triage_mode: string }).triage_mode === 'plans' || (channelRow as { channel: string }).channel === 'meeting';
  const mode: 'live' | 'shadow' = body.mode === 'live' && planLive ? 'live' : 'shadow';
  const key = body.idempotency_key ?? null;
  const hash = planHash(body);
  const origin = await assistantJobOrigin(db, actor.access, actor.apiKeyId);
  if (key) {
    const { data: prior, error } = await comms(db).from('plans').select('id, status, request_hash, created_at, member_id, assistant_person_id, assistant_key_id').eq('message_id', message.id).eq('mode', mode).eq('idempotency_key', key).maybeSingle();
    if (error) throw error;
    if (prior) samePlanOrigin(prior as Row, actor, origin);
    // A plan from before the message went back to New (sent back, or its
    // question answered) is not this request's: the key is released and the
    // request plans afresh, so a re-plan never gets the old plan back.
    if (prior && await requeuedSince(db, message.id, (prior as Row).created_at as string)) {
      const { error: releaseError } = await comms(db).from('plans').update({ idempotency_key: null }).eq('id', (prior as Row).id as string).eq('idempotency_key', key);
      if (releaseError) throw releaseError;
    } else if (prior) {
      const row = prior as Row;
      if (row.request_hash !== hash) {
        throw new PlanError(409, 'CONFLICT', 'This idempotency_key was already used for a different plan of this message', { reason: 'idempotency_conflict', plan_id: row.id });
      }
      // Finish an interrupted plan; one another request is still applying is left to it.
      const stale = Date.now() - Date.parse(row.created_at as string) > APPLYING_GRACE_MS;
      if (mode === 'live' && (row.status === 'partial' || (row.status === 'applying' && stale))) {
        await finishLive(actor, message, row.id as string, body, agentName);
      }
      return { ...(await readPlan(db, row.id as string)), replayed: true };
    }
  }
  if (mode === 'live') {
    const { data: running, error: runningError } = await comms(db).from('plans').select('id').eq('message_id', message.id).eq('mode', 'live')
      .eq('status', 'applying').gte('created_at', new Date(Date.now() - APPLYING_GRACE_MS).toISOString()).limit(1);
    if (runningError) throw runningError;
    if ((running ?? []).length) {
      throw new PlanError(409, 'CONFLICT', 'A plan for this message is still being applied', { reason: 'plan_in_progress', plan_id: (running as Row[])[0].id });
    }
  }

  const [read, autoApply] = await Promise.all([messageFacts(db, message.id), inboxAutoApply(db, message.inbox_id)]);
  const facts = { ...read, autoApply };
  // First what an earlier plan that was cut short meant to take the place of, so this one is compared with what truly waits.
  if (mode === 'live') await settleReplaced(db, message.thread_id);
  const stored = await conversationItems(db, message.thread_id);
  await assertOnConversation(db, message, body, stored);
  const prepared = await prepare(actor, message, facts, body, stored);
  const insertPlan = (risky: boolean) => comms(db).from('plans').insert({
    message_id: message.id,
    conversation_id: message.thread_id,
    member_id: actor.memberId,
    ...origin,
    mode,
    status: mode === 'shadow' ? 'applied' : 'applying',
    summary: body.summary,
    thread_summary: body.thread_summary ?? null,
    urgent: body.urgent,
    suspicious: body.suspicious,
    ...(risky ? { risky_ask: true } : {}),
    flags: body.flags,
    idempotency_key: key,
    request_hash: key ? hash : null,
  }).select('id').single();
  let { data: plan, error: planError } = await insertPlan(body.risky_ask);
  // Live before its column (20261228204500): the plan matters more than the mark on it.
  if (planError && body.risky_ask && isMissingSchema(planError)) ({ data: plan, error: planError } = await insertPlan(false));
  if (planError) {
    // A concurrent retry with the same key stored it first: that request applies it.
    if ((planError as { code?: string }).code === '23505' && key) {
      const { data: winner, error } = await comms(db).from('plans').select('id, member_id, assistant_person_id, assistant_key_id, request_hash').eq('message_id', message.id).eq('mode', mode).eq('idempotency_key', key).single();
      if (error) throw error;
      samePlanOrigin(winner as Row, actor, origin);
      if ((winner as Row).request_hash !== hash) throw new PlanError(409, 'CONFLICT', 'This idempotency_key belongs to a different plan.');
      return { ...(await readPlan(db, (winner as Row).id as string)), replayed: true };
    }
    throw planError;
  }
  const planId = (plan as { id: string }).id;
  const { error: itemsError } = await comms(db).from('plan_items').insert(prepared.map((p, position) => itemRow(p, { id: planId, conversationId: message.thread_id, mode, position })));
  if (itemsError) {
    await comms(db).from('plans').delete().eq('id', planId);
    // A second open question on this conversation.
    if ((itemsError as { code?: string }).code === '23505') {
      throw unprocessable('A question is already waiting on this conversation: apply your default instead.', { reason: 'question_already_open' });
    }
    throw itemsError;
  }
  if (mode === 'live') {
    try {
      await finishLive(actor, message, planId, body, agentName);
    } catch (error) {
      // Stored and not finished: the same request again picks it up at once.
      await comms(db).from('plans').update({ status: 'partial' }).eq('id', planId).eq('status', 'applying');
      throw error;
    }
  }
  return readPlan(db, planId);
}

/** Applies a live plan's items, records its triage and notifies; safe to run again on a partial plan. */
async function finishLive(actor: PlanActor, message: PlanMessage, planId: string, body: PlanRequest, agentName: string): Promise<void> {
  const { db } = actor;
  const { data: planRow, error: planError } = await comms(db).from('plans')
    .select('triage_id, member_id, assistant_person_id, assistant_key_id').eq('id', planId).eq('message_id', message.id).single();
  if (planError) throw planError;
  const source = planRow as Row;
  await planAssistant(db, message, source, body.items);
  // The new items are stored: only now does what they replace go, so a stop in between leaves both, and the next run settles it.
  const touched = await settleAmended(actor, message, planId, body);
  await applyPending(actor, message, planId, source);
  const { items } = await readPlan(db, planId);
  const failed = items.some((i) => i.state === 'failed');

  if (source.assistant_person_id) await planAssistant(db, message, source, body.items);
  if (!(planRow as Row | null)?.triage_id) {
    // What nobody on the inbox may use waits for nobody: it is kept, and holds no email open.
    const waiting = items.filter((i) => i.state === 'pending');
    const usable = await waitsForSomeone(db, message.inbox_id, waiting);
    const shape = triageOf(body, items.filter((i) => !waiting.includes(i) || usable.includes(i)));
    const links = items.filter((i) => i.state === 'done' && i.task_id).map((i) => ({
      task_id: i.task_id as string,
      relation: i.type === 'create_task' ? 'created' : i.type === 'link_task' ? ((i.payload as Row).relation as string) : 'updated',
    }));
    const projectIds = [...new Set(items.filter((i) => i.state === 'done' && i.project_id && ['create_task', 'file_project'].includes(i.type as string)).map((i) => i.project_id as string))];
    const { data, error } = await comms(db).rpc('record_triage', {
      p_message_id: message.id,
      p_member_id: actor.memberId,
      p_triage: shape.triage,
      p_links: links,
      p_project_ids: projectIds,
      p_status: shape.status,
      p_idempotency_key: `plan:${planId}`,
      p_request_hash: planId,
    });
    if (error) throw error;
    const triageId = ((data as { triage: { id: string } }).triage).id;
    const [{ error: planUpdate }, { error: triageUpdate }] = await Promise.all([
      comms(db).from('plans').update({ triage_id: triageId, status: failed ? 'partial' : 'applied' }).eq('id', planId),
      comms(db).from('triage').update({ plan_id: planId }).eq('id', triageId),
    ]);
    if (planUpdate) throw planUpdate;
    if (triageUpdate) throw triageUpdate;
  } else {
    const { error } = await comms(db).from('plans').update({ status: failed ? 'partial' : 'applied' }).eq('id', planId);
    if (error) throw error;
  }
  await syncWaitingNotification(db, message, agentName);
  await settleMessages(db, message.thread_id, touched, agentName);
}

// ---------------------------------------------------------------------------
// One live plan: what a newer reading takes the place of
// ---------------------------------------------------------------------------

/** What an update names must be this conversation's own. */
async function assertOnConversation(db: SupabaseClient, message: PlanMessage, body: PlanRequest, stored: StoredItem[]): Promise<void> {
  const strangers = body.withdraw_item_ids.filter((id) => !stored.some((one) => one.id === id));
  if (strangers.length) throw unprocessable('Some suggestions to take off are not on this conversation: nothing was recorded.', { reason: 'withdraw_item_not_on_this_conversation', ids: strangers });
  if (!body.settled_reply_ids.length) return;
  const { data, error } = await comms(db).from('reply_points').select('id').eq('conversation_id', message.thread_id).in('id', body.settled_reply_ids);
  if (error) throw error;
  const known = new Set(((data ?? []) as { id: string }[]).map((row) => row.id));
  const missing = body.settled_reply_ids.filter((id) => !known.has(id));
  if (missing.length) throw unprocessable('Some replies to settle are not on this conversation: nothing was recorded.', { reason: 'settled_reply_not_on_this_conversation', ids: missing });
}

/** Why a waiting suggestion is no longer there: a newer line took its place, it no longer held, somebody asked in the chat, or the conversation moved to another project. */
export type SupersededReason = 'updated' | 'withdrawn' | 'removed_in_chat' | 'project_changed';

/** Takes one waiting suggestion off, unless a person got to it first (false). */
export async function supersede(db: SupabaseClient, item: StoredItem, reason: SupersededReason, extra: Row = {}): Promise<boolean> {
  const at = new Date().toISOString();
  const { data, error } = await comms(db).from('plan_items')
    .update({ state: 'expired', resolved_at: at, result: { ...item.result, superseded: { reason, at, ...extra } } })
    .eq('id', item.id).eq('state', 'pending').select('id');
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Why a new version of a task somebody just approved is not a second one. */
const APPROVED_MEANWHILE = 'The one it would have replaced was approved meanwhile. Change that task instead.';

/**
 * Every waiting suggestion a newer one took the place of goes, with the steps
 * that did not come along. Read from what is stored, so running it again
 * finishes what a stopped request began. A person approving the old one at
 * the same moment wins: the newer copy of that task is skipped instead.
 * Answers the plans it touched.
 */
export async function settleReplaced(db: SupabaseClient, conversationId: string): Promise<string[]> {
  const touched = new Set<string>();
  // Twice at most: once more when a person got to one while this looked at it.
  for (let pass = 0; pass < 2; pass += 1) {
    const stored = await conversationItems(db, conversationId);
    let raced = false;
    const takeOff = async (item: StoredItem, by: string) => {
      if (await supersede(db, item, 'updated', { by_item: by })) {
        Object.assign(item, { state: 'expired', result: { superseded: { reason: 'updated', by_item: by } } });
        touched.add(item.plan_id);
      } else raced = true;
    };
    for (const newer of stored) {
      const target = typeof newer.payload.replaces_item_id === 'string' ? stored.find((one) => one.id === newer.payload.replaces_item_id) : undefined;
      if (!target || !['pending', 'applying', 'failed', 'accepting', 'accepted', 'done'].includes(newer.state)) continue;
      if (target.state === 'pending') await takeOff(target, newer.id);
      else if (newer.state === 'pending' && newer.type === 'create_task' && target.type === 'create_task' && ['accepting', 'accepted', 'done'].includes(target.state)) {
        const { error } = await comms(db).from('plan_items').update({ state: 'skipped', decision: 'reject', decision_reason: APPROVED_MEANWHILE }).eq('id', newer.id).eq('state', 'pending');
        if (error) throw error;
      }
    }
    for (const parent of stored) {
      const superseded = parent.result.superseded as Row | undefined;
      if (parent.type !== 'create_task' || parent.state !== 'expired' || superseded?.reason !== 'updated') continue;
      for (const piece of piecesOf(parent, stored)) await takeOff(piece, superseded.by_item as string);
    }
    if (!raced) break;
  }
  return [...touched];
}

/** What a live plan takes away: the suggestions it replaces or withdraws, and the replies it says are settled. Answers the messages those were on, on a retry too. */
async function settleAmended(actor: PlanActor, message: PlanMessage, planId: string, body: PlanRequest): Promise<{ messages: string[]; replied: string[] }> {
  const { db, memberId } = actor;
  const plans = new Set(await settleReplaced(db, message.thread_id));
  const replied = new Set<string>();
  const stored = await conversationItems(db, message.thread_id);
  const planOf = (itemId: unknown) => stored.filter((one) => one.id === itemId).map((one) => one.plan_id);
  for (const item of stored) if (item.plan_id === planId) for (const id of planOf(item.payload.replaces_item_id)) plans.add(id);
  if ((body.withdraw_item_ids.length || body.settled_reply_ids.length) && amendsPlan(await messageFacts(db, message.id), body.suspicious)) {
    for (const id of body.withdraw_item_ids.flatMap(planOf)) plans.add(id);
    const named = stored.filter((one) => body.withdraw_item_ids.includes(one.id) && one.state === 'pending');
    // A task's steps go with it.
    for (const item of new Set(named.flatMap((one) => [one, ...(one.type === 'create_task' ? piecesOf(one, stored) : [])]))) {
      await supersede(db, item, 'withdrawn');
    }
    // One this same plan says again is not settled.
    const amended = new Set(body.items.flatMap((item) => (item.type === 'reply_owed' && item.point_id ? [item.point_id] : [])));
    const settled = body.settled_reply_ids.filter((id) => !amended.has(id));
    if (settled.length) {
      const { error: settleError } = await comms(db).from('reply_points')
        .update({ state: 'resolved', resolved_by: memberId, resolved_at: new Date().toISOString() })
        .in('id', settled).eq('conversation_id', message.thread_id).eq('state', 'open');
      if (settleError) throw settleError;
      const { data, error } = await comms(db).from('reply_points').select('message_id').in('id', settled);
      if (error) throw error;
      for (const row of (data ?? []) as { message_id: string | null }[]) if (row.message_id) replied.add(row.message_id);
    }
  }
  return { messages: [...await messagesOfPlans(db, [...plans]), ...replied], replied: [...replied] };
}

/** The messages these plans were made for. */
export async function messagesOfPlans(db: SupabaseClient, planIds: string[]): Promise<string[]> {
  if (!planIds.length) return [];
  const { data, error } = await comms(db).from('plans').select('message_id').in('id', planIds);
  if (error) throw error;
  return [...new Set(((data ?? []) as { message_id: string }[]).map((row) => row.message_id))];
}

/**
 * A plan for suggestions somebody asks for in the chat, on a conversation
 * with none: they wait like any other. It is no triage: an email the agent
 * has still to read stays its to read.
 */
export async function openChatPlan(actor: PlanActor, message: PlanMessage, summary: string): Promise<string> {
  const origin = await assistantJobOrigin(actor.db, actor.access, actor.apiKeyId);
  const { data, error } = await comms(actor.db).from('plans').insert({
    message_id: message.id, conversation_id: message.thread_id, member_id: actor.memberId, ...origin, mode: 'live', status: 'applied', summary,
  }).select('id').single();
  if (error) throw error;
  return (data as { id: string }).id;
}

/**
 * The conversation's newest live plan this agent may add to. A personal
 * assistant's plan acts within its own limits when it is approved, so only
 * that assistant adds to it, and it adds to nobody else's.
 */
export async function newestPlan(actor: PlanActor, conversationId: string): Promise<{ id: string; message_id: string; summary: string } | null> {
  const origin = await assistantJobOrigin(actor.db, actor.access, actor.apiKeyId);
  const { data, error } = await comms(actor.db).from('plans').select('id, message_id, summary, member_id, assistant_person_id, assistant_key_id')
    .eq('conversation_id', conversationId).eq('mode', 'live').neq('status', 'undone').order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  return ((data ?? []) as (Row & { id: string; message_id: string; summary: string })[]).find((plan) => plan.assistant_person_id === origin.assistant_person_id
    && plan.assistant_key_id === origin.assistant_key_id && (!origin.assistant_person_id || plan.member_id === actor.memberId)) ?? null;
}

/** An email's newest triage, as far as it says somebody has to decide. */
type TriageHold = { plan_id: string | null; outcome: string; question_for_human: string | null; questions: InboxQuestion[] | null };

/**
 * Whether a message waits for a decision of its own, beside the suggestions
 * on it: a question the agent asked and did not take back, or an older
 * triage's decision (no plan says what it was).
 */
export function decisionHolds(latest: TriageHold | undefined, items: StoredItem[]): boolean {
  if (!latest) return false;
  if (!latest.plan_id) return latest.outcome === 'needs_human' || asksDecision(latest);
  return asksDecision(latest) && !items.some((item) => item.plan_id === latest.plan_id && item.type === 'ask' && !!item.result.superseded);
}

/**
 * The emails that need a person only for lines this viewer is not shown
 * (`withheld`, of the conversations' `waiting` items). To them it reads as
 * one with nothing to approve; to whoever may use those lines it still waits.
 */
export async function heldForOthers(db: SupabaseClient, waiting: readonly Row[], withheld: ReadonlySet<string>): Promise<Set<string>> {
  const hidden = waiting.filter((item) => withheld.has(String(item.id)));
  if (!hidden.length) return new Set();
  const conversations = [...new Set(hidden.map((item) => item.conversation_id as string))];
  const [plans, asks] = await Promise.all([
    readIn<{ id: string; message_id: string }>(conversations, (chunk, from, to, count) => comms(db).from('plans').select('id, message_id', count ? { count } : undefined)
      .eq('mode', 'live').in('conversation_id', chunk).order('id').range(from, to)),
    readIn<Row>(conversations, (chunk, from, to, count) => comms(db).from('plan_items').select(STORED_COLUMNS, count ? { count } : undefined)
      .eq('mode', 'live').eq('type', 'ask').in('conversation_id', chunk).order('id').range(from, to)),
  ]);
  const messageOf = new Map(plans.map((plan) => [plan.id, plan.message_id]));
  const on = (items: readonly Row[]) => new Set(items.map((item) => messageOf.get(item.plan_id as string)).filter((id): id is string => !!id));
  const shown = on(waiting.filter((item) => !withheld.has(String(item.id))));
  const only = [...on(hidden)].filter((id) => !shown.has(id));
  if (!only.length) return new Set();
  // Each email's rows come in one chunk, its newest first.
  const triage = await readIn<Row & TriageHold & { message_id: string; message: { reviewed_at: string | null } | { reviewed_at: string | null }[] }>(only, (chunk, from, to, count) => comms(db).from('triage')
    .select('message_id, plan_id, outcome, question_for_human, questions, message:messages!inner(reviewed_at)', count ? { count } : undefined).in('message_id', chunk)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to));
  return new Set(only.filter((id) => {
    const latest = triage.find((row) => row.message_id === id);
    const reviewed = latest && (Array.isArray(latest.message) ? latest.message[0] : latest.message)?.reviewed_at;
    return !!latest && (!!reviewed || !decisionHolds(latest, asks.map((row) => ({ ...row, result: row.result ?? {} }) as unknown as StoredItem)));
  }));
}

interface MessageState extends PlanMessage { status: string; reviewed_at: string | null }

/**
 * What a conversation's messages say of themselves follows its plan. A
 * message only suggestions held at "Decision needed" is handled once none of
 * them waits: it reads "Reply needed" when a reply is still owed on it, else
 * nothing. A question the agent asked keeps holding it, and so does an older
 * triage's decision. `reopen` names messages whose suggestions just came to
 * wait (again): those need a person once more.
 */
export async function settleMessages(db: SupabaseClient, conversationId: string, { messages = [], replied = [], reopen = [] }: { messages?: string[]; replied?: string[]; reopen?: string[] }, agentName: string): Promise<void> {
  const ids = [...new Set([...messages, ...replied, ...reopen])];
  if (!ids.length) return;
  const [rows, plans, triage, items, points] = await Promise.all([
    comms(db).from('messages').select('id, thread_id, inbox_id, subject, channel, status, reviewed_at').eq('thread_id', conversationId).in('id', ids),
    comms(db).from('plans').select('id, message_id').eq('mode', 'live').in('message_id', ids),
    comms(db).from('triage').select('id, message_id, plan_id, outcome, question_for_human, questions, created_at').in('message_id', ids).order('created_at', { ascending: false }).order('id', { ascending: false }),
    conversationItems(db, conversationId),
    comms(db).from('reply_points').select('message_id').eq('conversation_id', conversationId).eq('state', 'open').eq('to_agent', false),
  ]);
  for (const read of [rows, plans, triage, points]) if (read.error) throw read.error;
  const update = async (table: 'messages' | 'triage', id: string, fields: Row, from?: string[]) => {
    // trash-checked: emails and their triage have no Trash.
    const query = comms(db).from(table).update(fields).eq('id', id);
    const { error } = await (from ? query.in('status', from) : query);
    if (error) throw error;
  };
  const inboxId = ((rows.data ?? []) as MessageState[])[0]?.inbox_id;
  const open = items.filter((item) => item.state === 'pending' || item.state === 'accepting');
  const usable = inboxId ? await waitsForSomeone(db, inboxId, open as unknown as Row[]) : [];
  for (const message of (rows.data ?? []) as MessageState[]) {
    const planIds = ((plans.data ?? []) as { id: string; message_id: string }[]).filter((plan) => plan.message_id === message.id).map((plan) => plan.id);
    if (!planIds.length) continue;
    const mine = items.filter((item) => planIds.includes(item.plan_id));
    const waits = usable.some((item) => planIds.includes(item.plan_id as string));
    const owed = ((points.data ?? []) as { message_id: string | null }[]).some((point) => point.message_id === message.id);
    const latest = ((triage.data ?? []) as (TriageHold & { id: string; message_id: string })[])
      .find((row) => row.message_id === message.id);
    if (waits) {
      if (!reopen.includes(message.id)) continue;
      if (latest?.plan_id && latest.outcome !== 'needs_human') await update('triage', latest.id, { outcome: 'needs_human' });
      // One the agent has still to read goes on waiting for it.
      await update('messages', message.id, { status: 'needs_human', reviewed_at: null, reviewed_by: null }, ['handled', 'ignored', 'needs_human']);
      continue;
    }
    // One somebody was done with, kept for a teammate's lines alone (markThreadHandled), waits for no question any more.
    if (message.status === 'needs_human' && (!!message.reviewed_at || !decisionHolds(latest, mine))) {
      if (latest?.plan_id && latest.outcome === 'needs_human') {
        const made = mine.some((item) => item.type === 'create_task' && ['accepted', 'done'].includes(item.state));
        await update('triage', latest.id, { outcome: owed ? 'needs_reply' : made ? 'task' : 'no_action' });
      }
      await update('messages', message.id, { status: 'handled' }, ['needs_human']);
      // A plan that came in at the same moment keeps it waiting.
      const { data: late, error: lateError } = await comms(db).from('plan_items').select(PLAN_RULE_COLUMNS).eq('conversation_id', conversationId).eq('mode', 'live')
        .in('state', ['pending', 'accepting']).in('plan_id', planIds);
      if (lateError) throw lateError;
      if ((await waitsForSomeone(db, message.inbox_id, (late ?? []) as unknown as Row[])).length) await update('messages', message.id, { status: 'needs_human' }, ['handled']);
    } else if (replied.includes(message.id) && !owed && latest?.plan_id && latest.outcome === 'needs_reply') {
      await update('triage', latest.id, { outcome: 'no_action' });
    }
  }
  for (const message of (rows.data ?? []) as MessageState[]) await syncWaitingNotification(db, message, agentName);
}

// ---------------------------------------------------------------------------
// A person resolves a proposal, or undoes
// ---------------------------------------------------------------------------

export async function loadPlanItem(db: SupabaseClient, itemId: string): Promise<{ item: Row; message: PlanMessage }> {
  // The item with its message, and its plan's other items (a group's pieces), in one read.
  const { data, error } = await comms(db).from('plan_items')
    .select('*, plan:plans!inner(id, message_id, member_id, assistant_person_id, assistant_key_id, proposer:team_members!plans_member_id_fkey(delegate_of), message:messages!inner(id, thread_id, inbox_id, subject, channel), items:plan_items(id, position, type, state, payload))').eq('id', itemId).maybeSingle();
  if (error) throw error;
  if (!data) throw notFound('Plan item');
  const { plan, ...row } = data as unknown as Row & { plan: Row & { message_id: string; message: PlanMessage | PlanMessage[]; items?: Row[] } };
  const { message: linked, items, ...origin } = plan;
  const message = Array.isArray(linked) ? linked[0] : linked;
  if (!message) throw notFound('Plan item');
  return { item: { ...row, plan: origin, siblings: items ?? null }, message };
}

/**
 * Whether what an item touches (its project, its task's project, a reminder)
 * is in a person's reach: 'gone' when the task or reminder no longer exists.
 * Accepting a proposal needs it; so does a personal inbox's person's
 * instruction that would apply at once (prepare).
 */
async function reachOf(db: SupabaseClient, person: { access: AccessContext; memberId: string; channel: 'api' | 'app' }, item: PlanItemRequest, assistant?: AgentCaller): Promise<'ok' | 'denied' | 'task_gone' | 'reminder_gone'> {
  const taskId = itemTaskId(item) ?? (assistant && item.type === 'create_task' ? item.parent_task_id : null);
  const tasks = await loadTasks(db, taskId ? [taskId] : []);
  const projects = new Set<string>();
  if (taskId) {
    const task = tasks.get(taskId);
    if (!task) return 'task_gone';
    projects.add(task.project_id);
    if (assistant && item.type === 'update_task' && !callerHolds(assistant, 'tasks.manage_all')
      && (!callerHolds(assistant, 'tasks.manage_assigned') || !task.assignees.includes(assistant.memberId))) return 'denied';
    if (!accessAllowsProject(person.access, task.project_id, person.channel)) return 'denied';
  }
  const projectId = itemProject(item, tasks);
  if (projectId) projects.add(projectId);
  if (projectId && !accessAllowsProject(person.access, projectId, person.channel)) return 'denied';
  if ('reminder_id' in item) {
    const { data: reminder } = await db.from('reminders').select('owner_id, created_by, project_id').eq('id', item.reminder_id).is('deleted_at', null).maybeSingle();
    const row = reminder as { owner_id: string; created_by: string | null; project_id: string | null } | null;
    if (!row) return 'reminder_gone';
    if (assistant && row.owner_id !== assistant.access.principal_id && row.owner_id !== assistant.memberId) return 'denied';
    if (assistant && row.project_id && !accessAllowsProject(person.access, row.project_id, person.channel)) return 'denied';
    if (row.project_id) projects.add(row.project_id);
    const reach = (assistant && row.owner_id === assistant.access.principal_id) || row.owner_id === person.memberId || row.created_by === person.memberId || (!!row.project_id && accessAllowsProject(person.access, row.project_id, person.channel));
    if (!reach) return 'denied';
  }
  if (assistant && projects.size) {
    const { data, error } = await db.from('project_agents').select('project_id').eq('agent_id', assistant.memberId)
      .in('project_id', [...projects]).eq('status', 'paused').limit(1);
    if (error) throw error;
    if (data?.length) return 'denied';
  }
  return 'ok';
}

/** What a proposal touches must be in the person's reach. */
async function assertCanReach(actor: PlanActor, item: PlanItemRequest): Promise<void> {
  const reach = await reachOf(actor.db, actor, item);
  if (reach === 'task_gone') throw new PlanError(404, 'NOT_FOUND', 'That task no longer exists');
  if (reach === 'reminder_gone') throw new PlanError(404, 'NOT_FOUND', 'That reminder no longer exists');
  if (reach === 'denied') throw new PlanError(403, 'FORBIDDEN', 'You cannot open what this would change');
}

/** Approving takes what the same action takes on its own screen or route, from whoever approves, as it is now (plan-permissions.ts). */
async function assertMayAccept(actor: PlanActor, payload: PlanItemRequest): Promise<void> {
  const refusal = await refusalFor(actor.db, { access: actor.access, memberId: actor.memberId, channel: actor.channel, ...(actor.channel === 'api' ? { scopes: actor.scopes ?? [] } : {}) }, { type: payload.type, payload });
  if (refusal === 'reach') throw new PlanError(403, 'FORBIDDEN', 'You cannot open what this would change');
  if (refusal) throw new PlanError(403, 'FORBIDDEN', payload.type === 'create_contact' ? CONTACT_DENIED : 'You do not have permission to do this', { reason: 'missing_permission', type: payload.type });
}

/**
 * An accept that claimed an item and never finished (the server stopped mid
 * apply) leaves it 'accepting'; after this long another accept may take it
 * over. Applying again is safe: applyItem resumes from the result it saved.
 */
const STUCK_ACCEPT_MS = 5 * 60_000;

/** One item a request settled beside the one asked for: a group's parent or piece. */
export interface SettledAlongside {
  row: Row;
  result: Row;
  /** It could not be added: it still waits, and this says why. */
  error?: string;
}

/** What accepting or dismissing a proposal did: the item's result, its row as now stored, and its message. */
export interface ResolvedItem {
  result: Row;
  row: Row;
  message: PlanMessage;
  /** A group's parent accepted or skipped: what happened to each of its waiting pieces. */
  children?: SettledAlongside[];
  /** A group's piece accepted while its parent still waited: the parent, accepted first. */
  parent?: SettledAlongside;
}

/** What a person may change on a proposal as they accept it (acceptPlanItemSchema, inbox-plans.ts). */
export interface PlanItemEdits {
  project_id?: string;
  task_id?: string;
  title?: string;
  due_date?: string | null;
  /** null: Ungroup, a top-level task in its project. */
  parent_item?: null;
  /** Under an open top-level task of the same project; null: a top-level task. */
  parent_task_id?: string | null;
  /** Who it goes to; null: the inbox's defaults. */
  suggested_assignee_id?: string | null;
  remind_on?: string | null;
  remind_at?: string | null;
}

/** Edits only some kinds of suggestion take. */
const EDITS_FOR: Partial<Record<keyof PlanItemEdits, PlanItemRequest['type'][]>> = {
  parent_item: ['create_task'], parent_task_id: ['create_task'], suggested_assignee_id: ['create_task'],
  remind_on: ['add_reminder', 'update_reminder'], remind_at: ['add_reminder', 'update_reminder'],
};

/** The proposal as the person accepts it: their edits over the agent's payload. */
function editedPayload(payload: Row, edits: PlanItemEdits): PlanItemRequest {
  for (const [key, types] of Object.entries(EDITS_FOR)) {
    if ((edits as Row)[key] !== undefined && !types.includes(payload.type as PlanItemRequest['type'])) {
      throw unprocessable('That change does not apply to this kind of suggestion.', { reason: 'edit_not_for_this_item', field: key });
    }
  }
  // A change to a task keeps its date and project among the changes it makes.
  if (payload.type === 'update_task') {
    const { due_date, project_id, ...rest } = edits;
    return {
      ...payload,
      ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== undefined)),
      changes: { ...(payload.changes as Row), ...(due_date !== undefined ? { due_date } : {}), ...(project_id ? { project_id } : {}) },
    } as unknown as PlanItemRequest;
  }
  const next: Row = { ...payload };
  for (const [key, value] of Object.entries(edits)) if (value !== undefined && value !== null) next[key] = value;
  // Ungroup: a top-level task in its project. Under an open task: no longer a piece of the plan's group.
  if (edits.parent_item === null || edits.parent_task_id === null) delete next.parent_task_id;
  if (edits.parent_item === null || typeof edits.parent_task_id === 'string') delete next.parent_item;
  if (edits.suggested_assignee_id === null) delete next.suggested_assignee_id;
  if (edits.due_date === null) next.due_date = null;
  if (edits.remind_on === null) Object.assign(next, { remind_on: null, remind_at: null });
  else if (edits.remind_at === null) next.remind_at = null;
  // Its section is the old project's.
  if (next.project_id !== payload.project_id) delete next.section_id;
  return next as PlanItemRequest;
}

/** The fields of a suggestion, a task change's own fields among them. */
const fieldsOf = (payload: Row): Row => (payload.type === 'update_task' ? { ...payload, changes: null, ...(payload.changes as Row) } : payload);

/** What the agent suggested for each field the person changed. */
function suggestedValues(payload: Row, accepted: Row): Row {
  const before = fieldsOf(payload);
  const after = fieldsOf(accepted);
  return Object.fromEntries([...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => !sameValue(before[key], after[key])).map((key) => [key, before[key] ?? null]));
}

/** The project a suggestion names, as its own column keeps it: undefined when it names none. */
function namedProject(payload: PlanItemRequest): string | undefined {
  const named = payload.type === 'update_task' ? payload.changes.project_id : 'project_id' in payload ? payload.project_id : undefined;
  return named ?? undefined;
}

/** A person's edits are checked as the agent's items are (prepare): a parent task, a member to give it to. */
async function assertEditsHold(db: SupabaseClient, payload: PlanItemRequest, edits: PlanItemEdits): Promise<void> {
  if (payload.type !== 'create_task') return;
  if (typeof edits.suggested_assignee_id === 'string') {
    const { data, error } = await db.from('team_members').select('id, status').eq('id', edits.suggested_assignee_id).maybeSingle();
    if (error) throw error;
    if (!data || ((data as { status: string | null }).status ?? 'active') !== 'active') {
      throw unprocessable('That person is not an active member.', { reason: 'suggested_assignee_not_found' });
    }
  }
  // An open, top-level task of the same project, named now or by the agent with a project changed now.
  if (payload.parent_task_id && (edits.parent_task_id !== undefined || edits.project_id !== undefined)) {
    const parent = (await loadTasks(db, [payload.parent_task_id])).get(payload.parent_task_id);
    if (!parent) throw unprocessable('That task no longer exists.', { reason: 'parent_task_not_found' });
    if (parent.project_id !== payload.project_id) throw unprocessable('A subtask goes in its parent task\'s project.', { reason: 'project_does_not_match_parent_task' });
    if (parent.parent_task_id) throw unprocessable('A subtask goes under a top-level task, not under another subtask.', { reason: 'parent_task_is_a_subtask' });
    if (parent.status === 'done') throw unprocessable('That task is done, so nothing new goes under it.', { reason: 'parent_task_done' });
  }
}

/** Only a waiting proposal (or one whose accept got stuck) can be accepted. */
function stuckAccept(item: Row): boolean {
  const stuckBefore = Date.now() - STUCK_ACCEPT_MS;
  return item.state === 'accepting' && typeof item.updated_at === 'string' && Date.parse(item.updated_at) < stuckBefore;
}

/** A suggestion waiting for an OK, or one that applied on its own and failed (Retry adds it as the person's). */
const ACCEPTABLE_STATES = ['pending', 'failed'];

function assertAcceptable(item: Row): void {
  if ((!ACCEPTABLE_STATES.includes(item.state as string) && !stuckAccept(item)) || item.type === 'ask') {
    throw new PlanError(409, 'CONFLICT', 'Only a waiting proposal can be accepted', { reason: 'not_pending', state: item.state });
  }
}

/**
 * Claims one waiting item, applies it as the person's (a group's piece under
 * parentTaskId, or as a top-level task when that is null) and records it.
 */
async function acceptOne(actor: PlanActor, item: Row, message: PlanMessage, payload: PlanItemRequest, parentTaskId: string | null): Promise<{ result: Row; row: Row }> {
  const itemId = item.id as string;
  assertAcceptable(item);
  const stuck = stuckAccept(item);
  const off = moduleOffFor(actor.access, payload.type);
  if (off) throw moduleOff(off);
  const applied = parentItemOf(payload) !== null ? underParent(payload, parentTaskId) : payload;
  await assertCanReach(actor, applied);
  await assertMayAccept(actor, payload);
  // Claimed before it applies: of two accepts at once (two Adds, Add all twice),
  // only the one that moves it off pending applies it; the other is told so.
  // A stuck claim is taken over the same way: the takeover stamps updated_at,
  // so a second takeover at the same moment finds it fresh and stops.
  const stuckBefore = new Date(Date.now() - STUCK_ACCEPT_MS).toISOString();
  const claim = stuck
    ? comms(actor.db).from('plan_items').update({ state: 'accepting' }).eq('id', itemId).eq('state', 'accepting').lt('updated_at', stuckBefore)
    : comms(actor.db).from('plan_items').update({ state: 'accepting' }).eq('id', itemId).eq('state', item.state as string);
  const { data: claimed, error: claimError } = await claim.select('id');
  if (claimError) throw claimError;
  if (!(claimed ?? []).length) throw new PlanError(409, 'CONFLICT', 'Only a waiting proposal can be accepted', { reason: 'not_pending', state: 'accepting' });
  let result: Row;
  try {
    result = await applyItem({ ...actor, asPerson: true }, message, applied, item);
  } catch (applyError) {
    // It waits again, as it was, for another try. Should that fail too, the
    // person still hears why the apply failed; the claim goes stale and is
    // taken over after STUCK_ACCEPT_MS.
    const { error: releaseError } = await comms(actor.db).from('plan_items').update({ state: item.state === 'failed' ? 'failed' : 'pending' }).eq('id', itemId).eq('state', 'accepting');
    if (releaseError) console.error(`[plans] accept: item ${itemId} could not go back to waiting after a failed apply:`, releaseError);
    throw applyError;
  }
  const suggested = suggestedValues(item.payload as Row, payload);
  const changed = Object.keys(suggested).length > 0;
  const { data: row, error } = await comms(actor.db).from('plan_items').update({
    state: 'accepted',
    result: {
      ...keptResult(item.result), ...result,
      // What the agent said before the person changed it: what they keep changing is a habit, and Undo puts it back.
      ...(changed ? { suggested, waited: { payload: item.payload, project_id: item.project_id ?? null, task_id: item.task_id ?? null } } : {}),
    },
    payload, error: null, task_id: (result.task_id as string | undefined) ?? (item.task_id as string | null) ?? null,
    project_id: namedProject(payload) ?? item.project_id ?? null,
    resolved_by: actor.memberId, resolved_at: new Date().toISOString(),
  }).eq('id', itemId).select('*').single();
  if (error) throw error;
  return { result, row: row as Row };
}

/** Another item of the same plan, by its position. */
async function planItemAt(db: SupabaseClient, planId: string, position: number): Promise<Row | null> {
  const { data, error } = await comms(db).from('plan_items').select('*').eq('plan_id', planId).eq('position', position).maybeSingle();
  if (error) throw error;
  return (data as Row | null) ?? null;
}

/** A group's pieces that still wait, in plan order. */
export async function waitingPieces(db: SupabaseClient, parent: Row): Promise<Row[]> {
  const { data, error } = await comms(db).from('plan_items').select('*').eq('plan_id', parent.plan_id as string)
    .eq('type', 'create_task').eq('state', 'pending').order('position');
  if (error) throw error;
  return ((data ?? []) as Row[]).filter((row) => parentItemOf(row.payload) === parent.position);
}

/** A group's waiting pieces no longer belong to it: each waits on as a suggestion of its own, recorded as ungrouped. */
export async function ungroupPieces(db: SupabaseClient, pieces: Row[]): Promise<SettledAlongside[]> {
  const ungrouped: SettledAlongside[] = [];
  for (const piece of pieces) {
    const { parent_item: _group, ...payload } = (piece.payload ?? {}) as Row;
    const { data, error } = await comms(db).from('plan_items').update({ payload }).eq('id', piece.id as string).eq('state', 'pending').select('*');
    if (error) throw error;
    ungrouped.push({ row: ((data ?? []) as Row[])[0] ?? piece, result: {} });
  }
  return ungrouped;
}

/** Whether a piece of this item may still wait: false only when its plan's items, read with it, show none (most plans have no groups). */
function mayHaveWaitingPieces(item: Row): boolean {
  if (!Array.isArray(item.siblings)) return true;
  return (item.siblings as Row[]).some((one) => one.type === 'create_task' && one.state === 'pending' && parentItemOf(one.payload) === item.position);
}

export const NOT_IN_PARENT_PROJECT = 'A subtask stays in its parent task\'s project. Ungroup it to add it to another project.';

/**
 * A person accepts a proposal (optionally edited): applied as theirs.
 * `loaded` is the item and message the caller already read. The "needs you"
 * notification is the caller's to sync (syncWaitingNotification), once the
 * answer is out; acceptItem does both.
 *
 * Groups (parent_item): accepting a parent also accepts its waiting pieces,
 * each under the new task and in its project (children). Accepting a piece
 * whose parent still waits, or failed, accepts the parent first (parent); one whose
 * parent was added goes under its task; one whose parent was skipped, or that
 * the person ungroups, is a top-level task. Ungroup on a parent (parent_item
 * null) adds it alone: its waiting pieces stay suggestions of their own,
 * recorded as ungrouped (children, still waiting).
 *
 * An item that applied on its own and failed is accepted the same way (Retry):
 * as the person's, and should it fail again it stays failed.
 */
export async function resolveAccept(actor: PlanActor, itemId: string, edits: PlanItemEdits = {}, loaded?: { item: Row; message: PlanMessage }, keepWaiting: ReadonlySet<string> = new Set()): Promise<ResolvedItem> {
  const { item, message } = loaded ?? await loadPlanItem(actor.db, itemId);
  assertAcceptable(item);
  let payload = editedPayload(item.payload as Row, edits);
  await assertEditsHold(actor.db, payload, edits);

  const group = parentItemOf(payload);
  if (payload.type === 'create_task' && group !== null) {
    const parent = await planItemAt(actor.db, item.plan_id as string, group);
    const parentPayload = ((parent?.payload ?? {}) as Row);
    // A parent that waits, or that failed when it applied on its own (its pieces failed with it): Retry on a piece retries it too.
    if (parent && ['pending', 'accepting', 'failed'].includes(parent.state as string)) {
      if (parentPayload.project_id !== payload.project_id) throw unprocessable(NOT_IN_PARENT_PROJECT, { reason: 'project_does_not_match_parent_item' });
      if (parent.state === 'accepting' && !stuckAccept(parent)) {
        throw new PlanError(409, 'CONFLICT', 'Its parent task is being added right now. Try again in a moment.', { reason: 'parent_accepting' });
      }
      // Its parent first, as it was suggested; its other pieces keep waiting.
      const first = await acceptOne(actor, parent, message, parentPayload as PlanItemRequest, null);
      const parentTask = typeof first.result.task_id === 'string' && !first.result.suggestion_id ? first.result.task_id : null;
      const piece = await acceptOne(actor, item, message, payload, parentTask);
      return { ...piece, message, parent: first };
    }
    if (parent && ['done', 'accepted'].includes(parent.state as string) && parent.task_id && !((parent.result ?? {}) as Row).suggestion_id) {
      // Under its parent's task only while that task can take a subtask: open, top-level, still there.
      const parentTask = (await loadTasks(actor.db, [parent.task_id as string])).get(parent.task_id as string);
      if (parentTask && parentTask.status !== 'done' && !parentTask.parent_task_id) {
        if (parentTask.project_id !== payload.project_id) throw unprocessable(NOT_IN_PARENT_PROJECT, { reason: 'project_does_not_match_parent_item' });
        return { ...(await acceptOne(actor, item, message, payload, parent.task_id as string)), message };
      }
    }
    // Its parent was skipped, undone, never made, or its task is gone, done or a subtask itself: a top-level task, as Ungroup makes it.
    const { parent_item: _group, ...topLevel } = payload;
    payload = topLevel;
  }

  const accepted = await acceptOne(actor, item, message, payload, null);
  if (payload.type !== 'create_task' || payload.parent_task_id) return { ...accepted, message };
  if (!mayHaveWaitingPieces(item)) return { ...accepted, message };
  // A piece the same request accepts on its own (with its own edits) is left for that.
  const pieces = (await waitingPieces(actor.db, accepted.row)).filter((piece) => !keepWaiting.has(String(piece.id).toLowerCase()));
  if (!pieces.length) return { ...accepted, message };
  // Ungroup on the parent: it goes in alone, and its pieces wait on as suggestions of their own (top-level tasks once added).
  if (edits.parent_item === null) return { ...accepted, message, children: await ungroupPieces(actor.db, pieces) };
  // A parent accepted: its waiting pieces go under the new task, in its project (a moved parent takes them along).
  const parentTask = typeof accepted.result.task_id === 'string' && !accepted.result.suggestion_id ? accepted.result.task_id : null;
  const children: SettledAlongside[] = [];
  for (const piece of pieces) {
    const piecePayload = { ...(piece.payload as Row), project_id: payload.project_id } as PlanItemRequest;
    try {
      if (!parentTask) throw new PlanError(409, 'CONFLICT', 'Its parent task waits for approval, so this waits too.');
      children.push(await acceptOne(actor, piece, message, piecePayload, parentTask));
    } catch (error) {
      // One piece that cannot go through waits on; the others still go.
      if (!(error instanceof ApiError)) console.error(`[plans] accept: piece ${piece.id as string} of a group failed:`, error);
      children.push({ row: piece, result: {}, error: error instanceof ApiError ? error.message : 'It did not go through.' });
    }
  }
  return { ...accepted, message, children };
}

/**
 * A person turns a proposal down. As resolveAccept, the notification sync is
 * the caller's. A group's parent takes its waiting pieces with it (children),
 * all at one moment, so one Restore brings them back together. leftOut: it
 * was unticked in an Approve, which the habit question reads. keepWaiting:
 * pieces that are not this person's to turn down, which wait on by themselves.
 */
export async function resolveDismiss(actor: PlanActor, itemId: string, loaded?: { item: Row; message: PlanMessage }, { leftOut = false, keepWaiting = new Set() }: { leftOut?: boolean; keepWaiting?: ReadonlySet<string> } = {}): Promise<ResolvedItem> {
  const { item, message } = loaded ?? await loadPlanItem(actor.db, itemId);
  if (!ACCEPTABLE_STATES.includes(item.state as string)) throw new PlanError(409, 'CONFLICT', 'Only a waiting proposal can be dismissed', { reason: 'not_pending', state: item.state });
  const at = new Date().toISOString();
  const leaving = (one: Row) => (leftOut ? { result: { ...((one.result ?? {}) as Row), left_out: true } } : {});
  // Only while it still waits (or still failed): an Add at the same moment wins, and this one is told so.
  const { data: rows, error } = await comms(actor.db).from('plan_items')
    .update({ state: 'dismissed', resolved_by: actor.memberId, resolved_at: at, ...leaving(item) })
    .eq('id', itemId).eq('state', item.state as string).select('*');
  if (error) throw error;
  const row = ((rows ?? []) as Row[])[0];
  if (!row) throw new PlanError(409, 'CONFLICT', 'Only a waiting proposal can be dismissed', { reason: 'not_pending', state: 'accepting' });
  if (row.type !== 'create_task' || parentItemOf(row.payload) !== null || !mayHaveWaitingPieces(item)) return { result: {}, row, message };
  const pieces = (await waitingPieces(actor.db, row)).filter((piece) => !keepWaiting.has(String(piece.id)));
  if (!pieces.length) return { result: {}, row, message };
  const skipped: Row[] = [];
  for (const piece of pieces) {
    const { data, error: pieceError } = await comms(actor.db).from('plan_items')
      .update({ state: 'dismissed', resolved_by: actor.memberId, resolved_at: at, ...leaving(piece) })
      .eq('id', piece.id as string).eq('state', 'pending').select('*');
    if (pieceError) throw pieceError;
    skipped.push(...((data ?? []) as Row[]));
  }
  return { result: {}, row, message, children: skipped.map((piece) => ({ row: piece, result: {} })) };
}

/** Accepts a proposal and syncs its message's notification: resolveAccept, then syncWaitingNotification. */
export async function acceptItem(actor: PlanActor, itemId: string, edits: PlanItemEdits = {}, agentName = ''): Promise<Row> {
  const { result, message } = await resolveAccept(actor, itemId, edits);
  await syncWaitingNotification(actor.db, message, agentName);
  return result;
}

/** Dismisses a proposal and syncs its message's notification. */
export async function dismissItem(actor: PlanActor, itemId: string, agentName = ''): Promise<void> {
  const { message } = await resolveDismiss(actor, itemId);
  await syncWaitingNotification(actor.db, message, agentName);
}

/** Undoes every applied item of a plan, newest first. */
export async function undoPlan(actor: PlanActor, planId: string): Promise<Row[]> {
  const { data, error } = await comms(actor.db).from('plan_items').select('id').eq('plan_id', planId).in('state', ['done', 'accepted']).order('position', { ascending: false });
  if (error) throw error;
  const results: Row[] = [];
  for (const row of (data ?? []) as { id: string }[]) results.push({ id: row.id, ...(await undoItem(actor, row.id)) });
  const { error: planError } = await comms(actor.db).from('plans').update({ status: 'undone' }).eq('id', planId);
  if (planError) throw planError;
  return results;
}
