/**
 * Who may use a line of an email's plan: the permission the screen and the
 * REST route of the same action ask, read for the person looking at it, now.
 * One rule for both sides: a line somebody may not use is never sent to them
 * (withheld), and approving one they name anyway is refused (plans.ts).
 *
 * The agent plans what it finds best: nothing here refuses a plan. What was
 * already done stays on the conversation for everyone who reads it: it is
 * its history, and nobody approves it. Server only.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { PERMISSION_IMPLIED_BY, type AccessChannel, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { accessAllows, accessAllowsEntity, accessAllowsProject, apiKeyAllows, checkMemberAccess } from '@/lib/api/access';
import { notFound } from '@/lib/api/errors';
import { comms } from './db';
import { readIn } from './read-in';
import { actingForOf } from './inbox-visibility';

type Row = Record<string, unknown>;

/** Somebody who may use a line or not. `scopes`: through a key, whose scopes then count too. */
export interface PlanUser { access: AccessContext; memberId: string; channel: AccessChannel; scopes?: string[] }

/** A plan item as stored, as far as the rule reads it. */
export interface PlanRow { id?: unknown; plan_id?: unknown; position?: unknown; type?: unknown; state?: unknown; project_id?: unknown; task_id?: unknown; payload?: unknown }

/** What the rule reads, for selects that need nothing else. */
export const PLAN_RULE_COLUMNS = 'id, plan_id, conversation_id, position, type, state, project_id, task_id, payload';

const isActiveOwner = (access: AccessContext): boolean => access.role === 'owner' && access.status === 'active';

const holds = (user: PlanUser, permission: PermissionKey): boolean => [permission, ...(PERMISSION_IMPLIED_BY[permission] ?? [])]
  .some((key) => (user.scopes ? apiKeyAllows(user.access, user.scopes, key) : accessAllows(user.access, key, user.channel)));

/**
 * What each kind of line needs, any one of the list. A line about one task
 * needs more, read from that task (mayUse); filing, linking, muting, a reply
 * owed and a question are the inbox's own work, which its triage permission
 * covers.
 */
const NEEDS: Partial<Record<string, readonly PermissionKey[]>> = {
  create_task: ['tasks.create'],
  update_task: ['tasks.manage_all', 'tasks.manage_assigned'],
  comment: ['tasks.read', 'tasks.read_assigned'],
  attach_file: ['files.upload'],
  add_context: ['project_context.manage'],
  propose_mapping: ['contacts.manage', 'inbound_email.manage'],
  create_lead: ['leads.manage'],
  log_interaction: ['leads.manage'],
  create_contact: ['contacts.manage'],
};
/** A key needs its scope for these; in the app everybody has their reminders. */
const REMINDERS = ['add_reminder', 'update_reminder', 'complete_reminder'];

const needsOf = (user: PlanUser, type: string): readonly PermissionKey[] =>
  (REMINDERS.includes(type) ? (user.channel === 'api' ? ['reminders.manage_own'] : []) : NEEDS[type] ?? []);

/** Whether somebody may use this kind of line at all. */
export function mayUseKind(user: PlanUser, type: string): boolean {
  const needs = needsOf(user, type);
  return !needs.length || needs.some((permission) => holds(user, permission));
}

interface TaskFacts { id: string; project_id: string; parent_task_id: string | null; created_by: string | null }
interface ReminderFacts { id: string; owner_id: string; created_by: string | null; project_id: string | null }
interface Facts { tasks: Map<string, TaskFacts>; onTask: Map<string, Set<string>>; reminders: Map<string, ReminderFacts>; leads: Map<string, boolean> }

const text = (value: unknown): string | null => (typeof value === 'string' && value ? value : null);
const payloadOf = (row: PlanRow): Row => (row.payload ?? {}) as Row;
const taskOf = (row: PlanRow): string | null => text(row.task_id) ?? text(payloadOf(row).task_id);

/** The tasks, reminders and leads these lines are about: one read of each kind. */
async function factsFor(db: SupabaseClient, user: PlanUser, rows: readonly PlanRow[]): Promise<Facts> {
  const some = (ids: (string | null)[]) => [...new Set(ids.filter((id): id is string => !!id))];
  const read = async <T>(ids: string[], page: (chunk: string[]) => PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> => {
    const out: T[] = [];
    for (let at = 0; at < ids.length; at += 100) {
      const { data, error } = await page(ids.slice(at, at + 100));
      if (error) throw error;
      out.push(...((data ?? []) as T[]));
    }
    return out;
  };
  const taskIds = some(rows.flatMap((row) => [taskOf(row), text(payloadOf(row).parent_task_id)]));
  const reminderIds = some(rows.map((row) => text(payloadOf(row).reminder_id)));
  const leadIds = some(rows.map((row) => (row.type === 'log_interaction' ? text(payloadOf(row).lead_id) : null)));
  const [tasks, reminders, leads] = await Promise.all([
    read<TaskFacts>(taskIds, (chunk) => db.from('tasks').select('id, project_id, parent_task_id, created_by').in('id', chunk).is('deleted_at', null)),
    read<ReminderFacts>(reminderIds, (chunk) => db.from('reminders').select('id, owner_id, created_by, project_id').in('id', chunk).is('deleted_at', null)),
    Promise.all(leadIds.map(async (id) => [id, await accessAllowsEntity(db, user.access, user.memberId, 'lead', id, user.channel)] as const)),
  ]);
  const assignees = await read<{ task_id: string; member_id: string }>(some(tasks.flatMap((task) => [task.id, task.parent_task_id])),
    (chunk) => db.from('task_assignees').select('task_id, member_id').in('task_id', chunk).eq('member_id', user.memberId));
  const onTask = new Map<string, Set<string>>();
  for (const { task_id: task, member_id: member } of assignees) onTask.set(task, (onTask.get(task) ?? new Set()).add(member));
  return { tasks: new Map(tasks.map((task) => [task.id, task])), onTask, reminders: new Map(reminders.map((row) => [row.id, row])), leads: new Map(leads) };
}

/** Why somebody may not use a line: a permission of theirs, or what the line is about is not theirs to open. */
export type Refusal = 'permission' | 'reach' | null;

function refusalOf(user: PlanUser, row: PlanRow, facts: Facts): Refusal {
  const type = String(row.type);
  const payload = payloadOf(row);
  if (!mayUseKind(user, type)) return 'permission';
  const reaches = (projectId: unknown) => typeof projectId !== 'string' || accessAllowsProject(user.access, projectId, user.channel);
  const has = (taskId: string) => !!facts.onTask.get(taskId)?.has(user.memberId);
  // One gone since is nobody's to withhold: approving it says it is gone.
  const task = taskOf(row) ? facts.tasks.get(taskOf(row)!) : undefined;
  const changes = (payload.changes ?? {}) as Row;
  if (![row.project_id, payload.project_id, changes.project_id, task?.project_id].every(reaches)) return 'reach';
  if (type === 'create_task') {
    if (Array.isArray(payload.attachment_ids) && payload.attachment_ids.length && !holds(user, 'files.upload')) return 'permission';
    // Under a task that is already there, as a subtask added to it (assertCanManageParent).
    const parent = text(payload.parent_task_id);
    if (parent && facts.tasks.has(parent) && !has(parent) && !holds(user, 'tasks.manage_all')) return 'permission';
  }
  if (type === 'update_task' && task) {
    if (!holds(user, 'tasks.manage_all') && !has(task.id) && !(task.parent_task_id && has(task.parent_task_id))) return 'permission';
    // A move makes it a task of the other project (planTaskMove).
    if (typeof changes.project_id === 'string' && changes.project_id !== task.project_id && !holds(user, 'tasks.create')) return 'permission';
  }
  if (type === 'comment' && task && !holds(user, 'tasks.read') && !has(task.id) && task.created_by !== user.memberId) return 'permission';
  const reminder = facts.reminders.get(text(payload.reminder_id) ?? '');
  if (reminder && reminder.owner_id !== user.memberId && reminder.created_by !== user.memberId
    && !(reminder.project_id && accessAllowsProject(user.access, reminder.project_id, user.channel))) return 'reach';
  if (type === 'log_interaction' && facts.leads.get(text(payload.lead_id) ?? '') === false) return 'reach';
  return null;
}

/** Why somebody may not use this one line, or null when they may. */
export async function refusalFor(db: SupabaseClient, user: PlanUser, row: PlanRow): Promise<Refusal> {
  if (!user.scopes && isActiveOwner(user.access)) return null;
  return refusalOf(user, row, await factsFor(db, user, [row]));
}

// ---------------------------------------------------------------------------
// What somebody is shown
// ---------------------------------------------------------------------------

/** Somebody lines are withheld from. Null: they are shown every line. */
export type PlanViewer = PlanUser | null;

/** Somebody by id, as the app shows them the Inbox. */
export async function viewerById(db: SupabaseClient, memberId: string): Promise<PlanViewer> {
  // One that could not be read throws, so a screen tries again rather than showing what it should not.
  const access = await checkMemberAccess(db, memberId);
  if (!access) throw notFound('Member');
  return isActiveOwner(access) ? null : { access, memberId, channel: 'app' };
}

/**
 * Who is looking. An Owner is shown everything. A personal assistant reads
 * for its person, so it is shown what they would be. A company agent is told
 * all that waits: it plans the inbox for everybody on it. A key shows its
 * member what their own permissions do; what the key itself may do is checked
 * when it approves.
 */
export async function planViewer(ctx: { service: SupabaseClient; access: AccessContext; memberId: string; scopes?: string[] }): Promise<PlanViewer> {
  const person = actingForOf(ctx.access);
  if (person) return viewerById(ctx.service, person);
  if (ctx.access.role === 'agent' || isActiveOwner(ctx.access)) return null;
  return { access: ctx.access, memberId: ctx.memberId, channel: ctx.scopes ? 'api' : 'app' };
}

const DONE = ['done', 'accepted'];
const parentOf = (row: PlanRow): number | null => {
  const at = row.type === 'create_task' ? payloadOf(row).parent_item : null;
  return typeof at === 'number' ? at : null;
};
const at = (planId: unknown, position: unknown) => `${String(planId)}:${String(position)}`;

/**
 * The ids of these lines that are not this viewer's to see. A step goes with
 * its task while that still waits: approving the step would add the task too.
 */
export async function withheldIds(db: SupabaseClient, viewer: PlanViewer, rows: readonly PlanRow[]): Promise<Set<string>> {
  const open = viewer ? rows.filter((row) => !DONE.includes(String(row.state))) : [];
  if (!viewer || !open.length) return new Set();
  const known = new Map(rows.map((row) => [at(row.plan_id, row.position), row]));
  const missing = open.filter((row) => parentOf(row) !== null && !known.has(at(row.plan_id, parentOf(row))));
  if (missing.length) {
    const positions = [...new Set(missing.map((row) => parentOf(row)!))];
    const parents = await readIn<Row>(missing.map((row) => row.plan_id as string), (chunk, from, to, count) => comms(db).from('plan_items')
      .select(PLAN_RULE_COLUMNS, count ? { count } : undefined).in('plan_id', chunk).in('position', positions).order('id').range(from, to));
    for (const row of parents) known.set(at(row.plan_id, row.position), row);
  }
  const facts = await factsFor(db, viewer, [...new Set([...open, ...known.values()])]);
  const refused = (row: PlanRow) => refusalOf(viewer, row, facts) !== null;
  return new Set(open.filter((row) => {
    if (refused(row)) return true;
    const parent = parentOf(row) === null ? undefined : known.get(at(row.plan_id, parentOf(row)));
    return !!parent && ['pending', 'accepting', 'failed'].includes(String(parent.state)) && refused(parent);
  }).map((row) => String(row.id)));
}

/** These lines without the ones that are not this viewer's to see. */
export async function shownRows<T extends PlanRow>(db: SupabaseClient, viewer: PlanViewer, rows: readonly T[]): Promise<T[]> {
  const withheld = await withheldIds(db, viewer, rows);
  return withheld.size ? rows.filter((row) => !withheld.has(String(row.id))) : [...rows];
}

/** The lines at least one of these people may use: what waits for nobody holds no email open. */
export async function usableByAny<T extends PlanRow>(db: SupabaseClient, memberIds: readonly string[], rows: readonly T[]): Promise<T[]> {
  let left = [...rows];
  for (const memberId of memberIds) {
    if (!left.length) break;
    const withheld = await withheldIds(db, await viewerById(db, memberId), left);
    left = left.filter((row) => withheld.has(String(row.id)));
  }
  return rows.filter((row) => !left.includes(row));
}
