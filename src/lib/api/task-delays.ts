import type { SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_DELAY_SETTINGS, DELAY_REASONS_MAX, delayProblem, delaySettingsOf, delayWords,
  type CreateDelayReasonInput, type DelayInput, type DelayReason, type DelayReasonsView, type DelaySettings, type DelaySettingsInput, type LateBy,
  type ReportDelayInput, type TaskDelay, type UpdateDelayReasonInput, type WaitingOnInput,
} from '@/lib/task-delays';
import type { TemplateRole } from '@/lib/task-templates';
import { workingDaysBetween } from '@/lib/template-run';
import type { TemplateRunChangeResult } from '@/lib/template-run-view';
import { MONDAY_TO_FRIDAY } from '@/lib/work-calendar';
import { projectDays } from '@/lib/working-days';
import { accessAllowsProject } from './access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { ApiError, forbidden, notFound } from './errors';
import { readAll } from './read-all';
import { assertProjectWritable } from './request-gate';
import { liveTaskIds } from './task-guards';
import { readWorkspaceDays } from './working-days';

/**
 * Why work is late, for the API (v1, MCP) and the session routes: the
 * workspace's reasons, and what was said about each delay.
 *
 * Who may do what:
 * - The list of reasons: whoever may say why something is late, see it, or
 *   manage templates. Changing the list or its settings: templates.manage.
 * - Saying why: the task's own people (tasks.manage_assigned) or
 *   tasks.manage_all. Nobody needs View delays to say it.
 * - Reading what was said: delays.view, on tasks the reader can open. A guest
 *   who has it sees the reason, who it waits on and the days, never the
 *   details someone wrote.
 */

type Row = Record<string, unknown>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type DelayVia = 'app' | 'api' | 'mcp';

export const delaysMissing = (error: { code?: string } | null | undefined) => ['42P01', '42703', 'PGRST205', 'PGRST204', 'PGRST202', '42883'].includes(error?.code ?? '');
const migrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Delays need the latest database update. Apply it (npm run db:migrate), then try again.', { reason: 'migration_pending' });
function fail(error: { code?: string } | null | undefined): never {
  if (delaysMissing(error)) throw migrationPending();
  throw error;
}
const invalid = (message: string, details: Record<string, unknown>) => new ApiError(422, 'VALIDATION_ERROR', message, details);

/** What a caller may know about why something is late. */
export type DelaySight = 'none' | 'reason' | 'full';
export const delaySight = (caller: AgentCaller): DelaySight => (!callerHolds(caller, 'delays.view') ? 'none' : caller.access.role === 'guest' ? 'reason' : 'full');

// ── The reasons ─────────────────────────────────────────────────────────

const REASON = 'id, name, sort_order, needs_details, correction, archived_at';
const reasonOf = (row: Row): DelayReason => ({ id: row.id as string, name: row.name as string, needs_details: row.needs_details === true, correction: row.correction === true, archived: !!row.archived_at });

/** The list in its order, archived ones last, and how the workspace asks. ready: false until the database has them. */
export async function readDelayReasons(service: SupabaseClient): Promise<DelayReasonsView> {
  const [reasons, business] = await Promise.all([
    service.from('delay_reasons').select(REASON).order('sort_order').order('created_at').order('id'),
    service.from('business_settings').select('delay_settings').limit(1).maybeSingle(),
  ]);
  const error = reasons.error ?? business.error;
  if (error) {
    if (delaysMissing(error)) return { ready: false, reasons: [], settings: DEFAULT_DELAY_SETTINGS };
    throw error;
  }
  const list = ((reasons.data ?? []) as Row[]).map(reasonOf);
  return { ready: true, reasons: [...list.filter((reason) => !reason.archived), ...list.filter((reason) => reason.archived)], settings: delaySettingsOf((business.data as Row | null)?.delay_settings) };
}

export async function listDelayReasons(service: SupabaseClient, caller: AgentCaller): Promise<DelayReasonsView> {
  if (!(['tasks.manage_assigned', 'tasks.manage_all', 'delays.view', 'templates.manage'] as const).some((permission) => callerHolds(caller, permission))) {
    throw forbidden('The reasons are for people who can change tasks or see delays', { reason: 'missing_permission', needs: ['tasks.manage_assigned', 'delays.view', 'templates.manage'] });
  }
  return readDelayReasons(service);
}

function assertManages(caller: AgentCaller) {
  if (!callerHolds(caller, 'templates.manage')) throw forbidden('Changing the delay reasons needs Manage templates', { reason: 'missing_permission', needs: 'templates.manage' });
}
const nameTaken = (name: string) => new ApiError(409, 'CONFLICT', `There is already a reason called "${name}".`, { reason: 'name_taken', field: 'name' });

/** Puts the reasons in use in this order, writing only the ones that move. */
async function reorder(service: SupabaseClient, ids: string[]) {
  const { data, error } = await service.from('delay_reasons').select('id, sort_order').in('id', ids);
  if (error) fail(error);
  const now = new Map(((data ?? []) as { id: string; sort_order: number }[]).map((row) => [row.id, row.sort_order]));
  const wrong = ids.map((id, i) => ({ id, sort_order: i + 1 })).filter((row) => now.get(row.id) !== row.sort_order);
  const results = await Promise.all(wrong.map((row) => service.from('delay_reasons').update({ sort_order: row.sort_order }).eq('id', row.id)));
  const failed = results.find((result) => result.error)?.error;
  if (failed) fail(failed);
}

export async function createDelayReason(service: SupabaseClient, caller: AgentCaller, input: CreateDelayReasonInput): Promise<DelayReason> {
  assertManages(caller);
  const { ready, reasons } = await readDelayReasons(service);
  if (!ready) throw migrationPending();
  const inUse = reasons.filter((reason) => !reason.archived);
  if (inUse.length >= DELAY_REASONS_MAX) throw invalid(`A workspace has ${DELAY_REASONS_MAX} reasons at most. Archive one first.`, { reason: 'too_many_reasons' });
  const { data, error } = await service.from('delay_reasons').insert({ ...input, sort_order: 1000, created_by: caller.memberId }).select(REASON).single();
  if (error) { if (error.code === '23505') throw nameTaken(input.name); fail(error); }
  const made = reasonOf(data as Row);
  // "Other" stays last: a new reason goes above what needs details of its own accord.
  const last = inUse.at(-1);
  await reorder(service, last?.needs_details && !input.needs_details ? [...inUse.slice(0, -1).map((reason) => reason.id), made.id, last.id] : [...inUse.map((reason) => reason.id), made.id]);
  return made;
}

export async function updateDelayReason(service: SupabaseClient, caller: AgentCaller, id: string, input: UpdateDelayReasonInput): Promise<DelayReason> {
  assertManages(caller);
  const { ready, reasons } = await readDelayReasons(service);
  if (!ready) throw migrationPending();
  const reason = reasons.find((entry) => entry.id === id.toLowerCase());
  if (!reason) throw notFound('Reason');
  const { position, archived, ...rest } = input;
  const inUse = reasons.filter((entry) => !entry.archived && entry.id !== reason.id);
  if (archived === false && reason.archived && inUse.length >= DELAY_REASONS_MAX) throw invalid(`A workspace has ${DELAY_REASONS_MAX} reasons at most. Archive one first.`, { reason: 'too_many_reasons' });
  if (archived && !reason.archived && !inUse.length) throw invalid('Keep at least one reason, so people have something to pick.', { reason: 'last_reason' });
  const patch = { ...rest, ...(archived === undefined || archived === reason.archived ? {} : { archived_at: archived ? new Date().toISOString() : null }), updated_at: new Date().toISOString() };
  const { data, error } = await service.from('delay_reasons').update(patch).eq('id', reason.id).select(REASON).maybeSingle();
  if (error) { if (error.code === '23505') throw nameTaken(input.name ?? reason.name); fail(error); }
  if (!data) throw notFound('Reason');
  const saved = reasonOf(data as Row);
  const comesBack = reason.archived && !saved.archived;
  if (!saved.archived && (position !== undefined || comesBack)) {
    const ids = inUse.map((entry) => entry.id);
    ids.splice(position === undefined ? ids.length : Math.min(position - 1, ids.length), 0, saved.id);
    await reorder(service, ids);
  }
  return saved;
}

export async function updateDelaySettings(service: SupabaseClient, caller: AgentCaller, input: DelaySettingsInput): Promise<DelaySettings> {
  assertManages(caller);
  const { data: row, error } = await service.from('business_settings').select('id, delay_settings').limit(1).maybeSingle();
  if (error) fail(error);
  if (!row) throw new ApiError(409, 'CONFLICT', 'The workspace settings row is missing. Finish setup first.');
  const next = { ...delaySettingsOf((row as Row).delay_settings), ...input };
  const { error: writeError } = await service.from('business_settings').update({ delay_settings: next }).eq('id', (row as Row).id as string);
  if (writeError) fail(writeError);
  return next;
}

// ── What was said ───────────────────────────────────────────────────────

const DELAY = 'id, task_id, project_id, run_id, change_id, waiting_member_id, waiting_role, waiting_name, details, due_from, due_to, days, corrects, actor_id, created_at, reason:delay_reasons(id, name, correction), by:team_members!task_delays_actor_id_fkey(id, name)';
const day = (value: unknown) => (value ? String(value).slice(0, 10) : null);

/** first_id: the id it was first given, before anyone corrected it. */
export interface DelayRecord extends TaskDelay { project_id: string; actor_id: string | null; first_id: string }

/** The delays a filter finds, as they stand: a corrected one counts once, by what it says now. Newest first. */
async function findDelays(service: SupabaseClient, column: 'task_id' | 'change_id' | 'run_id' | 'id', ids: string[]): Promise<DelayRecord[]> {
  if (!ids.length) return [];
  const rows: Row[] = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    try {
      rows.push(...await readAll<Row>((from, to) => service.from('task_delays').select(DELAY).in(column, batch).order('created_at', { ascending: false }).order('id').range(from, to)));
    } catch (error) {
      if (delaysMissing(error as { code?: string })) return [];
      throw error;
    }
  }
  const undone = await undoneAmong(service, rows.map((row) => row.change_id as string | null));
  const at = new Map(rows.map((row) => [row.id as string, row]));
  const corrected = new Set(rows.map((row) => row.corrects as string | null).filter(Boolean));
  return rows.filter((row) => !corrected.has(row.id as string)).map((row) => {
    let first = row;
    while (first.corrects && at.has(first.corrects as string)) first = at.get(first.corrects as string)!;
    const reason = row.reason as { id: string; name: string; correction: boolean } | null;
    const by = row.by as { id: string; name: string | null } | null;
    return {
      id: row.id as string, task_id: row.task_id as string | null, run_id: row.run_id as string | null, change_id: row.change_id as string | null, project_id: row.project_id as string,
      reason: reason ? { id: reason.id, name: reason.name, correction: reason.correction === true } : null,
      waiting_on: row.waiting_name ? {
        kind: row.waiting_role ? 'role' : row.waiting_member_id ? 'member' : 'other', member_id: row.waiting_member_id as string | null, role: row.waiting_role as string | null, name: row.waiting_name as string,
      } : null,
      details: row.details as string | null, has_details: !!row.details, due_from: day(row.due_from), due_to: day(row.due_to), days: row.days as number | null,
      by: by ? { id: by.id, name: by.name } : null, actor_id: row.actor_id as string | null, created_at: row.created_at as string, undone: undone.has(row.change_id as string), first_said_at: first === row ? null : first.created_at as string, first_id: first.id as string,
    };
  });
}

/** Which of these changes were undone since. */
export async function undoneAmong(service: SupabaseClient, changeIds: (string | null)[]): Promise<Set<string>> {
  const ids = [...new Set(changeIds.filter((id): id is string => !!id))];
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await service.from('task_template_run_changes').select('undoes').in('undoes', ids.slice(i, i + 100));
    if (error) throw error;
    for (const row of (data ?? []) as { undoes: string }[]) out.add(row.undoes);
  }
  return out;
}

/** These delays, each by the id it has now. */
export async function delaysByIds(service: SupabaseClient, ids: string[]): Promise<DelayRecord[]> {
  const now = await findDelays(service, 'id', ids);
  // When each was first said is on what it corrected.
  const tasks = [...new Set(now.map((delay) => delay.task_id).filter((id): id is string => !!id))];
  const whole = new Map((await findDelays(service, 'task_id', tasks)).map((delay) => [delay.id, delay]));
  return now.map((delay) => whole.get(delay.id) ?? delay);
}

/** What this reader may know of it. */
export function delayFor(sight: DelaySight, delay: DelayRecord): TaskDelay | null {
  if (sight === 'none') return null;
  const { project_id: _project, actor_id: _actor, first_id: _first, ...shown } = delay;
  return sight === 'full' ? shown : { ...shown, details: null };
}

/** The delay each change was explained with, by change. */
export async function delaysOfChanges(service: SupabaseClient, sight: DelaySight, changeIds: string[]): Promise<Map<string, TaskDelay>> {
  if (sight === 'none') return new Map();
  return new Map((await findDelays(service, 'change_id', changeIds)).map((delay) => [delay.change_id!, delayFor(sight, delay)!]));
}

/** Every delay said about these runs that still counts. */
export async function delaysOfRuns(service: SupabaseClient, sight: DelaySight, runIds: string[]): Promise<TaskDelay[]> {
  return sight === 'none' ? [] : (await findDelays(service, 'run_id', runIds)).filter((delay) => !delay.undone).map((delay) => delayFor(sight, delay)!);
}

/** The same as records, undone ones too, before anyone decided who may read them. */
export const delayRecordsOfRuns = (service: SupabaseClient, runIds: string[]) => findDelays(service, 'run_id', runIds);
export const delayRecordsOfTasks = (service: SupabaseClient, taskIds: string[]) => findDelays(service, 'task_id', taskIds);

/** Which of these changes someone said why about: that, never what. */
export async function explainedAmong(service: SupabaseClient, changeIds: string[]): Promise<Set<string>> {
  if (!changeIds.length) return new Set();
  const { data, error } = await service.from('task_delays').select('change_id').in('change_id', changeIds);
  if (error) { if (delaysMissing(error)) return new Set(); throw error; }
  return new Set(((data ?? []) as { change_id: string }[]).map((row) => row.change_id));
}

/**
 * Why each line in a task's date history happened, by its batch: the change
 * that moved it, or the delay itself. Another step's reason only reaches
 * someone who may open that step too.
 */
export async function delaysOfEvents(service: SupabaseClient, caller: AgentCaller, taskId: string, batches: (string | null)[]): Promise<Map<string, TaskDelay>> {
  const sight = delaySight(caller);
  const ids = [...new Set(batches.filter((id): id is string => !!id))];
  if (sight === 'none' || !ids.length) return new Map();
  const [own, changes] = await Promise.all([findDelays(service, 'task_id', [taskId]), findDelays(service, 'change_id', ids)]);
  const all = callerHolds(caller, 'tasks.read') || callerHolds(caller, 'tasks.manage_all');
  return new Map([
    ...changes.filter((delay) => all || delay.task_id === taskId).map((delay): [string, TaskDelay] => [delay.change_id!, delayFor(sight, delay)!]),
    ...own.map((delay): [string, TaskDelay] => [delay.first_id, delayFor(sight, delay)!]),
  ]);
}

/** The note the API has always answered as delay_note: the words of the delay a task is waiting with. */
export async function withDelayNotes<T extends Row>(service: SupabaseClient, caller: AgentCaller, rows: T[]): Promise<T[]> {
  const sight = delaySight(caller);
  if (sight !== 'full') return rows.map((row) => ('delay_note' in row && row.delay_note ? { ...row, delay_note: null } : row));
  const late = rows.filter((row) => 'delay_note' in row && row.delayed_since);
  if (!late.length) return rows;
  // Before the database update the words are still on the task.
  const open = new Map<string, DelayRecord>();
  for (const delay of await findDelays(service, 'task_id', late.filter((row) => !row.delay_note).map((row) => row.id as string))) {
    if (!delay.due_to && !delay.change_id && !open.has(delay.task_id!)) open.set(delay.task_id!, delay);
  }
  return rows.map((row) => {
    const delay = 'delay_note' in row && row.delayed_since && !row.delay_note ? open.get(row.id as string) : undefined;
    return delay ? { ...row, delay_note: delay.details || delayWords(delay) } : row;
  });
}

interface DelayTask { id: string; title: string; project_id: string; status: string; due_date: string | null; start_date: string | null; finished_on: string | null; delayed_since: string | null; template_run_id: string | null }

/** A task this caller may read (or change). Out of reach and missing read the same. */
async function taskFor(service: SupabaseClient, caller: AgentCaller, id: string, need: 'read' | 'edit'): Promise<DelayTask> {
  if (!UUID.test(id)) throw notFound('Task');
  const { data, error } = await service.from('tasks').select('*, task_assignees(member_id)').eq('id', id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  const row = data as (DelayTask & { parent_task_id: string | null; created_by: string | null; task_assignees: { member_id: string }[] }) | null;
  if (!row || !accessAllowsProject(caller.access, row.project_id, callerChannel(caller)) || !(await liveTaskIds(service, [id])).has(row.id)) throw notFound('Task');
  let mine = row.task_assignees.some((entry) => entry.member_id === caller.memberId);
  if (!mine && row.parent_task_id) {
    const { data: parent, error: parentError } = await service.from('task_assignees').select('member_id').eq('task_id', row.parent_task_id).eq('member_id', caller.memberId).limit(1);
    if (parentError) throw parentError;
    mine = !!parent?.length;
  }
  const all = callerHolds(caller, 'tasks.manage_all');
  const reads = all || callerHolds(caller, 'tasks.read') || (callerHolds(caller, 'tasks.read_assigned') && (mine || row.created_by === caller.memberId));
  const edits = all || (callerHolds(caller, 'tasks.manage_assigned') && mine);
  if (!reads && !edits) throw notFound('Task');
  if (need === 'edit' && !edits) throw forbidden('You can say why only for tasks that are yours', { reason: 'not_your_task', needs: 'tasks.manage_all' });
  return { ...row, due_date: day(row.due_date), start_date: day(row.start_date), finished_on: day(row.finished_on), template_run_id: row.template_run_id ?? null };
}

const needsView = () => forbidden('Seeing why work is late needs View delays', { reason: 'missing_permission', needs: 'delays.view' });

/** A task the caller may open. */
export const readableTask = (service: SupabaseClient, caller: AgentCaller, id: string) => taskFor(service, caller, id, 'read');

/** Every delay of one task that still counts, newest first: one whose change was undone does not. */
export async function listTaskDelays(service: SupabaseClient, caller: AgentCaller, taskId: string): Promise<TaskDelay[]> {
  const sight = delaySight(caller);
  const task = await taskFor(service, caller, taskId, 'read');
  if (sight === 'none') throw needsView();
  return (await findDelays(service, 'task_id', [task.id])).filter((delay) => !delay.undone).map((delay) => delayFor(sight, delay)!);
}

/** What was said as the database keeps it: checked against the list, with the name of who it waits on. */
export async function delayRow(service: SupabaseClient, delay: DelayInput, options: { view?: DelayReasonsView; roles?: readonly TemplateRole[]; roleMembers?: Readonly<Record<string, string | null>>; keeps?: string | null } = {}): Promise<Row> {
  const view = options.view ?? await readDelayReasons(service);
  if (!view.ready) throw migrationPending();
  // One it already had stays right after it is archived.
  const problem = delayProblem(delay, view.reasons.filter((reason) => !reason.archived || reason.id === options.keeps), view.settings);
  if (problem) throw invalid(problem.message, { reason: problem.reason, field: problem.field });
  return { reason_id: delay.reason_id ?? null, details: delay.details || null, ...await waitingRow(service, delay.waiting_on ?? null, options) };
}

async function waitingRow(service: SupabaseClient, waiting: WaitingOnInput | null, { roles = [], roleMembers = {} }: { roles?: readonly TemplateRole[]; roleMembers?: Readonly<Record<string, string | null>> }): Promise<Row> {
  if (!waiting) return {};
  if ('name' in waiting) return { waiting_name: waiting.name };
  if ('role' in waiting) {
    const role = roles.find((entry) => entry.key === waiting.role);
    if (!role) throw invalid(roles.length ? `There is no role "${waiting.role}" here. Use one of ${roles.map((entry) => entry.key).join(', ')}.` : 'This work has no roles. Name who it waits on instead.', { reason: 'unknown_role', field: 'delay.waiting_on' });
    return { waiting_role: role.key, waiting_name: role.label, waiting_member_id: roleMembers[role.key] ?? null };
  }
  const { data, error } = await service.from('team_members').select('id, name').eq('id', waiting.member_id).maybeSingle();
  if (error) throw error;
  if (!data) throw invalid('Nobody on the team has that id.', { reason: 'unknown_member', field: 'delay.waiting_on' });
  return { waiting_member_id: data.id, waiting_name: (data.name as string).slice(0, 120) || 'Someone' };
}

/** Writes one delay (pm.record_task_delay). Null: another one got there first (its change already has one, or this one was corrected). */
export async function writeDelay(service: SupabaseClient, caller: AgentCaller, row: Row): Promise<string | null> {
  const { data, error } = await service.rpc('record_task_delay', { p_actor: caller.memberId, p_delay: row });
  if (!error) return data as string;
  if (error.code === '23505') return null;
  if (error.code === '40001') throw new ApiError(409, 'CONFLICT', 'Someone changed this task a moment ago. Check it again.', { reason: 'task_changed' });
  fail(error);
}

const delayById = async (service: SupabaseClient, id: string): Promise<DelayRecord> => {
  if (!UUID.test(id)) throw notFound('Delay');
  const { data, error } = await service.from('task_delays').select('id, task_id, change_id').eq('id', id).maybeSingle();
  if (error) fail(error);
  if (!data) throw notFound('Delay');
  // The whole of it: what was said since may be what holds.
  const chain = await findDelays(service, data.change_id ? 'change_id' : 'task_id', [(data.change_id ?? data.task_id) as string]);
  const found = chain.find((delay) => delay.id === id) ?? (data.change_id ? chain[0] : null);
  if (found) return found;
  const { data: later, error: laterError } = await service.from('task_delays').select('id').eq('corrects', id).maybeSingle();
  if (laterError) throw laterError;
  if (!later) throw notFound('Delay');
  return delayById(service, later.id);
};

/** One delay as it stands now, by the id of any version of it. */
export async function getDelay(service: SupabaseClient, caller: AgentCaller, id: string): Promise<TaskDelay> {
  const sight = delaySight(caller);
  const delay = await delayById(service, id);
  if (delay.task_id) await taskFor(service, caller, delay.task_id, 'read').catch(() => { throw notFound('Delay'); });
  else if (!accessAllowsProject(caller.access, delay.project_id, callerChannel(caller)) || !callerHolds(caller, 'tasks.read')) throw notFound('Delay');
  if (sight === 'none') throw needsView();
  return delayFor(sight, delay)!;
}

export interface DelayAnswer { delay_id: string; delay: TaskDelay | null }
export const answerFor = async (service: SupabaseClient, caller: AgentCaller, id: string): Promise<DelayAnswer> => {
  const sight = delaySight(caller);
  return { delay_id: id, delay: sight === 'none' ? null : delayFor(sight, await delayById(service, id)) };
};

/**
 * Puts right what was said about a delay: everything it says is replaced, and
 * what it said before is kept. Its own dates never change. Whoever said it,
 * the task's people, the owner of the work it is part of and tasks.manage_all
 * (allowed: the caller was checked already).
 */
export async function correctDelay(service: SupabaseClient, caller: AgentCaller, id: string, input: DelayInput, via: DelayVia, allowed = false): Promise<DelayAnswer> {
  const delay = await delayById(service, id);
  if (!accessAllowsProject(caller.access, delay.project_id, callerChannel(caller))) throw notFound('Delay');
  if (delay.id !== id.toLowerCase()) throw new ApiError(409, 'CONFLICT', 'Someone corrected this a moment ago. Read it again first.', { reason: 'already_corrected', delay_id: delay.id });
  const context = await rolesOf(service, caller, delay.run_id);
  if (allowed || context.owns) {
    // Theirs to answer for.
  } else if (delay.task_id) {
    if (delay.actor_id !== caller.memberId || !callerHolds(caller, 'tasks.manage_assigned')) await taskFor(service, caller, delay.task_id, 'edit');
  } else if (!callerHolds(caller, 'tasks.manage_all') && !(delay.actor_id === caller.memberId && callerHolds(caller, 'tasks.manage_assigned'))) {
    throw forbidden('You can put right only what you said yourself', { reason: 'not_yours', needs: 'tasks.manage_all' });
  }
  assertProjectWritable(delay.project_id);
  if (delay.undone) throw new ApiError(409, 'CONFLICT', 'That change was undone, so nothing is late because of it.', { reason: 'already_undone' });
  // What this person may not read is not theirs to wipe: it stays unless they send something else in its place.
  const sight = delaySight(caller);
  const kept = { ...input };
  if (sight !== 'full' && input.details === undefined && delay.details) kept.details = delay.details;
  if (sight === 'none' && input.reason_id === undefined && delay.reason) kept.reason_id = delay.reason.id;
  const waiting = sight === 'none' && input.waiting_on === undefined ? delay.waiting_on : null;
  const row = {
    ...await delayRow(service, kept, { ...context, keeps: delay.reason?.id }),
    ...(waiting ? { waiting_role: waiting.role, waiting_member_id: waiting.member_id, waiting_name: waiting.name } : {}),
  };
  const written = await writeDelay(service, caller, { ...row, corrects: delay.id, via });
  if (!written) throw new ApiError(409, 'CONFLICT', 'Someone corrected this a moment ago. Read it again first.', { reason: 'already_corrected' });
  return answerFor(service, caller, written);
}

async function rolesOf(service: SupabaseClient, caller: AgentCaller, runId: string | null) {
  return runId ? (await import('./template-runs')).delayContext(service, caller, runId) : { roles: [], roleMembers: {}, owns: false };
}

export interface ReportDelayAnswer extends DelayAnswer {
  task_id: string;
  due_date: string | null;
  /** What else moved, when it is a step of work started from a template. */
  template_change: Pick<TemplateRunChangeResult, 'change_id' | 'moved' | 'waiting' | 'hidden' | 'finish'> | null;
}

/**
 * Says why a task is late, with its new date when that is known. A step of
 * work started from a template moves what follows it by the template's rules,
 * in the same change. Without a date the task shows as delayed until it gets
 * one, or someone resolves it. A step finished late, or already on the date
 * said here, moves what still waits for a reason.
 */
export async function reportTaskDelay(service: SupabaseClient, caller: AgentCaller, taskId: string, input: ReportDelayInput, via: DelayVia): Promise<ReportDelayAnswer> {
  const task = await taskFor(service, caller, taskId, 'edit');
  const { due_date: to, ...delay } = input;
  const done = task.status === 'done';
  if (to && done) throw invalid('This is finished, so it needs no new date. Say why without one.', { reason: 'task_done', field: 'due_date' });
  assertProjectWritable(task.project_id);
  const step = task.template_run_id ? await import('./template-runs') : null;
  // What it holds up may still wait for this: it was finished late, or already has the date said here.
  if (step && (done || to === task.due_date)) {
    const change = await step.settleTemplateStep(service, caller, task, via, { delay, waiting_only: true });
    if (change?.explained) return { task_id: task.id, due_date: task.due_date, ...await answerForChange(service, caller, task.id, change) };
  }
  if (step && to && to !== task.due_date) {
    const change = await step.changeTemplateRun(service, caller, task.template_run_id!, { steps: [{ step: task.id, due_date: to }], delay }, { via }).catch((error) => {
      // Its work was left behind (another project): a date like any other task's.
      if (error instanceof ApiError && ['step_moved_project', 'unknown_step'].includes(String((error.details as Row | undefined)?.reason))) return null;
      throw error;
    });
    if (change) return { task_id: task.id, due_date: to, ...await answerForChange(service, caller, task.id, change) };
  }
  // The change its finish or its new date already made is what this explains.
  if (step && (done || to === task.due_date)) {
    const explained = await step.explainLateFinish(service, caller, task.template_run_id!, task.id, delay, via, to);
    if (explained) return { task_id: task.id, due_date: task.due_date, ...explained, template_change: null };
  }
  const { due_date: from, start_date: start } = task;
  const until = to ?? (done ? task.finished_on : null);
  // A step already on the date it was given late: late against the date the template gives it.
  const planned = step && to && to === from ? await step.plannedDue(service, task.template_run_id!, task.id) : null;
  if (planned && to! > planned && !(await saidWhy(service, task.id, to!))) {
    const said = await writeDelay(service, caller, { ...await delayRow(service, delay, await rolesOf(service, caller, task.template_run_id)), task_id: task.id, run_id: task.template_run_id, due_from: planned, due_to: to, days: await daysLate(service, task.project_id, planned, to!), via });
    return { task_id: task.id, due_date: to!, ...await answerFor(service, caller, said!), template_change: null };
  }
  if (to && from && to <= from) throw invalid(`That is not later than ${from}. Change the due date itself to bring it forward.`, { reason: 'nothing_later', field: 'due_date' });
  if (done && !(from && until && until > from)) throw invalid('This was not finished late, so there is nothing to explain.', { reason: 'nothing_later' });
  if (to && start && start > to) throw invalid('The due date is before the start date.', { reason: 'before_start', field: 'due_date' });
  const row = await delayRow(service, delay, await rolesOf(service, caller, task.template_run_id));
  const written = await writeDelay(service, caller, {
    ...row, task_id: task.id, run_id: task.template_run_id, due_from: from, due_to: until, days: from && until ? await daysLate(service, task.project_id, from, until) : null, via, ...(to ? { new_due: to } : {}),
  });
  return { task_id: task.id, due_date: to ?? from, ...await answerFor(service, caller, written!), template_change: null };
}

/** The delay a change to its run was saved with, and what else that change moved. */
async function answerForChange(service: SupabaseClient, caller: AgentCaller, taskId: string, change: Pick<TemplateRunChangeResult, 'change_id' | 'moved' | 'waiting' | 'hidden' | 'finish'>): Promise<Omit<ReportDelayAnswer, 'task_id' | 'due_date'>> {
  const { change_id, moved, waiting, hidden, finish } = change;
  const [said] = change_id ? await findDelays(service, 'change_id', [change_id]) : [];
  const sight = delaySight(caller);
  return { delay_id: said?.id ?? '', delay: said ? delayFor(sight, said) : null, template_change: { change_id, moved: moved.filter((move) => move.task_id !== taskId), waiting, hidden, finish } };
}

/**
 * The reason sent with an edit of a task's date, checked before anything of
 * the edit is saved. A date that is not later has nothing to explain.
 */
export async function checkEditDelay(service: SupabaseClient, caller: AgentCaller, task: { template_run_id?: string | null }, delay: DelayInput, later: boolean): Promise<void> {
  if (!later) throw invalid('Nothing gets later, so there is no delay to explain.', { reason: 'nothing_later', field: 'delay' });
  await delayRow(service, delay, await rolesOf(service, caller, task.template_run_id ?? null));
}

/** Keeps the reason sent with a later date nothing else moved with. */
export async function keepEditDelay(service: SupabaseClient, caller: AgentCaller, task: { id: string; project_id: string; template_run_id?: string | null }, delay: DelayInput, from: string, to: string, via: DelayVia): Promise<void> {
  const row = await delayRow(service, delay, await rolesOf(service, caller, task.template_run_id ?? null));
  await writeDelay(service, caller, { ...row, task_id: task.id, run_id: task.template_run_id ?? null, due_from: from, due_to: to, days: await daysLate(service, task.project_id, from, to), via });
}

async function daysLate(service: SupabaseClient, projectId: string, from: string, to: string): Promise<number> {
  // includes-deleted: only the project's working days are read, for a task the caller was already allowed to change.
  const [project, days] = await Promise.all([service.from('projects').select('schedule_calendar').eq('id', projectId).maybeSingle(), readWorkspaceDays(service)]);
  if (project.error) throw project.error;
  return workingDaysBetween(from, to, projectDays((project.data as Row | null)?.schedule_calendar as never, days.calendar) ?? MONDAY_TO_FRIDAY);
}

/** What a refusal says about a change that moves other tasks later: only what the caller may see, and how many more there are. */
export interface PushedMoves { moves: { task_id: string; title: string; from: string | null; to: string | null }[]; hidden: number; late: LateBy | null }

/** 422: the date change needs a reason. It carries what would move and the reasons there are, so the next call can be the last one. */
export function reasonNeeded(view: DelayReasonsView, { moves, hidden, late }: PushedMoves, how = 'Send the same request again with delay: a reason_id from reasons, waiting_on or details.'): ApiError {
  const n = moves.length + hidden;
  return invalid(n ? `This moves ${n} other ${n === 1 ? 'task' : 'tasks'} later. Say why, and it is saved.` : 'Say why it gets later: this workspace asks for a reason.', {
    reason: 'reason_required', field: view.settings.reason_required ? 'delay.reason_id' : 'delay', late, moves, hidden,
    reasons: view.reasons.filter((reason) => !reason.archived).map(({ id, name, needs_details }) => ({ id, name, needs_details: needs_details || view.settings.details_required })),
    hint: view.settings.reason_required ? 'Send the same request again with delay.reason_id, one of reasons.' : how,
  });
}

export interface DelayCheck {
  roles: readonly TemplateRole[];
  roleMembers: Readonly<Record<string, string | null>>;
  /** Refuse without a reason; false for a dry run and for what is saved already. */
  must: boolean;
  /** Others move later, so it needs one whatever the workspace asks. */
  pushes: boolean;
  /** Nobody is late (only working days changed): never asked. */
  exempt?: boolean;
  shown: PushedMoves;
}

/** What a change to a run says about being late, checked before it is written. needed: it has to say why and does not yet. */
export async function delayOfChange(service: SupabaseClient, delay: DelayInput | undefined, late: LateBy | null, options: DelayCheck): Promise<{ row: Row | null; needed: boolean }> {
  if (!delay && !late) return { row: null, needed: false };
  const view = await readDelayReasons(service);
  if (!delay) {
    // A database without reasons yet has nowhere to keep one.
    const needed = view.ready && !options.exempt && (options.pushes || view.settings.reason_required);
    if (needed && options.must) throw reasonNeeded(view, options.shown);
    return { row: null, needed };
  }
  if (!late) throw invalid('Nothing gets later, so there is no delay to explain. Use note instead.', { reason: 'nothing_later', field: 'delay' });
  const row = await delayRow(service, delay, { view, ...options });
  return { row: { ...row, task_id: late.task_id, due_from: late.from, due_to: late.to, days: late.days }, needed: false };
}

/** Whether someone already said why a task is due on (or was finished on) this date. */
export async function saidWhy(service: SupabaseClient, taskId: string, to: string): Promise<boolean> {
  return (await findDelays(service, 'task_id', [taskId])).some((delay) => !delay.undone && delay.due_to === to);
}
