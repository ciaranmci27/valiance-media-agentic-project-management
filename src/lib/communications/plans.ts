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
import { accessAllows, accessAllowsProject, resolveMemberAccess } from '@/lib/api/access';
import { ApiError, moduleOff, notFound } from '@/lib/api/errors';
import { createTaskAs } from '@/lib/api/create-task';
import { createReminder } from '@/lib/api/reminders';
import { settleTemplateTasks, takeBackFollowers } from '@/lib/api/template-runs';
import { assistantJobOrigin, checkAssistantJob } from '@/lib/api/assistant-jobs';
import { withRequestMemo } from '@/lib/api/request-memo';
import { callerHolds, type AgentCaller } from '@/lib/api/agent-owners';
import { assistantSwitchesOff } from '@/lib/api/assistant';
import { upsertNotification } from '@/lib/api/notifications';
import { insertComment, patchTask } from '@/lib/supabase/queries';
import { moveToTrash, restoreFromTrash } from '@/lib/supabase/trash';
import { addTaskFile, type TaskFilesContext } from '@/lib/task-files/service';
import { assertAssistantThread } from './assistant-mail';
import { comms } from './db';
import { inboxPeopleIds, memberTriagesInbox } from './inbox-visibility';
import { normalizeAddress, isHostname } from './email/addresses';
import { defaultAssigneeIds, defaultAssigneesForProject, defaultProjectForMessage, inboxDecisionRecipients, inboxDefaults, isMissingSchema } from './inbox-handlers';
import { messageFacts, type MessageFacts } from './speaker';
import { requeuedSince } from './requeued';
import { decideItem, type Decision, type PolicyItem } from './triage-policy';
import { commentKey, findSameWork } from './duplicates';
import type { PlanItemRequest, PlanRequest } from './plan-schemas';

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

/** Items that write to Leads. With the Leads module off they are skipped: never offered, never applied. */
const LEAD_ITEM_TYPES: ReadonlySet<string> = new Set(['create_lead', 'log_interaction']);

function leadsOff(access: AccessContext, type: string): boolean {
  return LEAD_ITEM_TYPES.has(type) && !isModuleEnabled(access, 'sales');
}

/** The inbox link a notification and a summary point at. */
export function inboxLink(message: PlanMessage): string {
  return `/inbox?thread=${message.thread_id}&message=${message.id}`;
}

/** The same plan, however its optional fields are spelled, hashes the same. */
export function planHash(body: PlanRequest): string {
  return createHash('sha256').update(JSON.stringify([
    body.mode, body.summary, body.thread_summary ?? null, body.urgent, body.suspicious, [...body.flags].sort(), body.items,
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
    case 'reply_owed': return item.project_id ?? null;
    case 'update_task': return item.changes.project_id ?? tasks.get(item.task_id)?.project_id ?? null;
    case 'comment': case 'attach_file': case 'link_task': return tasks.get(item.task_id)?.project_id ?? null;
    case 'add_reminder': return item.task_id ? tasks.get(item.task_id)?.project_id ?? null : item.project_id ?? null;
    default: return null;
  }
}

function itemTaskId(item: PlanItemRequest): string | null {
  return 'task_id' in item && typeof item.task_id === 'string' ? item.task_id : null;
}

interface Prepared {
  item: PlanItemRequest;
  projectId: string | null;
  taskId: string | null;
  decision: Decision;
  reason: string;
}

/** How long the same comment from the same agent on a task counts as a repeat. */
const REPEAT_COMMENT_HOURS = 24;

interface DuplicateContext {
  /** Open tasks of the projects a create_task names: one query. */
  openTasks: { title: string; project_id: string; parent_task_id: string | null }[];
  /** New tasks this conversation's earlier plans still propose. */
  proposed: { title: string; project_id: string; parent_task_id: string | null }[];
  /** The newest comment this agent left in the last day, by task. */
  lastComment: Map<string, string>;
}

/**
 * What a plan's items could repeat: the open tasks of the projects it adds
 * tasks to, the new tasks this conversation still proposes, and the agent's
 * latest comment on each task it comments on.
 */
async function loadDuplicateContext(actor: PlanActor, message: PlanMessage, items: PlanItemRequest[]): Promise<DuplicateContext> {
  const { db, memberId } = actor;
  const creates = items.flatMap((item) => (item.type === 'create_task' ? [item] : []));
  const projectIds = [...new Set(creates.map((item) => item.project_id))];
  const commentTaskIds = [...new Set(items.flatMap((item) => (item.type === 'comment' ? [item.task_id] : [])))];
  const since = new Date(Date.now() - REPEAT_COMMENT_HOURS * 3_600_000).toISOString();
  const [open, proposed, comments] = await Promise.all([
    projectIds.length
      ? db.from('tasks').select('title, project_id, parent_task_id').in('project_id', projectIds).neq('status', 'done').is('deleted_at', null)
        // One page (PostgREST answers at most 1000 rows): the most recently touched, where a repeat is likeliest.
        .order('updated_at', { ascending: false }).limit(1000)
      : Promise.resolve({ data: [], error: null }),
    creates.length
      ? comms(db).from('plan_items').select('payload').eq('conversation_id', message.thread_id).eq('type', 'create_task').eq('mode', 'live').eq('state', 'pending')
      : Promise.resolve({ data: [], error: null }),
    commentTaskIds.length
      ? db.from('task_comments').select('task_id, text, created_at').in('task_id', commentTaskIds).eq('user_id', memberId)
        .is('deleted_at', null).gte('created_at', since).order('created_at', { ascending: false })
      : Promise.resolve({ data: [], error: null }),
  ]);
  if (open.error) throw open.error;
  if (proposed.error) throw proposed.error;
  if (comments.error) throw comments.error;
  const lastComment = new Map<string, string>();
  for (const row of (comments.data ?? []) as { task_id: string; text: string }[]) {
    if (!lastComment.has(row.task_id)) lastComment.set(row.task_id, row.text);
  }
  return {
    openTasks: (open.data ?? []) as DuplicateContext['openTasks'],
    // A waiting piece of another plan's group is compared only within that group, so it is left out here.
    proposed: ((proposed.data ?? []) as { payload: Row }[]).filter(({ payload }) => typeof payload.parent_item !== 'number').map(({ payload }) => ({
      title: String(payload.title ?? ''), project_id: String(payload.project_id ?? ''), parent_task_id: (payload.parent_task_id as string | null) ?? null,
    })),
    lastComment,
  };
}

/** Where a new task sits: under a task in this plan (parent_item), under an open task, or at the top of its project. */
function parentKey(row: { parent_task_id?: string | null; parent_item?: number }): string | null {
  return typeof row.parent_item === 'number' ? `item:${row.parent_item}` : row.parent_task_id ?? null;
}

/**
 * Repeats. A new task that repeats a suggestion already waiting (from an
 * earlier plan of the conversation, or earlier in this one) is skipped, so
 * nobody sees it twice. One that repeats an open task, or a task this plan
 * makes, waits for a person with a reason naming it, whatever the policy
 * decided. A comment that repeats the agent's latest one on the task within a
 * day is skipped. What the policy already rejects stays so.
 */
function duplicateDecision(item: PlanItemRequest, decided: { decision: Decision; reason: string }, context: DuplicateContext, earlier: Prepared[]): { decision: Decision; reason: string } {
  if (decided.decision === 'reject') return decided;
  if (item.type === 'comment') {
    if (decided.decision === 'propose') return decided;
    const last = context.lastComment.get(item.task_id);
    return last !== undefined && commentKey(last) === commentKey(item.text)
      ? { decision: 'reject', reason: 'Same as the comment already left on this task in the last day.' }
      : decided;
  }
  if (item.type !== 'create_task') return decided;
  // A piece of a group is compared with its siblings in the group, a subtask
  // with its siblings, a task with the project's other top-level tasks.
  const key = parentKey(item);
  const alike = (row: { project_id: string; parent_task_id?: string | null; parent_item?: number }) => row.project_id === item.project_id && parentKey(row) === key;
  const siblings = earlier.flatMap((p) => (p.item.type === 'create_task' && alike(p.item) ? [{ title: p.item.title, waits: p.decision === 'propose' }] : []));
  const waiting = findSameWork(item.title, [...context.proposed.filter(alike), ...siblings.filter((s) => s.waits)]);
  if (waiting) return { decision: 'reject', reason: `Already suggested: '${waiting.title}'.` };
  const inPlan = findSameWork(item.title, siblings.filter((s) => !s.waits));
  if (inPlan) return { decision: 'propose', reason: `Looks like '${inPlan.title}', also in this plan.` };
  const openTask = findSameWork(item.title, context.openTasks.filter(alike));
  if (openTask) return { decision: 'propose', reason: `Looks like '${openTask.title}', already open.` };
  return decided;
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

/** Checks every item and decides it. Any invalid item rejects the plan (422 with each problem). */
async function prepare(actor: PlanActor, message: PlanMessage, facts: MessageFacts, body: PlanRequest): Promise<Prepared[]> {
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

  // Attachments must be this message's.
  const attachmentIds = items.flatMap((item) => ('attachment_ids' in item && item.attachment_ids ? item.attachment_ids : []));
  const { data: attachmentRows, error: attachmentError } = attachmentIds.length
    ? await comms(db).from('attachments').select('id').eq('message_id', message.id).in('id', attachmentIds)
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
  const { data: threadRows, error: threadError } = reminderIds.length
    ? await comms(db).from('messages').select('id').eq('thread_id', message.thread_id)
    : { data: [], error: null };
  if (threadError) throw threadError;
  const threadMessages = new Set(((threadRows ?? []) as { id: string }[]).map((row) => row.id));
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
  const duplicates = await loadDuplicateContext(actor, message, items);
  // Who a new task is suggested for must be an active member.
  const suggestedIds = [...new Set(items.flatMap((item) => (item.type === 'create_task' && item.suggested_assignee_id ? [item.suggested_assignee_id] : [])))];
  const { data: memberRows, error: memberError } = suggestedIds.length
    ? await db.from('team_members').select('id, status').in('id', suggestedIds)
    : { data: [], error: null };
  if (memberError) throw memberError;
  const activeMembers = new Set(((memberRows ?? []) as { id: string; status: string | null }[]).filter((row) => (row.status ?? 'active') === 'active').map((row) => row.id));
  // A personal inbox's person instructing their agent: held to their own reach, as their Add would be.
  const speakerAccess = facts.inboxPerson && facts.senderMemberId ? await resolveMemberAccess(db, facts.senderMemberId) : null;
  const speakerReach = new Map<number, boolean>();
  if (speakerAccess && facts.senderMemberId) {
    const person = { access: speakerAccess, memberId: facts.senderMemberId, channel: 'app' as const };
    for (const [index, item] of items.entries()) speakerReach.set(index, (await reachOf(db, person, item)) === 'ok');
  } else if (facts.inboxPerson) {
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
      teammateOwnReview: !!task && facts.speaker === 'teammate' && !!facts.senderMemberId && task.assignees.includes(facts.senderMemberId),
      speakerReach: speakerReach.get(index),
    };
    // A lead item with Leads switched off is recorded as skipped, so the plan
    // still shows what the agent saw while nothing reaches the pipeline.
    const decided: { decision: Decision; reason: string } = leadsOff(access, item.type)
      ? { decision: 'reject', reason: 'module_off' }
      : decideItem({ ...facts, suspicious: body.suspicious }, policyItem);
    const earlierInPlan = prepared.filter((p) => p.decision !== 'reject');
    const { decision, reason } = duplicateDecision(item, decided, duplicates, earlierInPlan);
    prepared.push({ item, projectId, taskId, decision, reason });
  });
  if (problems.length) {
    throw unprocessable('Some items cannot be used as they are: nothing was recorded.', { reason: 'invalid_items', items: problems });
  }
  groupDecisions(prepared);
  return prepared;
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

/** Applies one item; returns what it did (ids created, values replaced) for undo. */
export async function applyItem(actor: PlanActor, message: PlanMessage, item: PlanItemRequest, existing: Row = {}, source?: Row): Promise<Row> {
  if (leadsOff(actor.access, item.type)) throw moduleOff('sales');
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
  const assistant = source ? await planAssistant(db, message, source, [item]) : null;
  if (assistant) {
    if (!actor.asPerson) {
      if (memberId !== assistant.memberId || actor.apiKeyId !== source?.assistant_key_id) throw planDenied();
      actor = { ...actor, access: assistant.access, scopes: assistant.scopes ?? [] };
    }
    if (await reachOf(db, { ...assistant, channel: 'api' }, item, assistant) !== 'ok') throw planDenied();
  }
  const { access } = actor;
  const owner = assistant?.access.principal_id ?? await ownerId(db);
  // The inbox's defaults, used only where an item leaves the field out; unset, the Owner as before.
  const defaults = await inboxDefaults(db, message.inbox_id);
  // A retry of this item: what an earlier try already did, and since when to look.
  const prior = (existing.result ?? {}) as Row;
  const since = (existing.created_at as string | undefined) ?? new Date(0).toISOString();
  const save = async (partial: Row) => {
    if (!existing.id) return;
    const { error } = await comms(db).from('plan_items').update({ result: partial, task_id: (partial.task_id as string | undefined) ?? null }).eq('id', existing.id as string);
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
          ...(item.parent_task_id ? { parent_task_id: item.parent_task_id } : {}),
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
      const reminderOwner = assistant?.access.principal_id ?? ((await defaultAssigneeIds(db, defaults)) ?? [])[0] ?? owner;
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
      }, actor.channel, { fallbackOwnerId: assistant ? undefined : owner ?? undefined });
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

/** Puts back what an applied item did. Returns what it could not (a task a person changed since). */
export async function undoItem(actor: PlanActor, itemId: string): Promise<Row> {
  const { db, memberId } = actor;
  const { data: row, error } = await comms(db).from('plan_items').select('*, plan:plans!inner(message_id)').eq('id', itemId).single();
  if (error) throw error;
  const item = row as unknown as Row & { type: string; state: string; result: Row; payload: Row; plan: { message_id: string } };
  if (!['done', 'accepted'].includes(item.state)) return { skipped: `not applied (${item.state})` };
  // Undoing a lead item writes to Leads; with the module off it stays as it is.
  if (leadsOff(actor.access, item.type)) return { skipped: 'module_off' };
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
    const { data: back, error: backError } = await comms(db).from('plan_items')
      .update({ state: 'pending', resolved_by: null, resolved_at: null }).eq('id', itemId).eq('state', 'dismissed').select('id');
    if (backError) throw backError;
    if (!(back ?? []).length) throw new PlanError(409, 'CONFLICT', 'That one changed meanwhile.');
    // A group's parent brings back the pieces skipped with it (the same moment, the same person).
    if (item.type !== 'create_task' || parentItemOf(item.payload) !== null || typeof item.resolved_at !== 'string') return { restored: true, state: 'pending' };
    const { data: skipped, error: skippedError } = await comms(db).from('plan_items').select('id, payload, resolved_by, resolved_at')
      .eq('plan_id', item.plan_id as string).eq('type', 'create_task').eq('state', 'dismissed');
    if (skippedError) throw skippedError;
    const pieces = ((skipped ?? []) as Row[]).filter((row) => parentItemOf(row.payload) === item.position
      && row.resolved_by === item.resolved_by && Date.parse(row.resolved_at as string) === Date.parse(item.resolved_at as string)).map((row) => row.id as string);
    if (pieces.length) {
      const { error: piecesError } = await comms(db).from('plan_items')
        .update({ state: 'pending', resolved_by: null, resolved_at: null }).in('id', pieces).eq('state', 'dismissed');
      if (piecesError) throw piecesError;
    }
    return { restored: true, state: 'pending', ...(pieces.length ? { children: pieces } : {}) };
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
    planIds.length ? comms(db).from('plan_items').select('type, payload').in('plan_id', planIds).in('state', ['pending', 'accepting']) : Promise.resolve({ data: [], error: null }),
    comms(db).from('reply_points').select('what').eq('message_id', message.id).eq('state', 'open').eq('to_agent', false),
  ]);
  if (pendingError) throw pendingError;
  if (owedError) throw owedError;
  const waiting = ((pending ?? []) as { type: string }[]).length + ((owed ?? []) as unknown[]).length;
  if (!waiting) {
    const { error: readError } = await db.from('team_member_notifications').update({ is_read: true })
      .eq('entity_type', 'question').eq('entity_id', message.id).eq('is_read', false);
    if (readError) throw readError;
    return;
  }
  const asks = ((pending ?? []) as { type: string; payload: Row }[]).filter((p) => p.type === 'ask');
  const proposals = ((pending ?? []) as { type: string }[]).length - asks.length;
  const parts = [
    asks.length ? (asks[0].payload.question as string) : null,
    proposals ? `${proposals} suggestion${proposals === 1 ? '' : 's'} to add` : null,
    (owed ?? []).length ? `${(owed ?? []).length} repl${(owed ?? []).length === 1 ? 'y' : 'ies'} owed` : null,
  ].filter(Boolean);
  // The inbox's decision recipient when it names one (as POST /notifications audience owner), else everyone who can act on it.
  const recipients = (await inboxDecisionRecipients(db, message.inbox_id)) ?? await inboxPeople(db, message.inbox_id);
  for (const person of recipients) {
    // A receipt: the decision itself is the inbox's to show.
    await upsertNotification(db, {
      userId: person,
      title: `${agentName || 'Your agent'} needs you on "${(message.subject ?? 'an email').slice(0, 80)}"`,
      message: parts.join(' · ').slice(0, 300),
      link: inboxLink(message),
      entityType: 'question',
      entityId: message.id,
      category: 'inbox_decision',
    });
  }
}

/** A group's piece: the index of its parent item in the plan, or null. */
function parentItemOf(payload: unknown): number | null {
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
  const prepared = await prepare(actor, message, facts, body);
  const { data: plan, error: planError } = await comms(db).from('plans').insert({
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
    flags: body.flags,
    idempotency_key: key,
    request_hash: key ? hash : null,
  }).select('id').single();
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
  const { error: itemsError } = await comms(db).from('plan_items').insert(prepared.map((p, position) => ({
    plan_id: planId,
    position,
    conversation_id: message.thread_id,
    mode,
    type: p.item.type,
    intent: p.item.intent,
    project_id: p.projectId,
    task_id: p.taskId,
    addressee: p.item.addressee,
    addressee_member_id: p.item.addressee_member_id ?? null,
    payload: p.item,
    evidence: p.item.evidence ?? null,
    confidence: p.item.confidence,
    decision: p.decision,
    decision_reason: p.reason,
    // An applied question waits for its answer.
    state: mode === 'shadow' ? 'skipped' : p.item.type === 'ask' && p.decision !== 'reject' ? 'pending' : STATE_OF[p.decision],
  })));
  if (itemsError) {
    await comms(db).from('plans').delete().eq('id', planId);
    // A second open question on this conversation.
    if ((itemsError as { code?: string }).code === '23505') {
      throw unprocessable('A question is already waiting on this conversation: apply your default instead.', { reason: 'question_already_open' });
    }
    throw itemsError;
  }
  if (mode === 'live') await finishLive(actor, message, planId, body, agentName);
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
  await applyPending(actor, message, planId, source);
  const { items } = await readPlan(db, planId);
  const failed = items.some((i) => i.state === 'failed');

  if (source.assistant_person_id) await planAssistant(db, message, source, body.items);
  if (!(planRow as Row | null)?.triage_id) {
    const shape = triageOf(body, items);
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
const EDITS_FOR: Partial<Record<keyof PlanItemEdits, PlanItemRequest['type']>> = {
  parent_item: 'create_task', parent_task_id: 'create_task', suggested_assignee_id: 'create_task', remind_on: 'add_reminder', remind_at: 'add_reminder',
};

/** The proposal as the person accepts it: their edits over the agent's payload. */
function editedPayload(payload: Row, edits: PlanItemEdits): PlanItemRequest {
  for (const [key, type] of Object.entries(EDITS_FOR)) {
    if ((edits as Row)[key] !== undefined && payload.type !== type) {
      throw unprocessable('That change does not apply to this kind of suggestion.', { reason: 'edit_not_for_this_item', field: key });
    }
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
  return next as PlanItemRequest;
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
  if (leadsOff(actor.access, payload.type)) throw moduleOff('sales');
  const applied = parentItemOf(payload) !== null ? underParent(payload, parentTaskId) : payload;
  await assertCanReach(actor, applied);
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
  const { data: row, error } = await comms(actor.db).from('plan_items').update({
    state: 'accepted', result, payload, error: null, task_id: (result.task_id as string | undefined) ?? (item.task_id as string | null) ?? null,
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
async function waitingPieces(db: SupabaseClient, parent: Row): Promise<Row[]> {
  const { data, error } = await comms(db).from('plan_items').select('*').eq('plan_id', parent.plan_id as string)
    .eq('type', 'create_task').eq('state', 'pending').order('position');
  if (error) throw error;
  return ((data ?? []) as Row[]).filter((row) => parentItemOf(row.payload) === parent.position);
}

/** A group's waiting pieces no longer belong to it: each waits on as a suggestion of its own, recorded as ungrouped. */
async function ungroupPieces(db: SupabaseClient, pieces: Row[]): Promise<SettledAlongside[]> {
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

const NOT_IN_PARENT_PROJECT = 'A subtask stays in its parent task\'s project. Ungroup it to add it to another project.';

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
 * all at one moment, so one Restore brings them back together.
 */
export async function resolveDismiss(actor: PlanActor, itemId: string, loaded?: { item: Row; message: PlanMessage }): Promise<ResolvedItem> {
  const { item, message } = loaded ?? await loadPlanItem(actor.db, itemId);
  if (!ACCEPTABLE_STATES.includes(item.state as string)) throw new PlanError(409, 'CONFLICT', 'Only a waiting proposal can be dismissed', { reason: 'not_pending', state: item.state });
  const at = new Date().toISOString();
  // Only while it still waits (or still failed): an Add at the same moment wins, and this one is told so.
  const { data: rows, error } = await comms(actor.db).from('plan_items')
    .update({ state: 'dismissed', resolved_by: actor.memberId, resolved_at: at })
    .eq('id', itemId).eq('state', item.state as string).select('*');
  if (error) throw error;
  const row = ((rows ?? []) as Row[])[0];
  if (!row) throw new PlanError(409, 'CONFLICT', 'Only a waiting proposal can be dismissed', { reason: 'not_pending', state: 'accepting' });
  if (row.type !== 'create_task' || parentItemOf(row.payload) !== null || !mayHaveWaitingPieces(item)) return { result: {}, row, message };
  const pieces = await waitingPieces(actor.db, row);
  if (!pieces.length) return { result: {}, row, message };
  const { data: skipped, error: pieceError } = await comms(actor.db).from('plan_items')
    .update({ state: 'dismissed', resolved_by: actor.memberId, resolved_at: at })
    .in('id', pieces.map((piece) => piece.id as string)).eq('state', 'pending').select('*');
  if (pieceError) throw pieceError;
  return { result: {}, row, message, children: ((skipped ?? []) as Row[]).map((piece) => ({ row: piece, result: {} })) };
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
