import { z } from 'zod';
import { calendarDate, isApiDate, DATE_YEAR_MIN, DATE_YEAR_MAX } from '@/lib/schemas/shared';
import {
  dateRuleSchema, dayOffFor, dayOffSchema, inputValueError, inputValuesOf, lagDate, planDates, startFromWorkDays, templateInputSchema, TEMPLATE_INPUTS_MAX, TEMPLATE_KEY,
  type DateRule, type DayOff, type StepDate, type TemplateInput,
} from '@/lib/template-dates';
import { delayInputSchema } from '@/lib/task-delays';
import { MONDAY_TO_FRIDAY, workCalendar, type WorkingDays } from '@/lib/work-calendar';

/**
 * Task templates: one task, or a playbook (an ordered list of tasks, each
 * with optional subtasks one level deep), set up once and used again and
 * again. "Upload the payroll sheet" every month; the same twelve tasks for
 * every product launch.
 *
 * - Fill-in fields: a template declares fields ({product}, {client}) its
 *   titles and descriptions use. Using it asks for each one.
 * - Key dates: named anchors ("Start date", "Launch date"). Each task's
 *   due_in_days counts from one of them (negative is before it). A template
 *   without its own has one, "start", so due dates are days after the start
 *   date the person picks (default today).
 * - Date rules: a step can count from another step instead (date_rule), by
 *   weeks, working days or a lead time the run fills in (inputs). See
 *   template-dates.ts for the arithmetic.
 * - Roles: tasks assigned by role (Designer, Reviewer agent); a run maps each
 *   role to one member. Assignee otherwise: a specific person, "runner"
 *   (whoever uses it), or nobody. A mapped role wins.
 * - Dependencies: a top-level task waits on others (depends_on, by key); a
 *   run carries them into real task dependencies. No loops.
 * - Keys: every task and subtask has a stable key; the server gives one to
 *   any that has none (t1, t1.1, ...).
 * - Scope: belongs to one project (project_id), or company-wide (null).
 * - Guidance: one note on how to fill it in, for a person or an agent.
 *
 * One schema (templateDocumentSchema) is the source of truth for the
 * screens, REST and MCP; GET /api/v1/task-templates/schema publishes it as
 * JSON Schema. templateIssues() is every rule beyond the shape, each error
 * with its JSON path and a plain fix.
 *
 * Client-safe: schemas, types and the pure plan (what a use will create),
 * which the server runs and the screens preview with the same code.
 */

export const TEMPLATE_NAME_MAX = 120;
export const TEMPLATE_DESCRIPTION_MAX = 2000;
export const TEMPLATE_TITLE_MAX = 500;
export const TEMPLATE_TASK_DESCRIPTION_MAX = 10_000;
export const TEMPLATE_ITEMS_MAX = 50;
export const TEMPLATE_SUBTASKS_MAX = 30;
/** Tasks one use may create, subtasks included. */
export const TEMPLATE_TASKS_MAX = 200;
export const TEMPLATE_FIELDS_MAX = 10;
export const TEMPLATE_FIELD_LABEL_MAX = 60;
export const TEMPLATE_VALUE_MAX = 200;
export const TEMPLATE_TAGS_MAX = 20;
export const TEMPLATE_DUE_DAYS_MAX = 3650;
export const TEMPLATE_KEY_DATES_MAX = 10;
export const TEMPLATE_ROLES_MAX = 20;
export const TEMPLATE_GUIDANCE_MAX = 10_000;
export const TEMPLATE_CHOICE_OPTIONS_MAX = 20;
export const TEMPLATE_LABEL_MAX = 60;
/** What GET /api/v1/task-templates/schema calls this shape. */
export const TEMPLATE_SCHEMA_VERSION = 2;

/** The key date every template has unless it names its own. */
export const DEFAULT_KEY_DATE = { key: 'start', label: 'Start date' } as const;

export const TEMPLATE_FIELD_TYPES = ['text', 'date', 'member', 'choice'] as const;
export type TemplateFieldType = (typeof TEMPLATE_FIELD_TYPES)[number];

export const TEMPLATE_PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const;
export type TemplatePriority = (typeof TEMPLATE_PRIORITIES)[number];

/** Whoever uses the template is assigned. */
export const RUNNER = 'runner';

export const TEMPLATE_FIELD_KEY = TEMPLATE_KEY;
/** A task's or subtask's key: t1, brief, launch-day, t1.2. */
export const TEMPLATE_ITEM_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
/** A fill-in in a title or description: {product}. */
const PLACEHOLDER = /\{([a-z][a-z0-9_]{0,39})\}/g;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const assignee = z.union([
  z.literal(RUNNER),
  z.string().regex(UUID, 'assignee is "runner", a team member id, or null'),
  z.null(),
]);

const refKey = (what: string) => z.string().regex(TEMPLATE_FIELD_KEY, `${what} is lowercase letters, numbers and underscores, starting with a letter (and never just constructor)`);
const itemKey = z.string().regex(TEMPLATE_ITEM_KEY, 'A key is lowercase letters, numbers, dots, dashes and underscores (64 at most), starting with a letter or number');

const taskFields = {
  /** Stable across edits; the server gives one when missing. depends_on names tasks by it. */
  key: itemKey.optional(),
  title: z.string().trim().min(1, 'Every task needs a title').max(TEMPLATE_TITLE_MAX, `A title is ${TEMPLATE_TITLE_MAX} characters at most`),
  description: z.string().max(TEMPLATE_TASK_DESCRIPTION_MAX, `A description is ${TEMPLATE_TASK_DESCRIPTION_MAX} characters at most`).default(''),
  priority: z.enum(TEMPLATE_PRIORITIES).default('medium'),
  tags: z.array(z.string().trim().min(1).max(50)).max(TEMPLATE_TAGS_MAX).default([]),
  assignee: assignee.default(null),
  due_in_days: z.number().int('Days are whole numbers')
    .min(-TEMPLATE_DUE_DAYS_MAX, `Days are ${TEMPLATE_DUE_DAYS_MAX} at most either side of the key date`)
    .max(TEMPLATE_DUE_DAYS_MAX, `Days are ${TEMPLATE_DUE_DAYS_MAX} at most either side of the key date`).nullable().default(null),
  start_in_days: z.number().int().min(-TEMPLATE_DUE_DAYS_MAX).max(TEMPLATE_DUE_DAYS_MAX).nullable().optional(),
  milestone: z.boolean().optional(),
  buffer_days: z.number().int().min(0).max(365).optional(),
  /** Its date from another step's or a key date's, in place of anchor, due_in_days and start_in_days. */
  date_rule: dateRuleSchema.nullable().optional(),
  /** The key date both offsets count from; left out, the template's first. */
  anchor: refKey('An anchor').optional(),
  /** Assigned by this role when the run maps it (the mapped member wins over assignee). */
  role: refKey('A role').nullable().optional(),
};

export const templateSubtaskSchema = z.object(taskFields).strict();
export const templateTaskSchema = z.object({
  ...taskFields,
  /** Keys of other top-level tasks this one waits on. */
  depends_on: z.array(itemKey).max(TEMPLATE_ITEMS_MAX).optional(),
  subtasks: z.array(templateSubtaskSchema).max(TEMPLATE_SUBTASKS_MAX, `A task has ${TEMPLATE_SUBTASKS_MAX} subtasks at most`).default([]),
}).strict();

export const templateFieldSchema = z.object({
  key: z.string().regex(TEMPLATE_FIELD_KEY, 'A field key is lowercase letters, numbers and underscores, starting with a letter (and never just constructor)'),
  label: z.string().trim().min(1, 'Every field needs a label').max(TEMPLATE_FIELD_LABEL_MAX),
  /** text (default), date (YYYY-MM-DD), member (a team member id; fills in their name) or choice (one of options). */
  type: z.enum(TEMPLATE_FIELD_TYPES).optional(),
  /** The values a choice field allows. */
  options: z.array(z.string().trim().min(1).max(TEMPLATE_VALUE_MAX)).max(TEMPLATE_CHOICE_OPTIONS_MAX).optional(),
  /** Default true: a run must fill it in. */
  required: z.boolean().optional(),
}).strict();

export const templateKeyDateSchema = z.object({
  key: refKey('A key date key'),
  label: z.string().trim().min(1, 'Every key date needs a label').max(TEMPLATE_LABEL_MAX),
  /** The run's section targets this date. At most one; left out, the first key date. */
  main: z.boolean().optional(),
}).strict();

export const templateRoleSchema = z.object({
  key: refKey('A role key'),
  label: z.string().trim().min(1, 'Every role needs a label').max(TEMPLATE_LABEL_MAX),
  /** Who gets it when a run does not say (a person or an agent). */
  default_member_id: z.string().regex(UUID, 'default_member_id is a team member id or null').nullable().optional(),
  /** A run must map it (or it has a default member). */
  required: z.boolean().optional(),
  /** Whoever fills it answers for the work: the owner of the section a run makes, unless the run names one. At most one role. */
  owner: z.boolean().optional(),
}).strict();

export type TemplateSubtask = z.infer<typeof templateSubtaskSchema>;
export type TemplateTask = z.infer<typeof templateTaskSchema>;
export type TemplateField = z.infer<typeof templateFieldSchema>;
export type TemplateAssignee = TemplateTask['assignee'];
export type TemplateKeyDate = z.infer<typeof templateKeyDateSchema>;
export type TemplateRole = z.infer<typeof templateRoleSchema>;

/** The role that answers for the work a template starts, if one does. */
export const ownerRoleOf = <T extends { key: string; owner?: boolean }>(roles: readonly T[] | null | undefined): T | null => (roles ?? []).find((role) => role.owner) ?? null;

/** Where a template lives: one project, or the whole workspace (any project). */
export type TemplateScope = 'project' | 'workspace';
export const TEMPLATE_SCOPES = ['project', 'workspace'] as const;
export const templateScope = (projectId: string | null | undefined): TemplateScope => (projectId ? 'project' : 'workspace');

const items = z.array(templateTaskSchema).min(1, 'Add at least one task').max(TEMPLATE_ITEMS_MAX, `A template holds ${TEMPLATE_ITEMS_MAX} tasks at most`);
const fields = z.array(templateFieldSchema).max(TEMPLATE_FIELDS_MAX, `A template has ${TEMPLATE_FIELDS_MAX} fill-in fields at most`);

const keyDates = z.array(templateKeyDateSchema).min(1, 'A template has at least one key date').max(TEMPLATE_KEY_DATES_MAX, `A template has ${TEMPLATE_KEY_DATES_MAX} key dates at most`);
const roles = z.array(templateRoleSchema).max(TEMPLATE_ROLES_MAX, `A template has ${TEMPLATE_ROLES_MAX} roles at most`);
const inputs = z.array(templateInputSchema).max(TEMPLATE_INPUTS_MAX, `A template has ${TEMPLATE_INPUTS_MAX} lead times at most`);
const guidance = z.string().max(TEMPLATE_GUIDANCE_MAX, `Guidance is ${TEMPLATE_GUIDANCE_MAX} characters at most`);
const templateName = z.string().trim().min(1, 'Name is required').max(TEMPLATE_NAME_MAX, `A name is ${TEMPLATE_NAME_MAX} characters at most`);
const templateDescription = z.string().trim().max(TEMPLATE_DESCRIPTION_MAX, `A description is ${TEMPLATE_DESCRIPTION_MAX} characters at most`);
const templateProject = z.string().regex(UUID, 'project_id must be a uuid').nullable();

/**
 * A whole template, its shape only: what create takes, what the schema
 * endpoint publishes, and what MCP tools show. templateIssues() holds the
 * rules that span fields (keys, anchors, roles, dependencies, fill-ins).
 */
export const templateDocumentSchema = z.object({
  name: templateName,
  description: templateDescription.default(''),
  /** The project it belongs to; null or left out: company-wide. */
  project_id: templateProject.default(null),
  /** How to fill it in and what to look at first, for a person or an agent. */
  guidance: guidance.optional(),
  /** Named anchors; left out: one, { key: "start", label: "Start date" }. */
  key_dates: keyDates.optional(),
  roles: roles.optional(),
  /** Lead times a run fills in, which date rules add or take off. */
  inputs: inputs.optional(),
  /** Where a date that lands on a day off goes; null or left out: the project's setting, else the workspace's. */
  day_off: dayOffSchema.nullable().optional(),
  fields: fields.default([]),
  items,
}).strict();
export type TemplateDocumentInput = z.input<typeof templateDocumentSchema>;
export type TemplateDocument = z.infer<typeof templateDocumentSchema>;

/** A change, its shape only: send only what changes; arrays are replaced whole. */
export const templatePatchSchema = z.object({
  name: templateName.optional(),
  description: templateDescription.optional(),
  project_id: templateProject.optional(),
  guidance: guidance.optional(),
  key_dates: keyDates.optional(),
  roles: roles.optional(),
  inputs: inputs.optional(),
  day_off: dayOffSchema.nullable().optional(),
  fields: fields.optional(),
  items: items.optional(),
}).strict();
export type TemplatePatch = z.infer<typeof templatePatchSchema>;

/** The version a change was made on. A template changed since then is refused (409 template_changed) instead of overwritten. */
export const expectedVersionSchema = z.number().int().min(1).max(2_147_483_647);
/** Restoring an earlier version. */
export const restoreTemplateVersionSchema = z.object({ expected_version: expectedVersionSchema.optional() }).strict();

/** The template rules beyond the shape, as zod issues (for the schemas below). */
function contentIssues(value: Record<string, unknown>, ctx: z.RefinementCtx) {
  for (const issue of templateIssues(value)) ctx.addIssue({ code: 'custom', path: issue.segments, message: issue.message });
}

export const createTaskTemplateSchema = templateDocumentSchema.superRefine(contentIssues);
export type CreateTaskTemplateInput = z.infer<typeof createTaskTemplateSchema>;

/**
 * A change: send only what changes. fields, items, key_dates and roles are
 * replaced whole (send fields with items when the fill-ins change). The
 * server checks the change against the template it changes.
 */
export const updateTaskTemplateSchema = templatePatchSchema
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'Send at least one field to change');
export type UpdateTaskTemplateInput = z.infer<typeof updateTaskTemplateSchema>;

const date = calendarDate;

/** The section a run makes: its name and owner (one at most). */
export const runProjectSectionSchema = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  /** The member a role maps to owns it. */
  owner_role: z.string().regex(TEMPLATE_FIELD_KEY, 'owner_role is a role key').optional(),
  owner_member_id: z.string().regex(UUID, 'owner_member_id must be a uuid').optional(),
  owner_group_id: z.string().regex(UUID, 'owner_group_id must be a uuid').optional(),
}).strict();

export const runTaskTemplateSchema = z.object({
  /** Where the tasks go. Left out for a template locked to a project. */
  project_id: z.string().regex(UUID, 'project_id must be a uuid').optional(),
  /** Due dates count from here (default: today, in the runner's time zone). */
  start_date: date.optional(),
  /** A value for every fill-in field, by key. */
  values: z.record(z.string(), z.string().trim().max(TEMPLATE_VALUE_MAX, `A value is ${TEMPLATE_VALUE_MAX} characters at most`)).default({}),
  /** A date for each key date, by key: { "launch": "2027-03-01" }. "start" defaults to today (start_date sets it too). */
  key_dates: z.record(z.string(), date).optional(),
  /** A number for each lead time, by key: { "print_lead": 3 }, in its unit. Left out, or null: the template's default. */
  inputs: z.record(z.string(), z.number().nullable()).optional(),
  /** One member per role, by role key: a member id (a person or an agent), "runner" for whoever runs it, or null for nobody. */
  roles: z.record(z.string(), z.union([z.literal(RUNNER), z.string().regex(UUID, 'A role maps to a member id, "runner" or null'), z.null()])).optional(),
  /** Default false. true: the run makes a section named from the run, targeting the main key date, active, its tasks inside it. */
  create_initiative: z.boolean().optional(),
  /** An existing open section. Its dates and ownership stay untouched. */
  initiative_id: z.string().regex(UUID, 'initiative_id must be a uuid').optional(),
  initiative: runProjectSectionSchema.optional(),
  /** Steps that start another way: work already under way. Needs tasks.manage_all. */
  steps: z.array(z.object({
    step: itemKey,
    /** The day it was finished: the step starts done and what follows counts from that day. */
    finished_on: date.optional(),
    /** A date of its own, instead of the template's. */
    due_date: date.optional(),
    /** true: left out of this run. It starts in Trash and can be put back. */
    skipped: z.boolean().optional(),
  }).strict()).max(TEMPLATE_TASKS_MAX).optional(),
  /** false: nobody is told about their steps. Needs tasks.manage_all. */
  notify: z.boolean().optional(),
}).strict();
export type RunTaskTemplateInput = z.infer<typeof runTaskTemplateSchema>;
/** What a preview takes: the same, and a day to finish by, which it answers with the latest start. */
export const previewTaskTemplateSchema = runTaskTemplateSchema.extend({ finish_by: date.optional() }).strict();
export type PreviewTaskTemplateInput = z.infer<typeof previewTaskTemplateSchema>;

/** Steps a draft adds (whole tasks, as a template's items) and removes (item keys), relative to the template. */
export const TEMPLATE_DRAFT_EXTRA_MAX = 20;
export const TEMPLATE_DRAFT_NOTE_MAX = 2000;

/**
 * What draft_template_run takes: what a run takes, plus the steps it adds or
 * removes, who decides it (asked_to or asked_to_group; default the template's
 * owner, else the project's manager), when the approval expires, a note on
 * why, and the proposer's own idempotency key.
 */
export const draftTemplateRunSchema = runTaskTemplateSchema.omit({ steps: true, notify: true }).extend({
  extra_steps: z.array(templateTaskSchema).max(TEMPLATE_DRAFT_EXTRA_MAX, `A draft adds ${TEMPLATE_DRAFT_EXTRA_MAX} steps at most`).optional(),
  removed_steps: z.array(itemKey).max(TEMPLATE_ITEMS_MAX).optional(),
  note: z.string().trim().max(TEMPLATE_DRAFT_NOTE_MAX, `A note is ${TEMPLATE_DRAFT_NOTE_MAX} characters at most`).optional(),
  asked_to: z.string().regex(UUID, 'asked_to must be a team member id').optional(),
  asked_to_group: z.string().regex(UUID, 'asked_to_group must be a group id').optional(),
  expires_at: z.iso.datetime({ offset: true, message: 'expires_at must be an ISO 8601 time' }).optional(),
  idempotency_key: z.string().trim().min(1).max(255).regex(/^[!-~]+$/, 'idempotency_key is visible ASCII characters').optional(),
}).strict();
export type DraftTemplateRunInput = z.infer<typeof draftTemplateRunSchema>;

/** What a reflow takes: the key dates that change, the hand-changed tasks to move anyway, and whether to write. */
export const reflowTemplateRunSchema = z.object({
  preview_token: z.string().regex(/^[0-9a-f]{64}$/).optional(),
  key_dates: z.record(z.string(), date).refine((value) => Object.keys(value).length > 0, 'Send at least one key date'),
  include_task_ids: z.array(z.string().regex(UUID, 'include_task_ids holds task ids')).max(TEMPLATE_TASKS_MAX).optional(),
  dry_run: z.boolean().optional(),
  /** Move the tasks the caller may edit even when others would have to move too. Left out: refused (403 cannot_edit_steps). */
  allow_partial: z.boolean().optional(),
  /** Why it gets later. Needed when any task moves later. */
  delay: delayInputSchema.optional(),
}).strict();
export type ReflowTemplateRunInput = z.infer<typeof reflowTemplateRunSchema>;

/** A decision on a draft: an optional note for the proposer. */
export const decideTemplateDraftSchema = z.object({
  note: z.string().trim().min(1).max(TEMPLATE_DRAFT_NOTE_MAX).optional(),
}).strict();
export type DecideTemplateDraftInput = z.infer<typeof decideTemplateDraftSchema>;

export const TEMPLATE_DRAFT_STATUSES = ['pending', 'approved', 'rejected', 'expired'] as const;
export type TemplateDraftStatus = (typeof TEMPLATE_DRAFT_STATUSES)[number];

// ── Views ─────────────────────────────────────────────────────────────────

/** A template as the library lists it: everything but its tasks. */
export interface TaskTemplateSummary {
  id: string;
  name: string;
  description: string;
  /** The project it belongs to (shown and used only there), or null: company-wide. */
  project_id: string | null;
  project_name: string | null;
  /** The group it is listed in, or null. */
  group?: { id: string; name: string } | null;
  /**
   * The fields below are always sent by the server (2.0.46 on); optional in
   * this type only for screens and demo data built before them.
   * scope: project (project_id set) or workspace (company-wide).
   */
  scope?: TemplateScope;
  /** Whether the reader may change it (and move it to Trash). */
  can_edit?: boolean;
  key_dates?: TemplateKeyDate[];
  roles?: TemplateRole[];
  /** Its lead times, and what it does with a date on a day off (null: the project's or workspace's setting). */
  inputs?: TemplateInput[];
  day_off?: DayOff | null;
  fields: TemplateField[];
  /** Top-level tasks. */
  item_count: number;
  /** Every task a use creates, subtasks included. */
  task_count: number;
  version: number;
  run_count: number;
  last_run_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** One template with its tasks. */
export interface TaskTemplateView extends TaskTemplateSummary {
  /** Every task and subtask with its key. */
  items: TemplateTask[];
  created_by_name: string | null;
  /** The template's note for whoever fills it in (always sent by the server). */
  guidance?: string;
}

/** A template as the library lists it, from the full view. */
export function templateSummary(view: TaskTemplateView): TaskTemplateSummary {
  return {
    id: view.id, name: view.name, description: view.description, project_id: view.project_id, project_name: view.project_name,
    fields: view.fields, item_count: view.item_count, task_count: view.task_count, version: view.version, run_count: view.run_count,
    last_run_at: view.last_run_at, created_by: view.created_by, created_at: view.created_at, updated_at: view.updated_at,
    ...(view.group !== undefined ? { group: view.group } : {}),
    ...(view.scope !== undefined ? { scope: view.scope } : {}),
    ...(view.can_edit !== undefined ? { can_edit: view.can_edit } : {}),
    ...(view.key_dates !== undefined ? { key_dates: view.key_dates } : {}),
    ...(view.roles !== undefined ? { roles: view.roles } : {}),
    ...(view.inputs !== undefined ? { inputs: view.inputs } : {}),
    ...(view.day_off !== undefined ? { day_off: view.day_off } : {}),
  };
}

export type TemplateRunVia = 'app' | 'api' | 'mcp' | 'schedule';

/** One use of a template. */
export interface TaskTemplateRunView {
  /** Saved with the snapshot so later template edits cannot rename this run or its dates. */
  run_name?: string;
  schedule_dates?: { key: string; label: string; date: string; main: boolean }[];
  id: string;
  template_id: string;
  template_version: number;
  template_name: string;
  project_id: string;
  project_name: string | null;
  run_by: string | null;
  run_by_name: string | null;
  via: TemplateRunVia;
  schedule_id: string | null;
  start_date: string;
  values: Record<string, string>;
  task_ids: string[];
  created_at: string;
  /** Always sent by the server; optional only for screens and demo data built before them. */
  key_dates?: Record<string, string>;
  /** The number each lead time has in this run (null: left blank). */
  inputs?: Record<string, number | null>;
  /** The member each role was assigned to. */
  role_members?: Record<string, string>;
  /** The section the run made, or null. */
  initiative_id?: string | null;
  /** The draft a person approved to make it, or null (always sent by the server from 2.0.47). */
  draft_id?: string | null;
  /** Who drafted it (an agent, usually), or null. */
  drafted_by?: string | null;
  /** "Drafted by Atlas" for a run made from a draft, else null. */
  note?: string | null;
}

/** The section a run made, as the run answers it. */
export interface TemplateRunProjectSection {
  id: string;
  project_id: string;
  name: string;
  status: string;
  start_date: string | null;
  target_date: string | null;
  owner_member_id: string | null;
  owner_group_id: string | null;
}

/** One kept version of a template, as its history lists it. */
export interface TemplateVersionSummary {
  version: number;
  /** The version the template is at now. */
  current: boolean;
  name: string;
  item_count: number;
  task_count: number;
  saved_by: string | null;
  saved_by_name: string | null;
  saved_at: string;
}

/** One kept version with everything it held. */
export interface TemplateVersionView extends TemplateVersionSummary {
  description: string;
  guidance: string;
  project_id: string | null;
  scope: TemplateScope;
  key_dates: TemplateKeyDate[];
  roles: TemplateRole[];
  inputs: TemplateInput[];
  day_off: DayOff | null;
  fields: TemplateField[];
  items: TemplateTask[];
}

/** What a use answers: the run, the tasks it made (each subtask after its parent), and plain notes. */
export interface TaskTemplateRunResult<TTask = Record<string, unknown>> {
  run: TaskTemplateRunView;
  tasks: TTask[];
  /** Plain lines on anything left out ("Sam cannot open Acme, so ... is unassigned"). */
  notes: string[];
  /** The section the run made (null when it made none). Always sent by the server. */
  initiative?: TemplateRunProjectSection | null;
}

// ── Pure helpers ──────────────────────────────────────────────────────────

/** A planned task due before today. */
export interface TemplatePastDue {
  key: string | null;
  title: string;
  due_date: string;
}

/** The planned tasks (subtasks after their parent) due before today. */
export function pastDueOf(tasks: readonly { key?: string | null; title: string; due_date: string | null; subtasks?: readonly { key?: string | null; title: string; due_date: string | null }[] }[], today: string): TemplatePastDue[] {
  return tasks.flatMap((task) => [task, ...(task.subtasks ?? [])])
    .filter((task) => !!task.due_date && task.due_date < today)
    .map((task) => ({ key: task.key ?? null, title: task.title, due_date: task.due_date as string }));
}

/**
 * A run's dates that do not add up, said plainly before it runs:
 * key_dates_out_of_order when a key date falls before one listed ahead of it
 * ("Go-live, Nov 27, 2026, is before Kickoff, Nov 30, 2026"), and
 * due_before_dependency when a task would be due before a task it waits on.
 * Warnings only: the run still works, the dates are the person's call.
 */
export interface TemplateDateWarning {
  code: 'key_dates_out_of_order' | 'due_before_dependency';
  message: string;
  /** The key dates (out of order) or task keys (the task, then what it waits on) it is about. */
  keys: string[];
  /** Changing a run's dates only: the run had it before, at least this bad, so it does not stand in the way. */
  existing?: boolean;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Nov 27, 2026" from 2026-11-27, read as a calendar date (no time zone). */
export function calendarDateLabel(date: string): string {
  const [year, month, day] = date.split('-').map(Number);
  return MONTHS[month - 1] ? `${MONTHS[month - 1]} ${day}, ${year}` : date;
}

/** Key dates set out of the order the template lists them (each against the latest one before it). */
export function keyDateOrderWarnings(keyDateList: readonly TemplateKeyDate[], keyDates: Readonly<Record<string, string>>): TemplateDateWarning[] {
  const out: TemplateDateWarning[] = [];
  let latest: TemplateKeyDate | null = null;
  for (const keyDate of keyDateList) {
    const date = keyDates[keyDate.key];
    if (!date || !isCalendarDate(date)) continue;
    if (latest && date < keyDates[latest.key]) {
      out.push({
        code: 'key_dates_out_of_order',
        message: `${keyDate.label}, ${calendarDateLabel(date)}, is before ${latest.label}, ${calendarDateLabel(keyDates[latest.key])}`,
        keys: [keyDate.key, latest.key],
      });
    } else latest = keyDate;
  }
  return out;
}

/** Every date warning for a planned run (see TemplateDateWarning). */
export function runDateWarnings(
  tasks: readonly { key?: string | null; title: string; due_date: string | null; depends_on?: readonly string[] }[],
  keyDateList: readonly TemplateKeyDate[],
  keyDates: Readonly<Record<string, string>>,
): TemplateDateWarning[] {
  const byKey = new Map(tasks.filter((task) => task.key).map((task) => [task.key as string, task]));
  const late: TemplateDateWarning[] = [];
  for (const task of tasks) {
    if (!task.due_date) continue;
    for (const dependency of task.depends_on ?? []) {
      const waitsOn = byKey.get(dependency);
      if (!waitsOn?.due_date || waitsOn.due_date <= task.due_date) continue;
      late.push({
        code: 'due_before_dependency',
        message: `${task.title} is due ${calendarDateLabel(task.due_date)} but waits on ${waitsOn.title}, due ${calendarDateLabel(waitsOn.due_date)}`,
        keys: [task.key ?? '', dependency],
      });
    }
  }
  return [...keyDateOrderWarnings(keyDateList, keyDates), ...late];
}

/** Whole days from one date to another (negative when it is earlier). */
const daysFrom = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * Where a change of key dates takes the run's own section: its end follows
 * the main key date and its start the earliest one, each only while it still
 * is the old date. One set by hand never moves, so the other stays too when
 * following would put the end before the start (held says which).
 */
export function sectionMove(
  section: { start_date: string | null; target_date: string | null },
  from: Readonly<Record<string, string>>, to: Readonly<Record<string, string>>, mainKey: string,
): { from: string | null; to: string | null; follows: boolean; start_from: string | null; start_to: string | null; start_follows: boolean; held: 'target' | 'start' | null } {
  const earliest = (dates: Readonly<Record<string, string>>) => Object.values(dates).filter(Boolean).sort()[0] ?? null;
  const move = { from: from[mainKey] ?? null, to: to[mainKey] ?? null, start_from: earliest(from), start_to: earliest(to) };
  const follows = move.from !== move.to && section.target_date === move.from;
  const startFollows = move.start_from !== move.start_to && section.start_date === move.start_from;
  const end = follows ? move.to : section.target_date;
  const start = startFollows ? move.start_to : section.start_date;
  const held = !start || !end || start <= end ? null : follows && !startFollows ? 'target' : startFollows && !follows ? 'start' : null;
  return { ...move, follows: follows && held !== 'target', start_follows: startFollows && held !== 'start', held };
}

/**
 * Recheck the run's dependency rules after manual holds, edit permissions and
 * opt-ins. A conflict the run already had, or was made with, at least as bad,
 * is marked existing; only the others are the change's own doing.
 */
export function reflowDateWarnings(
  plan: readonly Pick<PlannedTask, 'key' | 'depends_on'>[],
  active: ReadonlyMap<string, { title: string; due_date: string | null }>,
  moved: readonly { item_key: string; to: string | null }[],
  keyDates: readonly TemplateKeyDate[],
  from: Readonly<Record<string, string>>,
  to: Readonly<Record<string, string>>,
  /** The run as it was made: its plan and key dates. */
  original?: { plan: readonly PlannedTask[]; keyDates: Readonly<Record<string, string>> },
): TemplateDateWarning[] {
  const daysApart = (warning: TemplateDateWarning, due: ReadonlyMap<string, string | null>, dates: Readonly<Record<string, string>>) => {
    const [first, second] = warning.keys.map((key) => (warning.code === 'due_before_dependency' ? due.get(key) : dates[key]) as string);
    return daysFrom(first, second);
  };
  const changes = new Map(moved.map(task => [task.item_key, task.to]));
  const check = (dates: Readonly<Record<string, string>>, after: boolean) => {
    const due = new Map<string, string | null>();
    const effective = plan.flatMap(({ key, depends_on }) => {
      const task = key && active.get(key);
      if (!key || !task) return [];
      const date = after && changes.has(key) ? changes.get(key)! : task.due_date;
      due.set(key, date);
      return [{ key, depends_on, title: task.title, due_date: date }];
    });
    return runDateWarnings(effective, keyDates, dates).map((warning) => ({ warning, days: daysApart(warning, due, dates) }));
  };
  const idOf = (warning: TemplateDateWarning) => `${warning.code}:${warning.keys.join('>')}`;
  const before = new Map(check(from, false).map(({ warning, days }) => [idOf(warning), days]));
  if (original) {
    const due = new Map(original.plan.map((task) => [task.key ?? '', task.due_date]));
    for (const warning of runDateWarnings(original.plan, keyDates, original.keyDates)) {
      before.set(idOf(warning), Math.max(before.get(idOf(warning)) ?? 0, daysApart(warning, due, original.keyDates)));
    }
  }
  return check(to, true).map(({ warning, days }) => ((before.get(idOf(warning)) ?? -1) >= days ? { ...warning, existing: true } : warning));
}

/** A step's dates: as the run planned them, as they are, or as new key dates plan them. */
export interface StepDates { due: string | null; start: string | null; /** Working days it takes, when its rule sets its start. */ work_days?: number }

/**
 * Where new key dates put one step of a live run. A step still on its planned
 * date is untouched. Its start moves by as many days as its due date, so the
 * task keeps its length; a step with only a start date moves by that. One
 * still taking its rule's working days keeps those instead, so its start
 * never lands on a day off.
 */
export function reflowStep(current: StepDates, planned: StepDates, next: StepDates, calendar: WorkingDays = MONDAY_TO_FRIDAY): { untouched: boolean; same: boolean; to: string | null; start_to: string | null } {
  const startOnly = !planned.due && !next.due;
  const untouched = current.due === planned.due && (!startOnly || current.start === planned.start);
  const same = next.due === planned.due && (!startOnly || next.start === planned.start);
  const counted = !!next.work_days && !!current.due && !!next.due && current.start === startFromWorkDays(current.due, next.work_days, calendar);
  const start = startOnly || counted ? next.start
    : !current.start ? (current.due || planned.due ? null : next.start)
      : current.due && next.due ? addDays(current.start, daysFrom(current.due, next.due))
        : next.start ?? current.start;
  return { untouched, same, to: next.due, start_to: start };
}

/** Every step's planned dates by its key, subtasks included. */
export function stepDatesByKey(plan: readonly PlannedTask[]): Map<string, StepDates> {
  return new Map(plan.flatMap((task) => [task, ...task.subtasks]).map((task) => [task.key as string, {
    due: task.due_date, start: task.start_date ?? null, ...(task.date_rule?.work_days ? { work_days: task.date_rule.work_days } : {}),
  }]));
}

/** The fill-ins a text uses, in order, each once. */
export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((match) => match[1]))];
}

/** Every fill-in the tasks use, titles and descriptions, subtasks included. */
export function usedPlaceholders(tasks: readonly (TemplateTask | TemplateSubtask)[]): Set<string> {
  const keys = new Set<string>();
  for (const task of tasks) {
    for (const key of [...placeholdersIn(task.title), ...placeholdersIn(task.description ?? '')]) keys.add(key);
    for (const subtask of ('subtasks' in task ? task.subtasks ?? [] : [])) {
      for (const key of [...placeholdersIn(subtask.title), ...placeholdersIn(subtask.description ?? '')]) keys.add(key);
    }
  }
  return keys;
}

/** A field's label from its key: client_name reads "Client name". */
export function labelForKey(key: string): string {
  const words = key.replace(/_+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A key from what a person typed: "Client name" reads client_name. Empty when nothing is left. */
export function keyFromLabel(label: string): string {
  return label
    .normalize('NFKD')
    .replace(/[^\x20-\x7e]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^[^a-z]+/, '')
    .replace(/_+$/g, '')
    .slice(0, 40)
    // The one word a key may not be (TEMPLATE_KEY).
    .replace(/^constructor$/, 'constructor_1');
}

/**
 * The fields a template asks for: the ones it has, in their order, then one
 * for each fill-in its tasks use that has none yet. A question no task uses
 * stays until someone removes it.
 */
export function syncFields(current: readonly TemplateField[], tasks: readonly TemplateTask[]): TemplateField[] {
  const known = new Set(current.map((field) => field.key));
  return [...current, ...[...usedPlaceholders(tasks)].filter((key) => !known.has(key)).map((key) => ({ key, label: labelForKey(key) }))];
}

/** A text with each declared fill-in replaced by its value. Anything else stays as written. */
export function fillIn(text: string, values: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER, (whole, key: string) => (Object.prototype.hasOwnProperty.call(values, key) ? values[key] : whole));
}

/** Every task a use creates, subtasks included. */
export function taskCount(tasks: readonly TemplateTask[]): number {
  return tasks.reduce((sum, task) => sum + 1 + (task.subtasks?.length ?? 0), 0);
}

/** A date (YYYY-MM-DD) plus whole days, on the calendar (no time zone shifts). */
export function addDays(start: string, days: number): string {
  const [y, m, d] = start.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d + days));
  return at.toISOString().slice(0, 10);
}

/** Whether a string is a real calendar date (YYYY-MM-DD). */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** "1 task", "Playbook, 6 tasks": what the template makes, in a few words. */
export function templateSizeLabel(count: { item_count: number; task_count: number }): string {
  if (count.task_count <= 1) return '1 task';
  if (count.item_count === 1) return `1 task, ${count.task_count - 1} subtask${count.task_count === 2 ? '' : 's'}`;
  return `Playbook, ${count.task_count} tasks`;
}

/**
 * "Due on the start date", "Due 3 days after start", "Due 2 days before
 * Launch date": a relative due date in words. anchor is the key date's
 * label (default "start").
 */
export function dueLabel(days: number | null, anchor?: string, label: 'Due' | 'Starts' = 'Due'): string {
  if (days === null) return label === 'Due' ? 'No due date' : 'No start date';
  const name = anchor ?? 'start';
  if (days === 0) return anchor ? `${label} on ${anchor}` : `${label} on the start date`;
  const count = Math.abs(days);
  return `${label} ${count} day${count === 1 ? '' : 's'} ${days > 0 ? 'after' : 'before'} ${name}`;
}

/** The fields a use left empty (a field with required false may be). */
export function missingValues(fieldsDeclared: readonly TemplateField[], values: Readonly<Record<string, string>>): TemplateField[] {
  return fieldsDeclared.filter((field) => field.required !== false && !(values[field.key] ?? '').trim());
}

/** The template's key dates: its own, or the one every template has ("start"). */
export function keyDatesOf(keyDates: readonly TemplateKeyDate[] | null | undefined): TemplateKeyDate[] {
  return keyDates && keyDates.length ? [...keyDates] : [{ ...DEFAULT_KEY_DATE }];
}

/** The key date a run's section targets: the one marked main, else the first. */
export function mainKeyDate(keyDates: readonly TemplateKeyDate[] | null | undefined): TemplateKeyDate {
  const list = keyDatesOf(keyDates);
  return list.find((keyDate) => keyDate.main) ?? list[0];
}

/**
 * Every task and subtask with a key: the ones given stay; the rest get one
 * from their place (t1, t2, t1.1), skipping any already taken. The same
 * items always get the same keys, so saving a template twice changes nothing.
 */
export function assignTemplateKeys(tasks: readonly TemplateTask[]): TemplateTask[] {
  const used = new Set<string>();
  for (const task of tasks) {
    if (task.key) used.add(task.key);
    for (const subtask of task.subtasks ?? []) if (subtask.key) used.add(subtask.key);
  }
  const fresh = (base: string) => {
    let key = base;
    for (let n = 2; used.has(key); n++) key = `${base}-${n}`;
    used.add(key);
    return key;
  };
  return tasks.map((task, i) => {
    const key = task.key ?? fresh(`t${i + 1}`);
    return {
      ...task,
      key,
      subtasks: (task.subtasks ?? []).map((subtask, j) => ({ ...subtask, key: subtask.key ?? fresh(`${key.slice(0, 56)}.${j + 1}`) })),
    };
  });
}

/** One task a use will create. */
export interface PlannedTask {
  /** The template item it comes from. */
  key?: string;
  title: string;
  description: string;
  priority: TemplatePriority;
  tags: string[];
  /** The member to assign, or null. */
  assignee_id: string | null;
  due_date: string | null;
  start_date?: string | null;
  start_in_days?: number | null;
  milestone?: boolean;
  buffer_days?: number;
  /** The key date its due date counts from, and the days from it. */
  anchor?: string | null;
  due_in_days?: number | null;
  /** What dates it instead, and how that worked out: moved off a day off, set by a limit, waiting on a step with no date. */
  date_rule?: DateRule;
  dated?: StepDate;
  /** The role it is assigned by, when it has one. */
  role?: string | null;
  /** Keys of the top-level tasks it waits on. */
  depends_on?: string[];
  subtasks: Omit<PlannedTask, 'subtasks'>[];
}

/** Everything a run's dates depend on besides its key dates. Left out: no lead times, Monday to Friday, dates stay where they land. */
export interface RunDates {
  inputs?: readonly TemplateInput[] | null;
  /** The run's lead times by key. */
  inputValues?: Readonly<Record<string, number | null>>;
  calendar?: WorkingDays | null;
  dayOff?: DayOff;
  /** Dates that hold whatever the rules say, and steps left out (planDates). */
  held?: ReadonlyMap<string, string>;
  skipped?: ReadonlySet<string>;
}

/** Whether any step counts from another one. */
export const hasDateRules = (tasks: readonly TemplateTask[]) => tasks.some((task) => !!task.date_rule || (task.subtasks ?? []).some((subtask) => !!subtask.date_rule));

/** When a step starts: its rule's working days before its due date, or its own days from its key date. Undefined: the template does not say. */
export function stepStart(
  task: Pick<TemplateSubtask, 'date_rule' | 'start_in_days'>, due: string | null, anchorDate: string | undefined,
  { calendar, dayOff }: { calendar: WorkingDays; dayOff: DayOff },
): string | null | undefined {
  if (task.date_rule?.work_days) return due && startFromWorkDays(due, task.date_rule.work_days, calendar);
  if (task.start_in_days == null || task.date_rule) return undefined;
  if (!anchorDate) return null;
  return lagDate(anchorDate, { calendar_days: task.start_in_days }, { calendar, dayOff })?.date ?? addDays(anchorDate, task.start_in_days);
}

/**
 * What a use creates: fill-ins replaced, due dates counted from their key
 * date (keyDates by key; startDate is the "start" one) or by their date rule,
 * a role mapped to a member assigning it (else the task's own assignee),
 * "runner" resolved to whoever uses it. The server creates exactly this; the
 * screens and the preview show it before anyone clicks.
 */
export function planRun(
  tasks: readonly TemplateTask[],
  input: {
    startDate?: string;
    keyDates?: Readonly<Record<string, string>>;
    /** The key date a task without an anchor counts from (default "start"). */
    defaultAnchor?: string;
    values: Readonly<Record<string, string>>;
    runnerId: string | null;
    /** The member each role maps to (null or missing: not mapped). */
    roleMembers?: Readonly<Record<string, string | null>>;
  } & RunDates,
): PlannedTask[] {
  const keyDates: Record<string, string> = { ...(input.startDate ? { start: input.startDate } : {}), ...(input.keyDates ?? {}) };
  const defaultAnchor = input.defaultAnchor ?? DEFAULT_KEY_DATE.key;
  const calendar = input.calendar ?? MONDAY_TO_FRIDAY;
  const dayOff = input.dayOff ?? 'keep';
  // A task without a key (never one that is saved) still needs its own date.
  const all = tasks.flatMap((task) => [task, ...(task.subtasks ?? [])]);
  const keys = new Map<TemplateSubtask, string>(all.map((task, i) => [task, task.key ?? `#${i}`]));
  const dates = planDates({
    steps: all.map((task) => ({ key: keys.get(task)!, date_rule: task.date_rule, anchor: task.anchor ?? defaultAnchor, due_in_days: task.due_in_days })),
    keyDates, inputs: input.inputs, values: input.inputValues, calendar, dayOff, held: input.held, skipped: input.skipped,
  });
  const one = (task: TemplateSubtask): Omit<PlannedTask, 'subtasks'> => {
    const rule = task.date_rule ?? null;
    const anchor = task.anchor ?? defaultAnchor;
    const days = rule ? null : task.due_in_days ?? null;
    const base = keyDates[anchor];
    const dated = dates.get(keys.get(task)!)!;
    const mapped = task.role ? input.roleMembers?.[task.role] ?? null : null;
    const own = task.assignee === RUNNER ? input.runnerId : task.assignee ?? null;
    const start = stepStart(task, dated.date, base, { calendar, dayOff });
    return {
      ...(task.key ? { key: task.key } : {}),
      title: fillIn(task.title, input.values).trim(),
      description: fillIn(task.description ?? '', input.values),
      priority: task.priority ?? 'medium',
      tags: [...new Set(task.tags ?? [])],
      assignee_id: mapped ?? own,
      // Past the last supported day it still shows where it would land, so plannedDateIssues can say so.
      due_date: dated.date ?? (days !== null && base && dated.out_of_range ? addDays(base, days) : null),
      ...(start === undefined ? {} : { start_date: start }),
      ...(task.start_in_days != null && !rule ? { start_in_days: task.start_in_days } : {}),
      ...(task.milestone !== undefined ? { milestone: task.milestone } : {}),
      ...(task.buffer_days !== undefined ? { buffer_days: task.buffer_days } : {}),
      anchor: rule || (days === null && task.start_in_days == null) ? null : anchor,
      due_in_days: days,
      ...(rule ? { date_rule: rule } : {}),
      ...(rule || dayOff !== 'keep' ? { dated } : {}),
      role: task.role ?? null,
    };
  };
  return tasks.map((task) => ({ ...one(task), depends_on: [...new Set(task.depends_on ?? [])], subtasks: (task.subtasks ?? []).map(one) }));
}

/** Validate the calculated days as well as the anchor. Even a legal offset can leave the supported calendar. */
export function plannedDateIssues(plan: PlannedTask[]) {
  const issues: TemplateIssue[] = [];
  function check(task: Omit<PlannedTask, 'subtasks'>, path: (string | number)[]) {
    let outside = false;
    for (const field of ['start_date', 'due_date'] as const) {
      const date = task[field];
      if (date && !isApiDate(date)) {
        outside = true;
        issues.push(templateIssue([...path, field], 'invalid_date', `${task.title} falls outside ${DATE_YEAR_MIN} to ${DATE_YEAR_MAX}`, 'Change the key date or offset.'));
      }
    }
    if (!outside && (task.dated?.out_of_range || (task.date_rule?.work_days && task.due_date && !task.start_date))) {
      issues.push(templateIssue([...path, 'date_rule'], 'invalid_date', `${task.title} falls outside ${DATE_YEAR_MIN} to ${DATE_YEAR_MAX}`, 'Change the key date, the lead time or how far the step counts.'));
    }
    if (task.start_date && task.due_date && task.start_date > task.due_date) {
      issues.push(templateIssue([...path, 'start_date'], 'invalid_date', `${task.title} starts after its due date`, 'Shorten the start offset.'));
    }
  }
  plan.forEach((task, i) => {
    check(task, ['items', i]);
    task.subtasks.forEach((child, j) => check(child, ['items', i, 'subtasks', j]));
  });
  return issues;
}

/** A run's lead times: each one's value (the run's, else the default, else null for blank), and what is wrong with what was sent. */
export function runInputs(inputs: readonly TemplateInput[] | null | undefined, given: Readonly<Record<string, number | null>> = {}): { values: Record<string, number | null>; errors: TemplateIssue[] } {
  const declared = inputs ?? [];
  const known = new Set(declared.map((input) => input.key));
  const errors: TemplateIssue[] = Object.keys(given).filter((key) => !known.has(key)).map((key) => templateIssue(['inputs', key], 'unknown_input', `"${key}" is not one of this template's lead times`,
    known.size ? `Use: ${[...known].join(', ')}.` : 'This template has no lead times.'));
  const values = inputValuesOf(declared, given);
  for (const input of declared) {
    const value = values[input.key];
    if (value === null) {
      if (input.required !== false) errors.push(templateIssue(['inputs', input.key], 'missing_inputs', `Set the ${input.label}.`, `Send inputs: { "${input.key}": <${input.unit ?? 'weeks'}> }.`));
      continue;
    }
    const wrong = inputValueError(input, value);
    if (wrong) errors.push(templateIssue(['inputs', input.key], 'invalid_value', wrong, `Send a number of ${input.unit ?? 'weeks'}, 0 or more.`));
  }
  return { values, errors };
}

/** What a run's dates depend on: the template's lead times and setting, what the run fills in, and its project's working days. */
export function runDatesOf(
  template: { inputs?: readonly TemplateInput[] | null; day_off?: DayOff | null; items: readonly TemplateTask[] },
  given: Readonly<Record<string, number | null>> | undefined,
  calendar: (WorkingDays & { day_off?: DayOff | null }) | null | undefined,
) {
  const inputs = [...(template.inputs ?? [])];
  const { values, errors } = runInputs(inputs, given);
  return {
    errors,
    dates: { inputs, inputValues: values, calendar: calendar ?? MONDAY_TO_FRIDAY, dayOff: dayOffFor({ template: template.day_off, project: calendar?.day_off, hasRules: hasDateRules(template.items) }) },
  };
}

/** Something about a run's dates worth saying before it runs. Never a problem: nothing has to change. */
export interface TemplateDateNote {
  /** A key date is a day off (it stays as entered); a step's date is one (it stays); a lead time is blank, so counts as 0; a step has no date yet; a step starts before the run does, or before today. */
  code: 'key_date_day_off' | 'step_day_off' | 'blank_lead_time' | 'no_date_yet' | 'starts_before_run' | 'starts_in_past';
  message: string;
  /** The key date, or the steps, it is about. */
  keys: string[];
}

const weekdayIndex = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const quoted = (titles: readonly string[]) => titles.length > 3 ? `${titles.slice(0, 3).map((title) => `"${title}"`).join(', ')} and ${titles.length - 3} more`
  : titles.map((title) => `"${title}"`).join(titles.length === 2 ? ' and ' : ', ');

export function runDateNotes(plan: readonly PlannedTask[], keyDateList: readonly TemplateKeyDate[], keyDates: Readonly<Record<string, string>>, dates: RunDates, today?: string): TemplateDateNote[] {
  const steps = plan.flatMap((task) => [task, ...task.subtasks]);
  // A template that dates nothing by working days says nothing about them.
  if (!steps.some((step) => step.dated)) return [];
  const notes: TemplateDateNote[] = [];
  const work = workCalendar(dates.calendar ?? MONDAY_TO_FRIDAY);
  const off = (date: string) => (new Set((dates.calendar ?? MONDAY_TO_FRIDAY).weekdays).has(weekdayIndex(date)) ? 'a holiday' : `a ${DAYS[weekdayIndex(date)]}`);
  for (const keyDate of keyDateList) {
    const date = keyDates[keyDate.key];
    if (date && isApiDate(date) && !work.isWorkday(date)) {
      notes.push({ code: 'key_date_day_off', message: `${keyDate.label}, ${calendarDateLabel(date)}, is ${off(date)}. It stays as you set it.`, keys: [keyDate.key] });
    }
  }
  for (const step of steps) {
    if (step.dated?.on_day_off && step.dated.date) {
      notes.push({ code: 'step_day_off', message: `"${step.title}" is due ${calendarDateLabel(step.dated.date)}, which is ${off(step.dated.date)}.`, keys: [step.key ?? ''] });
    }
  }
  for (const input of dates.inputs ?? []) {
    const using = steps.filter((step) => step.dated?.blank_inputs.includes(input.key));
    if (using.length) {
      notes.push({ code: 'blank_lead_time', message: `${input.label} is blank, so it counts as 0 for ${quoted(using.map((step) => step.title))}.`, keys: using.map((step) => step.key ?? '') });
    }
  }
  const begins = Object.values(keyDates).filter(isApiDate).sort()[0];
  for (const step of steps) {
    if (!step.date_rule?.work_days || !step.start_date) continue;
    const early = begins && step.start_date < begins ? 'starts_before_run' : today && step.start_date < today && step.due_date && step.due_date >= today ? 'starts_in_past' : null;
    if (early) {
      notes.push({ code: early, message: `"${step.title}" would start ${calendarDateLabel(step.start_date)}, before ${early === 'starts_in_past' ? 'today' : `the work does on ${calendarDateLabel(begins)}`}.`, keys: [step.key ?? ''] });
    }
  }
  const titles = new Map(steps.map((step) => [step.key, step.title]));
  for (const step of steps) {
    if (!step.dated?.waiting_on.length) continue;
    const waits = quoted(step.dated.waiting_on.map((key) => titles.get(key) ?? key));
    notes.push({
      code: 'no_date_yet', keys: [step.key ?? '', ...step.dated.waiting_on],
      message: step.dated.date ? `"${step.title}" may move once ${waits} has a date.` : `"${step.title}" gets its date once ${waits} has one.`,
    });
  }
  return notes;
}

/**
 * The template without some of its steps. What waited on one no longer does;
 * what counted from one counts from what it counted from, with its own lag; a
 * limit on one goes (the same as skipping it in planDates).
 */
export function withoutSteps(tasks: readonly TemplateTask[], removed: ReadonlySet<string>, defaultAnchor: string): TemplateTask[] {
  if (!removed.size) return [...tasks];
  const byKey = new Map(tasks.map((task) => [task.key as string, task]));
  const sourceOf = (key: string): string => {
    const seen = new Set<string>();
    let at = key;
    while (removed.has(at) && byKey.has(at) && !seen.has(at)) {
      seen.add(at);
      const task = byKey.get(at)!;
      at = task.date_rule?.from ?? task.anchor ?? defaultAnchor;
    }
    return at;
  };
  const redate = <T extends TemplateSubtask>(task: T): T => (task.date_rule ? {
    ...task,
    date_rule: {
      ...task.date_rule,
      from: sourceOf(task.date_rule.from),
      ...(task.date_rule.not_before ? { not_before: task.date_rule.not_before.filter((limit) => !removed.has(limit.from)) } : {}),
    },
  } : task);
  return tasks.filter((task) => !removed.has(task.key as string)).map((task) => ({
    ...redate(task),
    ...(task.depends_on ? { depends_on: task.depends_on.filter((key) => !removed.has(key)) } : {}),
    subtasks: (task.subtasks ?? []).filter((subtask) => !removed.has(subtask.key as string)).map(redate),
  }));
}

// ── Template rules beyond the shape ──────────────────────────────────────

/** What went wrong, as a stable code an agent can branch on. */
export type TemplateIssueCode =
  // The shape
  | 'required' | 'unknown_property' | 'invalid_value' | 'out_of_range' | 'offset_out_of_range'
  // Across fields
  | 'duplicate_key' | 'unknown_anchor' | 'unknown_role' | 'unknown_dependency' | 'dependency_not_top_level'
  | 'dependency_cycle' | 'dependency_due_before'
  | 'date_rule_conflict' | 'lag_units_conflict' | 'unknown_date_source' | 'date_source_not_top_level' | 'ambiguous_date_source' | 'date_rule_cycle'
  | 'date_source_undated' | 'unknown_input' | 'input_unit_conflict' | 'undeclared_field' | 'too_many_tasks' | 'main_key_date' | 'choice_needs_options' | 'options_need_choice'
  // Checked against the workspace
  | 'project_not_found' | 'assignee_not_active' | 'member_not_active'
  // A run
  | 'project_required' | 'locked_to_project' | 'missing_values' | 'missing_inputs' | 'missing_key_date' | 'unknown_key_date' | 'invalid_date'
  | 'role_unmapped' | 'cannot_assign_others' | 'owner_not_found'
  // Drafts and reflow
  | 'unknown_step';

/** One error: where (a JSON path such as items[2].depends_on[0]), what and how to fix it. */
export interface TemplateIssue {
  path: string;
  code: TemplateIssueCode;
  message: string;
  hint: string;
  /** The path as segments, for code. */
  segments: (string | number)[];
  /** A dependency or date loop, as task keys: ["brief", "assets", "brief"]. */
  cycle?: string[];
  /** The fill-in field it is about (undeclared_field, missing_values). */
  field?: string;
  /** The member it is about (assignee_not_active). */
  member_id?: string;
  /** The project the template belongs to (locked_to_project). */
  project_id?: string;
}

/** items[2].subtasks[0].title from ['items', 2, 'subtasks', 0, 'title']. */
export function formatIssuePath(segments: readonly (string | number | symbol)[]): string {
  return segments.reduce<string>((path, segment) => (typeof segment === 'number'
    ? `${path}[${segment}]`
    : `${path}${path ? '.' : ''}${String(segment)}`), '');
}

export function templateIssue(segments: (string | number)[], code: TemplateIssueCode, message: string, hint: string, extra?: Partial<TemplateIssue>): TemplateIssue {
  return { path: formatIssuePath(segments), code, message, hint, segments, ...extra };
}

const SCHEMA_HINT = 'GET /api/v1/task-templates/schema lists every property and its rules.';
const PROPERTY_HINTS: Record<string, string> = {
  name: 'Give the template a name, 1 to 120 characters.',
  title: 'Give every task a title, 1 to 500 characters.',
  items: 'Send 1 to 50 tasks, each { title, ... }.',
  key: 'Use lowercase letters, numbers, dots, dashes and underscores, starting with a letter or number.',
  anchor: 'Use the key of one of key_dates.',
  role: 'Use the key of one of roles, or null.',
  assignee: 'Use "runner", a team member id, or null.',
  depends_on: 'List keys of other top-level tasks.',
  project_id: 'Use a project id, or null for a company-wide template.',
  priority: 'Use low, medium, high or urgent.',
  type: 'Use text, date, member or choice.',
  default_member_id: 'Use a team member id, or null.',
  from: 'Use the key of a top-level step or a key date.',
  weeks: 'Use a number of weeks from -520 to 520, two decimals at most: 2, 2.5 or -1.',
  days: 'Use whole working days from -3650 to 3650: negative is before.',
  calendar_days: 'Use whole calendar days from -3650 to 3650: negative is before.',
  work_days: 'Use whole working days from 1 to 365.',
  sign: 'Use 1 to add the lead time, -1 to take it off.',
  unit: 'Use weeks or days.',
  day_off: 'Use next, previous or keep, or null for the project\'s setting.',
};

/** zod's issues as template issues, each with its path and a fix. */
export function issuesFromZod(error: z.ZodError, prefix: (string | number)[] = []): TemplateIssue[] {
  const out: TemplateIssue[] = [];
  for (const issue of error.issues) {
    const segments = [...prefix, ...issue.path.map((segment) => (typeof segment === 'number' ? segment : String(segment)))];
    const last = [...segments].reverse().find((segment) => typeof segment === 'string') as string | undefined;
    if (issue.code === 'unrecognized_keys') {
      for (const key of issue.keys) {
        out.push(templateIssue([...segments, key], 'unknown_property', `${key} is not a property here`, `Remove it. ${SCHEMA_HINT}`));
      }
      continue;
    }
    if ((last === 'due_in_days' || last === 'start_in_days') && (issue.code === 'too_small' || issue.code === 'too_big')) {
      out.push(templateIssue(segments, 'offset_out_of_range', issue.message,
        `Use whole days from -${TEMPLATE_DUE_DAYS_MAX} to ${TEMPLATE_DUE_DAYS_MAX}: negative is before the key date, or null for no due date.`));
      continue;
    }
    const missing = issue.code === 'invalid_type' && /received undefined/.test(issue.message);
    const code: TemplateIssueCode = missing ? 'required' : issue.code === 'too_small' || issue.code === 'too_big' ? 'out_of_range' : 'invalid_value';
    out.push(templateIssue(segments, code, missing ? `${last ?? 'This'} is required` : issue.message, (last && PROPERTY_HINTS[last]) ?? SCHEMA_HINT));
  }
  return out;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rules read an unchecked document defensively
type Loose = any;
const list = (value: unknown): Loose[] => (Array.isArray(value) ? value : []);
const text = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/**
 * Every rule a template must keep beyond its shape, each error with its JSON
 * path and a plain fix: duplicate keys (fields, key dates, roles, tasks), an
 * anchor or role that is not declared, a dependency on a missing task, on a
 * subtask or in a loop, a fill-in with no field, a choice field without
 * options, two main key dates, more than 200 tasks. Reads an unchecked
 * document defensively, so shape errors and these come back together.
 * Tasks without a key are read with the keys assignTemplateKeys gives them.
 */
/**
 * What a template's dates say that may not be meant, as warnings that never
 * stop a save or a run (templateIssues are the errors):
 * dependency_due_before when a task counts from the same key date as a task
 * it waits on but is due before it ("Go-live checklist is due before a task
 * it waits on: Moodboard"). The dates are the person's call.
 */
export function templateWarnings(document: Loose): TemplateIssue[] {
  const warnings: TemplateIssue[] = [];
  if (!document || typeof document !== 'object') return warnings;
  const items: Loose[] = Array.isArray(document.items) ? document.items : [];
  const keyDates: Loose[] = Array.isArray(document.key_dates) ? document.key_dates : [];
  const anchorKeys = keyDates.map((keyDate) => text(keyDate?.key)).filter((key): key is string => !!key);
  const keyOf = (raw: Loose) => text(raw?.key);
  const anchorOf = (raw: Loose) => text(raw?.anchor) ?? anchorKeys[0] ?? null;
  const title = (raw: Loose, fallback: string) => text(raw?.title)?.trim() || fallback;
  items.forEach((item, i) => {
    const own = keyOf(item) ?? `task ${i + 1}`;
    (Array.isArray(item?.depends_on) ? item.depends_on : []).forEach((dependency: Loose, j: number) => {
      const key = text(dependency);
      const waitsOn = key ? items.find((other) => keyOf(other) === key) : undefined;
      if (!key || !waitsOn || key === own) return;
      const days = typeof item?.due_in_days === 'number' ? item.due_in_days : null;
      const theirs = typeof waitsOn?.due_in_days === 'number' ? waitsOn.due_in_days : null;
      if (days === null || theirs === null || anchorOf(item) !== anchorOf(waitsOn) || days >= theirs) return;
      const anchorLabel = text(keyDates.find((keyDate) => text(keyDate?.key) === anchorOf(item))?.label) ?? 'the key date';
      const when = (n: number) => (n === 0 ? `on ${anchorLabel}` : `${Math.abs(n)} ${Math.abs(n) === 1 ? 'day' : 'days'} ${n > 0 ? 'after' : 'before'} ${anchorLabel}`);
      warnings.push(templateIssue(['items', i, 'depends_on', j], 'dependency_due_before',
        `"${title(item, own)}" is due before a task it waits on: due ${when(days)}, while "${title(waitsOn, key)}" is due ${when(theirs)}`,
        `If that is not meant, make "${title(item, own)}" due ${theirs - days} ${theirs - days === 1 ? 'day' : 'days'} later, move "${title(waitsOn, key)}" earlier, or remove the dependency.`));
    });
  });
  // A step that counts from one without a date has none either, until that one is given one.
  const steps = [...items, ...items.flatMap((item) => list(item?.subtasks))];
  const undated = new Map(items.filter((item) => keyOf(item) && !item?.date_rule && typeof item?.due_in_days !== 'number').map((item) => [keyOf(item) as string, item]));
  steps.forEach((step) => {
    const source = undated.get(text(step?.date_rule?.from) ?? '');
    if (!source) return;
    const at = items.indexOf(step);
    const parent = at >= 0 ? at : items.findIndex((item) => list(item?.subtasks).includes(step));
    const path = at >= 0 ? ['items', at] : ['items', parent, 'subtasks', list(items[parent]?.subtasks).indexOf(step)];
    warnings.push(templateIssue([...path, 'date_rule', 'from'], 'date_source_undated',
      `"${title(step, 'This step')}" counts from "${title(source, 'a step')}", which has no due date`,
      `Give "${title(source, 'that step')}" a due date, or leave it: "${title(step, 'this step')}" gets its date when someone sets one.`));
  });
  return warnings;
}

/** Every loop in what counts on what, each once, as its keys in order (the first again at the end). */
function loopsIn(edges: ReadonlyMap<string, readonly string[]>): string[][] {
  const loops: string[][] = [];
  const state = new Map<string, 'open' | 'done'>();
  const reported = new Set<string>();
  const visit = (key: string, trail: string[]) => {
    state.set(key, 'open');
    for (const next of edges.get(key) ?? []) {
      if (state.get(next) === 'open') {
        const loop = [...trail.slice(trail.indexOf(next)), next];
        const id = [...loop.slice(0, -1)].sort().join('>');
        if (!reported.has(id)) {
          reported.add(id);
          loops.push(loop);
        }
      } else if (!state.has(next)) visit(next, [...trail, next]);
    }
    state.set(key, 'done');
  };
  for (const key of edges.keys()) if (!state.has(key)) visit(key, [key]);
  return loops;
}

export function templateIssues(document: Loose): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  if (!document || typeof document !== 'object') return issues;

  const duplicates = (entries: Loose[], name: string, what: string) => {
    const seen = new Set<string>();
    entries.forEach((entry, index) => {
      const key = text(entry?.key);
      if (!key) return;
      if (seen.has(key)) issues.push(templateIssue([name, index, 'key'], 'duplicate_key', `The ${what} key "${key}" is used twice`, `Give each ${what} its own key.`));
      seen.add(key);
    });
  };

  const fields = list(document.fields);
  duplicates(fields, 'fields', 'field');
  fields.forEach((field, index) => {
    const options = list(field?.options);
    if (field?.type === 'choice' && options.length === 0) {
      issues.push(templateIssue(['fields', index, 'options'], 'choice_needs_options', `The choice field "${text(field?.key) ?? index}" has no options`, 'Add options: ["Small", "Large"], or use type text.'));
    }
    if (field?.type !== 'choice' && field?.options !== undefined) {
      issues.push(templateIssue(['fields', index, 'options'], 'options_need_choice', 'Only a choice field has options', 'Set type to choice, or remove options.'));
    }
  });

  const keyDates: Loose[] = document.key_dates === undefined || document.key_dates === null ? [{ ...DEFAULT_KEY_DATE }] : list(document.key_dates);
  duplicates(keyDates, 'key_dates', 'key date');
  let mains = 0;
  keyDates.forEach((keyDate, index) => {
    if (keyDate?.main === true && ++mains > 1) {
      issues.push(templateIssue(['key_dates', index, 'main'], 'main_key_date', 'Only one key date can be the main one', 'Set main on one key date (the section targets it); remove it from the others.'));
    }
  });
  const anchorKeys = keyDates.map((keyDate) => text(keyDate?.key)).filter((key): key is string => !!key);

  const inputs = list(document.inputs);
  duplicates(inputs, 'inputs', 'lead time');
  const inputByKey = new Map(inputs.map((input) => [text(input?.key), input]));
  inputs.forEach((input, index) => {
    if (typeof input?.default !== 'number') return;
    const wrong = inputValueError({ label: text(input.label) ?? 'This lead time', unit: input.unit === 'days' ? 'days' : 'weeks' }, input.default);
    if (wrong) issues.push(templateIssue(['inputs', index, 'default'], 'invalid_value', wrong, 'Use a number, 0 or more, or null for no default.'));
  });

  const roles = list(document.roles);
  duplicates(roles, 'roles', 'role');
  const roleKeys = roles.map((role) => text(role?.key)).filter((key): key is string => !!key);
  const owners = roles.flatMap((role, i) => ((role as { owner?: unknown } | null)?.owner === true ? [i] : []));
  if (owners.length > 1) issues.push(templateIssue(['roles', owners[1], 'owner'], 'invalid_value', 'One role at most answers for the work', 'Set owner on one role.'));

  const items = list(document.items);
  // Keys as the server will store them, so a dependency on t2 reads as it will run.
  const keyed = assignTemplateKeys(items.map((item) => ({
    ...(item && typeof item === 'object' ? item : {}),
    key: text(item?.key) ?? undefined,
    subtasks: list(item?.subtasks).map((subtask) => ({ ...(subtask && typeof subtask === 'object' ? subtask : {}), key: text(subtask?.key) ?? undefined })),
  })) as TemplateTask[]);
  const seenKeys = new Map<string, string>();
  const topKeys = new Set(keyed.map((item) => item.key as string));
  const subtaskKeys = new Set(keyed.flatMap((item) => (item.subtasks ?? []).map((subtask) => subtask.key as string)));
  const declared = new Set(fields.map((field) => text(field?.key)).filter(Boolean));
  // What a rule or limit counts from: a top-level step or a key date, whose keys can only be told apart when they differ.
  const checkRule = (raw: Loose, own: string | null, path: (string | number)[]) => {
    const rule = raw.date_rule;
    for (const property of ['due_in_days', 'start_in_days', 'anchor'] as const) {
      if (raw[property] === undefined || raw[property] === null) continue;
      issues.push(templateIssue([...path, property], 'date_rule_conflict', `A step with a date_rule has no ${property}: the rule dates it`,
        property === 'start_in_days' ? 'Remove start_in_days; date_rule.work_days sets when it starts.' : `Remove ${property}, or remove date_rule.`));
    }
    const lags = [{ lag: rule, at: [...path, 'date_rule'] }, ...list(rule.not_before).map((lag, i) => ({ lag, at: [...path, 'date_rule', 'not_before', i] }))];
    for (const { lag, at } of lags) {
      const from = text(lag?.from);
      if (from) {
        const isStep = topKeys.has(from) || subtaskKeys.has(from);
        const isKeyDate = anchorKeys.includes(from);
        if (from === own) {
          issues.push(templateIssue([...at, 'from'], 'date_rule_cycle', `"${own}" counts from itself`, 'Count it from another step or a key date.', { cycle: [own, own] }));
        } else if (isStep && isKeyDate) {
          issues.push(templateIssue([...at, 'from'], 'ambiguous_date_source', `"${from}" is both a step and a key date`, 'Give the step or the key date another key, so it is clear which one this counts from.'));
        } else if (subtaskKeys.has(from)) {
          issues.push(templateIssue([...at, 'from'], 'date_source_not_top_level', `"${from}" is a subtask; steps count only from top-level steps or key dates`, 'Count from its parent task instead.'));
        } else if (!isStep && !isKeyDate) {
          issues.push(templateIssue([...at, 'from'], 'unknown_date_source', `No step or key date has the key "${from}"`,
            `Use the key of a top-level step or a key date (${[...anchorKeys, ...topKeys].filter((k) => k !== own).slice(0, 10).join(', ')}).`));
        }
      }
      if (lag?.calendar_days !== undefined && (lag?.weeks !== undefined || lag?.days !== undefined)) {
        issues.push(templateIssue([...at, 'calendar_days'], 'lag_units_conflict', 'Count in calendar days, or in weeks and working days, not both', 'Remove calendar_days, or remove weeks and days.'));
      }
      const inputKey = text(lag?.input?.key);
      if (!inputKey) continue;
      const input = inputByKey.get(inputKey);
      if (!input) {
        issues.push(templateIssue([...at, 'input', 'key'], 'unknown_input', `"${inputKey}" is not one of this template's lead times`,
          `${inputs.length ? `Use one of: ${[...inputByKey.keys()].filter(Boolean).join(', ')}. Or add` : 'Add'} { "key": "${inputKey}", "label": "${labelForKey(inputKey)}", "unit": "weeks" } to inputs.`));
      } else if (lag?.calendar_days !== undefined && input.unit !== 'days') {
        issues.push(templateIssue([...at, 'input', 'key'], 'input_unit_conflict', `${text(input.label) ?? inputKey} is in weeks, so it cannot be added to calendar days`, 'Give it the unit days, or count in weeks.'));
      }
    }
  };
  const checkTask = (raw: Loose, path: (string | number)[]) => {
    const key = text(raw?.key);
    if (key) {
      if (seenKeys.has(key)) {
        issues.push(templateIssue([...path, 'key'], 'duplicate_key', `The task key "${key}" is used twice (also at ${seenKeys.get(key)})`, 'Give every task and subtask its own key.'));
      } else seenKeys.set(key, formatIssuePath(path));
    }
    if (typeof raw?.start_in_days === 'number' && typeof raw.due_in_days === 'number' && raw.start_in_days > raw.due_in_days) {
      issues.push(templateIssue([...path, 'start_in_days'], 'invalid_date', 'The start falls after the due date', 'Start on or before the due date.'));
    }
    const anchor = text(raw?.anchor);
    if (anchor && anchorKeys.length && !anchorKeys.includes(anchor)) {
      issues.push(templateIssue([...path, 'anchor'], 'unknown_anchor', `"${anchor}" is not one of this template's key dates`,
        `Use one of: ${anchorKeys.join(', ')}. Or add { "key": "${anchor}", "label": "..." } to key_dates.`));
    }
    if (raw?.date_rule && typeof raw.date_rule === 'object') checkRule(raw, key, path);
    const role = text(raw?.role);
    if (role && !roleKeys.includes(role)) {
      issues.push(templateIssue([...path, 'role'], 'unknown_role', `"${role}" is not one of this template's roles`,
        roleKeys.length ? `Use one of: ${roleKeys.join(', ')}. Or add { "key": "${role}", "label": "..." } to roles.` : `Add { "key": "${role}", "label": "..." } to roles.`));
    }
    for (const property of ['title', 'description'] as const) {
      const value = text(raw?.[property]);
      if (!value) continue;
      for (const placeholder of placeholdersIn(value)) {
        if (!declared.has(placeholder)) {
          issues.push(templateIssue([...path, property], 'undeclared_field', `Declare a fill-in field for {${placeholder}}: it is used here, but no field declares it`,
            `Add { "key": "${placeholder}", "label": "${labelForKey(placeholder)}" } to fields, or remove {${placeholder}}.`, { field: placeholder }));
        }
      }
    }
  };
  items.forEach((item, i) => {
    checkTask(item, ['items', i]);
    list(item?.subtasks).forEach((subtask, j) => checkTask(subtask, ['items', i, 'subtasks', j]));
  });

  // Dependencies: top-level tasks only, every one declared, no loops.
  const edges = new Map<string, string[]>();
  items.forEach((item, i) => {
    const own = keyed[i].key as string;
    const valid: string[] = [];
    list(item?.depends_on).forEach((dependency, j) => {
      const key = text(dependency);
      if (!key) return;
      const path = ['items', i, 'depends_on', j];
      if (key === own) {
        issues.push(templateIssue(path, 'dependency_cycle', `"${own}" waits on itself`, 'Remove it from its own depends_on.', { cycle: [own, own] }));
      } else if (topKeys.has(key)) {
        valid.push(key);
      } else if (subtaskKeys.has(key)) {
        issues.push(templateIssue(path, 'dependency_not_top_level', `"${key}" is a subtask; tasks wait only on top-level tasks`, 'Depend on its parent task instead.'));
      } else {
        issues.push(templateIssue(path, 'unknown_dependency', `No task has the key "${key}"`,
          `Use the key of another top-level task (${[...topKeys].filter((k) => k !== own).slice(0, 10).join(', ') || 'there are none'}); give that task a key first if it has none.`));
      }
    });
    // A key used twice (refused above) keeps both tasks' dependencies, so a loop through either shows.
    edges.set(own, [...new Set([...(edges.get(own) ?? []), ...valid])]);
  });
  for (const cycle of loopsIn(edges)) {
    const at = keyed.findIndex((item) => item.key === cycle[0]);
    const dependencyIndex = list(items[at]?.depends_on).indexOf(cycle[1]);
    issues.push(templateIssue(['items', at, 'depends_on', ...(dependencyIndex >= 0 ? [dependencyIndex] : [])], 'dependency_cycle',
      `These tasks wait on each other in a loop: ${cycle.join(' waits on ')}`,
      `Remove one of these dependencies: ${cycle.slice(0, -1).map((k, n) => `${k} on ${cycle[n + 1]}`).join(', ')}.`, { cycle }));
  }

  // Dates: a step cannot count, even through a limit, from one that counts from it.
  const counts = new Map<string, string[]>();
  items.forEach((item, i) => {
    const own = keyed[i].key as string;
    const rule = item?.date_rule;
    const from = rule && typeof rule === 'object' ? [rule, ...list(rule.not_before)].map((lag: Loose) => text(lag?.from)) : [];
    counts.set(own, [...new Set([...(counts.get(own) ?? []), ...from.filter((key): key is string => !!key && key !== own && topKeys.has(key) && !anchorKeys.includes(key))])]);
  });
  for (const cycle of loopsIn(counts)) {
    const at = keyed.findIndex((item) => item.key === cycle[0]);
    const limit = items[at]?.date_rule?.from === cycle[1] ? -1 : list(items[at]?.date_rule?.not_before).findIndex((lag) => lag?.from === cycle[1]);
    issues.push(templateIssue(['items', at, 'date_rule', ...(limit >= 0 ? ['not_before', limit] : []), 'from'], 'date_rule_cycle',
      `These steps are dated from each other in a loop: ${cycle.join(' counts from ')}`,
      `Count one of them from a key date or a step outside the loop: ${[...new Set(cycle)].join(', ')}.`, { cycle }));
  }

  if (items.reduce((sum, item) => sum + 1 + list(item?.subtasks).length, 0) > TEMPLATE_TASKS_MAX) {
    issues.push(templateIssue(['items'], 'too_many_tasks', `A template makes ${TEMPLATE_TASKS_MAX} tasks at most, subtasks included`, 'Split it into two templates, or fold subtasks into their task.'));
  }
  return issues;
}

/**
 * The template's JSON Schema (draft 2020-12), from the same zod schema the
 * server checks with: what create takes, and each part an agent needs.
 */
export function templateJsonSchemas(): Record<string, unknown> {
  const json = (schema: z.ZodType) => {
    const out = z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
    return out;
  };
  return {
    template: json(templateDocumentSchema),
    update: json(templatePatchSchema.extend({ expected_version: expectedVersionSchema.optional() })),
    run: json(runTaskTemplateSchema),
  };
}
