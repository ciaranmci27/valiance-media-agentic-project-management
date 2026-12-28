import { TEMPLATE_SCHEMA_VERSION, templateJsonSchemas, type TemplateDocumentInput, type TemplateIssueCode } from '@/lib/task-templates';

/**
 * What GET /api/v1/task-templates/schema answers: the JSON template as JSON
 * Schema (from the zod schema the server checks with), the error codes and
 * a worked example. docs/agents/templates.md walks through the same example.
 */

/** Every error code validate, create, update, preview and run answer with, in plain words. */
export const TEMPLATE_ERROR_CODES: Record<TemplateIssueCode, string> = {
  required: 'A property the template needs is missing.',
  unknown_property: 'A property the schema does not have. Remove it.',
  invalid_value: 'A value of the wrong type or form.',
  out_of_range: 'A list or text too long or too short.',
  offset_out_of_range: `A start or due offset is more than 3650 days from its key date.`,
  duplicate_key: 'Two fields, key dates, roles or tasks share a key.',
  unknown_anchor: 'A task counts from a key date the template does not declare.',
  unknown_role: 'A task (or the run, or the section owner) names a role the template does not declare.',
  unknown_dependency: 'depends_on names a key no top-level task has.',
  dependency_not_top_level: 'depends_on names a subtask; tasks wait only on top-level tasks.',
  dependency_cycle: 'Tasks wait on each other in a loop; the error lists the loop in cycle.',
  dependency_due_before: 'A warning, never an error: a task counts from the same key date as a task it waits on but is due before it.',
  date_rule_conflict: 'A task has a date_rule and also due_in_days, start_in_days or anchor. The rule dates it alone.',
  lag_units_conflict: 'calendar_days together with weeks or days in one rule or limit.',
  unknown_date_source: 'A date rule or limit counts from a key no top-level task or key date has.',
  date_source_not_top_level: 'A date rule or limit counts from a subtask; steps count only from top-level tasks and key dates.',
  ambiguous_date_source: 'A date rule counts from a key that is both a task and a key date. Give one of them another key.',
  date_rule_cycle: 'Tasks are dated from each other in a loop, limits included; the error lists the loop in cycle.',
  date_source_undated: 'A warning, never an error: a task counts from one with no due date, so it has none until that one gets one.',
  unknown_input: 'A date rule or a run names a lead time the template does not declare.',
  input_unit_conflict: 'A lead time in weeks added to calendar_days. Give it the unit days.',
  undeclared_field: 'A {key} in a title or description has no field.',
  too_many_tasks: 'More than 200 tasks, subtasks included.',
  main_key_date: 'More than one key date is marked main.',
  choice_needs_options: 'A choice field has no options.',
  options_need_choice: 'options on a field that is not a choice.',
  project_not_found: 'project_id is not a live project the caller can open.',
  assignee_not_active: 'A named assignee is not an active team member.',
  member_not_active: 'A role default, role mapping or member field is not an active team member.',
  project_required: 'A run of a company-wide template needs project_id.',
  locked_to_project: "A run of a project's template named another project.",
  missing_values: 'A required fill-in field has no value.',
  missing_inputs: 'A required lead time has no value and no default.',
  missing_key_date: 'A key date has no date (only "start" defaults to today).',
  unknown_key_date: 'A date for a key date the template does not declare.',
  invalid_date: 'A date that is not a real calendar date.',
  role_unmapped: 'A required role (or the section owner role) has nobody.',
  cannot_assign_others: 'The run maps a role to someone else, which needs tasks.manage_all (403).',
  owner_not_found: "The section's owner is not an active member or a live group.",
  unknown_step: "removed_steps names a step the template does not have, or include_task_ids names a task the run did not make.",
};

/** The worked example: a product launch planned back from its launch date. */
export const PRODUCT_LAUNCH_EXAMPLE: TemplateDocumentInput = {
  name: 'Product launch',
  description: 'Everything a launch needs, planned back from the launch date.',
  project_id: null,
  guidance: 'Set the launch date from the release plan. The copywriter writes the announcement; the reviewer checks it before it goes out.',
  key_dates: [
    { key: 'kickoff', label: 'Kickoff' },
    { key: 'launch', label: 'Launch date', main: true },
  ],
  roles: [
    { key: 'designer', label: 'Designer', required: true },
    { key: 'copywriter', label: 'Copywriter' },
    { key: 'reviewer', label: 'Reviewer', default_member_id: null },
  ],
  fields: [
    { key: 'product', label: 'Product' },
    { key: 'tier', label: 'Launch tier', type: 'choice', options: ['Small', 'Major'] },
  ],
  items: [
    { key: 'brief', title: 'Write the {product} launch brief', assignee: 'runner', anchor: 'kickoff', due_in_days: 2 },
    {
      key: 'assets', title: 'Design the {product} launch assets', role: 'designer', anchor: 'launch', due_in_days: -14, depends_on: ['brief'],
      subtasks: [{ key: 'assets.social', title: 'Social cards for {product}', role: 'designer', anchor: 'launch', due_in_days: -12 }],
    },
    { key: 'copy', title: 'Write the {product} announcement ({tier} launch)', role: 'copywriter', anchor: 'launch', due_in_days: -7, depends_on: ['brief'] },
    { key: 'review', title: 'Review the {product} announcement', role: 'reviewer', anchor: 'launch', due_in_days: -3, depends_on: ['copy', 'assets'] },
    { key: 'ship', title: 'Launch {product}', priority: 'urgent', assignee: 'runner', anchor: 'launch', due_in_days: 0, depends_on: ['review'] },
    { key: 'retro', title: 'Review how the {product} launch went', anchor: 'launch', due_in_days: 14, depends_on: ['ship'] },
  ],
};

/** A second example: steps dated from each other, with a lead time and a limit. */
export const CRAFT_FAIR_EXAMPLE: TemplateDocumentInput = {
  name: 'Craft fair stand',
  description: 'A stand at a craft fair, dated step by step from the day the design starts.',
  inputs: [{ key: 'print_lead', label: 'Print lead time', unit: 'weeks', default: 3 }],
  day_off: 'next',
  items: [
    { key: 'proof', title: 'Approve the print proof', anchor: 'start', due_in_days: 10 },
    { key: 'venue', title: 'Confirm the venue', anchor: 'start', due_in_days: 5 },
    {
      key: 'delivery', title: 'Prints delivered', depends_on: ['proof'],
      date_rule: { from: 'proof', days: 1, input: { key: 'print_lead', sign: 1 }, not_before: [{ from: 'venue', weeks: 1 }] },
    },
    { key: 'courier', title: 'Book the courier', date_rule: { from: 'delivery', weeks: -1 } },
    { key: 'stand', title: 'Build the stand', depends_on: ['delivery'], date_rule: { from: 'delivery', days: 5, work_days: 3 } },
  ],
};

export function templateSchemaDocument() {
  return {
    schema_version: TEMPLATE_SCHEMA_VERSION,
    ...templateJsonSchemas(),
    rules: [
      'Every task and subtask has a key; the server gives t1, t2, t1.1 ... to any without one. Set your own keys for tasks others depend on.',
      'start_in_days counts from the same anchor as due_in_days. Either can be omitted. When both are present, start must be on or before due. milestone is a boolean and buffer_days is a whole number from 0 to 365.',
      'due_in_days counts from the task\'s anchor (a key date key; default the first key date). Negative is before it; null is no due date.',
      'date_rule dates a task from another top-level task or a key date, in place of anchor, start_in_days and due_in_days. The template\'s weeks and a lead time in weeks are added first and move on the calendar (part weeks round down to whole days), then land on a working day; days are working days counted from there. Under one week in total, weeks become that part of a working week in working days, rounded towards zero. No lag is the same date. calendar_days counts every day and never goes with weeks or days. Negative is before.',
      'not_before gives limits of the same form: the latest of the rule and its limits is the date. A rule can count back from a later task, so date_rule and depends_on are separate: waiting never sets a date, and a date never blocks.',
      'day_off says where a date that lands on a day off goes: next, previous or keep. A limit never moves back, and weeks never stay on a day off. Key dates stay as entered. Working days are the project\'s (schedule_calendar), Monday to Friday when it has none.',
      'depends_on lists keys of other top-level tasks; subtasks never depend. No loops.',
      'A task with a role is assigned to the member the run maps the role to (else its default member, else the task\'s own assignee).',
      'Every {key} in a title or description needs a field with that key.',
      'project_id set: the template belongs to that project; null: company-wide.',
      'Validate (POST /api/v1/task-templates/validate), then preview a run (POST /api/v1/task-templates/{id}/preview), then run.',
    ],
    error_codes: TEMPLATE_ERROR_CODES,
    example: PRODUCT_LAUNCH_EXAMPLE,
    date_rule_example: CRAFT_FAIR_EXAMPLE,
  };
}
