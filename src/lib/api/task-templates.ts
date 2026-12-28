import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { SupabaseClient } from '@supabase/supabase-js';
import { projectDays } from '@/lib/working-days';
import { readWorkspaceDays } from './working-days';
import {
  assignTemplateKeys, expectedVersionSchema, isCalendarDate, issuesFromZod, keyDatesOf, mainKeyDate, missingValues, ownerRoleOf, plannedDateIssues, runInputs, RUNNER, runDatesOf, taskCount,
  TEMPLATE_FIELD_KEY, templateDocumentSchema, templateIssue, templateIssues, templateWarnings, templatePatchSchema, templateScope, withoutSteps,
  type PlannedTask, type PreviewTaskTemplateInput, type RunTaskTemplateInput, type TaskTemplateRunResult, type TaskTemplateRunView, type TaskTemplateSummary,
  type TaskTemplateView, type TemplateField, type TemplateIssue, type TemplateKeyDate, type TemplateRole,
  type TemplateDateNote, type TemplateDateWarning, type TemplatePastDue, type TemplateRunProjectSection, type TemplateRunVia, type TemplateScope, type TemplateTask,
  type RunDates,
} from '@/lib/task-templates';
import type { DayOff, TemplateInput } from '@/lib/template-dates';
import { planStart, startOutlook, workingDayFor, type StartOutlook, type StepStart } from '@/lib/template-run';
import { MONDAY_TO_FRIDAY, type WorkingDays } from '@/lib/work-calendar';
import { repeatsLabel } from '@/lib/schedules';
import type { SchedulesAtRisk, StoppedSchedules } from '@/lib/template-ui';
import { toLocalDateString } from '@/lib/date-utils';
import { deliverDueNotifications } from '@/lib/notification-delivery';
import { accessAllows, accessAllowsProject, resolveMemberAccess } from './access';
import { callerChannel, callerHolds, type AgentCaller } from './agent-owners';
import { agentIdsAmong, mayGiveAgentWork, workGiverOf } from './agent-access';
import { loadMemberRules } from './agent-rules';
import { requireAssistantSwitch } from './assistant';
import { newTaskColumns } from '@/lib/supabase/queries';
import { subtaskRuleError } from './subtasks';
import { sanitizeSearch } from './pagination';
import { assertProjectWritable } from './request-gate';
import { trashForApi } from './trash';
import { newProjectSectionRow } from './project-sections';
import { afterResponse } from './after-response';
import { hasLiveTemplates, liveColumns, liveRow } from './live-templates';
import { readAll } from './read-all';
import { isGuestReader } from '@/lib/team/guest-reach';
import { ApiError, forbidden, notFound } from './errors';
import { notifyPaused } from './schedules';
import { readPage } from './pagination';

/**
 * Task templates for the API (v1, MCP) and the session routes. Routes run on
 * the service role, so the rules are here:
 * - Reading the library: whoever may create tasks or manage templates. A
 *   project's template reads as missing to whoever cannot open the project.
 * - Writing (create, edit, Trash): a company-wide template (project_id null)
 *   needs templates.manage; a project's template needs the project and
 *   projects.manage (whoever manages the project) or templates.manage.
 *   Moving one between scopes needs both. The creator is recorded.
 * - Every write and validateTemplate check the same rules (the shape from
 *   templateDocumentSchema, templateIssues, then the workspace: the project,
 *   assignees and default role members), and refuse with every error, each
 *   with its JSON path and a fix.
 * - Using one: what creating tasks in its project needs (tasks.create and
 *   the project). A project's template creates only in its project.
 * - A use (createTemplateRun, the one way a run is made: by hand, API, MCP,
 *   and later reflow, drafts and schedules) checks once what createTaskAs
 *   checks per task (the project, the runner's reach and rules, each
 *   assignee's reach). A role the runner maps to someone else needs
 *   tasks.manage_all (assigning others); assignees and default role members
 *   written in the template stand, since its author chose them. It makes the
 *   run's section when asked (create_initiative true; off by default,
 *   so existing callers see no change) and saves every task through save_task
 *   (so activity, task events and task.created webhooks follow as for any
 *   task) with its dependencies and the run itself, in one transaction: a
 *   failure leaves nothing, and the same request sent again answers the run
 *   it made. previewTemplateRun is the same plan, writing nothing.
 * - Every version of a template is kept (template-versions.ts). A change
 *   names the version it was made on (expected_version), so a stale save is
 *   refused instead of wiping someone else's.
 * - A draft (template-drafts.ts) plans from the template as it saw it (its
 *   snapshot) with the steps it adds and removes; approved, it is made here
 *   as the person who approved it, every role map and added step checked
 *   against their own assign rights.
 * - A reflow (template-reflow.ts) moves a live run's key dates.
 * Lists are paged and every read is a fixed number of queries.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUMMARY_COLUMNS = 'id, name, description, project_id, group_id, fields, items, key_dates, roles, inputs, day_off, guidance, version, created_by, updated_by, created_at, updated_at';
export const RUN_COLUMNS = 'id, template_id, template_version, snapshot, project_id, run_by, via, schedule_id, start_date, field_values, task_ids, key_dates, inputs, role_members, initiative_id, created_at';

/** A database without the template tables or the templates v2 columns yet (new code before its migration). */
export const missingTemplatesSchema = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (['42P01', '42703', 'PGRST205', 'PGRST204', 'PGRST202', '42883'].includes(error.code ?? '')
    || /task_template.*(does not exist|schema cache)|record_task_template_run/i.test(error.message ?? ''));

export const templatesMigrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE',
  'Task templates need the latest database update. Apply it (npm run db:migrate), then try again.', { reason: 'migration_pending' });

function fail(error: { code?: string; message?: string } | null | undefined): never {
  if (missingTemplatesSchema(error)) throw templatesMigrationPending();
  throw error;
}

/** Subtasks saved at once: enough to finish a 200-task playbook in a few seconds, few enough to be gentle on the database. */
const dayOf = (value: unknown): string | null => (typeof value === 'string' && value.length >= 10 ? value.slice(0, 10) : value instanceof Date ? value.toISOString().slice(0, 10) : null);

const unprocessable = (message: string, details: Record<string, unknown>) => new ApiError(422, 'VALIDATION_ERROR', message, details);

/**
 * A refusal carrying every error: reason is the first one's code, errors
 * each one with its path and fix, fields the same by path. The details
 * 2.0.34 answered stay beside them: keys (missing_values, undeclared_field),
 * project_id (locked_to_project), member_ids (assignee_not_active), and the
 * reason too_many_fields for too many fill-in fields.
 */
export function templateErrors(errors: TemplateIssue[], status = 422): ApiError {
  const first = errors[0];
  const message = errors.length === 1 ? first.message : `${first.message} (and ${errors.length - 1} more)`;
  const of = (code: TemplateIssue['code']) => errors.filter((issue) => issue.code === code);
  const unique = (values: (string | undefined)[]) => [...new Set(values.filter((value): value is string => !!value))];
  const legacyCode = first.code === 'missing_values' || first.code === 'undeclared_field' ? first.code
    : of('missing_values').length ? 'missing_values' : of('undeclared_field').length ? 'undeclared_field' : null;
  const keys = legacyCode ? unique(of(legacyCode).map((issue) => issue.field)) : [];
  const memberIds = unique(of('assignee_not_active').map((issue) => issue.member_id));
  const locked = of('locked_to_project')[0]?.project_id;
  return new ApiError(status, status === 403 ? 'FORBIDDEN' : 'VALIDATION_ERROR', message, {
    reason: first.code === 'out_of_range' && first.path === 'fields' ? 'too_many_fields' : first.code,
    errors: errors.map(({ segments: _segments, ...issue }) => issue),
    fields: Object.fromEntries(errors.map((issue) => [issue.path, issue.message])),
    ...(keys.length ? { keys } : {}),
    ...(memberIds.length ? { member_ids: memberIds } : {}),
    ...(locked ? { project_id: locked } : {}),
    hint: 'Fix each error at its path and send it again. POST /api/v1/task-templates/validate checks a template without saving it.',
  });
}

const publicIssues = (errors: TemplateIssue[]) => errors.map(({ segments: _segments, ...issue }) => issue);

// ── Who may do what ─────────────────────────────────────────────────────

export const reaches = (caller: AgentCaller, projectId: string) => accessAllowsProject(caller.access, projectId, callerChannel(caller));
/** Every project is in reach, by the same rule as one project and the task list: what a key's owner can open. */
export const readsAllProjects = (caller: AgentCaller) => accessAllows(caller.access, 'projects.read_all', callerChannel(caller));
export const reachableProjects = (caller: AgentCaller) => caller.access.project_ids.filter((id) => UUID.test(id) && reaches(caller, id));

/** May manage the company-wide library (and any project's templates it can open). */
export function canManageTemplates(caller: AgentCaller): boolean {
  return callerHolds(caller, 'templates.manage');
}

/** May use templates: create tasks (where the project allows). */
export function canRunTemplates(caller: AgentCaller): boolean {
  return callerHolds(caller, 'tasks.create');
}

/**
 * May create, change and Trash a template in this scope: company-wide needs
 * templates.manage; a project's needs the project and projects.manage
 * (whoever manages the project) or templates.manage.
 */
export function canWriteTemplate(caller: AgentCaller, projectId: string | null): boolean {
  if (!projectId) return canManageTemplates(caller);
  return reaches(caller, projectId) && (canManageTemplates(caller) || callerHolds(caller, 'projects.manage'));
}

function requireSomeWrite(caller: AgentCaller): void {
  if (canManageTemplates(caller) || callerHolds(caller, 'projects.manage')) return;
  throw forbidden('Only a member with templates.manage changes templates, or projects.manage for a project\'s own templates', {
    reason: 'missing_permission', needs: 'templates.manage',
    hint: 'Ask an Owner or Admin to make the change, or to grant you Manage templates.',
  });
}

function requireWrite(caller: AgentCaller, projectId: string | null): void {
  if (canWriteTemplate(caller, projectId)) return;
  if (!projectId) {
    throw forbidden('Only a member with templates.manage changes company-wide templates', {
      reason: 'missing_permission', needs: 'templates.manage',
      hint: 'Ask an Owner or Admin to make the change, or keep the template in a project you manage.',
    });
  }
  throw forbidden('Only whoever manages this project (projects.manage) or templates.manage changes its templates', {
    reason: 'missing_permission', needs: ['projects.manage', 'templates.manage'], project_id: projectId,
    hint: 'Ask an Owner or a project manager to make the change.',
  });
}

export function requireRead(caller: AgentCaller): void {
  if (canManageTemplates(caller) || canRunTemplates(caller)) return;
  throw forbidden('Templates are for members who may create tasks', {
    reason: 'missing_permission', needs: 'tasks.create',
    hint: 'Ask an Owner to grant you Create tasks.',
  });
}

// ── Presenting ──────────────────────────────────────────────────────────

const itemsOf = (row: Row): TemplateTask[] => assignTemplateKeys(Array.isArray(row.items) ? row.items as TemplateTask[] : []);
const fieldsOf = (row: Row): TemplateField[] => (Array.isArray(row.fields) ? row.fields as TemplateField[] : []);
const keyDatesOfRow = (row: Row): TemplateKeyDate[] => keyDatesOf(Array.isArray(row.key_dates) ? row.key_dates as TemplateKeyDate[] : null);
const inputsOf = (row: Row): TemplateInput[] => (Array.isArray(row.inputs) ? row.inputs as TemplateInput[] : []);
const rolesOf = (row: Row): TemplateRole[] => (Array.isArray(row.roles) ? row.roles as TemplateRole[] : []);

export async function projectNames(service: SupabaseClient, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Map();
  const { data, error } = await service.from('projects').select('id, name').in('id', unique).is('deleted_at', null);
  if (error) throw error;
  return new Map(((data ?? []) as { id: string; name: string }[]).map((p) => [p.id, p.name]));
}

/** Template groups by id, with their names. One in Trash groups nothing. */
export async function groupNamesOf(service: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Map();
  const { data, error } = await service.from('template_groups').select('id, name').in('id', unique).is('deleted_at', null);
  // Before the database update no template is in one.
  if (error) { if (missingTemplatesSchema(error)) return new Map(); throw error; }
  return new Map(((data ?? []) as { id: string; name: string }[]).map((group) => [group.id, group.name]));
}

export async function memberNames(service: SupabaseClient, ids: (string | null)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Map();
  const { data, error } = await service.from('team_members').select('id, name').in('id', unique);
  if (error) throw error;
  return new Map(((data ?? []) as { id: string; name: string }[]).map((m) => [m.id, m.name]));
}

/** Active members by id, with their names. */
export async function activeMembers(service: SupabaseClient, ids: (string | null | undefined)[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => !!id && UUID.test(id)))];
  if (!unique.length) return new Map();
  const { data, error } = await service.from('team_members').select('id, name, status').in('id', unique);
  if (error) throw error;
  return new Map(((data ?? []) as { id: string; name: string; status: string | null }[])
    .filter((m) => (m.status ?? 'active') === 'active').map((m) => [m.id, m.name]));
}

/** How often each template was used, in the projects the caller can open. A guest is never told. */
async function runStats(service: SupabaseClient, caller: AgentCaller, ids: string[]): Promise<Map<string, { runs: number; last_run_at: string | null }>> {
  const out = new Map<string, { runs: number; last_run_at: string | null }>();
  if (!ids.length || isGuestReader(caller.access)) return out;
  // Until the database is updated there is only the count over every project.
  const byProject = await hasLiveTemplates(service);
  const reachable = byProject && !readsAllProjects(caller) ? reachableProjects(caller) : null;
  if (reachable && !reachable.length) return out;
  const rows = await readAll<Row>((from, to) => {
    if (!byProject) return service.from('task_template_run_stats').select('template_id, runs, last_run_at').in('template_id', ids).order('template_id').range(from, to);
    const query = service.from('task_template_project_run_stats').select('template_id, runs, last_run_at').in('template_id', ids);
    return (reachable ? query.in('project_id', reachable) : query).order('template_id').order('project_id').range(from, to);
  });
  for (const row of rows) {
    const seen = out.get(row.template_id);
    out.set(row.template_id, { runs: (seen?.runs ?? 0) + row.runs, last_run_at: [seen?.last_run_at, row.last_run_at].filter(Boolean).sort().at(-1) ?? null });
  }
  return out;
}

function summary(caller: AgentCaller, row: Row, projects: Map<string, string>, groups: Map<string, string>, stats: { runs: number; last_run_at: string | null } | undefined): TaskTemplateSummary {
  const items = Array.isArray(row.items) ? row.items as TemplateTask[] : [];
  const projectId = (row.project_id as string | null) ?? null;
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? '',
    project_id: projectId,
    project_name: projectId ? projects.get(projectId) ?? null : null,
    group: groups.has(row.group_id) ? { id: row.group_id, name: groups.get(row.group_id)! } : null,
    scope: templateScope(projectId),
    can_edit: canWriteTemplate(caller, projectId),
    key_dates: keyDatesOfRow(row),
    roles: rolesOf(row),
    inputs: inputsOf(row),
    day_off: (row.day_off as DayOff | null) ?? null,
    fields: fieldsOf(row),
    item_count: items.length,
    task_count: taskCount(items),
    version: row.version,
    run_count: stats?.runs ?? 0,
    last_run_at: stats?.last_run_at ?? null,
    created_by: row.created_by ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

// ── Reading ─────────────────────────────────────────────────────────────

export interface TemplateFilters {
  search?: string | null;
  /** Only templates usable in this project: company-wide ones and its own (its own first). */
  project_id?: string | null;
  /** project: only templates that belong to a project; workspace: only company-wide ones. */
  scope?: TemplateScope | null;
  /** Only templates in this group. */
  group_id?: string | null;
  offset: number;
  limit: number;
}

export function templateFiltersFrom(searchParams: URLSearchParams): Omit<TemplateFilters, 'offset' | 'limit'> {
  const projectId = searchParams.get('project_id');
  if (projectId && !UUID.test(projectId)) {
    throw unprocessable('project_id must be a uuid', { reason: 'invalid_filter' });
  }
  const groupId = searchParams.get('group_id');
  if (groupId && !UUID.test(groupId)) throw unprocessable('group_id must be a uuid', { reason: 'invalid_filter' });
  const scope = searchParams.get('scope');
  if (scope && scope !== 'project' && scope !== 'workspace') {
    throw unprocessable('scope is project or workspace', { reason: 'invalid_filter', fields: { scope: 'Use project or workspace.' } });
  }
  return { search: searchParams.get('search'), project_id: projectId, group_id: groupId, scope: (scope as TemplateScope | null) ?? null };
}

/** The templates a caller may read, as a query to go on with. Null: none. */
async function readableTemplates(service: SupabaseClient, caller: AgentCaller, columns: string, filters: Pick<TemplateFilters, 'project_id' | 'scope'>) {
  let query = service.from('task_templates').select(columns, { count: 'exact' }).is('deleted_at', null);
  if (filters.project_id) {
    if (!reaches(caller, filters.project_id)) return null;
    if (filters.scope === 'project') query = query.eq('project_id', filters.project_id);
    else if (filters.scope === 'workspace') query = query.is('project_id', null);
    else query = query.or(`project_id.is.null,project_id.eq.${filters.project_id}`);
  } else {
    if (filters.scope === 'workspace') query = query.is('project_id', null);
    else if (filters.scope === 'project') query = query.not('project_id', 'is', null);
    if (!readsAllProjects(caller) && filters.scope !== 'workspace') {
      // A project's template shows only to whoever can open its project.
      const reachable = reachableProjects(caller);
      if (filters.scope === 'project') {
        if (!reachable.length) return null;
        query = query.in('project_id', reachable);
      } else {
        query = reachable.length ? query.or(`project_id.is.null,project_id.in.(${reachable.join(',')})`) : query.is('project_id', null);
      }
    }
  }
  // A project in Trash takes its templates with it; restoring it brings them back.
  const { data: hidden, error: hiddenError } = await service.from('task_templates').select('id, project:projects!inner(id)')
    .is('deleted_at', null).not('project.deleted_at', 'is', null); // includes-deleted: finds the ones to leave out
  if (hiddenError) fail(hiddenError);
  return { query: hidden?.length ? query.not('id', 'in', `(${(hidden as Row[]).map((row) => row.id).join(',')})`) : query };
}

/** The group each template a caller may read is in, for those in one. */
export async function groupedTemplates(service: SupabaseClient, caller: AgentCaller): Promise<{ id: string; group_id: string }[]> {
  const readable = await readableTemplates(service, caller, 'id, group_id', {});
  return readable ? readAll((from, to) => readable.query.not('group_id', 'is', null).order('id').range(from, to)) : [];
}

/** The templates the caller may read, by name, paged (without their tasks). */
export async function listTemplates(service: SupabaseClient, caller: AgentCaller, filters: TemplateFilters): Promise<{ rows: TaskTemplateSummary[]; total: number }> {
  requireRead(caller);
  const readable = await readableTemplates(service, caller, await liveColumns(service, SUMMARY_COLUMNS), filters);
  if (!readable || (filters.group_id && !(await groupNamesOf(service, [filters.group_id])).size)) return { rows: [], total: 0 };
  let { query } = readable;
  if (filters.group_id) query = query.eq('group_id', filters.group_id);
  const search = filters.search ? sanitizeSearch(filters.search.trim()) : '';
  if (search) query = query.ilike('name', `%${search}%`);
  // In a project, its own templates come first, then the company's.
  if (filters.project_id) query = query.order('project_id', { ascending: true, nullsFirst: false });
  const { data, count, error } = await readPage(query.order('name').order('id'), filters);
  if (error) fail(error);
  const rows = (data ?? []) as Row[];
  const [projects, groups, stats] = await Promise.all([projectNames(service, rows.map((r) => r.project_id)), groupNamesOf(service, rows.map((r) => r.group_id)), runStats(service, caller, rows.map((r) => r.id))]);
  return { rows: rows.map((row) => summary(caller, row, projects, groups, stats.get(row.id))), total: count ?? rows.length };
}

export async function loadTemplateRow(service: SupabaseClient, caller: AgentCaller, templateId: string): Promise<Row> {
  requireRead(caller);
  if (!UUID.test(templateId)) throw notFound('Template');
  const { data, error } = await service.from('task_templates').select(await liveColumns(service, SUMMARY_COLUMNS)).eq('id', templateId).is('deleted_at', null).maybeSingle();
  if (error) fail(error);
  // In Trash, in a project out of reach, and missing read the same.
  if (!data) throw notFound('Template');
  const row = data as Row;
  if (row.project_id && !reaches(caller, row.project_id)) throw notFound('Template');
  // It left the library with its project, so it does not open, save or run either.
  if (row.project_id && !(await projectNames(service, [row.project_id])).has(row.project_id)) {
    throw new ApiError(404, 'NOT_FOUND', 'This template\'s project is in Trash. Restore the project to use the template again.', { reason: 'project_in_trash' });
  }
  return row;
}

export async function getTemplate(service: SupabaseClient, caller: AgentCaller, templateId: string): Promise<TaskTemplateView> {
  const row = await loadTemplateRow(service, caller, templateId);
  return viewOf(service, caller, row);
}

async function viewOf(service: SupabaseClient, caller: AgentCaller, row: Row): Promise<TaskTemplateView> {
  const [projects, groups, stats, names] = await Promise.all([
    projectNames(service, [row.project_id]), groupNamesOf(service, [row.group_id]), runStats(service, caller, [row.id]), memberNames(service, [row.created_by]),
  ]);
  return {
    ...summary(caller, row, projects, groups, stats.get(row.id)),
    items: itemsOf(row),
    guidance: row.guidance ?? '',
    created_by_name: row.created_by ? names.get(row.created_by) ?? null : null,
  };
}

// ── Checking a template ─────────────────────────────────────────────────

/** A template as it will be stored: every part present, every task keyed. */
export interface TemplateContent {
  name: string;
  description: string;
  project_id: string | null;
  guidance: string;
  key_dates: TemplateKeyDate[];
  roles: TemplateRole[];
  inputs: TemplateInput[];
  day_off: DayOff | null;
  fields: TemplateField[];
  items: TemplateTask[];
}

export interface TemplateCheck {
  errors: TemplateIssue[];
  /** The template as it would be saved (keys assigned), when the shape is right. */
  content: TemplateContent | null;
  /** The columns a change writes (an update), when the shape is right. */
  changes: Partial<TemplateContent> | null;
}

const contentOfView = (view: TaskTemplateView): TemplateContent => ({
  name: view.name, description: view.description, project_id: view.project_id, guidance: view.guidance ?? '',
  key_dates: view.key_dates ?? keyDatesOf(null), roles: view.roles ?? [], inputs: view.inputs ?? [], day_off: view.day_off ?? null, fields: view.fields, items: view.items,
});

/**
 * Every rule a template must keep, in one pass: the shape (create: the whole
 * template; update: the change), templateIssues on the template as it would
 * be, then the workspace for what the request sets (the project is live and
 * open to the caller, named assignees and default role members are active).
 * before is the template a change applies to.
 */
export async function checkTemplate(service: SupabaseClient, caller: AgentCaller, raw: unknown, before: TaskTemplateView | null): Promise<TemplateCheck> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { errors: [templateIssue([], 'invalid_value', 'Send the template as a JSON object', 'GET /api/v1/task-templates/schema has its shape.')], content: null, changes: null };
  }
  const body = raw as Record<string, unknown>;
  const errors: TemplateIssue[] = [];
  let content: TemplateContent | null = null;
  let changes: Partial<TemplateContent> | null = null;
  if (before) {
    const parsed = templatePatchSchema.safeParse(body);
    if (!parsed.success) errors.push(...issuesFromZod(parsed.error));
    if (!Object.values(body).some((value) => value !== undefined)) {
      errors.push(templateIssue([], 'required', 'Send at least one field to change', 'Send only what changes: name, description, project_id, guidance, key_dates, roles, inputs, day_off, fields or items.'));
    }
    const current = contentOfView(before);
    // The rules read the template as it would be once changed.
    errors.push(...templateIssues({ ...current, ...Object.fromEntries(Object.entries(body).filter(([, value]) => value !== undefined)) }));
    if (parsed.success) {
      const patch = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== undefined)) as Partial<TemplateContent>;
      if (patch.items) patch.items = assignTemplateKeys(patch.items);
      changes = patch;
      content = { ...current, ...patch };
    }
  } else {
    const parsed = templateDocumentSchema.safeParse(body);
    if (!parsed.success) errors.push(...issuesFromZod(parsed.error));
    errors.push(...templateIssues(body));
    if (parsed.success) {
      const value = parsed.data;
      content = {
        name: value.name, description: value.description ?? '', project_id: value.project_id ?? null, guidance: value.guidance ?? '',
        key_dates: keyDatesOf(value.key_dates), roles: value.roles ?? [], inputs: value.inputs ?? [], day_off: value.day_off ?? null, fields: value.fields ?? [], items: assignTemplateKeys(value.items),
      };
      changes = content;
    }
  }
  if (content && changes) errors.push(...await workspaceIssues(service, caller, changes));
  return { errors, content: errors.length ? null : content, changes: errors.length ? null : changes };
}

/** The project, assignees and default role members a template sets, against the workspace. */
async function workspaceIssues(service: SupabaseClient, caller: AgentCaller, changes: Partial<TemplateContent>): Promise<TemplateIssue[]> {
  const issues: TemplateIssue[] = [];
  const projectId = changes.project_id;
  const assigneeIds = (changes.items ?? []).flatMap((task) => [task.assignee, ...(task.subtasks ?? []).map((s) => s.assignee)]);
  const defaultIds = (changes.roles ?? []).map((role) => role.default_member_id);
  const [project, active] = await Promise.all([
    projectId ? service.from('projects').select('id').eq('id', projectId).is('deleted_at', null).maybeSingle() : Promise.resolve({ data: null, error: null }),
    activeMembers(service, [...assigneeIds, ...defaultIds]),
  ]);
  if (project.error) throw project.error;
  if (projectId && (!project.data || !reaches(caller, projectId))) {
    issues.push(templateIssue(['project_id'], 'project_not_found', 'Put it in a project you can open', 'Use the id of a live project you can open, or null for a company-wide template.'));
  }
  (changes.items ?? []).forEach((task, i) => {
    const check = (assignee: string | null | undefined, path: (string | number)[]) => {
      if (assignee && assignee !== RUNNER && !active.has(assignee)) {
        issues.push(templateIssue([...path, 'assignee'], 'assignee_not_active', 'Every assignee must be an active team member', 'Use an active member id, "runner" (whoever uses it), or null.', { member_id: assignee }));
      }
    };
    check(task.assignee, ['items', i]);
    (task.subtasks ?? []).forEach((subtask, j) => check(subtask.assignee, ['items', i, 'subtasks', j]));
  });
  (changes.roles ?? []).forEach((role, i) => {
    if (role.default_member_id && !active.has(role.default_member_id)) {
      issues.push(templateIssue(['roles', i, 'default_member_id'], 'member_not_active', `The default member for ${role.label} is not an active team member`, 'Use an active member id (a person or an agent), or null.'));
    }
  });
  return issues;
}

/** What validate answers: every error, and the template as it would be saved. */
export interface TemplateValidation {
  valid: boolean;
  errors: Omit<TemplateIssue, 'segments'>[];
  /** What may not be meant (dependency_due_before): never stops a save or a run. */
  warnings: Omit<TemplateIssue, 'segments'>[];
  template: (TemplateContent & { scope: TemplateScope; task_count: number }) | null;
  /** Whether the caller may save it where it is scoped. */
  can_save: boolean;
  /** Moving it to one project stops its live schedules elsewhere: which ones (null when it does not move, or stops none). */
  stops_schedules: StoppedSchedules | null;
  /** Live schedules that could no longer run after this change, each with what it would miss (null when none). */
  schedules_at_risk: SchedulesAtRisk | null;
}

/**
 * Checks a template without saving it: the same rules create and update
 * apply. With templateId, raw is a change to that template.
 */
export async function validateTemplate(service: SupabaseClient, caller: AgentCaller, raw: unknown, templateId?: string | null): Promise<TemplateValidation> {
  requireSomeWrite(caller);
  const before = templateId ? await getTemplate(service, caller, templateId) : null;
  const { change } = splitExpectedVersion(raw);
  const check = await checkTemplate(service, caller, change, before);
  const content = check.content;
  const moves = before && content?.project_id && content.project_id !== before.project_id;
  const risk = before && content ? await schedulesAtRisk(service, caller, before, content) : null;
  const stops = moves ? await stoppedSchedules(service, caller, before.id, content.project_id as string) : null;
  return {
    valid: check.errors.length === 0,
    errors: publicIssues(check.errors),
    warnings: publicIssues(templateWarnings(content ?? (before ? { ...contentOfView(before), ...(change as object) } : change))),
    template: content ? { ...content, scope: templateScope(content.project_id), task_count: taskCount(content.items) } : null,
    can_save: !!content && canWriteTemplate(caller, content.project_id) && (!before || canWriteTemplate(caller, before.project_id)),
    stops_schedules: stops?.total ? stops : null,
    schedules_at_risk: risk,
  };
}

// ── Writing ─────────────────────────────────────────────────────────────

/** A change and the version it was made on (expected_version is not part of the template). */
function splitExpectedVersion(raw: unknown): { change: unknown; expected: number | undefined } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !('expected_version' in raw)) return { change: raw, expected: undefined };
  const { expected_version: given, ...change } = raw as Record<string, unknown>;
  if (given === undefined) return { change, expected: undefined };
  const parsed = expectedVersionSchema.safeParse(given);
  if (!parsed.success) {
    throw templateErrors([templateIssue(['expected_version'], 'invalid_value', 'expected_version is the version number you read', 'Send the version the template had when you read it, or leave it out.')]);
  }
  return { change, expected: parsed.data };
}

/** Creates a template: the request is checked whole; every error comes back at once. */
export async function createTemplate(service: SupabaseClient, caller: AgentCaller, raw: unknown): Promise<TaskTemplateView> {
  requireSomeWrite(caller);
  const check = await checkTemplate(service, caller, raw, null);
  if (!check.content) throw templateErrors(check.errors);
  const content = check.content;
  requireWrite(caller, content.project_id);
  const { data, error } = await service.from('task_templates').insert(await liveRow(service, {
    name: content.name,
    description: content.description,
    project_id: content.project_id,
    fields: content.fields,
    items: content.items,
    key_dates: content.key_dates,
    roles: content.roles,
    inputs: content.inputs,
    day_off: content.day_off,
    guidance: content.guidance,
    created_by: caller.memberId,
    updated_by: caller.memberId,
  })).select('id').single();
  if (error) fail(error);
  return getTemplate(service, caller, (data as Row).id);
}

/**
 * Changes a template: only what is sent; arrays are replaced whole. Sending
 * the same change again changes nothing (same keys, same version). With
 * expected_version (the version the change was made on), a template someone
 * changed since is 409 template_changed and stays as it is.
 */
export async function updateTemplate(service: SupabaseClient, caller: AgentCaller, templateId: string, raw: unknown, { autosaved = false }: { /** The template's page saved it by itself: with the ones around it, it is one version. */ autosaved?: boolean } = {}): Promise<{ before: TaskTemplateView; template: TaskTemplateView }> {
  requireSomeWrite(caller);
  const { change, expected } = splitExpectedVersion(raw);
  const before = await getTemplate(service, caller, templateId);
  requireWrite(caller, before.project_id);
  if (expected !== undefined && expected !== before.version) {
    // Saved, and the answer was lost: the same save again finds its own work there, not a conflict.
    if (before.version === expected + 1 && await alreadySaved(service, caller, before, change)) return { before, template: before };
    throw await templateChanged(service, caller, templateId);
  }
  const check = await checkTemplate(service, caller, change, before);
  if (!check.content || !check.changes) throw templateErrors(check.errors);
  if (check.changes.project_id !== undefined) requireWrite(caller, check.changes.project_id ?? null);
  const stopping = check.changes.project_id && check.changes.project_id !== before.project_id
    ? await schedulesOutside(service, templateId, check.changes.project_id) : [];
  let write = service.from('task_templates').update(await liveRow(service, { ...check.changes, updated_by: caller.memberId, autosaved })).eq('id', templateId).is('deleted_at', null);
  // Compared as it is written, so of two saves of one version only the first counts.
  if (expected !== undefined) write = write.eq('version', expected);
  const { data, error } = await write.select('id');
  if (error) fail(error);
  if (expected !== undefined && !(data ?? []).length) throw await templateChanged(service, caller, templateId);
  // The database paused them with the move; whoever runs them hears why.
  await Promise.all(stopping.map((schedule) => notifyPaused(service, schedule, 'template_moved', caller.memberId)));
  return { before, template: await getTemplate(service, caller, templateId) };
}

/** Whether the template is already exactly what this change makes it, by the caller's own last save. */
async function alreadySaved(service: SupabaseClient, caller: AgentCaller, now: TaskTemplateView, change: unknown): Promise<boolean> {
  // includes-deleted: `now` was just read by getTemplate, which leaves the trash out; this only asks who saved it last.
  const { data, error } = await service.from('task_templates').select('updated_by').eq('id', now.id).maybeSingle();
  if (error) throw error;
  if ((data as Row | null)?.updated_by !== caller.memberId) return false;
  const check = await checkTemplate(service, caller, change, now);
  return !!check.content && isDeepStrictEqual(JSON.parse(JSON.stringify(check.content)), JSON.parse(JSON.stringify(contentOfView(now))));
}

/** Someone saved the template since the version a change was made on: what it is at now, so both can be offered. */
async function templateChanged(service: SupabaseClient, caller: AgentCaller, templateId: string): Promise<ApiError> {
  const current = await loadTemplateRow(service, caller, templateId);
  const names = await memberNames(service, [current.updated_by]);
  const who = current.updated_by ? names.get(current.updated_by) ?? null : null;
  return new ApiError(409, 'CONFLICT', `${who ?? 'Someone'} changed this template after you opened it`, {
    reason: 'template_changed',
    current: { version: current.version, updated_at: current.updated_at, updated_by: current.updated_by ?? null, updated_by_name: who },
    hint: 'Read the template again, make your change on it, and send its version as expected_version.',
  });
}

/** Live schedules that run a template outside one project: they stop once it belongs there. */
async function schedulesOutside(service: SupabaseClient, templateId: string, projectId: string): Promise<Row[]> {
  const { data, error } = await service.from('schedules').select('id, kind, template_id, task_id, project_id, run_as, created_by, recurrence, next_on')
    .eq('template_id', templateId).neq('project_id', projectId).eq('status', 'active').is('deleted_at', null).order('next_on').order('id');
  if (error) throw error;
  return (data ?? []) as Row[];
}

/** What moving a template to one project would stop: the schedules in projects the caller can open, and how many there are in all. */
async function stoppedSchedules(service: SupabaseClient, caller: AgentCaller, templateId: string, projectId: string): Promise<StoppedSchedules> {
  const all = await schedulesOutside(service, templateId, projectId);
  const open = all.filter((row) => reaches(caller, row.project_id));
  const names = await projectNames(service, open.map((row) => row.project_id));
  return {
    total: all.length,
    hidden: all.length - open.length,
    schedules: open.slice(0, 20).map((row) => ({
      id: row.id, project_id: row.project_id, project_name: names.get(row.project_id) ?? null, repeats_label: repeatsLabel(row.recurrence), next_on: dayOf(row.next_on),
    })),
  };
}

/** What a schedule's stored choices miss for this content: a required role, detail or lead time nobody set. What it stores for something gone does not count (schedules.ts stillInTemplate). */
function missingForSchedule(row: Row, content: Pick<TemplateContent, 'roles' | 'fields' | 'inputs'>): string[] {
  const of = <T,>(value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as Record<string, T>;
  const members = of<string | null>(row.role_members);
  const values = of<string>(row.field_values);
  const leads = of<number | null>(row.inputs);
  const out: string[] = [];
  for (const role of content.roles ?? []) {
    const member = role.key in members ? members[role.key] : role.default_member_id;
    if (role.required && !member) out.push(`${role.label} needs someone.`);
  }
  // date and month are filled in on each run.
  for (const field of content.fields) {
    if (field.key === 'date' || field.key === 'month') continue;
    const value = (values[field.key] ?? '').trim();
    if (!value ? field.required !== false : field.type === 'choice' && !(field.options ?? []).includes(value)) out.push(value ? `${field.label} no longer offers ${value}.` : `Fill in ${field.label}.`);
  }
  const known = new Set((content.inputs ?? []).map((lead) => lead.key));
  out.push(...runInputs(content.inputs, Object.fromEntries(Object.entries(leads).filter(([key]) => known.has(key)))).errors.map((issue) => issue.message));
  return out;
}

/** Live schedules this change would leave unable to run, by what it adds to what they already miss. */
async function schedulesAtRisk(service: SupabaseClient, caller: AgentCaller, before: TaskTemplateView, content: TemplateContent): Promise<SchedulesAtRisk | null> {
  const { data, error } = await service.from('schedules').select(await liveColumns(service, 'id, project_id, recurrence, next_on, role_members, field_values, inputs'))
    .eq('template_id', before.id).eq('kind', 'template').eq('status', 'active').is('deleted_at', null).order('next_on').order('id');
  if (error) throw error;
  const now = contentOfView(before);
  const rows = ((data ?? []) as unknown as Row[])
    // One in another project than the template moves to stops anyway (stops_schedules).
    .filter((row) => !content.project_id || row.project_id === content.project_id)
    .flatMap((row) => {
      const already = new Set(missingForSchedule(row, now));
      const problems = missingForSchedule(row, content).filter((problem) => !already.has(problem));
      return problems.length ? [{ row, problems }] : [];
    });
  if (!rows.length) return null;
  const open = rows.filter(({ row }) => reaches(caller, row.project_id));
  const names = await projectNames(service, open.map(({ row }) => row.project_id));
  return {
    total: rows.length,
    hidden: rows.length - open.length,
    schedules: open.slice(0, 20).map(({ row, problems }) => ({
      id: row.id, project_id: row.project_id, project_name: names.get(row.project_id) ?? null, repeats_label: repeatsLabel(row.recurrence), next_on: dayOf(row.next_on), problems,
    })),
  };
}

/**
 * Moves a template to Trash (Settings > Trash lists it and restores it). The
 * tasks it already made stay as they are; so do its runs.
 */
export async function trashTemplate(service: SupabaseClient, caller: AgentCaller, templateId: string): Promise<TaskTemplateView> {
  requireSomeWrite(caller);
  const template = await getTemplate(service, caller, templateId);
  requireWrite(caller, template.project_id);
  await trashForApi(service, 'task_templates', templateId, caller.memberId, 'Template');
  return template;
}

// ── Runs ────────────────────────────────────────────────────────────────

const numbersOf = (value: unknown): Record<string, number | null> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, number | null> : {});
const objectOf = (value: unknown): Record<string, string> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, string> : {});

export function presentRun(row: Row, projects: Map<string, string>, names: Map<string, string>): TaskTemplateRunView {
  // A date column: YYYY-MM-DD, however the driver hands it over.
  const startDate = String(row.start_date ?? '').slice(0, 10);
  const keyDates = objectOf(row.key_dates);
  const keys = keyDatesOfRow(row.snapshot ?? {});
  const main = mainKeyDate(keys).key;
  return {
    run_name: row.snapshot?.run_name ?? row.snapshot?.name ?? '',
    schedule_dates: keys.filter(k => keyDates[k.key]).map(k => ({
      key: k.key, label: k.label, date: keyDates[k.key], main: k.key === main,
    })),
    id: row.id,
    template_id: row.template_id,
    template_version: row.template_version,
    template_name: (row.snapshot?.name as string | undefined) ?? '',
    project_id: row.project_id,
    project_name: projects.get(row.project_id) ?? null,
    run_by: row.run_by ?? null,
    run_by_name: row.run_by ? names.get(row.run_by) ?? null : null,
    via: row.via as TemplateRunVia,
    schedule_id: row.schedule_id ?? null,
    start_date: startDate,
    values: (row.field_values ?? {}) as Record<string, string>,
    task_ids: (row.task_ids ?? []) as string[],
    created_at: row.created_at,
    // A run recorded before key dates: its start date was its one key date.
    key_dates: Object.keys(keyDates).length ? keyDates : (startDate ? { start: startDate } : {}),
    inputs: numbersOf(row.inputs),
    role_members: objectOf(row.role_members),
    initiative_id: row.initiative_id ?? null,
    draft_id: (row.snapshot?.draft?.id as string | undefined) ?? null,
    drafted_by: (row.snapshot?.draft?.drafted_by as string | undefined) ?? null,
    note: row.snapshot?.draft ? `Drafted by ${(row.snapshot.draft.drafted_by_name as string | undefined) || 'an agent'}` : null,
  };
}

/** A template's runs, newest first, paged: on the projects the caller can open. */
export async function listRuns(service: SupabaseClient, caller: AgentCaller, templateId: string, page: { offset: number; limit: number }): Promise<{ rows: TaskTemplateRunView[]; total: number }> {
  await loadTemplateRow(service, caller, templateId);
  if (isGuestReader(caller.access)) return { rows: [], total: 0 };
  let query = service.from('task_template_runs').select(await liveColumns(service, RUN_COLUMNS), { count: 'exact' }).eq('template_id', templateId);
  if (!readsAllProjects(caller)) {
    const reachable = reachableProjects(caller);
    if (!reachable.length) return { rows: [], total: 0 };
    query = query.in('project_id', reachable);
  }
  const { data, count, error } = await readPage(query.order('created_at', { ascending: false }).order('id'), page);
  if (error) fail(error);
  const rows = (data ?? []) as Row[];
  const [projects, names] = await Promise.all([projectNames(service, rows.map((r) => r.project_id)), memberNames(service, rows.map((r) => r.run_by))]);
  return { rows: rows.map((row) => presentRun(row, projects, names)), total: count ?? rows.length };
}

/** Today in the runner's own time zone (the workspace's day when they have none). */
export async function runnerToday(service: SupabaseClient, memberId: string): Promise<string> {
  const { data } = await service.from('team_members').select('timezone').eq('id', memberId).maybeSingle();
  const zone = (data as { timezone?: string | null } | null)?.timezone || undefined;
  try {
    return toLocalDateString(zone);
  } catch {
    return toLocalDateString();
  }
}

/**
 * Who each planned assignee really is: an active member who can open the
 * project. Anyone else is left off, and a note says so, so a use (or a
 * schedule later) never fails because someone left a project.
 */
async function resolveAssignees(service: SupabaseClient, plan: PlannedTask[], projectId: string, projectName: string, caller: AgentCaller): Promise<{ allowed: Set<string>; notes: string[] }> {
  const ids = [...new Set(plan.flatMap((task) => [task.assignee_id, ...task.subtasks.map((s) => s.assignee_id)]).filter((id): id is string => !!id))];
  const allowed = new Set<string>();
  const refused: string[] = [];
  const unavailable: string[] = [];
  const reach = await Promise.all(ids.map(async (id) => {
    const access = await resolveMemberAccess(service, id);
    return !!access && access.status === 'active'
      && (accessAllowsProject(access, projectId, 'app') || accessAllowsProject(access, projectId, 'api'));
  }));
  // An agent the caller may not give work to (its orchestrator, who can use it, ask first) is left off too.
  const giver = workGiverOf(caller.access, caller.memberId);
  const agents = new Set(await agentIdsAmong(service, ids.filter((_, i) => reach[i])));
  const usable = await Promise.all(ids.map((id) => (agents.has(id) ? mayGiveAgentWork(service, id, giver) : Promise.resolve(true))));
  ids.forEach((id, i) => (!reach[i] ? refused.push(id) : !usable[i] ? unavailable.push(id) : allowed.add(id)));
  const notes: string[] = [];
  if (refused.length || unavailable.length) {
    const names = await memberNames(service, [...refused, ...unavailable]);
    const titlesOf = (id: string) => plan.flatMap((task) => [task, ...task.subtasks]).filter((task) => task.assignee_id === id).map((task) => `"${task.title}"`);
    for (const id of refused) {
      const titles = titlesOf(id);
      notes.push(`${names.get(id) ?? 'Someone'} cannot open ${projectName}, so ${titles.join(', ')} ${titles.length === 1 ? 'is' : 'are'} unassigned.`);
    }
    for (const id of unavailable) {
      const titles = titlesOf(id);
      notes.push(`${names.get(id) ?? 'That agent'} is not available to you right now, so ${titles.join(', ')} ${titles.length === 1 ? 'is' : 'are'} unassigned.`);
    }
  }
  return { allowed, notes };
}

/** How a role was filled for a run. */
export interface RunRole {
  key: string;
  label: string;
  member_id: string | null;
  member_name: string | null;
  /** run: the run mapped it; default: the template's default member; none: nobody (its tasks keep their own assignee). */
  source: 'run' | 'default' | 'none';
}

/** The section a run will make. */
export interface PlannedProjectSection {
  name: string;
  status: 'active';
  start_date: string | null;
  target_date: string | null;
  owner: { kind: 'member' | 'group'; id: string; name: string | null } | null;
}

/** The template as a draft saw it: what its snapshot holds. */
export interface TemplateSnapshot {
  name: string;
  description: string;
  version: number;
  fields: TemplateField[];
  items: TemplateTask[];
  key_dates: TemplateKeyDate[];
  roles: TemplateRole[];
  inputs: TemplateInput[];
  day_off: DayOff | null;
  guidance: string;
}

/** A draft being proposed, previewed or approved: the template as it saw it, and the steps it adds and removes. */
export interface DraftSource {
  snapshot: TemplateSnapshot;
  /** Whole tasks it adds, keyed, after the template's own. */
  extra: TemplateTask[];
  /** Keys of the template's tasks (or subtasks) it leaves out. */
  removed: string[];
  /** The draft and who drafted it, for the run's note (approving). */
  id?: string;
  draftedBy?: string | null;
  draftedByName?: string | null;
}

export interface PrepareOptions {
  draft?: DraftSource;
  /**
   * Proposing a draft: role maps and added steps are not checked against the
   * caller's assign rights (whoever approves is checked instead).
   */
  proposing?: boolean;
}

/** The template's tasks with a draft's steps left out and added: nothing waits on a removed step, and what counted from it counts from what it counted from. */
export function draftItems(base: TemplateTask[], draft: Pick<DraftSource, 'extra' | 'removed'> | undefined, defaultAnchor: string): TemplateTask[] {
  if (!draft) return base;
  return assignTemplateKeys([...withoutSteps(base, new Set(draft.removed), defaultAnchor), ...draft.extra]);
}

/**
 * A draft's own steps against the workspace and the caller: every key it
 * removes is one of the template's, every assignee it names is active, and
 * (approving) an assignee other than the approver needs tasks.manage_all,
 * since the agent chose them, not the template's author.
 */
async function draftStepIssues(service: SupabaseClient, caller: AgentCaller, draft: DraftSource, assignsOthers: boolean, proposing: boolean): Promise<TemplateIssue[]> {
  const issues: TemplateIssue[] = [];
  const known = new Set(assignTemplateKeys(draft.snapshot.items).flatMap((task) => [task.key as string, ...(task.subtasks ?? []).map((s) => s.key as string)]));
  draft.removed.forEach((key, i) => {
    if (!known.has(key)) {
      issues.push(templateIssue(['removed_steps', i], 'unknown_step', `"${key}" is not one of the template's steps`, 'Use the key of a task or subtask in the template (get_task_template lists them).'));
    }
  });
  const named = draft.extra.flatMap((task) => [task.assignee, ...(task.subtasks ?? []).map((s) => s.assignee)]);
  const active = await activeMembers(service, named);
  draft.extra.forEach((task, i) => {
    const check = (assignee: string | null | undefined, path: (string | number)[]) => {
      if (!assignee || assignee === RUNNER) return;
      if (!active.has(assignee)) {
        issues.push(templateIssue([...path, 'assignee'], 'assignee_not_active', 'Every assignee must be an active team member', 'Use an active member id, "runner" (whoever approves it), or null.', { member_id: assignee }));
      } else if (!proposing && assignee !== caller.memberId && !assignsOthers) {
        issues.push(templateIssue([...path, 'assignee'], 'cannot_assign_others', 'You may approve an added step only when it is assigned to you',
          'Assigning tasks to others needs tasks.manage_all. Ask someone who may assign others to approve it, or reject it and ask for the step unassigned.'));
      }
    };
    check(task.assignee, ['extra_steps', i]);
    (task.subtasks ?? []).forEach((subtask, j) => check(subtask.assignee, ['extra_steps', i, 'subtasks', j]));
  });
  return issues;
}

/** The steps a run starts another way (already finished, on a date of their own, left out), checked. */
function stepStarts(caller: AgentCaller, input: RunTaskTemplateInput, items: readonly TemplateTask[], today: string, dates: RunDates): { starts: Map<string, StepStart>; errors: TemplateIssue[] } {
  const starts = new Map<string, StepStart>();
  const errors: TemplateIssue[] = [];
  if ((input.steps?.length || input.notify === false) && !callerHolds(caller, 'tasks.manage_all')) {
    throw forbidden(input.steps?.length ? 'Starting with steps already done, dated or left out needs Manage all tasks' : 'Telling nobody needs Manage all tasks', { reason: 'missing_permission', needs: 'tasks.manage_all' });
  }
  const parents = new Map(items.flatMap((task) => [[task.key as string, null], ...(task.subtasks ?? []).map((subtask): [string, string] => [subtask.key as string, task.key as string])] as [string, string | null][]));
  (input.steps ?? []).forEach(({ step, ...start }, i) => {
    const at = ['steps', i];
    if (!parents.has(step)) errors.push(templateIssue([...at, 'step'], 'unknown_step', `"${step}" is not one of the template's steps`, 'Use the key of a task or subtask in the template (get_task_template lists them).'));
    else if (starts.has(step)) errors.push(templateIssue([...at, 'step'], 'duplicate_key', `"${step}" is there twice`, 'Say everything about a step once.'));
    else if ([start.finished_on !== undefined, start.due_date !== undefined, start.skipped === true].filter(Boolean).length > 1) {
      errors.push(templateIssue(at, 'invalid_value', 'A step starts finished, on its own date, or left out: one of them', 'Send one of finished_on, due_date or skipped.'));
    } else {
      for (const field of ['finished_on', 'due_date'] as const) {
        if (start[field] !== undefined && !isCalendarDate(start[field])) errors.push(templateIssue([...at, field], 'invalid_date', `${start[field]} is not a real date`, 'Use a real calendar date, YYYY-MM-DD.'));
      }
      if (start.finished_on && start.finished_on > today) errors.push(templateIssue([...at, 'finished_on'], 'invalid_date', `${start.finished_on} is still to come`, 'Use the day it was finished, today at the latest.'));
      const better = start.due_date && isCalendarDate(start.due_date) ? workingDayFor(start.due_date, { calendar: dates.calendar ?? MONDAY_TO_FRIDAY, day_off: dates.dayOff ?? 'keep' }) : null;
      if (better) errors.push(templateIssue([...at, 'due_date'], 'invalid_date', `${start.due_date} is a day off`, `Use ${better}.`));
      starts.set(step, start);
    }
  });
  // A step that is left out takes its subtasks with it.
  for (const [key, parent] of parents) {
    if (!parent || !starts.get(parent)?.skipped) continue;
    if (starts.has(key) && !starts.get(key)!.skipped) errors.push(templateIssue(['steps'], 'invalid_value', `"${key}" belongs to a step that is left out`, 'Leave both out, or neither.'));
    starts.set(key, { skipped: true });
  }
  if (parents.size && [...parents.keys()].every((key) => starts.get(key)?.skipped)) errors.push(templateIssue(['steps'], 'invalid_value', 'That leaves out every step', 'Keep at least one.'));
  return { starts, errors };
}

/** A run worked out, before anything is written: what preview shows and run makes. */
export interface PreparedRun {
  row: Row;
  items: TemplateTask[];
  fields: TemplateField[];
  keyDateList: TemplateKeyDate[];
  roleList: TemplateRole[];
  projectId: string | null;
  projectName: string | null;
  keyDates: Record<string, string>;
  startDate: string | null;
  mainKey: string;
  values: Record<string, string>;
  display: Record<string, string>;
  /** Its lead times, the project's working days, and where a date on a day off goes. */
  dates: ReturnType<typeof runDatesOf>['dates'];
  roles: RunRole[];
  roleMembers: Record<string, string>;
  plan: PlannedTask[];
  allowed: Set<string> | null;
  notes: string[];
  errors: TemplateIssue[];
  existingSection: { id: string; name: string } | null;
  /** Steps that start another way, by key. */
  starts: Map<string, StepStart>;
  /** The finish it promises: its last date, counting what is already done. */
  finish: string | null;
  initiative: (PlannedProjectSection & { owner_member_id: string | null; owner_group_id: string | null; description: string }) | null;
  /** Who it is worked out for: their time zone says what today is (past_due). */
  callerId: string;
}

/**
 * Works a run out: the project, key dates, fill-in values, roles, the
 * section and every task, dated and assigned. Problems with the request
 * are collected in errors (each with its path and fix); the caller's own
 * rights (tasks.create, reaching the project) are refused at once.
 */
export async function prepareRun(service: SupabaseClient, caller: AgentCaller, templateId: string, input: RunTaskTemplateInput, options: PrepareOptions = {}): Promise<PreparedRun> {
  const current = await loadTemplateRow(service, caller, templateId);
  // A draft plans from the template as it saw it; the project lock and access are today's.
  const snapshot = options.draft?.snapshot;
  const row: Row = snapshot ? {
    ...current, name: snapshot.name, description: snapshot.description, version: snapshot.version, fields: snapshot.fields,
    items: snapshot.items, key_dates: snapshot.key_dates, roles: snapshot.roles, inputs: snapshot.inputs, day_off: snapshot.day_off, guidance: snapshot.guidance,
  } : current;
  if (!canRunTemplates(caller)) {
    throw forbidden('Using a template creates tasks, which needs tasks.create', {
      reason: 'missing_permission', needs: 'tasks.create', hint: 'Ask an Owner to grant you Create tasks.',
    });
  }
  const errors: TemplateIssue[] = [];
  const notes: string[] = [];

  // The project: a project's template creates only there.
  const lockedTo = (current.project_id as string | null) ?? null;
  if (lockedTo && input.project_id && input.project_id !== lockedTo) {
    errors.push(templateIssue(['project_id'], 'locked_to_project', 'This template belongs to another project and always creates there', 'Leave project_id out, or use the template\'s own project.', { project_id: lockedTo }));
  }
  const projectId = lockedTo ?? input.project_id ?? null;
  let projectName: string | null = null;
  let calendar: (WorkingDays & { day_off?: DayOff | null }) | null = null;
  if (!projectId) {
    errors.push(templateIssue(['project_id'], 'project_required', 'Pick the project the tasks go in', 'Send project_id: a project you can open.'));
  } else {
    const { data: project, error: projectError } = await service.from('projects').select('id, name, schedule_calendar').eq('id', projectId).is('deleted_at', null).maybeSingle();
    if (projectError) throw projectError;
    if (!project) throw notFound('Project');
    if (!accessAllowsProject(caller.access, projectId, callerChannel(caller))) {
      throw forbidden('Project scope denied', { reason: 'project_scope', project_id: projectId, hint: 'You can use templates only in projects you can open.' });
    }
    projectName = (project as { name: string }).name;
    calendar = projectDays((project as Row).schedule_calendar, (await readWorkspaceDays(service)).calendar);
  }

  // Key dates: one date each; "start" defaults to today.
  const keyDateList = keyDatesOfRow(row);
  const known = new Set(keyDateList.map((keyDate) => keyDate.key));
  const given: Record<string, string> = { ...(input.key_dates ?? {}) };
  if (input.start_date) {
    if (!known.has('start')) {
      errors.push(templateIssue(['start_date'], 'unknown_key_date', 'This template has no start date',
        `Send key_dates instead: ${keyDateList.map((keyDate) => `${keyDate.key} (${keyDate.label})`).join(', ')}.`));
    } else if (given.start && given.start !== input.start_date) {
      errors.push(templateIssue(['start_date'], 'invalid_date', 'start_date and key_dates.start differ', 'Send the start date once.'));
    } else given.start = input.start_date;
  }
  const keyDates: Record<string, string> = {};
  for (const [key, value] of Object.entries(given)) {
    if (!known.has(key)) {
      errors.push(templateIssue(['key_dates', key], 'unknown_key_date', `"${key}" is not one of this template's key dates`, `Use: ${[...known].join(', ')}.`));
    } else if (!isCalendarDate(value)) {
      errors.push(templateIssue(key === 'start' && input.start_date && !input.key_dates?.start ? ['start_date'] : ['key_dates', key], 'invalid_date', `${value} is not a real date`, 'Use a real calendar date, YYYY-MM-DD.'));
    } else keyDates[key] = value;
  }
  for (const keyDate of keyDateList) {
    if (keyDates[keyDate.key] || given[keyDate.key]) continue;
    if (keyDate.key === 'start') keyDates.start = await runnerToday(service, caller.memberId);
    else errors.push(templateIssue(['key_dates', keyDate.key], 'missing_key_date', `Set the ${keyDate.label}`, `Send key_dates: { "${keyDate.key}": "YYYY-MM-DD" }.`));
  }
  const startDate = keyDates.start ?? keyDates[keyDateList[0].key] ?? null;
  const mainKey = mainKeyDate(keyDateList).key;

  // Fill-in values by type.
  const fields = fieldsOf(row);
  const values = Object.fromEntries(fields.map((field) => [field.key, (input.values?.[field.key] ?? '').trim()]));
  for (const field of missingValues(fields, values)) {
    errors.push(templateIssue(['values', field.key], 'missing_values', `Fill in ${field.label}.`, `Send values: { "${field.key}": "..." }.`, { field: field.key }));
  }
  const memberValues = await activeMembers(service, fields.filter((field) => field.type === 'member').map((field) => values[field.key]));
  const display: Record<string, string> = { ...values };
  for (const field of fields) {
    const value = values[field.key];
    if (!value) continue;
    if (field.type === 'date' && !isCalendarDate(value)) {
      errors.push(templateIssue(['values', field.key], 'invalid_value', `${field.label} is not a real date`, 'Use YYYY-MM-DD.'));
    } else if (field.type === 'choice' && !(field.options ?? []).includes(value)) {
      errors.push(templateIssue(['values', field.key], 'invalid_value', `${field.label} is not one of its options`, `Use one of: ${(field.options ?? []).join(', ')}.`));
    } else if (field.type === 'member') {
      const name = memberValues.get(value);
      if (!name) errors.push(templateIssue(['values', field.key], 'member_not_active', `${field.label} must be an active team member`, 'Use an active member id.'));
      else display[field.key] = name;
    }
  }

  // Roles: the run's map, else the template's default member, else nobody.
  const roleList = rolesOf(row);
  const roleKeys = new Set(roleList.map((role) => role.key));
  const asked = input.roles ?? {};
  for (const key of Object.keys(asked)) {
    if (!roleKeys.has(key)) {
      errors.push(templateIssue(['roles', key], 'unknown_role', `"${key}" is not one of this template's roles`, roleKeys.size ? `Use: ${[...roleKeys].join(', ')}.` : 'This template has no roles.'));
    }
  }
  const askedIds = Object.values(asked).filter((value): value is string => !!value && value !== RUNNER);
  const active = await activeMembers(service, [...askedIds, ...roleList.map((role) => role.default_member_id), caller.memberId]);
  const assignsOthers = callerHolds(caller, 'tasks.manage_all');
  const roleMembers: Record<string, string> = {};
  const roles: RunRole[] = roleList.map((role) => {
    const value = Object.prototype.hasOwnProperty.call(asked, role.key) ? asked[role.key] : undefined;
    let memberId: string | null = null;
    let source: RunRole['source'] = 'none';
    if (value !== undefined) {
      source = value === null ? 'none' : 'run';
      memberId = value === RUNNER ? caller.memberId : value;
      if (memberId && !active.has(memberId)) {
        errors.push(templateIssue(['roles', role.key], 'member_not_active', `${role.label} must go to an active team member`, 'Use an active member id (a person or an agent), "runner", or null.'));
        memberId = null;
      } else if (memberId && memberId !== caller.memberId && !assignsOthers && !options.proposing) {
        errors.push(templateIssue(['roles', role.key], 'cannot_assign_others', `You may assign ${role.label} only to yourself`,
          'Assigning tasks to others needs tasks.manage_all. Map the role to "runner", leave it to its default member, or ask someone who may assign others to run it.'));
        memberId = null;
      }
    } else if (role.default_member_id) {
      // Chosen by the template's author: stands whatever the runner may assign.
      if (active.has(role.default_member_id)) {
        memberId = role.default_member_id;
        source = 'default';
      } else notes.push(`The default member for ${role.label} is no longer active, so its tasks keep their own assignee.`);
    }
    if (!memberId && source !== 'none') source = 'none';
    if (!memberId && role.required) {
      if (!errors.some((issue) => issue.path === `roles.${role.key}`)) {
        errors.push(templateIssue(['roles', role.key], 'role_unmapped', `${role.label} needs someone`, `Send roles: { "${role.key}": "<member id>" } (a person or an agent), or "runner".`));
      }
    }
    if (memberId) roleMembers[role.key] = memberId;
    return { key: role.key, label: role.label, member_id: memberId, member_name: memberId ? active.get(memberId) ?? null : null, source };
  });

  // An existing section is a destination only. Never include it in this run's
  // rollback or let the run own the section's dates.
  let existingSection: PreparedRun['existingSection'] = null;
  if (input.initiative_id && input.create_initiative) {
    errors.push(templateIssue(['initiative_id'], 'invalid_value', 'Choose one section destination', 'Remove create_initiative or initiative_id.'));
  } else if (input.initiative_id && projectId) {
    const { data, error } = await service.from('initiatives').select('id, name, status')
      .eq('id', input.initiative_id).eq('project_id', projectId).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    if (!data || data.status === 'done') {
      errors.push(templateIssue(['initiative_id'], 'invalid_value', 'Choose an open section in this project', 'Select another section or remove initiative_id.'));
    } else existingSection = { id: data.id, name: data.name };
  }

  // The initiative: only when asked (off by default, so existing callers see
  // no change), named from the run, targeting the main key date.
  let initiative: PreparedRun['initiative'] = null;
  if (input.initiative && input.create_initiative !== true) {
    errors.push(templateIssue(['initiative'], 'invalid_value', 'Section details apply only when the run creates a section',
      'Send create_initiative: true or omit the initiative field.'));
  }
  if (input.create_initiative === true) {
    const asks = input.initiative ?? {};
    const owners = [asks.owner_role, asks.owner_member_id, asks.owner_group_id].filter(Boolean);
    let ownerMember: string | null = null;
    let ownerGroup: string | null = null;
    let ownerName: string | null = null;
    if (owners.length > 1) {
      errors.push(templateIssue(['initiative'], 'invalid_value', 'Name one owner at most', 'Send one of owner_role, owner_member_id or owner_group_id.'));
    } else if (asks.owner_role) {
      if (!TEMPLATE_FIELD_KEY.test(asks.owner_role) || !roleKeys.has(asks.owner_role)) {
        errors.push(templateIssue(['initiative', 'owner_role'], 'unknown_role', `"${asks.owner_role}" is not one of this template's roles`, roleKeys.size ? `Use: ${[...roleKeys].join(', ')}.` : 'This template has no roles.'));
      } else if (!roleMembers[asks.owner_role]) {
        errors.push(templateIssue(['initiative', 'owner_role'], 'role_unmapped', 'The owner role has nobody mapped to it', `Map roles.${asks.owner_role} too, or name owner_member_id.`));
      } else {
        ownerMember = roleMembers[asks.owner_role];
        ownerName = active.get(ownerMember) ?? null;
      }
    } else if (asks.owner_member_id) {
      const found = await activeMembers(service, [asks.owner_member_id]);
      if (!found.has(asks.owner_member_id)) errors.push(templateIssue(['initiative', 'owner_member_id'], 'owner_not_found', 'The owner must be an active team member', 'Use an active member id.'));
      else { ownerMember = asks.owner_member_id; ownerName = found.get(asks.owner_member_id) ?? null; }
    } else if (asks.owner_group_id) {
      const { data, error } = await service.from('groups').select('id, name').eq('id', asks.owner_group_id).is('deleted_at', null).maybeSingle();
      if (error) throw error;
      if (!data) errors.push(templateIssue(['initiative', 'owner_group_id'], 'owner_not_found', 'The owner group is not there or is in Trash', 'Use a live group id.'));
      else { ownerGroup = asks.owner_group_id; ownerName = (data as Row).name ?? null; }
    } else {
      // The template's own choice, else whoever starts it.
      ownerMember = roleMembers[ownerRoleOf(roleList)?.key ?? ''] ?? caller.memberId;
      ownerName = active.get(ownerMember) ?? null;
    }
    const dates = Object.values(keyDates).sort();
    const shown = Object.values(display).filter(Boolean);
    const target = keyDates[mainKey] ?? null;
    const name = (asks.name ?? (shown.length ? `${row.name}: ${shown.join(', ')}` : `${row.name}${target ? ` (${target})` : ''}`)).slice(0, 120).trim();
    initiative = {
      name,
      status: 'active',
      start_date: dates[0] ?? null,
      target_date: target,
      owner: ownerMember ? { kind: 'member', id: ownerMember, name: ownerName } : ownerGroup ? { kind: 'group', id: ownerGroup, name: ownerName } : null,
      owner_member_id: ownerMember,
      owner_group_id: ownerGroup,
      description: (row.description ?? '').slice(0, 5000),
    };
  }

  const items = draftItems(itemsOf(row), options.draft, keyDateList[0].key);
  if (options.draft) errors.push(...await draftStepIssues(service, caller, options.draft, assignsOthers, !!options.proposing));
  // Lead times (the run's, else the template's default), the project's working days, and the day-off setting.
  const { dates, errors: leadErrors } = runDatesOf({ inputs: inputsOf(row), day_off: row.day_off, items }, input.inputs, calendar);
  errors.push(...leadErrors);
  const { starts, errors: startErrors } = stepStarts(caller, input, items, input.steps?.some((step) => step.finished_on) ? await runnerToday(service, caller.memberId) : '', dates);
  errors.push(...startErrors);
  // A step for a role nobody fills goes to whoever answers for the work.
  const owner = initiative?.owner_member_id ?? null;
  const { plan, finish, target } = planStart(items, keyDateList, {
    keyDates, values: display, runnerId: caller.memberId, roleMembers, ...dates, starts, owner: owner === caller.memberId || assignsOthers || options.proposing ? owner : null,
  });
  if (initiative) initiative.target_date = target;
  errors.push(...plannedDateIssues(plan));
  let allowed: Set<string> | null = null;
  if (projectId && projectName) {
    const resolved = await resolveAssignees(service, plan, projectId, projectName, caller);
    allowed = resolved.allowed;
    notes.push(...resolved.notes);
  }
  return {
    row, items, fields, keyDateList, roleList, projectId, projectName, keyDates, startDate, mainKey, values, display, dates, roles, roleMembers,
    plan, allowed, notes, errors, initiative, existingSection, starts, finish, callerId: caller.memberId,
  };
}

/** A planned task as preview shows it: its key, date, assignee (after reach) and what it waits on. */
function previewTask(task: Omit<PlannedTask, 'subtasks'>, allowed: Set<string> | null, names: Map<string, string>) {
  const assignee = task.assignee_id && (!allowed || allowed.has(task.assignee_id)) ? task.assignee_id : null;
  return {
    key: task.key ?? null,
    title: task.title,
    description: task.description,
    priority: task.priority,
    tags: task.tags,
    due_date: task.due_date,
    start_date: task.start_date ?? null,
    start_in_days: task.start_in_days ?? null,
    milestone: task.milestone ?? false,
    buffer_days: task.buffer_days ?? 0,
    anchor: task.anchor ?? null,
    due_in_days: task.due_in_days ?? null,
    date_rule: task.date_rule ?? null,
    dated: task.dated ?? null,
    role: task.role ?? null,
    assignee_id: assignee,
    assignee_name: assignee ? names.get(assignee) ?? null : null,
  };
}

/** starts: how it begins, when it is not simply to do. */
type PreviewStep = ReturnType<typeof previewTask> & { starts: StepStart | null };

/** What a preview answers: exactly what the run would make, or every reason it would not. */
export interface TemplateRunPreview {
  ok: boolean;
  errors: Omit<TemplateIssue, 'segments'>[];
  template: { id: string; name: string; version: number; guidance: string };
  project: { id: string; name: string } | null;
  key_dates: Record<string, string>;
  main_key_date: string;
  roles: RunRole[];
  values: Record<string, string>;
  /** Each lead time as the run would use it (null: blank, counts as 0), and where a date on a day off goes. */
  inputs: Record<string, number | null>;
  day_off: DayOff;
  tasks: (PreviewStep & { depends_on: string[]; subtasks: PreviewStep[] })[];
  dependencies: { task: string; waits_on: string }[];
  initiative: PlannedProjectSection | null;
  existing_initiative?: { id: string; name: string } | null;
  task_count: number;
  notes: string[];
  /** Every task and subtask the plan dates before today in the caller's time zone, in plan order (a note per task on screen). */
  past_due: TemplatePastDue[];
  /** Dates that do not add up: key dates out of order, a task due before a task it waits on. Warnings; the run still works. */
  date_warnings: TemplateDateWarning[];
  /** What is worth knowing about the dates and needs nothing done: a key date on a day off, a blank lead time, a step with no date yet. */
  date_notes: TemplateDateNote[];
  finish: StartOutlook['finish'];
  latest_start: StartOutlook['latest_start'];
}

/**
 * A dry run: the exact dated, assigned task list, dependencies and
 * section a run with this input would make. Writes nothing. An agent's
 * rules (paused, approval) are checked only by the run itself.
 */
export async function previewTemplateRun(service: SupabaseClient, caller: AgentCaller, templateId: string, { finish_by, ...input }: PreviewTaskTemplateInput): Promise<TemplateRunPreview> {
  return previewOfPrepared(service, await prepareRun(service, caller, templateId, input), finish_by);
}

/** The preview of a run already worked out (prepareRun). */
export async function previewOfPrepared(service: SupabaseClient, prepared: PreparedRun, finishBy?: string): Promise<TemplateRunPreview> {
  const [names, today] = await Promise.all([
    memberNames(service, prepared.plan.flatMap((task) => [task.assignee_id, ...task.subtasks.map((s) => s.assignee_id)])),
    runnerToday(service, prepared.callerId),
  ]);
  const view = (task: Omit<PlannedTask, 'subtasks'>) => ({ ...previewTask(task, prepared.allowed, names), starts: prepared.starts.get(task.key as string) ?? null });
  const tasks = prepared.plan.map((task) => ({ ...view(task), depends_on: task.depends_on ?? [], subtasks: task.subtasks.map(view) }));
  return {
    ok: prepared.errors.length === 0,
    errors: publicIssues(prepared.errors),
    template: { id: prepared.row.id, name: prepared.row.name, version: prepared.row.version, guidance: prepared.row.guidance ?? '' },
    project: prepared.projectId && prepared.projectName ? { id: prepared.projectId, name: prepared.projectName } : null,
    key_dates: prepared.keyDates,
    main_key_date: prepared.mainKey,
    roles: prepared.roles,
    values: prepared.display,
    inputs: prepared.dates.inputValues,
    day_off: prepared.dates.dayOff,
    tasks,
    dependencies: tasks.flatMap((task) => task.depends_on.map((waitsOn) => ({ task: task.key as string, waits_on: waitsOn }))),
    existing_initiative: prepared.existingSection,
    initiative: prepared.initiative ? {
      name: prepared.initiative.name, status: prepared.initiative.status, start_date: prepared.initiative.start_date,
      target_date: prepared.initiative.target_date, owner: prepared.initiative.owner,
    } : null,
    task_count: taskCount(prepared.items),
    notes: prepared.notes,
    ...startOutlook(prepared, { ...prepared, today, finishBy }),
  };
}

export interface CreateRunOptions {
  /** The schedule that runs it (schedules, later). */
  scheduleId?: string | null;
  /** The draft a person approved: planned from its snapshot and steps, noted as drafted by its proposer. */
  draft?: DraftSource;
  /**
   * What makes this one logical request (who, their idempotency key, what
   * they asked): sent again within a day it answers the run it made. A
   * schedule's date and a draft are requests too.
   */
  requestKey?: readonly string[] | null;
}

/**
 * Uses a template: the one way a run is made (by hand, API, MCP, and later
 * reflow, drafts and schedules). The database writes all of it in one
 * transaction (pm.create_task_template_run): the run's section, every task
 * and subtask, what waits on what, the run with its links, and one notice
 * for each person who got steps. If anything fails, nothing was written. via
 * says where the use came from.
 */
export async function createTemplateRun(
  service: SupabaseClient,
  caller: AgentCaller,
  templateId: string,
  input: RunTaskTemplateInput,
  via: TemplateRunVia,
  options: CreateRunOptions = {},
): Promise<TaskTemplateRunResult> {
  const prepared = await prepareRun(service, caller, templateId, input, { draft: options.draft });
  // The rules an agent runs under apply as for any task it creates.
  await requireAssistantSwitch(service, caller.memberId, caller.access, 'create_tasks');
  if (prepared.projectId) assertProjectWritable(prepared.projectId);
  const member = await loadMemberRules(service, caller.memberId);
  if (member.isAgent && member.rules.agent_create_policy === 'approval') {
    throw forbidden(`${member.name}'s rules need someone to approve its new tasks, so it cannot use templates`, {
      reason: 'needs_approval', hint: 'Suggest the tasks instead, or ask an owner to change its rules.',
    });
  }
  if (prepared.errors.length) {
    throw templateErrors(prepared.errors, prepared.errors[0].code === 'cannot_assign_others' ? 403 : 422);
  }
  const { row, plan, projectId, projectName } = prepared;
  if (!projectId || !projectName || !prepared.startDate) throw templateErrors([templateIssue(['project_id'], 'project_required', 'Pick the project the tasks go in', 'Send project_id.')]);
  const allowed = prepared.allowed ?? new Set<string>();

  // The template's author (or the runner, within their rights) chose who
  // does each task; nobody named is nobody, never the runner. Everything
  // createTaskAs checks per task was checked once above, so the database
  // saves each one through save_task, the way every task is saved: activity,
  // task events and task.created webhooks fire as for any task.
  const draftedBy = options.draft ? options.draft.draftedByName || 'an agent' : null;
  const sourceNote = `From the template "${row.name}"${draftedBy ? `, drafted by ${draftedBy}` : ''}`.slice(0, 200);
  const section = prepared.initiative ? await newProjectSectionRow(service, caller, projectId, {
    name: prepared.initiative.name,
    description: prepared.initiative.description,
    status: 'active',
    start_date: prepared.initiative.start_date,
    target_date: prepared.initiative.target_date,
    ...(prepared.initiative.owner_member_id ? { owner_member_id: prepared.initiative.owner_member_id } : {}),
    ...(prepared.initiative.owner_group_id ? { owner_group_id: prepared.initiative.owner_group_id } : {}),
  }) : null;
  const step = (task: Omit<PlannedTask, 'subtasks'>, order: number | null) => {
    const start = prepared.starts.get(task.key as string);
    const columns = newTaskColumns({
      project_id: projectId,
      title: task.title,
      description: task.description,
      status: start?.finished_on ? 'done' : 'todo',
      priority: task.priority,
      due_date: task.due_date,
      start_date: task.start_date ?? null,
      milestone: task.milestone ?? false,
      buffer_days: task.buffer_days ?? 0,
      tags: task.tags,
      created_by: caller.memberId,
      created_note: sourceNote,
      // A subtask takes its parent's section in the database.
      ...(order === null && prepared.existingSection ? { initiative_id: prepared.existingSection.id } : {}),
    } as Parameters<typeof newTaskColumns>[0]);
    return {
      key: task.key as string,
      ...(start?.skipped ? { skipped: true } : {}),
      // The date the template gives it, where someone gave it another.
      ...(start?.due_date ? { planned_due_date: task.dated?.rule_date ?? null } : {}),
      columns: { ...columns, ...(start?.finished_on ? { finished_on: start.finished_on, completed_at: `${start.finished_on}T12:00:00Z` } : {}) },
      assignee_ids: task.assignee_id && allowed.has(task.assignee_id) ? [task.assignee_id] : [],
    };
  };
  const steps = plan.map((task) => ({
    ...step(task, null),
    depends_on: task.depends_on ?? [],
    subtasks: task.subtasks.map((subtask, order) => {
      const made = step(subtask, order);
      return { ...made, columns: { ...made.columns, sort_order: order } };
    }),
  }));
  const runName = prepared.initiative?.name ?? [row.name, ...Object.values(prepared.display).filter(Boolean)].join(' · ').slice(0, 120);
  const { data: written, error: writeError } = await service.rpc('create_task_template_run', {
    p_run: {
      template_id: row.id,
      template_version: row.version,
      snapshot: {
        name: row.name, description: row.description ?? '', fields: prepared.fields, items: prepared.items,
        key_dates: prepared.keyDateList, roles: prepared.roleList, guidance: row.guidance ?? '', run_name: runName,
        inputs: prepared.dates.inputs, day_off: prepared.dates.dayOff,
        // The working days it started with, so a later change to them can be told apart from a delay.
        calendar: { weekdays: prepared.dates.calendar.weekdays, holidays: prepared.dates.calendar.holidays },
        ...(prepared.existingSection ? { existing_initiative_id: prepared.existingSection.id } : {}),
        ...(options.draft?.id ? { draft: { id: options.draft.id, drafted_by: options.draft.draftedBy ?? null, drafted_by_name: options.draft.draftedByName ?? null } } : {}),
      },
      project_id: projectId,
      run_by: caller.memberId,
      via,
      schedule_id: options.scheduleId ?? null,
      start_date: prepared.startDate,
      field_values: prepared.values,
      key_dates: prepared.keyDates,
      inputs: prepared.dates.inputValues,
      role_members: prepared.roleMembers,
      request_key: requestKeyOf(options.requestKey),
      original_finish: prepared.finish,
      ...(input.notify === false ? {} : { notice: { name: runName, project: projectName } }),
    },
    p_section: section,
    p_tasks: steps,
  });
  if (writeError) {
    if (missingTemplatesSchema(writeError)) fail(writeError);
    throw subtaskRuleError(writeError);
  }
  const made = written as { run_id: string; replayed: boolean; initiative: Row | null; tasks: Row[] };

  // Written: from here nothing is undone. A failed read is an error to retry
  // reading, never a reason to undo a recorded run.
  const [{ data: run, error: readError }, names] = await Promise.all([
    service.from('task_template_runs').select(await liveColumns(service, RUN_COLUMNS)).eq('id', made.run_id).single(),
    memberNames(service, [caller.memberId]),
  ]);
  if (readError) fail(readError);
  const recorded = run as Row;
  const view = presentRun(recorded, new Map([[projectId, projectName]]), names);
  if (made.replayed) return { run: view, tasks: await tasksOfRun(service, recorded), notes: [], initiative: await sectionOfRun(service, recorded) };

  const blockers = new Map(plan.map((task, i) => [task.key as string, i]));
  const parents = made.tasks.filter((task) => !task.parent_task_id);
  const tasks = made.tasks.map((task) => {
    const index = task.parent_task_id ? -1 : parents.indexOf(task);
    return {
      ...task, comments: [], acceptance_criteria: [],
      blocked_by_ids: index < 0 ? [] : (plan[index].depends_on ?? []).flatMap((key) => (blockers.has(key) ? [parents[blockers.get(key) as number].id] : [])),
    };
  });
  const initiative: TemplateRunProjectSection | null = made.initiative ? sectionView(made.initiative) : null;
  if (input.notify !== false) afterResponse('template run notices', () => deliverDueNotifications(service, { memberIds: [...new Set(made.tasks.flatMap((task) => task.assignee_ids as string[]))] }));
  if (options.draft && initiative) {
    // The section says where it came from. A note that cannot be written never undoes a recorded run.
    const { error: noteError } = await service.from('initiative_entries').insert({
      initiative_id: initiative.id, project_id: projectId, kind: 'note', title: `Drafted by ${draftedBy}`.slice(0, 200),
      body: `Made from a draft of the template "${row.name}", approved by ${names.get(caller.memberId) ?? 'a person'}.`.slice(0, 5000),
      created_by: caller.memberId,
    });
    if (noteError) console.error('[task-templates] could not note the draft on the section', initiative.id, noteError);
  }
  return { run: view, tasks, notes: prepared.notes, initiative };
}

/** One logical request, as the database remembers it for a day: never the key itself. */
const requestKeyOf = (parts: readonly string[] | null | undefined) => (parts?.length ? createHash('sha256').update(JSON.stringify(parts)).digest('hex') : null);

const sectionView = (row: Row): TemplateRunProjectSection => ({
  id: row.id, project_id: row.project_id, name: row.name, status: row.status, start_date: dayOf(row.start_date), target_date: dayOf(row.target_date),
  owner_member_id: row.owner_member_id ?? null, owner_group_id: row.owner_group_id ?? null,
});

/** The section a run made, for a request answered again. */
async function sectionOfRun(service: SupabaseClient, run: Row): Promise<TemplateRunProjectSection | null> {
  if (!run.initiative_id) return null;
  const { data, error } = await service.from('initiatives').select('id, project_id, name, status, start_date, target_date, owner_member_id, owner_group_id')
    .eq('id', run.initiative_id).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  return data ? sectionView(data as Row) : null;
}

/** A run's tasks as they are now, in the order it made them, for a request answered again. */
async function tasksOfRun(service: SupabaseClient, run: Row): Promise<Row[]> {
  const ids = (run.task_ids ?? []) as string[];
  const rows: Row[] = [];
  for (let start = 0; start < ids.length; start += 100) {
    const { data, error } = await service.from('tasks').select('*, task_assignees(member_id), task_dependencies!task_dependencies_task_id_fkey(blocked_by_task_id)')
      .in('id', ids.slice(start, start + 100)).is('deleted_at', null);
    if (error) throw error;
    rows.push(...((data ?? []) as Row[]));
  }
  const place = new Map(ids.map((id, i) => [id, i]));
  return rows.sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0)).map(({ task_assignees: people, task_dependencies: waits, ...task }) => ({
    ...task, comments: [], acceptance_criteria: [],
    assignee_ids: ((people ?? []) as Row[]).map((p) => p.member_id), blocked_by_ids: ((waits ?? []) as Row[]).map((d) => d.blocked_by_task_id),
  }));
}

/** Uses a template by hand, over the API or MCP (createTemplateRun). */
export function runTemplate(
  service: SupabaseClient,
  caller: AgentCaller,
  templateId: string,
  input: RunTaskTemplateInput,
  via: Exclude<TemplateRunVia, 'schedule'>,
  idempotencyKey?: string | null,
): Promise<TaskTemplateRunResult> {
  return createTemplateRun(service, caller, templateId, input, via, {
    requestKey: idempotencyKey ? [caller.memberId, templateId, idempotencyKey, JSON.stringify(input)] : null,
  });
}
