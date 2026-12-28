import type { AccessContext } from '@/lib/access-control';
import { canAccessProject, hasPermission } from '@/lib/access-control';
import type { RunRole, TemplateRunPreview } from '@/lib/api/task-templates';
import type { TemplateDraftDetail, TemplateDraftPreview, TemplateDraftView } from '@/lib/api/template-drafts';
import type { ReflowKept, ReflowResult, ReflowTask, ReflowWarning } from '@/lib/api/template-reflow';
import {
  assignTemplateKeys, issuesFromZod, keyDatesOf, keyFromLabel, mainKeyDate, missingValues, ownerRoleOf, plannedDateIssues, withoutSteps, RUNNER, runDatesOf, taskCount,
  templateDocumentSchema, templateIssues, type PlannedTask, type PreviewTaskTemplateInput, type RunTaskTemplateInput, type TaskTemplateSummary, type TaskTemplateView,
  type TemplateTask,
} from '@/lib/task-templates';
import type { ScheduleCalendar } from '@/lib/project-scheduling';
import type { DayOff } from '@/lib/template-dates';
import { planStart, startOutlook, type StepStart } from '@/lib/template-run';

/**
 * What the template screens share beyond the template rules themselves
 * (lib/task-templates): who may write where, the plain summaries a row
 * shows, the due date control's parts, keys from labels, and the demo's
 * stand-ins for the validate and preview routes (the same rules, run here).
 * Client-safe and pure.
 */

export type { TemplateRunPreview, RunRole, TemplateDraftDetail, TemplateDraftPreview, TemplateDraftView, ReflowKept, ReflowResult, ReflowTask, ReflowWarning };

/** One problem as the screens show it: the server's issue without its segments. */
export interface ScreenIssue {
  path: string;
  code: string;
  message: string;
  cycle?: string[];
}

// ── Who may write where (the server's canWriteTemplate, read from access) ─

/** May write a template in this scope: company-wide needs Manage templates; a project's, the project and Manage projects or Manage templates. */
export function canWriteTemplateIn(access: AccessContext | null | undefined, projectId: string | null): boolean {
  const manages = hasPermission(access, 'templates.manage');
  if (!projectId) return manages;
  return canAccessProject(access, projectId) && (manages || hasPermission(access, 'projects.manage'));
}

/** Whether Templates is a place for them: they use templates (Create tasks) or write them. */
export function canSeeTemplates(access: AccessContext | null | undefined): boolean {
  return hasPermission(access, 'tasks.create') || canWriteSomeTemplate(access);
}

/** Whether they hear how often a template was used and where: a guest never does (the server tells them neither). */
export const canSeeTemplateUse = (access: Pick<AccessContext, 'role'> | null | undefined): boolean => access?.role !== 'guest';

/** Whether they see what delays cost: View delays, View tasks, and never a guest (the server refuses the rest). */
export const canSeeDelayReport = (access: AccessContext | null | undefined): boolean =>
  canSeeTemplateUse(access) && hasPermission(access, 'delays.view') && (hasPermission(access, 'tasks.read') || hasPermission(access, 'tasks.manage_all'));

/** May write some template: company-wide, or a project's own. */
export function canWriteSomeTemplate(access: AccessContext | null | undefined): boolean {
  return hasPermission(access, 'templates.manage') || hasPermission(access, 'projects.manage');
}

/** Whether the reader may change this one: the server says (can_edit); older answers are read from access. */
export function canEditTemplate(access: AccessContext | null | undefined, template: Pick<TaskTemplateSummary, 'project_id' | 'can_edit'>): boolean {
  return template.can_edit ?? canWriteTemplateIn(access, template.project_id);
}

/** Where a date that lands on a day off goes, in words. */
export const DAY_OFF_LABEL: Record<DayOff, string> = {
  next: 'Move to the next working day', previous: 'Move to the working day before', keep: 'Leave it there',
};

// ── Plain summaries ───────────────────────────────────────────────────────

/** "Kickoff, Launch date (main)", or "Start date" for a template without its own. */
export function keyDatesSummary(template: Pick<TaskTemplateSummary, 'key_dates'>): string {
  const list = keyDatesOf(template.key_dates);
  const main = mainKeyDate(list).key;
  if (list.length === 1) return list[0].label;
  return list.map((keyDate) => (keyDate.key === main ? `${keyDate.label} (main)` : keyDate.label)).join(', ');
}

/** "Designer, Copywriter", or null without roles. */
export function rolesSummary(template: Pick<TaskTemplateSummary, 'roles'>): string | null {
  const roles = template.roles ?? [];
  return roles.length ? roles.map((role) => role.label).join(', ') : null;
}

// ── The due date control: a count, before or after, and a key date ────────

export type DueWhen = 'none' | 'on' | 'before' | 'after';

/** -3 reads { when: 'before', count: 3 }; null reads 'none'. */
export function duePartsOf(days: number | null | undefined): { when: DueWhen; count: number } {
  if (days === null || days === undefined) return { when: 'none', count: 1 };
  if (days === 0) return { when: 'on', count: 1 };
  return { when: days < 0 ? 'before' : 'after', count: Math.abs(days) };
}

/** The days from the key date that the parts mean. */
export function daysOfParts(when: DueWhen, count: number): number | null {
  if (when === 'none') return null;
  if (when === 'on') return 0;
  const n = Math.max(1, Math.round(Math.abs(count) || 1));
  return when === 'before' ? -n : n;
}

// ── Keys ──────────────────────────────────────────────────────────────────

/** A key from a label, not yet taken: "Launch date" reads launch_date, then launch_date_2. */
export function uniqueKey(label: string, taken: ReadonlySet<string>, fallback: string): string {
  const base = keyFromLabel(label) || fallback;
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base.slice(0, 36)}_${n}`;
  return key;
}

/** The next free task key: t1, t2, ... (stable once given, so a dependency on it survives reordering). */
export function freshItemKey(taken: ReadonlySet<string>): string {
  let n = 1;
  while (taken.has(`t${n}`)) n++;
  return `t${n}`;
}

// ── The demo's stand-ins for the routes ──────────────────────────────────

/** The template rules on a whole template, as validate checks them (without the workspace checks). */
export function localTemplateIssues(document: unknown): ScreenIssue[] {
  const shape = templateDocumentSchema.safeParse(document);
  const issues = [...(shape.success ? [] : issuesFromZod(shape.error)), ...templateIssues(document)];
  return issues.map(({ path, code, message, cycle }) => ({ path, code, message, ...(cycle ? { cycle } : {}) }));
}

/** How steps start, by key. One left out takes its subtasks with it. */
export function localStarts(items: readonly TemplateTask[], steps: RunTaskTemplateInput['steps']): Map<string, StepStart> {
  const starts = new Map((steps ?? []).map(({ step, ...start }): [string, StepStart] => [step, start]));
  for (const item of items) if (starts.get(item.key as string)?.skipped) for (const subtask of item.subtasks ?? []) starts.set(subtask.key as string, { skipped: true });
  return starts;
}

/**
 * A preview worked out here, for the demo (no server): the same plan the run
 * makes, with names from the team list, and the problems a run would refuse.
 */
export function localRunPreview(template: TaskTemplateView, input: PreviewTaskTemplateInput, context: {
  runnerId: string | null;
  today: string;
  projectName: string | null;
  /** The project's working days (none: Monday to Friday). */
  calendar?: ScheduleCalendar | null;
  sections?: readonly { id: string; name: string; project_id: string; status: string }[];
  nameOf: (memberId: string) => string | null;
}): TemplateRunPreview {
  const errors: ScreenIssue[] = [];
  const existing = input.initiative_id && context.sections?.find(section => section.id === input.initiative_id &&
    section.project_id === (template.project_id ?? input.project_id) && section.status !== 'done');
  if (input.initiative_id && (!existing || input.create_initiative)) {
    errors.push({ path: 'initiative_id', code: 'invalid_value', message: 'Choose one open section in this project.' });
  }
  const keyDateList = keyDatesOf(template.key_dates);
  const keyDates: Record<string, string> = {};
  for (const keyDate of keyDateList) {
    const given = input.key_dates?.[keyDate.key] ?? (keyDate.key === 'start' ? input.start_date : undefined);
    if (given) keyDates[keyDate.key] = given;
    else if (keyDate.key === 'start') keyDates.start = context.today;
    else errors.push({ path: `key_dates.${keyDate.key}`, code: 'missing_key_date', message: `Set the ${keyDate.label}` });
  }
  const values = Object.fromEntries(template.fields.map((field) => [field.key, (input.values?.[field.key] ?? '').trim()]));
  for (const field of missingValues(template.fields, values)) {
    errors.push({ path: `values.${field.key}`, code: 'missing_values', message: `Fill in ${field.label}.` });
  }
  const display = { ...values };
  for (const field of template.fields) {
    if (field.type === 'member' && values[field.key]) display[field.key] = context.nameOf(values[field.key]) ?? values[field.key];
  }
  const roleMembers: Record<string, string> = {};
  const roles: RunRole[] = (template.roles ?? []).map((role) => {
    const asked = input.roles && Object.prototype.hasOwnProperty.call(input.roles, role.key) ? input.roles[role.key] : undefined;
    const memberId = asked === undefined ? role.default_member_id ?? null : asked === RUNNER ? context.runnerId : asked;
    const source: RunRole['source'] = !memberId ? 'none' : asked === undefined ? 'default' : 'run';
    if (memberId) roleMembers[role.key] = memberId;
    else if (role.required) errors.push({ path: `roles.${role.key}`, code: 'role_unmapped', message: `${role.label} needs someone` });
    return { key: role.key, label: role.label, member_id: memberId, member_name: memberId ? context.nameOf(memberId) : null, source };
  });
  const { dates, errors: leadErrors } = runDatesOf(template, input.inputs, context.calendar);
  errors.push(...leadErrors);
  const asks = input.initiative ?? {};
  const ownerId = !input.create_initiative ? null : asks.owner_role ? roleMembers[asks.owner_role] ?? null : asks.owner_group_id ? null : asks.owner_member_id ?? roleMembers[ownerRoleOf(template.roles)?.key ?? ''] ?? context.runnerId;
  const starts = localStarts(template.items, input.steps);
  const started = planStart(template.items, keyDateList, { keyDates, values: display, runnerId: context.runnerId, roleMembers, ...dates, starts, owner: ownerId });
  const { plan } = started;
  errors.push(...plannedDateIssues(plan));
  const view = (task: Omit<PlannedTask, 'subtasks'>) => ({
    key: task.key ?? null, title: task.title, description: task.description, priority: task.priority, tags: task.tags,
    start_date: task.start_date ?? null, start_in_days: task.start_in_days ?? null,
    milestone: task.milestone ?? false, buffer_days: task.buffer_days ?? 0,
    due_date: task.due_date, anchor: task.anchor ?? null, due_in_days: task.due_in_days ?? null, date_rule: task.date_rule ?? null, dated: task.dated ?? null, role: task.role ?? null,
    assignee_id: task.assignee_id, assignee_name: task.assignee_id ? context.nameOf(task.assignee_id) : null, starts: starts.get(task.key as string) ?? null,
  });
  const tasks = plan.map((task) => ({ ...view(task), depends_on: task.depends_on ?? [], subtasks: task.subtasks.map(view) }));
  const mainKey = mainKeyDate(keyDateList).key;
  let initiative: TemplateRunPreview['initiative'] = null;
  if (input.create_initiative) {
    const shown = Object.values(display).filter(Boolean);
    const target = keyDates[mainKey] ?? null;
    initiative = {
      name: (asks.name ?? (shown.length ? `${template.name}: ${shown.join(', ')}` : `${template.name}${target ? ` (${target})` : ''}`)).slice(0, 120),
      status: 'active',
      start_date: Object.values(keyDates).sort()[0] ?? null,
      target_date: started.target,
      owner: ownerId ? { kind: 'member', id: ownerId, name: context.nameOf(ownerId) } : null,
    };
  }
  return {
    ok: errors.length === 0,
    errors: errors.map((issue) => ({ ...issue, hint: '' })) as TemplateRunPreview['errors'],
    template: { id: template.id, name: template.name, version: template.version, guidance: template.guidance ?? '' },
    project: input.project_id || template.project_id ? { id: (template.project_id ?? input.project_id) as string, name: context.projectName ?? 'Project' } : null,
    key_dates: keyDates,
    main_key_date: mainKey,
    roles,
    values: display,
    inputs: dates.inputValues,
    day_off: dates.dayOff,
    tasks,
    dependencies: tasks.flatMap((task) => task.depends_on.map((waitsOn) => ({ task: task.key as string, waits_on: waitsOn }))),
    existing_initiative: existing ? { id: existing.id, name: existing.name } : null,
    initiative,
    task_count: taskCount(template.items),
    notes: [],
    ...startOutlook(started, { items: template.items, keyDateList, keyDates, dates, starts, today: context.today, finishBy: input.finish_by }),
  };
}

/** What moving a template to one project stops: the schedules whose projects the person can open (the first 20), how many in all, and how many are out of sight. */
export interface StoppedSchedules {
  total: number;
  hidden: number;
  schedules: { id: string; project_id: string; project_name: string | null; repeats_label: string; next_on: string | null }[];
}

/** "Its schedules in Seasonal and 2 projects you cannot open stop: a template in one project makes tasks only there." */
export function stoppedSchedulesText(stops: StoppedSchedules): string {
  const names = [...new Set(stops.schedules.map((schedule) => schedule.project_name ?? 'another project'))];
  const more = names.length > 3 ? `${names.length - 3} more projects` : stops.total - stops.hidden > stops.schedules.length ? 'more projects' : null;
  const where = [...names.slice(0, 3), ...(more ? [more] : []), ...(stops.hidden ? ['projects you cannot open'] : [])];
  const list = where.length > 1 ? `${where.slice(0, -1).join(', ')} and ${where[where.length - 1]}` : where[0];
  return `${stops.total === 1 ? 'Its schedule' : `Its ${stops.total} schedules`} in ${list} will stop: a template that lives in one project makes tasks only there. Whoever set ${stops.total === 1 ? 'it' : 'them'} up is told.`;
}

/** Live schedules a save would leave without something every run needs, or with a value the template no longer takes. */
export interface SchedulesAtRisk {
  total: number;
  hidden: number;
  schedules: { id: string; project_id: string; project_name: string | null; repeats_label: string; next_on: string | null; problems: string[] }[];
}

/** "Its schedule in Seasonal cannot run after this: Set the Printer." One line per schedule, the ones out of sight counted. */
export function schedulesAtRiskLines(risk: SchedulesAtRisk): string[] {
  const { hidden } = risk;
  const more = risk.total - hidden - risk.schedules.length;
  return [
    ...risk.schedules.map((schedule) => `${schedule.project_name ?? 'Another project'}, ${schedule.repeats_label.charAt(0).toLowerCase()}${schedule.repeats_label.slice(1)}: ${schedule.problems.join(' ')}`),
    ...(more > 0 ? [`${more} more like ${risk.schedules.length === 1 ? 'it' : 'these'}.`] : []),
    ...(hidden > 0 ? [`${hidden} in ${hidden === 1 ? 'a project' : 'projects'} you cannot open.`] : []),
  ];
}

// ── Reviewing a draft (the demo's stand-in) ─────────────────────────────

/** A run's task: the step it came from and the date the template gave it. */
export interface RunTaskLink {
  task_id: string;
  item_key: string;
  planned_due_date: string | null;
  planned_start_date?: string | null;
}

/** A draft's steps on the template: its own left out, the draft's added at the end. */
function draftedItems(items: readonly TemplateTask[], removed: readonly string[], extra: readonly TemplateTask[], defaultAnchor: string): TemplateTask[] {
  return [...withoutSteps(assignTemplateKeys([...items]), new Set(removed), defaultAnchor), ...extra];
}

/**
 * A draft's preview worked out here, for the demo: the run preview of the
 * template with the draft's steps, each added one marked, the template's
 * steps it leaves out listed, and the template change since it was drafted.
 */
export function localDraftPreview(draft: TemplateDraftView, template: TaskTemplateView, context: Parameters<typeof localRunPreview>[2]): TemplateDraftPreview {
  const preview = localRunPreview({ ...template, items: draftedItems(template.items, draft.removed_steps, draft.extra_steps, keyDatesOf(template.key_dates)[0].key) }, {
    project_id: draft.project_id, key_dates: draft.key_dates, roles: draft.roles, values: draft.values, ...(draft.inputs ? { inputs: draft.inputs } : {}),
    initiative_id: draft.initiative_id, create_initiative: draft.create_initiative, ...(draft.initiative ? { initiative: draft.initiative } : {}),
  }, context);
  const added = new Set(draft.extra_steps.map((task) => task.key as string));
  const removed = new Set(draft.removed_steps);
  const removedTasks: TemplateDraftPreview['removed_tasks'] = [];
  for (const task of assignTemplateKeys([...template.items])) {
    if (removed.has(task.key as string)) removedTasks.push({ key: task.key as string, title: task.title, parent_key: null });
    for (const subtask of task.subtasks ?? []) {
      if (removed.has(subtask.key as string)) removedTasks.push({ key: subtask.key as string, title: subtask.title, parent_key: task.key as string });
    }
  }
  return {
    ...preview,
    tasks: preview.tasks.map((task) => ({ ...task, change: added.has(task.key as string) ? 'added' as const : null })),
    removed_tasks: removedTasks,
    template_changed_since: draft.template_changed && draft.current_template_version !== null
      ? { from_version: draft.template_version, to_version: draft.current_template_version } : null,
  };
}

/** A template title with the draft's fill-ins: "{product}" becomes its value (a removed step reads as it would have). */
export function filledTitle(title: string, values: Readonly<Record<string, string>>): string {
  return title.replace(/\{([a-z][a-z0-9_]*)\}/gi, (whole, key: string) => values[key] || whole);
}
