import { z } from 'zod';
import { calendarDate } from '@/lib/schemas/shared';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllows, accessAllowsProject, resolveMemberAccess } from './access';
import { ApiError, badRequest, forbidden, notFound } from './errors';
import { apiRequestContext } from './request-context';
import { loadAccessibleMessage } from '@/lib/communications/agent-access';
import { defaultAssigneeIds, inboxDefaults } from '@/lib/communications/inbox-handlers';
import { comms } from '@/lib/communications/db';

/**
 * Reminders over the API. Routes run with the service client, so the
 * visibility the database gives a signed-in member is enforced here instead:
 * a caller sees their own reminders, ones they wrote (an agent following up
 * on a reminder it made for someone), and shared ones on projects they can
 * open. A reminder may belong to someone else only when an agent or a task
 * manager writes it: an agent turning an email into "remind the Owner" is the
 * case this exists for.
 */

const date = calendarDate;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, 'Use HH:MM (24-hour)');

export const createReminderSchema = z.object({
  title: z.string().trim().min(1).max(500),
  notes: z.string().max(5000).optional(),
  remind_on: date.nullable().optional(),
  remind_at: time.nullable().optional(),
  task_id: z.uuid().nullable().optional(),
  project_id: z.uuid().nullable().optional(),
  owner_id: z.uuid().optional(),
  // The inbound email it came from, in an inbox the key can read.
  source_message_id: z.uuid().nullable().optional(),
}).strict().refine((r) => !r.remind_at || !!r.remind_on, { message: 'A time needs a date (remind_on)', path: ['remind_at'] });

export const updateReminderSchema = z.object({
  title: z.string().trim().min(1).max(500).optional(),
  notes: z.string().max(5000).optional(),
  remind_on: date.nullable().optional(),
  remind_at: time.nullable().optional(),
  status: z.enum(['open', 'done']).optional(),
  // Who it is for: agents and task managers only, as when writing one.
  owner_id: z.uuid().optional(),
}).strict().refine((r) => Object.values(r).some((v) => v !== undefined), { message: 'Send at least one field to change' });

export const REMINDER_SELECT = '*, task:tasks(title, status), project:projects(name)';

export interface ReminderRow {
  id: string;
  owner_id: string;
  created_by: string | null;
  project_id: string | null;
  task_id: string | null;
  remind_on: string | null;
  remind_at: string | null;
  status: 'open' | 'done';
}

/**
 * The person a personal assistant works for, on its own standing key. Null for
 * everyone else, and for an agent acting for someone with X-Act-For: that is a
 * short loan of reach, not a standing relationship, so it keeps the narrow rule.
 */
export function standingPerson(access: AccessContext): string | null {
  const request = apiRequestContext.getStore();
  return access.role === 'agent' && access.principal_id && request?.personal && !request.actFor ? access.principal_id : null;
}

export function canSeeReminder(access: AccessContext, memberId: string, row: ReminderRow): boolean {
  // A personal assistant keeps its person's list: their private reminders and
  // the ones it wrote. One on a project still needs that project.
  const person = standingPerson(access);
  if (person && !row.project_id) return [memberId, person].includes(row.owner_id) || row.created_by === memberId;
  // Acting for a person (X-Act-For), the agent's own reminders are no reach
  // of theirs: only reminders on projects both reach.
  const own = !access.principal_id && (row.owner_id === memberId || row.created_by === memberId);
  return own || (!!row.project_id && accessAllowsProject(access, row.project_id, 'api'));
}

/** Delete is narrower than edit: the owner, the writer, or a task manager. */
export function canDeleteReminder(access: AccessContext, memberId: string, row: ReminderRow): boolean {
  return row.owner_id === memberId || row.created_by === memberId || accessAllows(access, 'tasks.manage_all', 'api');
}

/** The `.or()` filter for every reminder the caller may see. */
export function visibleReminderFilter(access: AccessContext, memberId: string): string {
  // Acting for a person, only reminders on projects both reach; a personal
  // assistant also its person's private ones (see canSeeReminder).
  const person = standingPerson(access);
  const own = person
    ? [`owner_id.eq.${person}`, `owner_id.eq.${memberId}`, `created_by.eq.${memberId}`].map((mine) => `and(project_id.is.null,${mine})`).join(',')
    : access.principal_id ? 'id.is.null' : `owner_id.eq.${memberId},created_by.eq.${memberId}`;
  if (accessAllows(access, 'projects.read_all', 'api')) return `${own},project_id.not.is.null`;
  const projects = accessAllows(access, 'projects.read', 'api') ? access.project_ids : [];
  return projects.length ? `${own},project_id.in.(${projects.join(',')})` : own;
}

/** False when the reminder's task or project is in Trash: it goes out of reach with them. */
async function placeIsLive(supabase: SupabaseClient, row: Pick<ReminderRow, 'task_id' | 'project_id'>): Promise<boolean> {
  if (row.task_id) {
    const { data, error } = await supabase.from('tasks').select('id').eq('id', row.task_id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    if (!data) return false;
  }
  if (row.project_id) {
    const { data, error } = await supabase.from('projects').select('id').eq('id', row.project_id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    if (!data) return false;
  }
  return true;
}

export async function loadReminder(supabase: SupabaseClient, access: AccessContext, memberId: string, id: string) {
  const { data, error } = await supabase.from('reminders').select(REMINDER_SELECT).eq('id', id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  // Hidden, trashed and missing read the same, so ids cannot be probed.
  if (!data || !canSeeReminder(access, memberId, data as ReminderRow) || !(await placeIsLive(supabase, data as ReminderRow))) {
    throw notFound('Reminder');
  }
  return data as ReminderRow & Record<string, unknown>;
}

/**
 * Where a new reminder hangs: a task (its project comes with it), a
 * project, or nothing. The caller must be able to open what it names.
 */
export async function resolveReminderPlace(
  supabase: SupabaseClient,
  access: AccessContext,
  input: { task_id?: string | null; project_id?: string | null },
  channel: 'api' | 'app' = 'api',
): Promise<{ task_id: string | null; project_id: string | null }> {
  if (input.task_id) {
    const { data: task, error } = await supabase.from('tasks').select('id, project_id').eq('id', input.task_id).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    if (!task || !accessAllowsProject(access, task.project_id, channel)) throw notFound('Task');
    if (!(await placeIsLive(supabase, { task_id: null, project_id: task.project_id }))) throw notFound('Task');
    if (input.project_id && input.project_id !== task.project_id) {
      throw badRequest('project_id does not match the task\'s project; send task_id alone');
    }
    return { task_id: task.id, project_id: task.project_id };
  }
  if (input.project_id) {
    if (!accessAllowsProject(access, input.project_id, channel)) throw notFound('Project');
    if (!(await placeIsLive(supabase, { task_id: null, project_id: input.project_id }))) throw notFound('Project');
    return { task_id: null, project_id: input.project_id };
  }
  return { task_id: null, project_id: null };
}

function isOwnerCannotOpen(err: unknown): boolean {
  return err instanceof ApiError && (err.details as { reason?: string } | undefined)?.reason === 'owner_cannot_open';
}

/** True when the member can open the project (the app or the API), as the For picker lists them. */
async function memberCanOpenProject(supabase: SupabaseClient, memberId: string, projectId: string): Promise<boolean> {
  const access = await resolveMemberAccess(supabase, memberId);
  return !!access && access.status === 'active'
    && (accessAllowsProject(access, projectId, 'app') || accessAllowsProject(access, projectId, 'api'));
}

/**
 * Whose reminder it is: the caller, unless an agent or task manager names
 * someone. A reminder on a task or project is only for someone who can open
 * that project (projectId), so it never shows them work they cannot reach.
 */
export async function resolveReminderOwner(
  supabase: SupabaseClient,
  access: AccessContext,
  memberId: string,
  ownerId: string | undefined,
  projectId: string | null = null,
): Promise<string> {
  if (!ownerId || ownerId === memberId) return memberId;
  if (access.role !== 'agent' && !accessAllows(access, 'tasks.manage_all', 'api')) {
    throw forbidden('Only an agent or a task manager can write a reminder for someone else');
  }
  const { data: owner, error } = await supabase.from('team_members').select('id, status').eq('id', ownerId).maybeSingle();
  if (error) throw error;
  if (!owner || owner.status !== 'active') throw badRequest('owner_id is not an active team member');
  if (projectId && !(await memberCanOpenProject(supabase, owner.id, projectId))) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'That person cannot open this reminder\'s project, so it cannot be for them.', {
      reason: 'owner_cannot_open',
      hint: 'Pick someone on the project, or add them to it first.',
    });
  }
  return owner.id;
}

/**
 * A reminder given to someone else after it was written: the same rule as
 * writing one for them (an agent or a task manager, to an active member),
 * for any change of owner, taking it over included, to someone who can open
 * its project. Answers the new owner, or undefined when it stays with the one
 * it has.
 */
export async function changeReminderOwner(
  supabase: SupabaseClient,
  access: AccessContext,
  memberId: string,
  current: Pick<ReminderRow, 'owner_id' | 'project_id'>,
  ownerId: string | undefined,
): Promise<string | undefined> {
  if (ownerId === undefined || ownerId === current.owner_id) return undefined;
  if (access.role !== 'agent' && !accessAllows(access, 'tasks.manage_all', 'api')) {
    throw forbidden('Only an agent or a task manager can change who a reminder is for');
  }
  return resolveReminderOwner(supabase, access, memberId, ownerId, current.project_id);
}

/**
 * Write a reminder as a member: on a task, on a project, or standalone. It is
 * theirs (a personal assistant's is its person's, so it rings them) unless
 * owner_id names someone (agents and task managers only) who can open its
 * project. One an email sets lands only on a project in that
 * email's scope. fallbackOwnerId: who it is for instead when owner_id is a
 * default (an inbox's assignee) that cannot open the project.
 */
export async function createReminder(
  supabase: SupabaseClient,
  access: AccessContext,
  memberId: string,
  input: z.infer<typeof createReminderSchema>,
  channel: 'api' | 'app' = 'api',
  options: { fallbackOwnerId?: string } = {},
) {
  const place = await resolveReminderPlace(supabase, access, input, channel);
  const ownerOr = (ownerId: string | undefined, fallbackId: string | undefined) =>
    resolveReminderOwner(supabase, access, memberId, ownerId, place.project_id).catch((err) => {
      if (fallbackId === undefined || !isOwnerCannotOpen(err)) throw err;
      return resolveReminderOwner(supabase, access, memberId, fallbackId, place.project_id);
    });
  const named = input.owner_id ?? standingPerson(access) ?? undefined;
  const namedOwner = named !== undefined ? await ownerOr(named, options.fallbackOwnerId) : null;
  // An email the key cannot read is 404, like one that does not exist.
  const sourceMessage = input.source_message_id ? await loadAccessibleMessage(supabase, memberId, access, input.source_message_id) : null;
  // An agent's reminder from an email that names no owner is for the email's inbox default
  // assignee (the first one), when the inbox has one and they can open its project; else
  // the agent's own, as before.
  const inboxOwner = !namedOwner && sourceMessage && access.role === 'agent'
    ? ((await defaultAssigneeIds(supabase, await inboxDefaults(supabase, sourceMessage.inbox_id))) ?? [])[0]
    : undefined;
  const ownerId = namedOwner ?? await ownerOr(inboxOwner, memberId);
  if (sourceMessage && place.project_id) {
    const { data: source, error: scopeError } = await comms(supabase).rpc('scope_source', { p_message_id: sourceMessage.id, p_project_id: place.project_id });
    if (scopeError) throw scopeError;
    if (!source) {
      const { data: scope } = await comms(supabase).rpc('message_scope', { p_message_id: sourceMessage.id });
      throw new ApiError(422, 'VALIDATION_ERROR', 'This email may not touch that project, so it sets no reminder there.', {
        reason: 'project_out_of_scope',
        project_id: place.project_id,
        project_scope: scope ?? null,
      });
    }
  }

  const { data, error } = await supabase
    .from('reminders')
    .insert({
      title: input.title,
      notes: input.notes ?? '',
      remind_on: input.remind_on ?? null,
      remind_at: input.remind_on ? input.remind_at ?? null : null,
      owner_id: ownerId,
      task_id: place.task_id,
      project_id: place.project_id,
      created_by: memberId,
      source: sourceMessage ? 'email' : access.role === 'agent' ? 'agent' : 'manual',
      ...(sourceMessage ? { source_message_id: sourceMessage.id } : {}),
    })
    .select(REMINDER_SELECT)
    .single();
  if (error) throw error;
  return data;
}
