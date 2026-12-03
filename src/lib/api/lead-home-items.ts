import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllows, accessAllowsProject, apiKeyAllows } from '@/lib/api/access';
import { ApiError, forbidden, notFound } from '@/lib/api/errors';
import { fetchAllRows } from '@/lib/supabase/fetch-all';
import { moveTask, type TaskMoveActor } from '@/lib/api/task-move';
import { homeProjectInUseId } from '@/lib/api/home-project';

/**
 * A lead's work waiting on the home project. Before a lead is a client, the
 * triage agent files its follow-ups on the home project (it maps to no client
 * project). When the lead becomes a project, that work can move with it.
 *
 * Tasks and reminders carry no lead of their own, so the link is the
 * conversations: every conversation with mail from the lead's email address,
 * plus the conversations whose plan created the lead or logged an
 * interaction on it. Open top-level tasks on the home project linked to an
 * email in one of them, and open reminders on the home project set from one
 * of those emails, are the lead's. A task moves with its subtasks and its own
 * reminders, through the one task move (task-move.ts); nobody is given
 * access silently (someone who could not open the new project is named and
 * that task stays).
 *
 * Only someone who can open the home project sees or moves this work (the
 * routes read with the service role, so the check is here). Reminders move
 * by the reminder rules (over the API, reminders.manage_own).
 */

export interface LeadHomeItems {
  home_project: { id: string; name: string } | null;
  tasks: { id: string; title: string; status: string }[];
  reminders: { id: string; title: string }[];
}

export interface LeadHomeMoveResult {
  project_id: string;
  moved_tasks: string[];
  moved_reminders: string[];
  /** Tasks that stayed, each with why (someone on it could not open the new project, or no right to move it). */
  skipped: { task_id: string; reason: string }[];
  /** Reminders that stayed: over the API, the key or its member lacks reminders.manage_own. */
  skipped_reminders: { reminder_id: string; reason: string }[];
}

/** Who is asking: the home project's work shows only to someone who can open it. */
export interface LeadHomeViewer {
  access: AccessContext;
  channel: 'app' | 'api';
  /** The API key's scopes; over the API a right counts only when the key holds it too. */
  scopes?: string[];
}

/** The same rights GET /tasks and GET /reminders ask for. */
function viewerMay(viewer: LeadHomeViewer, permission: 'tasks.read' | 'reminders.manage_own'): boolean {
  return viewer.channel === 'api'
    ? apiKeyAllows(viewer.access, viewer.scopes ?? [], permission)
    : accessAllows(viewer.access, permission, 'app');
}

type Row = Record<string, unknown>;

async function rows<T = Row>(query: PromiseLike<{ data: unknown; error: unknown }>): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw error;
  return (data ?? []) as T[];
}

type Page = PromiseLike<{ data: unknown; error: unknown; count?: number | null }>;

/** Every row of a read, in pages (fetch-all.ts), so the server's row cap never cuts it short. */
function allRows<T>(read: (from: number, to: number, count: 'exact' | undefined) => Page): Promise<T[]> {
  return fetchAllRows<T>((from, to, count) => read(from, to, count) as PromiseLike<{ data: T[] | null; error: unknown; count?: number | null }>);
}

/** The conversations that are the lead's. */
async function leadConversations(db: SupabaseClient, lead: { id: string; email: string }): Promise<string[]> {
  const address = lead.email.trim().toLowerCase();
  const [fromLead, created, logged] = await Promise.all([
    address
      ? allRows<{ message: { thread_id: string | null } | null }>((from, to, count) => db.from('participants')
        .select('message_id, message:messages!inner(thread_id)', { count }).eq('kind', 'from').eq('address', address).order('message_id').range(from, to))
      : Promise.resolve([]),
    rows<{ conversation_id: string }>(db.from('plan_items').select('conversation_id').eq('type', 'create_lead').eq('result->>lead_id', lead.id)),
    rows<{ conversation_id: string }>(db.from('plan_items').select('conversation_id').eq('type', 'log_interaction').eq('payload->>lead_id', lead.id)),
  ]);
  const ids = new Set<string>();
  for (const row of fromLead) if (row.message?.thread_id) ids.add(row.message.thread_id);
  for (const row of [...created, ...logged]) ids.add(row.conversation_id);
  return [...ids];
}

/** Ids per request: a long `in` list stays well under URL limits. */
const IN_CHUNK = 200;

/**
 * Every row whose `column` is one of `ids`: the list in chunks, each chunk
 * read in pages, so neither the URL nor the server's row cap cuts it short.
 */
async function rowsIn<T>(ids: string[], read: (chunk: string[], from: number, to: number, count: 'exact' | undefined) => Page): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) {
    const chunk = ids.slice(i, i + IN_CHUNK);
    out.push(...await allRows<T>((from, to, count) => read(chunk, from, to, count)));
  }
  return out;
}

type HomeReminder = { id: string; title: string };

async function collect(db: SupabaseClient, leadId: string, viewer: LeadHomeViewer): Promise<{ home: { id: string; name: string } | null; tasks: LeadHomeItems['tasks']; reminders: HomeReminder[] }> {
  const { data: lead, error } = await db.from('leads').select('id, email').eq('id', leadId).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!lead) throw notFound('Lead');
  const homeId = await homeProjectInUseId(db);
  // Someone who cannot open the home project is shown none of it.
  if (!homeId || !accessAllowsProject(viewer.access, homeId, viewer.channel)) return { home: null, tasks: [], reminders: [] };
  const { data: home, error: homeError } = await db.from('projects').select('id, name').eq('id', homeId).is('deleted_at', null).maybeSingle();
  if (homeError) throw homeError;
  const empty = { home: (home as { id: string; name: string } | null) ?? null, tasks: [], reminders: [] };
  const conversations = await leadConversations(db, lead as { id: string; email: string });
  if (!conversations.length) return empty;
  const messages = (await rowsIn<{ id: string }>(conversations, (chunk, from, to, count) =>
    db.from('messages').select('id', { count }).in('thread_id', chunk).order('id').range(from, to))).map((row) => row.id);
  if (!messages.length) return empty;
  const linked = [...new Set((await rowsIn<{ task_id: string }>(messages, (chunk, from, to, count) =>
    db.from('task_links').select('task_id, message_id', { count }).in('message_id', chunk).order('message_id').order('task_id').range(from, to))).map((row) => row.task_id))];
  const [tasks, reminders] = await Promise.all([
    rowsIn<{ id: string; title: string; status: string; created_at: string }>(linked, (chunk, from, to, count) =>
      db.from('tasks').select('id, title, status, created_at', { count })
        .in('id', chunk).eq('project_id', homeId).is('parent_task_id', null).is('deleted_at', null).neq('status', 'done').order('id').range(from, to)),
    rowsIn<HomeReminder & { created_at: string }>(messages, (chunk, from, to, count) =>
      db.from('reminders').select('id, title, created_at', { count })
        .in('source_message_id', chunk).eq('project_id', homeId).is('task_id', null).eq('status', 'open').is('deleted_at', null).order('id').range(from, to)),
  ]);
  const byCreated = <T extends { id: string; created_at: string }>(list: T[]) =>
    [...new Map(list.map((row) => [row.id, row])).values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
  return {
    ...empty,
    tasks: byCreated(tasks).map(({ id, title, status }) => ({ id, title, status })),
    reminders: byCreated(reminders).map(({ id, title }) => ({ id, title })),
  };
}

/**
 * What of the lead's sits on the home project. Empty when the workspace does
 * not use one, or the viewer cannot open it.
 */
export async function leadHomeItems(db: SupabaseClient, leadId: string, viewer: LeadHomeViewer): Promise<LeadHomeItems> {
  const { home, tasks, reminders } = await collect(db, leadId, viewer);
  // Titles show only to someone who could list them anyway: every task needs
  // tasks.read; reminders need reminders.manage_own over the API (the app's
  // reminders policy already lets any member of the project see them).
  return {
    home_project: home,
    tasks: viewerMay(viewer, 'tasks.read') ? tasks : [],
    reminders: viewer.channel === 'app' || viewerMay(viewer, 'reminders.manage_own') ? reminders.map(({ id, title }) => ({ id, title })) : [],
  };
}

/**
 * Moves the lead's work on the home project to `projectId` (the project the
 * lead became, or any project the mover may reach). Each task moves through
 * the one task move; one that would leave someone without access stays and
 * is listed in skipped. Reminders move with their project changed.
 */
export async function moveLeadHomeItems(actor: TaskMoveActor, leadId: string, projectId: string): Promise<LeadHomeMoveResult> {
  const homeId = await homeProjectInUseId(actor.db);
  if (!homeId) throw new ApiError(409, 'CONFLICT', 'This workspace does not use a home project, so there is nothing to move.', { reason: 'no_home_project' });
  // Moving work off the home project needs the home project open, as any task move needs its source.
  if (!accessAllowsProject(actor.access, homeId, actor.channel)) throw forbidden('You cannot open the home project, so you cannot move its work', { reason: 'no_home_access' });
  const items = await collect(actor.db, leadId, actor);
  if (!items.home) throw new ApiError(409, 'CONFLICT', 'This workspace does not use a home project, so there is nothing to move.', { reason: 'no_home_project' });
  if (projectId === items.home.id) throw new ApiError(422, 'VALIDATION_ERROR', 'Choose the project to move them to, not the home project.', { reason: 'same_project' });
  if (!accessAllowsProject(actor.access, projectId, actor.channel)) throw notFound('Project');
  const { data: target, error } = await actor.db.from('projects').select('id').eq('id', projectId).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!target) throw notFound('Project');

  const result: LeadHomeMoveResult = { project_id: projectId, moved_tasks: [], moved_reminders: [], skipped: [], skipped_reminders: [] };
  for (const task of items.tasks) {
    try {
      await moveTask(actor, task.id, projectId, 'refuse');
      result.moved_tasks.push(task.id);
    } catch (moveError) {
      if (!(moveError instanceof ApiError)) throw moveError;
      result.skipped.push({ task_id: task.id, reason: moveError.message });
    }
  }
  // A reminder on a project moves for anyone who can open both projects (the
  // reminders_update policy). Over the API it also needs reminders.manage_own
  // on both the key and the member, as PATCH /api/v1/reminders/{id} does.
  const mayMoveReminders = actor.channel !== 'api' || apiKeyAllows(actor.access, actor.scopes ?? [], 'reminders.manage_own');
  const movable = mayMoveReminders ? items.reminders.map((reminder) => reminder.id) : [];
  if (!mayMoveReminders) {
    result.skipped_reminders = items.reminders.map((reminder) => ({ reminder_id: reminder.id, reason: "Moving reminders needs 'reminders.manage_own' on the API key and its member" }));
  }
  for (let i = 0; i < movable.length; i += IN_CHUNK) {
    const moved = await rows<{ id: string }>(actor.db.from('reminders').update({ project_id: projectId })
      .in('id', movable.slice(i, i + IN_CHUNK)).eq('project_id', items.home.id).is('task_id', null).is('deleted_at', null).select('id'));
    result.moved_reminders.push(...moved.map((row) => row.id));
  }
  return result;
}
