import { createRequire } from 'node:module';
import { z } from 'zod';
import { API_ENDPOINT_PERMISSIONS } from '../../src/lib/access-control';
import { PM_TOOLS } from '../../src/lib/mcp/tools';
import {
  createContactSchema, createGoalSchema, createInvoiceSchema, createLeadSchema, createProjectSchema, createTaskSchema, updateContactSchema, updateGoalSchema,
  updateInvoiceSchema, updateLeadSchema, updateProjectSchema, updateTaskSchema, upsertPortalSettingsSchema,
} from '../../src/lib/schemas';
import { createTimeEntrySchema, updateTimeEntrySchema } from '../../src/lib/schemas/time-entry';
import { deliverySchema } from '../../src/lib/schemas/projects';
import { createReminderSchema, updateReminderSchema } from '../../src/lib/api/reminders';
import { createProjectSectionSchema, updateProjectSectionSchema } from '../../src/lib/project-sections';
import { templateDocumentSchema, templatePatchSchema } from '../../src/lib/task-templates';
import type { Harness, Json } from './harness';

/**
 * What an agent sends is what is saved. For each record the app's screens
 * make and edit, every field its tools take is sent over MCP (which runs the
 * REST route) and the stored row is compared with what was sent. A field
 * that was sent must be stored, or named in the answer.
 *
 * A field left blank is fine and never fails: each record is also made with
 * only what its tool requires.
 *
 * Nothing here is typed by hand where a source exists: the fields come from
 * the tools' own inputs, and what the screens can save from the table's
 * columns and the shared schemas. A new column (or schema field) with no tool
 * for it fails until the tool takes it, or LEFT_OUT says why not.
 *
 *   npm run -s test:api-parity -- --area=saves
 */

type Row = Record<string, unknown>;
type Answer = Json & { ok?: boolean; status?: number };

/** What the server writes by itself. No screen has a field for these. */
const SERVER_COLUMNS: Record<string, string[]> = {
  any: ['id', 'created_at', 'updated_at', 'deleted_at', 'deleted_by', 'created_by', 'updated_by', 'archived_at', 'sort_order', 'principal_id', 'currency'],
  project: ['is_home', 'health_updated_at', 'status_before_archive', 'deployment_policy'],
  task: ['completed_at', 'created_via', 'created_by_key_id', 'created_note', 'source_task_suggestion_id', 'claimed_by', 'claimed_at', 'claim_expires_at', 'claim_assigned',
    'occurrences', 'last_occurred_at', 'baseline_start', 'baseline_due', 'delayed_since', 'template_run_id'],
  reminder: ['completed_at', 'completed_by', 'closed_by_task', 'notified_at', 'source'],
  'time entry': ['hourly_rate', 'billing_multiplier', 'billing_converted_at', 'raw_time_snapshot', 'submitted_at', 'approved_at', 'approved_by', 'compensation_rate', 'long_timer_notified_at'],
  'invoice draft': ['auto_generated', 'show_task_lines', 'tax_rate'],
  template: ['version', 'autosaved'],
};

/** What a person can save and the record's tools do not take, each with why. A field a tool takes, or that is gone, must leave this list. */
const LEFT_OUT: Record<string, Record<string, string>> = {
  project: {
    invoice_pdf_options: 'How an invoice looks, picked while looking at one. No API route takes it',
    sensitive_paths: 'What an agent may not merge on its own. A person sets it, never the agent it holds back',
  },
  task: {
    source_note: 'Not on any screen: an API caller says why it made the task',
    parent_task_id: 'set_task_parent moves a task',
  },
  reminder: { source_message_id: 'The Inbox sets it on a reminder made from an email' },
  section: { sort_order: 'The order people drag sections into' },
  'time entry': {
    member_id: 'An agent logs its own time, or its person\'s. Never anyone else\'s',
    segments: 'timer makes the pauses. A list written by hand could bill a break',
    approval_status: 'review_time_entries approves and rejects',
    rejection_reason: 'review_time_entries approves and rejects',
  },
  'invoice draft': {
    file_url: 'A PDF is uploaded in the app', file_name: 'A PDF is uploaded in the app', file_size: 'A PDF is uploaded in the app', mime_type: 'A PDF is uploaded in the app',
  },
  template: { group_id: 'set_template_group moves a template' },
  'portal settings': {
    token: 'It lets a client in, so it never passes through an agent',
    pin: 'It lets a client in, so it never passes through an agent',
    logo_url: 'A picture is uploaded in the app',
  },
};

/** What a tool takes that is not a value to find on the record, each with why. */
const NOT_COMPARED: Record<string, Record<string, string>> = {
  project: Object.fromEntries(Object.keys(deliverySchema.shape).map((field) => [`new ${field}`, 'Refused on a new project, by name. update_project sets it'])),
  task: {
    parent_task_id: 'The subtask record sends it',
    project_id: 'A move has its own rules and tests (test:move-and-resend)',
    lost_access: 'What a move does with people who lose access',
    delay: 'It says why with a later due_date or status done, and has its own tests (test:task-delays)',
  },
  subtask: { project_id: 'Its parent says which', initiative_id: 'Its parent says which. Another one is refused' },
  'time entry': {
    entry_id: 'For the timer\'s other actions. Refused here', worked_until: 'For the timer\'s other actions. Refused here',
    instance_id: 'Only an agent runs copies. Refused for a person', timezone: 'How to read a time without an offset',
  },
  template: { expected_version: 'Guards against overwriting. An old one is refused' },
};

interface Call {
  tool: string;
  /** The arguments that say where or which, not what. A fresh place each time, for a record its project has one of. */
  where: (row?: Row) => Row | Promise<Row>;
  /** The input the fields sit in, when it is not the tool's own (setup_project's project). */
  inside?: { key: string; schema: z.ZodObject };
  /** What it needs beyond its required fields. */
  needs?: string[];
  /** Fields that cannot go with the others, each group in a call of its own afterwards. */
  after?: string[][];
}

interface Saved {
  name: string;
  table: string;
  create: Call;
  update: Call;
  /** Values for what cannot be made up from the input's shape (ids, dates, nested parts). The next one after what is stored is sent. */
  samples: Record<string, unknown[]>;
  /** The shared schemas its routes and the screens save through, new and changed. */
  schemas?: { create: z.ZodObject; update: z.ZodObject };
  /** The row's key in the table; its id otherwise. */
  key?: string;
  /** What is kept outside the row, by field, and fields stored under another name. */
  more?: (row: Row) => Promise<Row> | Row;
}

const plain = (value: unknown): unknown => {
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(plain);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plain(v)]));
  return value;
};

/** Whether what is stored says what was sent. Objects may hold more (defaults); lists of ids and words are sets. */
function holds(stored: unknown, sent: unknown): boolean {
  if (sent === null || stored === null || stored === undefined) return (stored ?? null) === sent;
  if (Array.isArray(sent)) {
    if (!Array.isArray(stored) || stored.length !== sent.length) return false;
    if (sent.every((item) => typeof item !== 'object')) return JSON.stringify([...stored].sort()) === JSON.stringify([...sent].sort());
    return sent.every((item, i) => holds(stored[i], item));
  }
  if (typeof sent === 'object') return typeof stored === 'object' && Object.entries(sent as Row).every(([k, v]) => holds((stored as Row)[k], v));
  if (typeof sent === 'number') return Number(stored) === sent;
  if (typeof sent === 'string' && typeof stored === 'string' && sent !== stored) {
    // The same day (a date column), the same minute (a time column) or the same instant.
    if (/^\d{4}-\d{2}-\d{2}$/.test(sent)) return stored.slice(0, 10) === sent;
    if (/^\d{2}:\d{2}$/.test(sent)) return stored.slice(0, 5) === sent;
    if (/^\d{4}-\d{2}-\d{2}T/.test(sent)) return Date.parse(stored) === Date.parse(sent);
  }
  return stored === sent;
}

/** Values to try for a field, made up from its shape. */
function madeUp(field: string, shape: Row): unknown[] {
  const options = (shape.anyOf as Row[] | undefined)?.find((option) => option.type !== 'null') ?? shape;
  if (Array.isArray(options.enum)) return options.enum;
  if (options.type === 'boolean') return [true, false];
  if (options.type === 'integer' || options.type === 'number') {
    const least = Math.max(Number(options.minimum ?? options.exclusiveMinimum ?? 0), 0);
    return [least + 3, least + 2];
  }
  if (options.type === 'string' && /color/.test(field)) return ['#112233', '#445566'];
  if (options.type === 'string' && !options.format && !/(_date|_on|_at|_anchor|_id|_by)$/.test(field)) return [`${field} one`, `${field} two`];
  return [];
}

const toolNamed = (name: string) => {
  const found = PM_TOOLS.find((tool) => tool.name === name);
  if (!found) throw new Error(`No tool named ${name}`);
  return found;
};

export async function savesArea(h: Harness) {
  const { q, key, tool, check, members } = h;
  // The routes hand webhooks and budget emails to after(), which only runs inside a Next request.
  (createRequire(__filename)('next/server') as { after: (work: () => unknown) => void }).after = () => undefined;
  const one = async <T = Row>(sql: string, params: unknown[] = []) => (await q<T>(sql, params))[0];
  const scopes = API_ENDPOINT_PERMISSIONS.filter((scope) => scope !== 'agents.host');
  const everyScope = await key(members.owner, scopes);

  // The places and people the records name, written as the server writes them.
  const make = async (sql: string, params: unknown[] = []) => {
    await q("SELECT set_config('request.jwt.claim.role', 'service_role', false)");
    const { id } = await one<{ id: string }>(sql, params);
    await q("SELECT set_config('request.jwt.claim.role', '', false)");
    return id;
  };
  const newProject = async () => {
    const id = await make(`INSERT INTO pm.projects (name, hourly_tracking, time_tracking_enabled, bills_client, client_time_billing, hourly_rate)
      VALUES ('Fabrikam Portal', true, true, true, 'hourly', 100) RETURNING id`);
    await q('INSERT INTO pm.project_members (project_id, member_id) VALUES ($1, $2), ($1, $3), ($1, $4)', [id, members.owner, members.admin, members.agent]);
    return id;
  };
  const P = await newProject();
  const two = async (sql: string, a: string, b: string) => [await make(sql, [P, a]), await make(sql, [P, b])];
  const goals = await two('INSERT INTO pm.project_goals (project_id, title) VALUES ($1, $2) RETURNING id', 'Fewer support calls', 'Faster sign up');
  const sections = await two('INSERT INTO pm.initiatives (project_id, name) VALUES ($1, $2) RETURNING id', 'Sign up', 'Billing pages');
  const others = await two('INSERT INTO pm.tasks (project_id, title) VALUES ($1, $2) RETURNING id', 'Write the copy', 'Choose the photos');
  const contacts = [await make("INSERT INTO pm.contacts (name) VALUES ('Wren Lattice') RETURNING id"), await make("INSERT INTO pm.contacts (name) VALUES ('Quill Harbor') RETURNING id")];
  const group = await make("INSERT INTO pm.groups (name, slug) VALUES ('Design', 'saves-design') RETURNING id");
  const worked = (day: string) => make(`INSERT INTO pm.project_time_entries (project_id, member_id, start_time, end_time, segments, hourly_rate, work_type, approval_status)
      VALUES ($1, $2, $3, $4, $5, 100, 'client', 'approved') RETURNING id`,
  [P, members.owner, `${day}T09:00:00Z`, `${day}T10:00:00Z`, JSON.stringify([{ start: `${day}T09:00:00Z`, end: `${day}T10:00:00Z` }])]);
  const hours = [await worked('2026-03-02'), await worked('2026-03-03')];
  const ids = async (sql: string, id: unknown) => (await q<{ id: string }>(sql, [id])).map((r) => r.id);

  const people = [[members.owner, members.admin], [members.owner]];
  const days = { start_date: ['2030-03-04', '2030-04-01'], due_date: ['2030-03-15', '2030-04-12'], target_date: ['2030-03-29', '2030-04-26'] };
  const invoiceLine = (n: number) => ({ id: `line-${n}`, position: 0, item_type: 'hourly', amount: 100, description: `Hours ${n}`, service_start_date: '2026-03-02', service_end_date: `2026-03-0${n + 1}` });
  const taskSamples = {
    ...days, title: ['Send the brief', 'Send the final brief'], status: ['in_progress', 'done'], tags: [['launch', 'web'], ['web']], assignee_ids: people, project_goal_id: goals, initiative_id: sections,
    acceptance_criteria: [['The page loads', 'The form sends'], ['The form sends']], blocked_by_ids: [others, [others[0]]], reviewer_id: [members.owner],
    finished_on: ['2026-03-04', '2026-03-05'],
  };
  const taskParts = async (task: Row) => ({
    assignee_ids: await ids('SELECT member_id AS id FROM pm.task_assignees WHERE task_id = $1', task.id),
    blocked_by_ids: await ids('SELECT blocked_by_task_id AS id FROM pm.task_dependencies WHERE task_id = $1', task.id),
    acceptance_criteria: await ids('SELECT criterion AS id FROM pm.task_acceptance_criteria WHERE task_id = $1 ORDER BY sort_order', task.id),
    completed: task.status === 'done',
    // A delay's words are kept where only those who may read them do.
    delay_note: (await one<{ details: string }>('SELECT details FROM pm.task_delays WHERE task_id = $1 ORDER BY created_at DESC LIMIT 1', [task.id]))?.details ?? null,
    occurrence_note: (await one<{ text: string }>('SELECT text FROM pm.task_comments WHERE task_id = $1 ORDER BY created_at DESC LIMIT 1', [task.id]))?.text ?? null,
  });

  const records: Saved[] = [
    {
      name: 'project', table: 'projects', schemas: { create: createProjectSchema, update: updateProjectSchema },
      create: { tool: 'setup_project', where: () => ({}), inside: { key: 'project', schema: createProjectSchema }, after: [['contact']] },
      update: { tool: 'update_project', where: (project) => ({ project_id: project!.id }) },
      samples: {
        ...days, member_ids: people, lead_id: [members.owner], contact_id: contacts, contact: [{ name: 'Ines Vale', email: 'ines@vale.example', phone: '555-0110', company: 'Vale' }],
        schedule_calendar: [{ weekdays: [1, 2, 3, 4], holidays: ['2030-03-08'], policy: 'consume' }],
      },
      more: async (project) => {
        const client = await one("SELECT c.* FROM pm.project_contacts pc JOIN pm.contacts c ON c.id = pc.contact_id WHERE pc.project_id = $1 AND pc.is_primary_client", [project.id]);
        return { member_ids: await ids('SELECT member_id AS id FROM pm.project_members WHERE project_id = $1', project.id), contact_id: client?.id ?? null, contact: client ?? null };
      },
    },
    {
      name: 'task', table: 'tasks', schemas: { create: createTaskSchema, update: updateTaskSchema },
      create: { tool: 'create_task', where: () => ({ project_id: P }) },
      update: { tool: 'update_task', where: (task) => ({ task_id: task!.id }), after: [['finished_on']] },
      samples: taskSamples, more: taskParts,
    },
    {
      name: 'subtask', table: 'tasks',
      create: { tool: 'create_task', where: () => ({ parent_task_id: others[0] }) },
      update: { tool: 'update_subtask', where: (task) => ({ task_id: others[0], subtask_id: task!.id }) },
      samples: { ...taskSamples, blocked_by_ids: [[others[1]]] }, more: taskParts,
    },
    {
      name: 'reminder', table: 'reminders', schemas: { create: createReminderSchema, update: updateReminderSchema },
      create: { tool: 'add_reminder', where: () => ({}) },
      update: { tool: 'update_reminder', where: (reminder) => ({ reminder_id: reminder!.id }) },
      samples: { remind_on: ['2030-03-04', '2030-03-05'], remind_at: ['09:30', '14:15'], task_id: others, project_id: [P], owner_id: [members.admin, members.owner] },
    },
    {
      name: 'contact', table: 'contacts', schemas: { create: createContactSchema, update: updateContactSchema },
      create: { tool: 'create_contact', where: () => ({}) },
      update: { tool: 'update_contact', where: (contact) => ({ contact_id: contact!.id }) },
      samples: { email: ['wren@lattice.example', 'hello@lattice.example'], avatar_url: ['https://example.com/wren.png', 'https://example.com/quill.png'] },
    },
    {
      name: 'lead', table: 'leads', schemas: { create: createLeadSchema, update: updateLeadSchema },
      create: { tool: 'create_lead', where: () => ({}) },
      update: { tool: 'update_lead', where: (lead) => ({ lead_id: lead!.id }) },
      samples: { email: ['ines@vale.example', 'office@vale.example'], assigned_to: [members.owner, members.admin], contact_id: contacts, member_ids: people },
      more: async (lead) => ({ member_ids: await ids('SELECT member_id AS id FROM pm.lead_members WHERE lead_id = $1', lead.id) }),
    },
    {
      name: 'section', table: 'initiatives', schemas: { create: createProjectSectionSchema, update: updateProjectSectionSchema },
      create: { tool: 'create_initiative', where: () => ({ project_id: P }), after: [['owner_group_id']] },
      update: { tool: 'update_initiative', where: (section) => ({ project_id: P, initiative_id: section!.id }), after: [['owner_group_id'], ['status']] },
      samples: { ...days, status: ['active', 'paused'], health: ['at_risk', 'blocked'], owner_member_id: [members.owner, members.admin], owner_group_id: [group] },
    },
    {
      name: 'goal', table: 'project_goals', schemas: { create: createGoalSchema, update: updateGoalSchema },
      create: { tool: 'create_project_goal', where: () => ({ project_id: P }) },
      update: { tool: 'update_project_goal', where: (goal) => ({ project_id: P, goal_id: goal!.id }) },
      samples: { ...days },
    },
    {
      name: 'time entry', table: 'project_time_entries', schemas: { create: createTimeEntrySchema, update: updateTimeEntrySchema },
      create: { tool: 'timer', where: () => ({ project_id: P, action: 'log' }), needs: ['start_time', 'end_time'] },
      update: { tool: 'update_time_entry', where: (entry) => ({ project_id: P, entry_id: entry!.id }) },
      samples: {
        start_time: ['2026-03-04T09:00:00Z', '2026-03-05T09:30:00Z', '2026-03-06T09:30:00Z'], end_time: ['2026-03-04T11:00:00Z', '2026-03-05T12:00:00Z', '2026-03-06T12:00:00Z'],
        work_type: ['internal', 'client'], task_ids: [others, [others[1]]],
      },
      more: async (entry) => ({ task_ids: await ids('SELECT task_id AS id FROM pm.time_entry_tasks WHERE time_entry_id = $1', entry.id) }),
    },
    {
      name: 'invoice draft', table: 'project_invoices', schemas: { create: createInvoiceSchema, update: updateInvoiceSchema },
      create: { tool: 'create_invoice', where: () => ({ project_id: P }) },
      update: { tool: 'update_invoice', where: (invoice) => ({ project_id: P, invoice_id: invoice!.id }) },
      samples: {
        invoice_number: ['INV-900', 'INV-901', 'INV-902'], amount: [0, 100, 150], date: ['2026-03-10', '2026-03-11'], due_date: ['2026-03-24', '2026-03-25'], paid_date: ['2026-03-20', '2026-03-21'],
        invoice_type: ['recurring', 'fixed'], status: ['sent', 'draft'], line_items: [[invoiceLine(1)], [invoiceLine(2), { id: 'setup', position: 1, item_type: 'recurring', amount: 50, description: 'Hosting', recurrence_frequency: 'monthly' }]],
        time_allocations: hours.map((entry, i) => [{ line_item_id: `line-${i + 1}`, time_entry_id: entry, start_offset_hours: 0, allocated_hours: 1, allocated_amount: 100 }]),
      },
      more: async (invoice) => ({ time_allocations: await q('SELECT * FROM pm.invoice_time_entry_allocations WHERE invoice_id = $1', [invoice.id]) }),
    },
    {
      name: 'template', table: 'task_templates', schemas: { create: templateDocumentSchema, update: templatePatchSchema },
      create: { tool: 'create_task_template', where: () => ({}) },
      update: { tool: 'update_task_template', where: (template) => ({ template_id: template!.id }) },
      samples: {
        project_id: [P, null], key_dates: [[{ key: 'launch', label: 'Launch', main: true }], [{ key: 'launch', label: 'Opening day', main: true }]],
        roles: [[{ key: 'writer', label: 'Writer', required: true, owner: true, default_member_id: members.owner }], [{ key: 'writer', label: 'Editor', required: false, owner: false }]],
        inputs: [[{ key: 'print_lead', label: 'Print lead time', unit: 'weeks', default: 3 }], [{ key: 'print_lead', label: 'Printing', unit: 'days', default: 5 }]],
        fields: [[{ key: 'product', label: 'Product', type: 'choice', options: ['Aurora', 'Borealis'], required: true }], [{ key: 'product', label: 'Product name', type: 'text', required: false }]],
        items: [
          [{ title: 'Plan it' }],
          [{ key: 'brief', title: 'Write the {product} brief', description: 'One page', priority: 'high', tags: ['copy'], assignee: 'runner', role: 'writer', anchor: 'launch', start_in_days: -9, due_in_days: -7, milestone: false, buffer_days: 1, subtasks: [{ key: 'brief.1', title: 'Outline', due_in_days: -8 }] },
            { key: 'print', title: 'Print it', depends_on: ['brief'], date_rule: { from: 'launch', input: { key: 'print_lead', sign: -1 } } }],
          [{ key: 'brief', title: 'Write the brief again', due_in_days: -3 }],
        ],
      },
    },
    {
      name: 'portal settings', table: 'portal_settings', key: 'project_id', schemas: { create: upsertPortalSettingsSchema, update: upsertPortalSettingsSchema },
      create: { tool: 'update_portal_settings', where: async () => ({ project_id: await newProject() }), needs: ['enabled'] },
      update: { tool: 'update_portal_settings', where: (portal) => ({ project_id: portal!.project_id }) },
      samples: { section_order: [['show_files', 'show_progress'], ['show_hours', 'show_files', 'show_updates']], notification_thresholds: [[60, 95], [40, 80]] },
    },
    {
      name: 'billing plan', table: 'project_billing_plans', key: 'project_id',
      create: { tool: 'update_billing_plan', where: async () => ({ project_id: await newProject() }), needs: ['paused'] },
      update: { tool: 'update_billing_plan', where: (plan) => ({ project_id: plan!.project_id }) },
      samples: {
        hours_trigger: ['every_weeks', 'days_of_month'], days_of_month: [[5, 20], [10]], weeks_anchor: ['2030-03-04', '2030-03-11'], cap_mode: ['hours', 'amount'], cap_value: [40, 30],
        min_amount: [20, 10], starts_on: ['2030-03-04', '2030-03-11'], ends_on: ['2031-03-04', '2031-03-11'],
      },
    },
  ];

  /** The fields a call may save, with their shapes: the tool's own input, less what says where. */
  const fieldsOf = (call: Call, where: Row) => {
    const { properties = {}, required = [] } = z.toJSONSchema(call.inside?.schema ?? toolNamed(call.tool).input, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, Row>; required?: string[] };
    const shapes = Object.fromEntries(Object.entries(properties).filter(([field]) => !(field in where) && field !== 'idempotency_key'));
    return { shapes, required: [...required.filter((field) => field in shapes), ...(call.needs ?? [])] };
  };

  for (const record of records) {
    const { name, table, samples } = record;
    const notCompared = NOT_COMPARED[name] ?? {};
    const server = new Set([...SERVER_COLUMNS.any, ...(SERVER_COLUMNS[name] ?? [])]);
    const leftOut = LEFT_OUT[name] ?? {};
    const read = async (keyValue: unknown) => {
      const stored = plain(await one(`SELECT * FROM pm.${table} WHERE ${record.key ?? 'id'} = $1`, [keyValue])) as Row | undefined;
      return stored && { ...stored, ...plain(await record.more?.(stored) ?? {}) as Row };
    };
    const send = async (call: Call, where: Row, fields: Row, as = everyScope) => {
      const { result } = await tool(as, call.tool, call.inside ? { ...where, [call.inside.key]: fields } : { ...where, ...fields });
      return result as Answer;
    };
    const keyOf = (answer: Answer, call: Call, where: Row) => (record.key ? where[record.key] : (call.inside ? answer.data?.[call.inside.key] : answer.data)?.id);
    /** A value for each field that is not what is stored now, so a lost one shows. */
    const valuesFor = (shapes: Record<string, Row>, now: Row, isNew = false) => Object.fromEntries(Object.entries(shapes).flatMap(([field, shape]) => {
      if (field in notCompared || (isNew && `new ${field}` in notCompared)) return [];
      const values = samples[field] ?? madeUp(field, shape);
      const value = [...values, ...values].slice(values.findIndex((candidate) => holds(now[field], candidate)) + 1).find((candidate) => !holds(now[field], candidate));
      check(`saves: ${name}: ${field} has a value to send (add one to its samples in scripts/parity/saves.ts)`, value !== undefined);
      return value === undefined ? [] : [[field, value]];
    }));
    /** Sends everything the call takes (a group that cannot join afterwards, on its own) and compares. */
    const compare = async (what: string, call: Call, where: Row, sent: Row, as = everyScope) => {
      const answer = await send(call, where, sent, as);
      check(`saves: ${name}: ${call.tool} takes every field it lists`, answer.ok === true, { sent, answer });
      if (answer.ok !== true) return undefined;
      const stored = await read(keyOf(answer, call, where));
      for (const [field, value] of Object.entries(sent)) {
        const named = ((answer.meta?.ignored_fields ?? []) as { field: string }[]).some((ignored) => ignored.field === field);
        check(`saves: ${name}: ${call.tool} said ${what} but lost ${field}`, holds(stored?.[field], value) || named, { sent: value, stored: stored?.[field] });
      }
      return stored;
    };
    const later = (call: Call) => new Set((call.after ?? []).flat());
    const without = (all: Row, fields: Set<string>) => Object.fromEntries(Object.entries(all).filter(([field]) => !fields.has(field)));

    // Only what is required: blank is fine.
    const bareWhere = await record.create.where();
    const { shapes: creates, required } = fieldsOf(record.create, bareWhere);
    const bareFields = Object.fromEntries(required.map((field) => [field, record.key ? false : (samples[field] ?? madeUp(field, creates[field]))[0]]));
    const bare = await send(record.create, bareWhere, bareFields);
    check(`saves: ${name}: ${record.create.tool} takes only what it requires`, bare.ok === true, { bareFields, bare });
    const base = bare.ok === true ? await read(keyOf(bare, record.create, bareWhere)) : undefined;
    if (!base) continue;

    // Everything it takes, on a new one; then everything the update takes, on that one.
    const createSent = valuesFor(creates, base, true);
    const where = await record.create.where();
    let stored = await compare('created', record.create, where, without(createSent, later(record.create)));
    if (!stored) continue;
    for (const group of record.create.after ?? []) {
      const apart = await record.create.where();
      await compare('created', record.create, apart, { ...Object.fromEntries(required.map((field) => [field, createSent[field]])), ...Object.fromEntries(group.map((field) => [field, createSent[field]])) });
    }
    const updateWhere = await record.update.where(stored);
    const { shapes: updates } = fieldsOf(record.update, updateWhere);
    const updateSent = valuesFor(updates, stored);
    stored = await compare('updated', record.update, updateWhere, without(updateSent, later(record.update))) ?? stored;
    for (const group of record.update.after ?? []) await compare('updated', record.update, updateWhere, Object.fromEntries(group.map((field) => [field, updateSent[field]])));

    // A key that may not set some of a project's fields gets each of those named in the answer.
    if (name === 'project') {
      const limited = await key(members.owner, scopes.filter((scope) => scope !== 'billing.manage' && scope !== 'agents.manage'));
      const made = await compare('created', record.create, {}, without(createSent, later(record.create)), limited);
      if (made) await compare('updated', record.update, await record.update.where(made), updateSent, limited);
      const { result } = await tool(everyScope, record.create.tool, { project: { name: 'Fabrikam Shop', favourite_colour: 'teal' } });
      check('saves: project: setup_project names a field no project has', JSON.stringify(result.meta?.ignored_fields) === '[{"field":"favourite_colour","needs":null}]', result);
      const both = await tool(everyScope, record.create.tool, { project: { name: 'Fabrikam Two Contacts', contact_id: contacts[0], contact: { name: 'Ines Vale' } } });
      check('saves: project: an existing contact and a new one together are refused, nothing made', both.result.ok === false && both.result.error?.reason === 'two_contacts'
        && !(await one("SELECT 1 FROM pm.projects WHERE name = 'Fabrikam Two Contacts'")), both.result);
    }
    // A task an agent's rules turn into a suggestion is, once approved, the task it sent.
    if (name === 'task') {
      await q("UPDATE pm.team_members SET agent_create_policy = 'approval' WHERE id = $1", [members.agent]);
      const agentKey = await key(members.agent, ['tasks.read', 'tasks.create', 'tasks.manage_assigned', 'projects.read']);
      const asked = { ...createSent, title: 'Send the brief for approval', dedupe_key: 'brief-approval', assignee_ids: [members.agent] };
      const waiting = (await tool(agentKey, 'create_task', { project_id: P, ...asked })).result;
      const repeat = (await tool(agentKey, 'create_task', { project_id: P, title: 'Again', dedupe_key: 'brief-approval', occurrence_note: 'And again' })).result;
      const approved = (await tool(everyScope, 'approve_task_suggestion', { suggestion_id: waiting.data?.id })).result;
      check('saves: suggestion: an agent whose tasks need approval gets a suggestion, and it is approved', waiting.data?.needs_approval === true && repeat.data?.deduplicated === true && approved.ok === true, { waiting, repeat, approved });
      const task = approved.ok ? await read(approved.data.task.id) : undefined;
      for (const [field, value] of Object.entries({ ...asked, occurrence_note: 'And again' })) {
        check(`saves: suggestion: create_task sent for approval, but the approved task lost ${field}`, holds(task?.[field], value), { sent: value, stored: task?.[field] });
      }
      const notes = await ids('SELECT text AS id FROM pm.task_comments WHERE task_id = $1 ORDER BY created_at', task?.id);
      check('saves: suggestion: what happened each time is on the approved task, in order', JSON.stringify(notes) === JSON.stringify([createSent.occurrence_note, 'And again']), notes);
      await q("UPDATE pm.team_members SET agent_create_policy = 'live' WHERE id = $1", [members.agent]);
    }
    if (name === 'time entry') {
      const { result } = await tool(everyScope, 'timer', { project_id: P, action: 'log', start_time: '2026-03-09T09:00:00', end_time: '2026-03-09T10:00:00', timezone: 'Mars/Olympus' });
      check('saves: time entry: a time zone nobody knows is refused by name, not a server error', result.ok === false && result.error?.reason === 'unknown_timezone', result);
    }
    // The Billing window's own rule: a limit under the smallest draft would draft nothing.
    if (name === 'billing plan') {
      const { project_id } = await record.create.where();
      const plan = (fields: Row) => tool(everyScope, 'update_billing_plan', { project_id, ...fields }).then(({ result }) => result);
      const refused = await plan({ hours_trigger: 'days_of_month', cap_mode: 'amount', cap_value: 100, min_amount: 500 });
      check('saves: billing plan: a limit under the smallest draft is refused, nothing saved', refused.ok === false && refused.error?.reason === 'cap_under_minimum' && !(await read(project_id)), refused);
      const fits = await plan({ hours_trigger: 'days_of_month', cap_mode: 'amount', cap_value: 500, min_amount: 100 });
      const raised = await plan({ min_amount: 501 });
      check('saves: billing plan: the rule reads what is saved too', fits.ok === true && raised.ok === false && Number((await read(project_id))?.min_amount) === 100, { fits, raised });
      await q('UPDATE pm.project_billing_plans SET min_amount = 501 WHERE project_id = $1', [project_id]);
      const paused = await plan({ paused: true });
      const byHours = await plan({ cap_mode: 'hours' });
      check('saves: billing plan: a plan saved before the rule can still be paused, and a limit in hours has no such minimum', paused.ok === true && byHours.ok === true, { paused, byHours });
    }

    // What a person can save and the tools do not take: the table's columns by either tool, the shared schemas each by its own.
    const takes = { create: new Set([...Object.keys(creates), ...Object.keys(bareWhere)]), update: new Set([...Object.keys(updates), ...Object.keys(updateWhere)]) };
    const columns = name === 'subtask' ? [] : (await q<{ c: string }>("SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'pm' AND table_name = $1", [table])).map((column) => column.c);
    const missing = new Map<string, string>(columns.filter((column) => !server.has(column) && !takes.create.has(column) && !takes.update.has(column))
      .map((column) => [column, `by neither ${record.create.tool} nor ${record.update.tool}`] as const));
    for (const side of ['create', 'update'] as const) {
      for (const field of Object.keys(record.schemas?.[side].shape ?? {})) if (!takes[side].has(field)) missing.set(field, `not by ${record[side].tool}`);
    }
    for (const [field, tools] of missing) {
      check(`saves: ${name}: ${field} can be saved in the app, but ${tools}. Add it to the tool and its route, or to LEFT_OUT in scripts/parity/saves.ts with why`, field in leftOut);
    }
    for (const field of Object.keys(leftOut)) check(`saves: ${name}: ${field} is in LEFT_OUT, but a tool takes it now or it is gone. Take it off the list`, missing.has(field));
    for (const field of Object.keys(notCompared).map((entry) => entry.replace(/^new /, ''))) check(`saves: ${name}: ${field} is in NOT_COMPARED, but no tool takes it. Take it off the list`, takes.create.has(field) || takes.update.has(field));
    for (const column of SERVER_COLUMNS[name] ?? []) check(`saves: ${name}: ${column} is in SERVER_COLUMNS, but the table has no such column. Take it off the list`, columns.includes(column));
  }
}
