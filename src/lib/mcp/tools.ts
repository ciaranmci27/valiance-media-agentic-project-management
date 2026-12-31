import { z } from 'zod';
import { invoiceDraftToolFields, invoiceEditToolFields } from '@/lib/schemas/assistant-invoice';
import { calendarDate, hexColor, longText, nameText, TEXT_MAX } from '@/lib/schemas/shared';
import {
  AGENT_EVENT_SCHEMAS, AGENT_EVENT_TYPES, AGENT_LABELS_MAX, agentLabelSchema, CUSTOM_EVENT_TYPE_PATTERN, isOpenEventType, isServerEvent, isTelemetryEvent, NOTE_EVENT_TYPE,
  openEventSchema, type AgentEventType,
} from '@/lib/agent-events';
import { API_ENDPOINT_PERMISSIONS } from '@/lib/access-control';
import { profilePreviewSchema, profileSaveSchema } from '@/lib/agent-personalization';
import { agentLimitsPatchSchema } from '@/lib/agent-limits';
import { WEBHOOK_EVENT_TYPES } from '@/lib/types';
import { notificationLinkSchema } from '@/lib/schemas/notifications';
import { PLAN_RULES } from '@/lib/communications/plan-rules';
import { planSchema } from '@/lib/communications/plan-schemas';
import { AGENT_MESSAGE_STATUSES, triageSchema } from '@/lib/communications/schemas';
import { MAIL_TOPICS, RULE_ACTIONS } from '@/lib/communications/sorting';
import {
  runProjectSectionSchema, TEMPLATE_DRAFT_EXTRA_MAX, TEMPLATE_DRAFT_NOTE_MAX, TEMPLATE_DRAFT_STATUSES, TEMPLATE_SCOPES, templateDocumentSchema, templatePatchSchema,
  templateTaskSchema,
} from '@/lib/task-templates';
import {
  recurrenceSchema, REPEAT_MODES, SCHEDULE_KINDS, SCHEDULE_STATUSES, taskRepeatSchema, templateScheduleSchema,
} from '@/lib/schedules';
import { PLANS_CUTOVER_REMOVAL } from '@/lib/api/version';
import { FEED_PERMISSIONS, FEED_RETENTION_DAYS, FEED_TYPES, LONG_POLL } from '@/lib/event-feed-contract';
import { idempotencyKeyInput, routeTool, type PmTool } from './core';
import { avatarUrlSchema } from '@/lib/schemas/profile';
import { runtimeModelSchema } from '@/lib/schemas/agent-workspaces';
import { HEARTBEAT_INTERVAL_MAX_SECONDS, HEARTBEAT_INTERVAL_MIN_SECONDS } from '@/lib/schemas/agent-health';
import { PARITY_TOOLS } from './parity';
import { AGENT_WORK_TOOLS } from './agent-work';
import { entryActionIssues, runEntryAction, workedUntilInput } from './agent-work/builder';

/**
 * The PM MCP server's tools: a curated set over the v1 API (it has no
 * operation registry, so tools are written by hand). Names carry their
 * domain noun and each lead says plainly what the tool does in 60 characters
 * or fewer: Hermes shows agents the name and the first sentence, and its
 * tool search matches on them. The server key is `pm`, so names arrive as
 * mcp__pm__<tool>.
 *
 * Inputs are strict and check what the routes leave to the database (query
 * enums and uuids), so a bad argument is a readable refusal, not a 500.
 * Fields a route requires but decides itself (a comment's author, a timer's
 * member) are filled from the key, never asked for.
 *
 * Everything a person can do in the app has a tool here or in parity/*.ts
 * (owner decision 2026-11-27), with the same permission as the app: moves to
 * Trash and restoring, invoices, rates, time approval, team writes, client
 * communications, suggestion decisions and workspace settings included.
 * Money and team writes need scopes no agent holds by default (invoices.*,
 * billing.manage, time.approve, team.manage, settings.manage).
 *
 * Left out on purpose, because each handles a credential or secret or is a
 * file: credentials (list, reveal, write; who one is shared with is a tool,
 * share_credential, since it never touches a value), pasting a chat bot token or signing
 * secret, revealing a webhook signing secret (rotating answers a new one once,
 * as creating does), integration secrets (the Asana token an import reads
 * with included: parity/import.ts), the AI server key, a key's
 * collection by the assistant host, binary uploads (a logo, a picture, a
 * photo: parity/settings.ts), changing your own sign-in email (it takes your
 * password), an invite link itself (resend_invite emails it, never answers
 * it), the event and audit exports, meeting packages, the deprecated
 * shadow-plan compare, and the fleet publisher's agent health (an agent reports its own with heartbeat). Roles &
 * permissions, sign-in methods, Connect AI and API switches, encryption and
 * app updates stay with a signed-in person in the app.
 *
 * The inbox tools (list_inbox through get_inbox_signal) are the agent API at
 * /api/v1/inbox, its channel-neutral paths: what a triage agent may do with a
 * key. The parity inbox tools add the Inbox by conversation, editing a sender
 * rule, and a person's own decisions (mark handled, send back, Move to Inbox,
 * answer a card, drafts, Undo all and Restore all, Add all and Nothing to do,
 * plan items, replies owed, filing and links): people only, a person's own
 * key or connected AI tool, never an agent (peopleOnly, 403 people_only).
 *
 * The agent setup tools (create_agent through import_agent_config) are for whoever sets
 * agents up, usually an Owner's own MCP client: their permissions (team.manage,
 * project_members.manage, api_keys.manage_all, webhooks.manage) keep them off an agent's list.
 */

export const GUIDE_TOOL = 'pm_guide';

/** The caller's own context pack, which pm_guide adds as `context` (server.ts). */
export const GUIDE_CONTEXT_PATH = '/api/v1/agents/me/context';

const id = (what: string) => z.uuid(`${what} must be a uuid`);
/** A live chat answer's steps, as start, progress and finish take them (lib/chat/steps.ts). */
const STEPS_INPUT = z.array(z.object({
  id: z.string().min(1).max(100),
  tool: z.string().min(1).max(200),
  label: z.string().min(1).max(80).optional(),
  status: z.enum(['running', 'done', 'failed']),
  started_at: z.string().min(1).max(40),
  ms: z.number().int().min(0).optional(),
  object: z.string().min(1).max(200).optional(),
}).strict()).max(200);
const page = z.number().int().min(1).optional().describe('Page number, from 1');
const limit = (fallback: number) =>
  z.number().int().min(1).max(100).default(fallback).describe(`Rows per page (1-100, default ${fallback})`);
const order = z.enum(['asc', 'desc']).optional().describe('Default desc');
const date = calendarDate;
const TASK_STATUS = z.enum(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
const PRIORITY = z.enum(['low', 'medium', 'high', 'urgent']);
/** Why dates move later. Kept to one line, since agents read it on every turn: the route checks it (lib/task-delays) and says what is wrong. */
const delayFields = z.looseObject({}).describe('Why: reason_id (list_delay_reasons), waiting_on { member_id | role | name }, details');
const TASK_TYPE = z.enum(['engineering', 'research', 'audit', 'marketing', 'copywriting', 'operations', 'general']);
// null or human_only: a person does it. needs_spec: meant for an agent,
// spec not written yet. ai_ready: specced, the only value agents claim.
const AI_READINESS = z.enum(['ai_ready', 'needs_spec', 'human_only']);
const CONTEXT_CATEGORY = z.enum(['business_context', 'existing_work', 'technical_decision', 'constraint', 'lesson_learned']);
const BRIEF_SECTION = z.enum(['overview', 'rules', 'decisions', 'links', 'glossary', 'history']);
const AGENT_ROLE = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'A role is lowercase words joined by dashes, 40 characters at most');
const ASSIGNMENT_STATUS = z.enum(['active', 'paused']);
const EFFORT = z.enum(['small', 'medium', 'large']);
const API_SCOPE = z.enum(API_ENDPOINT_PERMISSIONS);
const WEBHOOK_EVENT = z.enum(WEBHOOK_EVENT_TYPES);
// generic, an install's profile or an Owner's own (list_agent_profiles); the route checks it exists.
const AGENT_PROFILE = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/, 'A profile value is lowercase letters, numbers and dashes').describe('generic, or a value list_agent_profiles names');
const CONTEXT_SCOPE = z.enum(['workspace', 'group', 'project', 'agent', 'member', 'initiative']);
const PROJECT_SECTION_STATUS = z.enum(['planned', 'active', 'paused', 'done']);
const PROJECT_SECTION_HEALTH = z.enum(['on_track', 'at_risk', 'blocked']);
const PROJECT_SECTION_ENTRY_KIND = z.enum(['update', 'decision', 'issue', 'note']);
/** What run_task_template and preview_task_template_run take (besides template_id). */
const runFields = {
  project_id: id('project_id').optional(),
  start_date: date.optional().describe('The "start" key date (default today)'),
  values: z.record(z.string(), z.string().max(200)).optional().describe('A value for every fill-in field, by key: { "product": "Aurora" }'),
  key_dates: z.record(z.string(), date).optional().describe('A date for each key date, by key: { "launch": "2027-03-01" }'),
  inputs: z.record(z.string(), z.number().nullable()).optional().describe('A number for each lead time, by key, in its unit: { "print_lead": 3 }. Left out: its default'),
  roles: z.record(z.string(), z.union([z.literal('runner'), z.uuid('A role maps to a member id'), z.null()])).optional()
    .describe('One member per role, by role key: a member id (a person or an agent), "runner" (you) or null'),
  create_initiative: z.boolean().optional().describe('Default false. true: make a section for the run, its tasks inside it'),
  initiative_id: id('initiative_id').optional().describe('An existing open section in the project. Omit create_initiative. Its dates stay unchanged.'),
  initiative: runProjectSectionSchema.optional().describe('With create_initiative true: its name, and one owner (owner_role, owner_member_id or owner_group_id; default the template\'s owner role, else you)'),
};
/** Only for starting it now: work already under way. */
const runStartFields = {
  steps: z.array(z.object({
    step: z.string().min(1).max(80).describe("The step's key"),
    finished_on: date.optional().describe('The day it was finished: it starts done and what follows counts from that day'),
    due_date: date.optional().describe("A date of its own instead of the template's"),
    skipped: z.boolean().optional().describe('true: left out. It can be put back'),
  }).strict()).max(200).optional().describe('Steps that start another way, for work already under way. Needs tasks.manage_all'),
  notify: z.boolean().optional().describe('false: nobody is told about their steps, nor asked later about the ones already late, and the steps do not show as new. Needs tasks.manage_all'),
};
const atLeastOne = (fields: string[]) => (value: Record<string, unknown>) =>
  fields.some((field) => value[field] !== undefined);

const short = (text: unknown, max = 300) =>
  typeof text === 'string' && text.length > max ? `${text.slice(0, max)}…` : text;
const count = (rows: unknown, done?: (row: Record<string, unknown>) => boolean) => {
  const list = Array.isArray(rows) ? (rows as Record<string, unknown>[]) : [];
  return done ? { done: list.filter(done).length, total: list.length } : list.length;
};

/** List rows embed every comment; agents get a summary and read one task in full with get_task. */
function taskSummary(row: Record<string, unknown>) {
  return {
    id: row.id,
    project_id: row.project_id,
    title: row.title,
    status: row.status,
    priority: row.priority,
    task_type: row.task_type,
    ai_readiness: row.ai_readiness,
    start_date: row.start_date,
    due_date: row.due_date,
    reviewer_id: row.reviewer_id,
    milestone: row.milestone,
    fixed_date: row.fixed_date,
    buffer_days: row.buffer_days,
    delayed_since: row.delayed_since,
    tags: row.tags,
    assignee_ids: row.assignee_ids,
    blocked_by_ids: row.blocked_by_ids,
    project_goal_id: row.project_goal_id,
    initiative_id: row.initiative_id ?? null,
    initiative_name: row.initiative_name ?? null,
    parent_task_id: row.parent_task_id ?? null,
    description: short(row.description),
    subtasks: count(row.subtasks, (s) => s.completed === true),
    acceptance_criteria: count(row.acceptance_criteria, (c) => c.satisfied === true),
    comment_count: count(row.comments),
    updated_at: row.updated_at,
  };
}

function projectSummary(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    status: row.status,
    description: short(row.description),
    member_ids: row.member_ids,
    lead_id: row.lead_id,
    delivery_health: row.delivery_health,
    // The workspace's home project: internal work that belongs to no client project.
    is_home: row.is_home === true,
    autonomous_enabled: row.autonomous_enabled,
    repo_path: row.repo_path,
    archived_at: row.archived_at,
    updated_at: row.updated_at,
  };
}

/**
 * One task, bounded: a long spec, a long review or years of comments must
 * never make a task unreadable. Long text is cut with a flag and only the
 * newest comments come back; list_task_comments pages through the rest.
 */
const TASK_TEXT_MAX = 15_000;
const REVIEW_TEXT_MAX = 3000;
const COMMENT_TEXT_MAX = 1500;
const TASK_COMMENTS_SHOWN = 10;
function taskInFull(data: unknown) {
  if (!data || typeof data !== 'object') return data;
  const task = data as Record<string, unknown>;
  const comments = Array.isArray(task.comments) ? (task.comments as Record<string, unknown>[]) : [];
  const review = task.latest_review as Record<string, unknown> | null | undefined;
  const description = typeof task.description === 'string' ? task.description : '';
  return {
    ...task,
    description: short(description, TASK_TEXT_MAX),
    ...(description.length > TASK_TEXT_MAX ? { description_truncated: true } : {}),
    latest_review: review ? { ...review, summary: short(review.summary, REVIEW_TEXT_MAX) } : review ?? null,
    comments: comments.slice(-TASK_COMMENTS_SHOWN).map((comment) => ({ ...comment, text: short(comment.text, COMMENT_TEXT_MAX) })),
    comment_count: comments.length,
    ...(comments.length > TASK_COMMENTS_SHOWN ? { comments_note: `Newest ${TASK_COMMENTS_SHOWN} of ${comments.length}; list_task_comments has the rest.` } : {}),
  };
}

const mapRows = (fn: (row: Record<string, unknown>) => unknown) => (data: unknown) =>
  Array.isArray(data) ? data.map((row) => fn(row as Record<string, unknown>)) : data;

/**
 * One email, bounded like a task: a long email or a long thread must never
 * make it unreadable. html_text is left out wherever text has the words, the
 * email's own text is cut at `current`, and the thread shows its newest
 * messages by their own words (new_text; text only when there is none), each
 * cut at `thread`. Every cut is flagged, and next_text_offset says where the
 * email's own text goes on (text_offset); REST keeps the full answer.
 */
const EMAIL_LIMITS = { current: 8000, thread: 800, threadShown: 8, draft: 3000 };
/** Tighter in the triage context, which also carries every project in scope. */
const CONTEXT_EMAIL_LIMITS = { current: 4000, thread: 500, threadShown: 5, draft: 1500 };

function cutText(row: Record<string, unknown>, field: string, max: number): Record<string, unknown> {
  const value = row[field];
  return typeof value === 'string' && value.length > max ? { ...row, [field]: short(value, max), [`${field}_truncated`]: true } : row;
}

function boundedMessage(row: Record<string, unknown>, max: number, inThread: boolean): Record<string, unknown> {
  let out = { ...row };
  // Whitespace is not text, as the app reads a body (readableBody in email/prepare.ts).
  const filled = (field: string) => typeof row[field] === 'string' && (row[field] as string).trim().length > 0;
  if (filled('text') && row.html_text != null) out = { ...out, html_text: null, html_text_omitted: true };
  if (inThread && filled('new_text') && row.text != null) out = { ...out, text: null, text_omitted: true };
  for (const field of ['new_text', 'text', 'html_text']) out = cutText(out, field, max);
  return out;
}

/** The email's text cut here, below the server's own cut: where it goes on, and a note that is true for this tool. */
function textCutHere(row: Record<string, unknown>, max: number): Record<string, unknown> {
  // With draft access alone, new_text is all there is.
  const hasText = typeof row.text === 'string' && row.text.trim().length > 0;
  const text = row[!('text' in row) ? 'new_text' : hasText ? 'text' : 'html_text'];
  if (typeof text !== 'string' || text.length <= max) return {};
  // Never between the two halves of an emoji.
  const next = /[\uD800-\uDBFF]/.test(text.charAt(max - 1)) ? max - 1 : max;
  const left = (row.thread as { trimmed_messages?: number } | null | undefined)?.trimmed_messages ?? 0;
  return {
    next_text_offset: next,
    payload_truncated: true,
    truncation_note: `Long text is cut at ${max} characters here, whatever max_chars is. Read on in this email's text with get_email and text_offset=${next}, then each next_text_offset until it is null. ${left ? `The oldest ${left} message(s) of the conversation were left out (thread.trimmed_message_ids). ` : ''}Read an earlier message in full by its id. Never ask a person about a trimmed read.`,
  };
}

function emailInFull(limits: typeof EMAIL_LIMITS) {
  return (data: unknown) => {
    if (!data || typeof data !== 'object') return data;
    // One part of the text (text_offset) is already as long as an answer may be.
    if ('text_offset' in data) return data;
    const email = { ...boundedMessage(data as Record<string, unknown>, limits.current, false), ...textCutHere(data as Record<string, unknown>, limits.current) };
    const thread = email.thread as Record<string, unknown> | null | undefined;
    if (!thread || typeof thread !== 'object') return email;
    const messages = Array.isArray(thread.messages) ? (thread.messages as Record<string, unknown>[]) : [];
    const drafts = Array.isArray(thread.reply_drafts) ? (thread.reply_drafts as Record<string, unknown>[]) : [];
    return {
      ...email,
      thread: {
        ...thread,
        messages: messages.slice(-limits.threadShown).map((message) => boundedMessage(message, limits.thread, true)),
        ...(messages.length > limits.threadShown ? { messages_note: `Newest ${limits.threadShown} of ${messages.length} messages.` } : {}),
        reply_drafts: drafts.map((draft) => cutText(draft, 'body', limits.draft)),
      },
    };
  };
}

/**
 * The triage context's projects, bounded: each keeps its newest open tasks,
 * their first open subtasks and its newest recent items, and then the whole
 * context shrinks until it fits CONTEXT_LIMITS.total, the same way the task
 * brief fits (task-brief.ts): people's recent choices first, then recent
 * items, then recently done titles, then subtasks, then open tasks down to a
 * few per project, then the email's thread, then the last open tasks, then
 * the sections, the descriptions of what waits and the people on it. What
 * waits keeps its ids and titles: a plan names them. Each cut is noted where it
 * happened and named in cut_to_fit.
 */
const CONTEXT_LIMITS = { openTasks: 15, subtasks: 5, recent: 10, openTasksFloor: 3, total: 36_000 };

type Row = Record<string, unknown>;
const rowsOf = (value: unknown): Row[] => (Array.isArray(value) ? (value as Row[]) : []);

function triageContextInFull(data: unknown) {
  if (!data || typeof data !== 'object') return data;
  const context = { ...(data as Row), message: emailInFull(CONTEXT_EMAIL_LIMITS)((data as Row).message) } as Row;
  // What REST answered, for the notes: open tasks and recent items per project, open subtasks per task.
  const totals = new Map<object, number>();
  const projects = rowsOf(context.projects).map((project): Row => {
    const openTasks = rowsOf(project.open_tasks).map((task): Row => {
      const copy: Row = { ...task, subtasks: rowsOf(task.subtasks).slice(0, CONTEXT_LIMITS.subtasks) };
      totals.set(copy, rowsOf(task.subtasks).length);
      return copy;
    });
    const copy: Row = {
      ...project, open_tasks: openTasks.slice(0, CONTEXT_LIMITS.openTasks), recent: rowsOf(project.recent).slice(0, CONTEXT_LIMITS.recent),
      ...('recently_done' in project ? { recently_done: rowsOf(project.recently_done).slice() } : {}),
      ...('sections' in project ? { sections: rowsOf(project.sections).slice() } : {}),
    };
    totals.set(copy, openTasks.length);
    totals.set(copy.recent as Row[], rowsOf(project.recent).length);
    return copy;
  });
  context.projects = projects;
  const choices = context.recent_choices ? { ...(context.recent_choices as Row), choices: rowsOf((context.recent_choices as Row).choices).slice() } : null;
  if (choices) context.recent_choices = choices;
  const conversation = context.conversation ? { ...(context.conversation as Row) } : null;
  if (conversation) {
    if (conversation.waiting) conversation.waiting = rowsOf(conversation.waiting).map((item) => ({ ...item }));
    if (conversation.people) conversation.people = rowsOf(conversation.people).slice();
    context.conversation = conversation;
  }

  const note = () => {
    for (const project of projects) {
      const tasks = project.open_tasks as Row[];
      const recent = project.recent as Row[];
      const openTotal = totals.get(project) ?? tasks.length;
      const recentTotal = totals.get(recent) ?? recent.length;
      if (tasks.length < openTotal) project.open_tasks_note = `Newest ${tasks.length} of ${openTotal} open tasks; search_tasks with project_id lists them all.`;
      if (recent.length < recentTotal) project.recent_note = `Newest ${recent.length} of ${recentTotal} recent items.`;
      for (const task of tasks) {
        const subtasks = task.subtasks as Row[];
        const subtaskTotal = totals.get(task) ?? subtasks.length;
        if (subtasks.length < subtaskTotal) task.subtasks_note = `First ${subtasks.length} of ${subtaskTotal} open subtasks.`;
      }
    }
  };
  note();
  const size = () => {
    note();
    return JSON.stringify(context).length;
  };
  if (size() <= CONTEXT_LIMITS.total) return context;

  const cutToFit: string[] = [];
  context.cut_to_fit = cutToFit;
  const shrink = (step: string, more: () => boolean) => {
    let cutHere = false;
    while (size() > CONTEXT_LIMITS.total && more()) cutHere = true;
    if (cutHere) cutToFit.push(step);
  };
  // Each pop takes from whichever holds the most, so projects shrink evenly.
  const popFromLargest = (lists: Row[][], floor = 0) => {
    const largest = lists.reduce<Row[] | null>((best, list) => (list.length > floor && (!best || list.length > best.length) ? list : best), null);
    return !!largest && largest.pop() !== undefined;
  };
  const allTasks = () => projects.flatMap((project) => project.open_tasks as Row[]);
  shrink('recent_choices', () => rowsOf(choices?.choices).pop() !== undefined);
  shrink('recent', () => popFromLargest(projects.map((project) => project.recent as Row[])));
  shrink('recently_done', () => popFromLargest(projects.map((project) => rowsOf(project.recently_done))));
  shrink('subtasks', () => popFromLargest(allTasks().map((task) => task.subtasks as Row[])));
  shrink('open_tasks', () => popFromLargest(projects.map((project) => project.open_tasks as Row[]), CONTEXT_LIMITS.openTasksFloor));
  const thread = ((context.message as Row | null)?.thread ?? null) as Row | null;
  shrink('thread', () => {
    const messages = rowsOf(thread?.messages);
    if (!thread || messages.length <= 1) return false;
    thread.messages = messages.slice(1);
    thread.messages_note = `Newest ${messages.length - 1} messages shown to fit; get_email has more.`;
    return true;
  });
  shrink('open_tasks', () => popFromLargest(projects.map((project) => project.open_tasks as Row[])));
  shrink('sections', () => popFromLargest(projects.map((project) => rowsOf(project.sections))));
  shrink('waiting_descriptions', () => {
    const described = rowsOf(conversation?.waiting).find((item) => item.description !== undefined);
    return !!described && delete described.description;
  });
  shrink('people', () => rowsOf(conversation?.people).pop() !== undefined);
  return context;
}

/** Typed events an agent may log; usage and turn telemetry come from the host publishers. */
const AGENT_EVENTS = AGENT_EVENT_TYPES.filter((type) => !isTelemetryEvent(type) && !isServerEvent(type)) as [AgentEventType, ...AgentEventType[]];

export const PM_TOOLS: PmTool[] = [
  {
    name: GUIDE_TOOL,
    lead: 'Read first: how the PM tools work and their limits.',
    progressLabel: 'Reading the guide',
    detail: 'Covers ids, task flow, reviews, time, suggestions, events and errors, lists the tools this key can use, and gives your own setup as context: your rules in plain words, scopes, projects, conventions and webhooks.',
    input: z.object({}).strict(),
    permission: [],
    routes: [{ method: 'GET', path: GUIDE_CONTEXT_PATH }],
    write: false,
    run: async () => ({ kind: 'payload', payload: { ok: true } }),
  },

  // Projects
  routeTool({
    name: 'list_projects',
    lead: 'List the projects this key can see.',
    progressLabel: 'Listing projects',
    detail: 'Summaries; read one project in full with get_project. is_home marks the workspace\'s home project (internal work that belongs to no client project); while get_projects_mode says projects_only it is hidden unless include_home is true.',
    input: z.object({
      search: z.string().min(1).max(200).optional(),
      status: z.enum(['active', 'completed', 'archived']).optional(),
      include_archived: z.boolean().optional(),
      include_home: z.boolean().optional(),
      autonomous_enabled: z.boolean().optional(),
      sort: z.enum(['created_at', 'updated_at', 'name', 'status']).optional(),
      order, page, limit: limit(25),
    }).strict(),
    permission: 'projects.read',
    method: 'GET',
    path: '/api/v1/projects',
    request: (args) => ({ query: args }),
    present: mapRows(projectSummary),
  }),
  routeTool({
    name: 'create_project',
    lead: 'Create a project without assigning anyone.',
    progressLabel: 'Creating a project',
    detail: 'Creates an active project without members, contacts or billing setup. Keep the returned project id even if you cannot read it afterward. Never recreate it to get access. If awaiting_approval, keep the approval id and wait for a decision without retrying.',
    input: z.object({
      name: nameText(),
      description: longText().optional(),
      color: hexColor.optional(),
      start_date: calendarDate.optional(),
      due_date: calendarDate.optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'projects.manage',
    personalOnly: true,
    method: 'POST',
    path: '/api/v1/projects',
    request: body => ({ body }),
    present: data => {
      const project = data as Row;
      return project.status === 'awaiting_approval' ? project : { id: project.id, name: project.name, status: project.status };
    },
  }),
  routeTool({
    name: 'get_project',
    lead: 'Get one project with its settings.',
    progressLabel: 'Reading a project',
    detail: 'Includes the lead, brief, delivery health, work calendar and agent settings.',
    input: z.object({ project_id: id('project_id') }).strict(),
    permission: 'projects.read',
    method: 'GET',
    path: '/api/v1/projects/{id}',
    request: (args) => ({ params: { id: args.project_id } }),
  }),
  routeTool({
    name: 'get_project_context',
    lead: "Read a project's context notes (decisions, constraints).",
    progressLabel: 'Reading project context',
    detail: 'Active entries by default. Filter by category, section (the brief\'s), pinned or since (ISO time) to keep it small; up to 500 entries. To find entries about something, search_project_context.',
    input: z.object({
      project_id: id('project_id'),
      category: CONTEXT_CATEGORY.optional(),
      section: BRIEF_SECTION.optional(),
      pinned: z.boolean().optional().describe('true: only pinned entries (they go into every agent\'s context); false: only the rest'),
      inactive: z.boolean().optional().describe('true: archived entries only'),
      since: z.iso.datetime({ offset: true }).optional(),
    }).strict(),
    permission: 'project_context.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/context',
    request: ({ project_id, inactive, ...query }) => ({
      params: { id: project_id },
      query: { ...query, ...(inactive ? { is_active: 'false' } : {}) },
    }),
  }),
  routeTool({
    name: 'search_project_context',
    lead: "Search a project's context notes by words.",
    progressLabel: 'Searching project context',
    detail: 'Full text over active entries, best match first: words, "a phrase", -word to leave out. Each entry has its brief section, pinned and rank. Pinned entries are already in get_task_brief; search finds the rest. limit 1 to 50 (default 20).',
    input: z.object({
      project_id: id('project_id'),
      q: z.string().min(1).max(500),
      limit: z.number().int().min(1).max(50).optional(),
    }).strict(),
    permission: 'project_context.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/context/search',
    request: ({ project_id, ...query }) => ({ params: { id: project_id }, query }),
  }),
  routeTool({
    name: 'add_project_context',
    lead: 'Add a context note to a project.',
    progressLabel: 'Adding project context',
    detail: 'Recorded as written by an agent. For existing_work with a file_path, the active note for that file is updated instead. section (the brief\'s) defaults to the one its category reads in; pinned puts it into every agent\'s context for the project, so pin only what every task needs.',
    input: z.object({
      project_id: id('project_id'),
      category: CONTEXT_CATEGORY,
      content: z.string().min(1).max(20_000),
      file_path: z.string().min(1).max(500).optional(),
      section: BRIEF_SECTION.optional(),
      pinned: z.boolean().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'project_context.manage',
    method: 'POST',
    path: '/api/v1/projects/{id}/context',
    request: ({ project_id, ...body }) => ({ params: { id: project_id }, body: { ...body, source: 'agent' } }),
  }),
  routeTool({
    name: 'search_context',
    lead: 'Search context at every level by words.',
    progressLabel: 'Searching context',
    detail: 'Full text across every scope you read at once: company knowledge (workspace), your groups, the projects you reach and their sections\' briefs (initiative), your own notes (agent) and, for a personal agent whose person allows it, their memory (member). Best match first: words, "a phrase", -word to leave out. Each entry has scope_type, scope_id, its section, pinned and rank. scope_types narrows it. Pinned entries are already in get_task_brief and pm_guide; search finds the rest. limit 1 to 50 (default 20).',
    input: z.object({
      q: z.string().min(1).max(500),
      scope_types: z.array(CONTEXT_SCOPE).min(1).max(6).optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }).strict(),
    permission: [...API_ENDPOINT_PERMISSIONS],
    method: 'GET',
    path: '/api/v1/context/search',
    request: ({ scope_types, ...query }) => ({ query: { ...query, ...(scope_types ? { scope_types: scope_types.join(',') } : {}) } }),
  }),
  routeTool({
    name: 'add_context',
    lead: 'Add a context note at any level: your notes, a memory.',
    progressLabel: 'Adding context',
    detail: "scope_type agent with your own id keeps a note for yourself; member with your person's id (works_for) saves something they want you to remember, only while they turned on Remember things for me; workspace, group, project or initiative (a section's brief) follow their own rules (the workspace: an Owner; a project, and a section's brief: project_context.manage on its project). scope_id names the group, project, agent, person or section (leave it out for the workspace). A section's brief is standing knowledge about that body of work; dated news, decisions and issues go in its log (add_initiative_entry). section defaults to overview; pinned is set by a person: you cannot pin your own notes or your person's memory (403 agent_cannot_pin); ask a manager to pin what every run needs. Recorded as written by an agent.",
    input: z.object({
      scope_type: CONTEXT_SCOPE,
      scope_id: id('scope_id').optional(),
      content: z.string().min(1).max(20_000),
      section: BRIEF_SECTION.optional(),
      pinned: z.boolean().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict().refine((value) => (value.scope_type === 'workspace') === !value.scope_id, 'Send scope_id for every scope but the workspace'),
    permission: [...API_ENDPOINT_PERMISSIONS],
    method: 'POST',
    path: '/api/v1/context',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'list_my_projects',
    lead: 'List your project assignments and what each asks.',
    progressLabel: 'Listing my projects',
    detail: 'Each project you are assigned to as an agent: status (paused: start no new work there), template, settings and your instructions for that project. Newest first, paged.',
    input: z.object({
      status: ASSIGNMENT_STATUS.optional(),
      template: z.string().min(1).max(100).optional(),
      page, limit: limit(25),
    }).strict(),
    permission: [...API_ENDPOINT_PERMISSIONS],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/me/projects',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'list_project_agents',
    lead: 'List the agents on a project and their settings.',
    progressLabel: 'Listing project agents',
    detail: "Each agent's status, template, settings, instructions and the template's settings form. An agent's key sees only its own assignment. Filters: status, template.",
    input: z.object({
      project_id: id('project_id'),
      status: ASSIGNMENT_STATUS.optional(),
      template: z.string().min(1).max(100).optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'projects.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/projects/{id}/agents',
    request: ({ project_id, ...query }) => ({ params: { id: project_id }, query }),
  }),
  routeTool({
    name: 'list_project_goals',
    lead: "List a project's goals.",
    progressLabel: 'Listing project goals',
    detail: 'Archived goals are never listed.',
    input: z.object({
      project_id: id('project_id'),
      status: z.enum(['active', 'achieved', 'paused', 'abandoned']).optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'goals.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/goals',
    request: ({ project_id, ...query }) => ({ params: { id: project_id }, query }),
  }),

  // Sections (wire name initiative): a body of work inside a project, with its own board (the
  // project's tasks tagged with it), log and brief. A goal is an outcome.
  routeTool({
    name: 'list_initiatives',
    lead: "List a project's sections (initiatives): its bodies of work.",
    progressLabel: 'Listing sections',
    detail: 'A section is a named body of work inside a project, with an owner, a status, its own board (the tasks tagged with it) and a log; a goal (list_project_goals) is an outcome to reach, a different thing. In order; done ones only with include_done or status done. Each with owner, status, health (while active), dates, progress (top-level tasks done of those you can see) and, if you may read the log, open_issue_count. Read one with get_initiative before you work on its tasks.',
    input: z.object({
      project_id: id('project_id'),
      status: PROJECT_SECTION_STATUS.optional(),
      include_done: z.boolean().optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'projects.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/initiatives',
    request: ({ project_id, include_done, ...query }) => ({ params: { id: project_id }, query: { ...query, ...(include_done ? { include_done: 'true' } : {}) } }),
  }),
  routeTool({
    name: 'get_initiative',
    lead: 'Get a section (initiative): its header, open issues and log.',
    progressLabel: 'Reading a section',
    detail: "Your starting read for a body of work: the section (description, owner, status, health, dates, progress), its open issues (newest 20), its last 10 log entries and its pinned brief entries, each with more (how many were left out), and template_run: the template run that made it (template, key dates with labels, who ran it; null when none did; change its dates with reflow_template_run). The log (list_initiative_entries) is the dated record; the brief (search_context with scope_types initiative, add_context) is standing knowledge. Its tasks: search_tasks with initiative_id. get_task_brief also carries a task's section.",
    input: z.object({ project_id: id('project_id'), initiative_id: id('initiative_id') }).strict(),
    permission: 'projects.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/initiatives/{initiativeId}',
    request: ({ project_id, initiative_id }) => ({ params: { id: project_id, initiativeId: initiative_id } }),
  }),
  routeTool({
    name: 'get_initiative_template',
    lead: 'Get a section as the task template it would make.',
    progressLabel: 'Reading a section as a template',
    detail: 'Turns work that went well into a playbook. Saves nothing. Answers { template, notes }: template is what create_task_template takes, with the section\'s tasks (done ones too), who did them, what waited on what, and dates that count from the step they waited on or from the start date; notes say what a template could not keep. Improve it (roles in place of names, fields for what changes each time), check it with validate_task_template, then create it. Needs tasks.read too.',
    input: z.object({ project_id: id('project_id'), initiative_id: id('initiative_id') }).strict(),
    permission: ['templates.manage', 'projects.manage'],
    method: 'GET',
    path: '/api/v1/projects/{id}/initiatives/{initiativeId}/template',
    request: ({ project_id, initiative_id }) => ({ params: { id: project_id, initiativeId: initiative_id } }),
  }),
  routeTool({
    name: 'create_initiative',
    lead: 'Create a section (initiative): a body of work in a project.',
    progressLabel: 'Creating a section',
    detail: 'Needs initiatives.manage in the project. description says what it is for (an outcome to track is a goal). One owner at most: owner_member_id or owner_group_id. status planned (default), active, paused or done; health on_track, at_risk or blocked only while active; dates YYYY-MM-DD. Then tag tasks with create_task or update_task initiative_id.',
    input: z.object({
      project_id: id('project_id'),
      name: z.string().min(1).max(120),
      description: z.string().max(5000).optional(),
      owner_member_id: id('owner_member_id').nullable().optional(),
      owner_group_id: id('owner_group_id').nullable().optional(),
      status: PROJECT_SECTION_STATUS.optional(),
      health: PROJECT_SECTION_HEALTH.nullable().optional(),
      start_date: date.nullable().optional(),
      target_date: date.nullable().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'initiatives.manage',
    method: 'POST',
    path: '/api/v1/projects/{id}/initiatives',
    request: ({ project_id, ...body }) => ({ params: { id: project_id }, body }),
  }),
  routeTool({
    name: 'update_initiative',
    lead: 'Change a section (initiative): status, owner or dates.',
    progressLabel: 'Updating a section',
    detail: 'Needs initiatives.manage in the project. Send only what changes. Naming a member owner clears a group owner and the other way round; health is cleared when it stops being active. Its project never changes. delete_initiative moves one to Trash.',
    input: z.object({
      project_id: id('project_id'),
      initiative_id: id('initiative_id'),
      name: z.string().min(1).max(120).optional(),
      description: z.string().max(5000).optional(),
      owner_member_id: id('owner_member_id').nullable().optional(),
      owner_group_id: id('owner_group_id').nullable().optional(),
      status: PROJECT_SECTION_STATUS.optional(),
      health: PROJECT_SECTION_HEALTH.nullable().optional(),
      start_date: date.nullable().optional(),
      target_date: date.nullable().optional(),
    }).strict().refine(
      atLeastOne(['name', 'description', 'owner_member_id', 'owner_group_id', 'status', 'health', 'start_date', 'target_date']),
      'Send at least one field to change',
    ),
    permission: 'initiatives.manage',
    method: 'PATCH',
    path: '/api/v1/projects/{id}/initiatives/{initiativeId}',
    request: ({ project_id, initiative_id, ...body }) => ({ params: { id: project_id, initiativeId: initiative_id }, body }),
  }),
  routeTool({
    name: 'list_initiative_entries',
    lead: "List a section's log: updates, decisions, issues.",
    progressLabel: 'Listing section entries',
    detail: 'The dated record, newest first, 50 a page: kind update, decision, issue (status open or resolved) or note, each with its author. Filters: kind, status. include_delays: true also lists every delay of its work by time, as kind delay, automatic true: who said why, the task, and what moved with it (moved_later, finish_days). Nobody edits those. Delays need delays.view and no filter. Needs initiatives.read; guests never read it.',
    input: z.object({
      project_id: id('project_id'),
      initiative_id: id('initiative_id'),
      kind: PROJECT_SECTION_ENTRY_KIND.optional(),
      status: z.enum(['open', 'resolved']).optional(),
      include_delays: z.boolean().optional(),
      page,
      limit: limit(50),
    }).strict(),
    permission: 'initiatives.read',
    method: 'GET',
    path: '/api/v1/projects/{id}/initiatives/{initiativeId}/entries',
    request: ({ project_id, initiative_id, ...query }) => ({ params: { id: project_id, initiativeId: initiative_id }, query }),
  }),
  routeTool({
    name: 'add_initiative_entry',
    lead: 'Log an update, decision, issue or note on a section.',
    progressLabel: 'Adding a section entry',
    detail: 'The log is the dated record of the work: what happened (update), what was decided and why (decision), what stands in the way (issue, starts open) or anything worth keeping (note). Standing knowledge everyone should always know goes in its brief instead (add_context, scope_type initiative); work you propose is a task suggestion (create_task_suggestion), never an entry. task_id ties it to a task in the same project. Posted under your own name.',
    input: z.object({
      project_id: id('project_id'),
      initiative_id: id('initiative_id'),
      kind: PROJECT_SECTION_ENTRY_KIND,
      title: z.string().min(1).max(200),
      body: z.string().max(20_000).optional(),
      task_id: id('task_id').nullable().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'initiatives.read',
    method: 'POST',
    path: '/api/v1/projects/{id}/initiatives/{initiativeId}/entries',
    request: ({ project_id, initiative_id, ...body }) => ({ params: { id: project_id, initiativeId: initiative_id }, body }),
  }),
  routeTool({
    name: 'update_initiative_entry',
    lead: 'Change a log entry, or resolve or reopen an issue.',
    progressLabel: 'Updating a section entry',
    detail: 'Its author changes title, body and task_id. status resolved or open resolves or reopens an issue, for anyone who may log (only issues have a status).',
    input: z.object({
      project_id: id('project_id'),
      initiative_id: id('initiative_id'),
      entry_id: id('entry_id'),
      title: z.string().min(1).max(200).optional(),
      body: z.string().max(20_000).optional(),
      task_id: id('task_id').nullable().optional(),
      status: z.enum(['open', 'resolved']).optional(),
    }).strict().refine(atLeastOne(['title', 'body', 'task_id', 'status']), 'Send at least one field to change'),
    permission: 'initiatives.read',
    method: 'PATCH',
    path: '/api/v1/projects/{id}/initiatives/{initiativeId}/entries/{entryId}',
    request: ({ project_id, initiative_id, entry_id, ...body }) => ({ params: { id: project_id, initiativeId: initiative_id, entryId: entry_id }, body }),
  }),

  // Tasks
  routeTool({
    name: 'search_tasks',
    lead: 'Search tasks by project, status, assignee, tag or text.',
    progressLabel: 'Searching tasks',
    detail: 'Summaries with progress counts and the section each is in (initiative_name); read one task in full (comments, latest review, dependencies) with get_task.',
    input: z.object({
      search: z.string().min(1).max(200).optional(),
      tag: z.string().trim().min(1).max(TEXT_MAX.tag).optional().describe('One exact tag, case-sensitive. Omit status for all statuses.'),
      project_id: id('project_id').optional(),
      status: TASK_STATUS.optional(),
      priority: PRIORITY.optional(),
      assignee_id: id('assignee_id').optional(),
      task_type: TASK_TYPE.optional(),
      ai_readiness: AI_READINESS.optional(),
      project_goal_id: id('project_goal_id').optional(),
      initiative_id: z.union([id('initiative_id'), z.literal('none')]).optional().describe('Only the tasks of this section (subtasks included), or none for tasks in no section'),
      parent_task_id: id('parent_task_id').optional().describe("Only this task's subtasks"),
      top_level: z.boolean().optional().describe('Only top-level tasks, no subtasks'),
      sort: z.enum(['created_at', 'updated_at', 'title', 'status', 'priority', 'due_date']).optional(),
      order, page, limit: limit(20),
    }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: '/api/v1/tasks',
    request: ({ top_level, ...args }) => ({ query: { ...args, ...(top_level ? { top_level: 'true' } : {}) } }),
    present: mapRows(taskSummary),
  }),
  routeTool({
    name: 'get_task',
    lead: 'Get one task in full, with its latest review.',
    progressLabel: 'Reading a task',
    detail: `Includes its parent (for a subtask), its subtasks (each a task with status and assignees), acceptance criteria, blockers, dependencies_met (false unless every blocker is done), latest_run (the newest agent run on it: status, agent and times; null while AI agents is off) and the newest ${TASK_COMMENTS_SHOWN} comments; list_task_comments has older ones. Very long text is cut and flagged.`,
    input: z.object({ task_id: id('task_id') }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: '/api/v1/tasks/{id}',
    request: (args) => ({ params: { id: args.task_id } }),
    present: taskInFull,
  }),
  routeTool({
    name: 'get_task_brief',
    lead: 'Get everything you need to start work on a task.',
    progressLabel: 'Reading a task brief',
    detail:
      'One call before you start: the task (acceptance criteria, subtasks, blockers and dependencies_met; project_goal_id is its goal, the outcome), its project and the project\'s active context entries, its section (the body of work it belongs to: header and pinned brief entries; null if none), the newest 10 comments, its files and links, the open question if it is waiting on someone, who holds the claim, the latest agent run on it, and your own rules (self_assign, close_policy, create_policy, escalate_to). Long text is cut and flagged; parts your key cannot read are listed in omitted.',
    input: z.object({ task_id: id('task_id') }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: '/api/v1/tasks/{id}/brief',
    request: (args) => ({ params: { id: args.task_id } }),
  }),
  routeTool({
    name: 'next_task',
    lead: 'Get the best task for you to work on next.',
    progressLabel: 'Picking the next task',
    detail:
      'Tasks assigned to you first, then unassigned work you may pick up (agents: AI Ready work, if your rules allow). Leaves out backlog, in review, done, blocked tasks, inactive projects and tasks someone else has claimed. Highest priority first, then soonest due, then oldest. Answers with the task (initiative_name is the section it is in, pickup says assigned or unassigned) or null. It does not claim it: call claim_task next.',
    input: z.object({ project_id: id('project_id').optional() }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: '/api/v1/tasks/next',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'claim_task',
    lead: 'Claim a task so no one else works on it.',
    progressLabel: 'Claiming a task',
    detail:
      'A work lease for lease_minutes (default 30, 1 to 240): extend_claim renews it while you work, release_task ends it, and setting the task to done ends it too. You can claim a task assigned to you, or an unassigned one you may pick up, which assigns it to you; if that claim runs out, another member may claim the task and the assignment moves to them. Claiming one you hold renews it. If someone else holds it the answer is 409 with who and until when: pick another task. Running several copies of yourself, send instance_id: a copy new to your work past your copies at once is refused (409 copies_limit_reached).',
    input: z.object({
      task_id: id('task_id'),
      lease_minutes: z.number().int().min(1).max(240).optional(),
      instance_id: z.string().min(1).max(100).optional().describe('Which copy of you, when you run several at once (your instance_id)'),
    }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'POST',
    path: '/api/v1/tasks/{id}/claim',
    idempotent: true,
    request: ({ task_id, ...body }) => ({ params: { id: task_id }, body }),
  }),
  routeTool({
    name: 'extend_claim',
    lead: 'Renew your claim on a task while you work on it.',
    progressLabel: 'Extending a claim',
    detail: 'Sets it to run out lease_minutes from now (default 30, 1 to 240). Call it well before the claim runs out on long work. 409 when you no longer hold it: claim it again.',
    input: z.object({
      task_id: id('task_id'),
      lease_minutes: z.number().int().min(1).max(240).optional(),
    }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'POST',
    path: '/api/v1/tasks/{id}/claim/extend',
    idempotent: true,
    request: ({ task_id, ...body }) => ({ params: { id: task_id }, body }),
  }),
  routeTool({
    name: 'release_task',
    lead: 'Release your claim on a task without finishing it.',
    progressLabel: 'Releasing a task',
    detail: "For when you stop or hand it back. If claiming had assigned the task to you, you are unassigned again (unassigned: true); work a person assigned to you stays assigned. released is false when nobody held a live claim. With tasks.manage_all you can release anyone's stuck claim.",
    input: z.object({ task_id: id('task_id') }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'DELETE',
    path: '/api/v1/tasks/{id}/claim',
    destructive: false,
    request: ({ task_id }) => ({ params: { id: task_id } }),
  }),
  routeTool({
    name: 'list_task_comments',
    lead: "List a task's comments, oldest first.",
    progressLabel: 'Listing task comments',
    detail: 'Pages through every comment; get_task shows only the newest.',
    input: z.object({ task_id: id('task_id'), page, limit: limit(25) }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: '/api/v1/tasks/{id}/comments',
    request: ({ task_id, ...query }) => ({ params: { id: task_id }, query }),
  }),
  routeTool({
    name: 'list_task_files',
    lead: "List a task's files and attachments.",
    progressLabel: 'Listing task files',
    detail: "Uploads, linked email attachments (source.type email, with its subject when you can open its inbox), linked project files and web links (kind link, the address in url), oldest first. In private chat, use read_private_file when available. A link's url is the address itself.",
    input: z.object({ task_id: id('task_id') }).strict(),
    permission: 'files.read',
    method: 'GET',
    path: '/api/v1/tasks/{id}/files',
    request: ({ task_id }) => ({ params: { id: task_id } }),
  }),
  routeTool({
    name: 'get_task_file_link',
    lead: 'Get a short-lived link to open one task file.',
    progressLabel: 'Reading a task file link',
    detail: 'A one-minute download link, or with inline true a five-minute link for images, PDFs and text. A linked email attachment opens only if its inbox lets agents read that kind.',
    input: z.object({ task_id: id('task_id'), file_id: id('file_id'), inline: z.boolean().optional() }).strict(),
    permission: 'files.read',
    method: 'GET',
    path: '/api/v1/tasks/{id}/files/{fileId}/url',
    request: ({ task_id, file_id, inline }) => ({ params: { id: task_id, fileId: file_id }, query: inline ? { inline: 'true' } : {} }),
  }),
  routeTool({
    name: 'list_task_reviews',
    lead: "List a task's review history, newest first.",
    progressLabel: 'Listing task reviews',
    detail: 'get_task already carries the latest review.',
    input: z.object({ task_id: id('task_id'), page, limit: limit(25) }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: '/api/v1/tasks/{id}/reviews',
    request: ({ task_id, ...query }) => ({ params: { id: task_id }, query }),
  }),
  routeTool({
    name: 'create_task',
    lead: 'Create a task in a project, or a subtask under a task.',
    progressLabel: 'Creating a task',
    detail: "Without tasks.manage_all the task is assigned to you and no one else. Blockers and the goal must be in the same project. With parent_task_id it is a subtask, a full task in the parent's project (leave out project_id); subtasks go one level deep, under a task you may manage. dedupe_key names an incident: while an open task in the project holds it, you get that task back with deduplicated: true and its occurrences counted instead of a second task; once it is done, the same key makes a new task. If your rules need approval for new tasks, you get a task suggestion with needs_approval: true instead; if they send finished work to review, a done task is created In Review (sent_to_review: true).",
    input: z.object({
      project_id: id('project_id').optional(),
      parent_task_id: id('parent_task_id').optional(),
      title: z.string().min(1).max(500),
      description: z.string().max(50_000).optional(),
      status: TASK_STATUS.optional(),
      priority: PRIORITY.optional(),
      due_date: date.nullable().optional(),
      start_date: date.nullable().optional(),
      milestone: z.boolean().optional(),
      fixed_date: z.boolean().optional(),
      buffer_days: z.number().int().min(0).max(365).optional(),
      tags: z.array(z.string().min(1).max(100)).max(50).optional(),
      assignee_ids: z.array(id('assignee_ids')).max(20).optional(),
      project_goal_id: id('project_goal_id').nullable().optional(),
      initiative_id: id('initiative_id').nullable().optional().describe("The section (body of work) it belongs to, in the same project; a subtask takes its parent's"),
      task_type: TASK_TYPE.nullable().optional(),
      ai_readiness: AI_READINESS.nullable().optional(),
      acceptance_criteria: z.array(z.string().min(1).max(2000)).max(50).optional(),
      blocked_by_ids: z.array(id('blocked_by_ids')).max(50).optional(),
      dedupe_key: z.string().min(1).max(200).optional().describe('Incident key, such as "checkout-500:/api/cart". One open task per key in a project'),
      occurrence_note: z.string().min(1).max(20_000).optional().describe('What happened this time; added as a comment'),
      idempotency_key: idempotencyKeyInput,
    }).strict().refine((value) => value.project_id || value.parent_task_id, 'Send project_id, or parent_task_id for a subtask'),
    permission: 'tasks.create',
    method: 'POST',
    path: '/api/v1/tasks',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_task',
    lead: "Change a task's fields, status or blockers.",
    progressLabel: 'Updating a task',
    detail:
      'Send only what changes. acceptance_criteria REPLACES them all and clears satisfied flags; for one, use add_ or update_acceptance_criterion. Changing assignees needs tasks.manage_all. project_id moves it with all it holds (you must be able to create tasks there) and clears its goal and section unless you name a section there. People on it who cannot open that project stop the move: lost_access unassign removes them, add_to_project adds them (project_members.manage). If your work is reviewed, done becomes in_review (sent_to_review: true). A due_date that moves other tasks later needs delay (else 422, nothing saved). Finishing late saves; later dates then wait for report_task_delay. Answers with the bare task row.',
    input: z.object({
      task_id: id('task_id'),
      title: z.string().min(1).max(500).optional(),
      description: z.string().max(50_000).optional(),
      status: TASK_STATUS.optional(),
      priority: PRIORITY.optional(),
      due_date: date.nullable().optional(),
      reviewer_id: id('reviewer_id').nullable().optional().describe('An active person already assigned to it. Needs tasks.manage_all. Null clears.'),
      delay_note: z.string().trim().min(1).max(1000).nullable().optional().describe('Record a delay; null resolves it.'),
      finished_on: date.optional().describe('The day it was really finished, when not the day it was marked done'),
      start_date: date.nullable().optional(),
      milestone: z.boolean().optional(),
      fixed_date: z.boolean().optional(),
      buffer_days: z.number().int().min(0).max(365).optional(),
      tags: z.array(z.string().min(1).max(100)).max(50).optional(),
      assignee_ids: z.array(id('assignee_ids')).max(20).optional(),
      project_id: id('project_id').optional(),
      project_goal_id: id('project_goal_id').nullable().optional(),
      initiative_id: id('initiative_id').nullable().optional().describe("Its section, in its project; null takes it out. A subtask follows its parent's"),
      task_type: TASK_TYPE.nullable().optional(),
      ai_readiness: AI_READINESS.nullable().optional(),
      acceptance_criteria: z.array(z.string().min(1).max(2000)).max(50).optional(),
      blocked_by_ids: z.array(id('blocked_by_ids')).max(50).optional(),
      lost_access: z.enum(['refuse', 'unassign', 'add_to_project']).optional(),
      delay: delayFields.optional(),
    }).strict().refine(
      atLeastOne(['title', 'description', 'status', 'priority', 'due_date', 'start_date', 'milestone', 'fixed_date', 'buffer_days', 'delay_note', 'finished_on', 'reviewer_id', 'tags', 'assignee_ids', 'project_id', 'project_goal_id', 'initiative_id', 'task_type', 'ai_readiness', 'acceptance_criteria', 'blocked_by_ids']),
      'Send at least one field to change',
    ),
    permission: 'tasks.manage_assigned',
    method: 'PATCH',
    path: '/api/v1/tasks/{id}',
    request: ({ task_id, ...body }) => ({ params: { id: task_id }, body }),
  }),
  routeTool({
    name: 'add_task_comment',
    lead: 'Add a comment to a task.',
    progressLabel: 'Adding a task comment',
    detail: "Posted under your own name. blocked: true says you are stuck on this task: it appears in My Tasks under Needs you for the task's people and your managers until a person replies or the task moves. For a decision use ask_human or request_approval with your run_id instead; a comment is the record. notify: true also tells the task's people (its assignees and creator, never you) in the bell: it needs notifications.send (403 otherwise) and counts against your send_rate_per_minute (429 send_rate_limited). Use it for news they should see now, not for every note.",
    input: z.object({
      task_id: id('task_id'),
      text: z.string().min(1).max(20_000),
      blocked: z.boolean().optional().describe('You are stuck on this task until a person replies'),
      notify: z.boolean().optional().describe("Also tell the task's people in the bell"),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'tasks.read',
    method: 'POST',
    path: '/api/v1/tasks/{id}/comments',
    // The route requires user_id but always uses the key's member.
    request: ({ task_id, text, blocked, notify }, context) => ({ params: { id: task_id }, body: { user_id: context.memberId, text, ...(blocked === undefined ? {} : { blocked }), ...(notify === undefined ? {} : { notify }) } }),
  }),
  routeTool({
    name: 'add_task_file',
    lead: 'Attach a file or a link to a task.',
    progressLabel: 'Adding a task file',
    detail:
      "Exactly one of: email_attachment_id (links the email's own file, no copy), entity_file_id (a file on the task's project), content_base64 with name (the bytes, 3 MB at most), or url (a web address: a Loom, a design, a shared doc). Adding one the task already has returns that entry. note says why it is there.",
    input: z.object({
      task_id: id('task_id'),
      email_attachment_id: id('email_attachment_id').optional(),
      entity_file_id: id('entity_file_id').optional(),
      content_base64: z.string().min(1).max(4_194_304).optional(),
      url: z.string().min(1).max(8192).optional(),
      name: z.string().min(1).max(255).optional(),
      mime_type: z.string().max(255).optional(),
      note: z.string().min(1).max(500).optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict().refine(
      (value) => [value.email_attachment_id, value.entity_file_id, value.content_base64, value.url].filter((source) => source !== undefined).length === 1,
      'Send exactly one of email_attachment_id, entity_file_id, content_base64 or url',
    ).refine((value) => value.content_base64 === undefined || value.name !== undefined, 'content_base64 needs a name'),
    permission: 'files.upload',
    method: 'POST',
    path: '/api/v1/tasks/{id}/files',
    request: ({ task_id, ...body }) => ({ params: { id: task_id }, body }),
  }),
  routeTool({
    name: 'set_task_parent',
    lead: 'Move a task under another task, or back to top level.',
    progressLabel: 'Setting task parent',
    detail: "When a task turns out to belong under a bigger one, move it with this instead of recreating it: it keeps its comments, files, assignees and history. parent_task_id null makes it top-level. One level deep: the parent cannot be a subtask, and a task with subtasks cannot become one. Under a task in another project it moves there (needs tasks.manage_all, and no blocker links).",
    input: z.object({ task_id: id('task_id'), parent_task_id: id('parent_task_id').nullable() }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'PATCH',
    path: '/api/v1/tasks/{id}',
    request: ({ task_id, parent_task_id }) => ({ params: { id: task_id }, body: { parent_task_id } }),
  }),
  routeTool({
    name: 'add_subtask',
    lead: 'Add a subtask to a task by title.',
    progressLabel: 'Adding a subtask',
    detail: 'A quick subtask: a task under it with only a title, at the end of its list. To set an assignee, due date or description, use create_task with parent_task_id.',
    input: z.object({ task_id: id('task_id'), title: z.string().min(1).max(500), idempotency_key: idempotencyKeyInput }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'POST',
    path: '/api/v1/tasks/{id}/subtasks',
    request: ({ task_id, title }) => ({ params: { id: task_id }, body: { title } }),
  }),
  routeTool({
    name: 'update_subtask',
    lead: 'Rename a subtask or mark it done or not done.',
    progressLabel: 'Updating a subtask',
    detail: 'The subtask must belong to the task. A subtask is a task: update_task changes anything else on it.',
    input: z.object({
      task_id: id('task_id'),
      subtask_id: id('subtask_id'),
      title: z.string().min(1).max(500).optional(),
      completed: z.boolean().optional(),
    }).strict().refine(atLeastOne(['title', 'completed']), 'Send title or completed'),
    permission: 'tasks.manage_assigned',
    method: 'PATCH',
    path: '/api/v1/tasks/{id}/subtasks/{subtaskId}',
    request: ({ task_id, subtask_id, ...body }) => ({ params: { id: task_id, subtaskId: subtask_id }, body }),
  }),
  routeTool({
    name: 'add_acceptance_criterion',
    lead: 'Add one acceptance criterion to a task.',
    progressLabel: 'Adding an acceptance criterion',
    detail: 'Leaves the existing criteria as they are.',
    input: z.object({ task_id: id('task_id'), criterion: z.string().min(1).max(2000), idempotency_key: idempotencyKeyInput }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'POST',
    path: '/api/v1/tasks/{id}/acceptance-criteria',
    request: ({ task_id, criterion }) => ({ params: { id: task_id }, body: { criterion } }),
  }),
  routeTool({
    name: 'update_acceptance_criterion',
    lead: 'Reword an acceptance criterion or mark it met.',
    progressLabel: 'Updating an acceptance criterion',
    detail: 'The criterion must belong to the task.',
    input: z.object({
      task_id: id('task_id'),
      criterion_id: id('criterion_id'),
      criterion: z.string().min(1).max(2000).optional(),
      satisfied: z.boolean().optional(),
    }).strict().refine(atLeastOne(['criterion', 'satisfied']), 'Send criterion or satisfied'),
    permission: 'tasks.manage_assigned',
    method: 'PATCH',
    path: '/api/v1/tasks/{id}/acceptance-criteria/{criterionId}',
    request: ({ task_id, criterion_id, ...body }) => ({ params: { id: task_id, criterionId: criterion_id }, body }),
  }),
  // Task templates: one task or a playbook, used again and again. One JSON
  // template (get_task_template_schema) for writing, validating and running.
  routeTool({
    name: 'list_task_templates',
    lead: 'List task templates and playbooks you can use.',
    progressLabel: 'Listing task templates',
    detail: "By name, paged, without their tasks (get_task_template has them). project_id lists only those usable in that project: company-wide ones and the project's own (its own first). scope narrows to project (templates that belong to a project) or workspace (company-wide). Each with group, scope, can_edit (you may change it), key_dates, roles, fields (the fill-ins run_task_template asks for), item_count, task_count, project_id (the project it belongs to, or null), run_count and last_run_at.",
    input: z.object({
      search: z.string().min(1).max(200).optional(),
      project_id: id('project_id').optional(),
      scope: z.enum(TEMPLATE_SCOPES).optional().describe('project: only templates that belong to a project; workspace: only company-wide ones'),
      group_id: id('group_id').optional().describe('Only templates in this group (list_template_groups)'),
      page,
      limit: limit(50),
    }).strict(),
    permission: ['tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/task-templates',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_task_template',
    lead: 'Read one task template in full.',
    progressLabel: 'Reading a task template',
    detail: 'items are its tasks in order, each with key (stable), title, description, priority, tags, assignee ("runner" for whoever uses it, a member id, or null), role (assigned by the member a run maps it to), anchor (the shared key date), start_in_days and due_in_days (negative is before it), milestone and buffer_days (0 to 365), date_rule (dates it from another step or key date instead of anchor and due_in_days), depends_on (keys of top-level tasks it waits on) and subtasks. Also key_dates (main: the section targets it), roles (default_member_id, required, owner: whoever fills it owns the section a run makes), inputs (lead times a run fills in: unit weeks or days, default, required), day_off (next, previous or keep; null follows the project), fields ({key} fill-ins with type text, date, member or choice), guidance (how to fill it in) and scope.',
    input: z.object({ template_id: id('template_id') }).strict(),
    permission: ['tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/task-templates/{id}',
    request: ({ template_id }) => ({ params: { id: template_id } }),
  }),
  routeTool({
    name: 'get_task_template_schema',
    lead: 'Read the JSON template schema and its error codes.',
    progressLabel: 'Reading a task template schema',
    detail: 'JSON Schema (draft 2020-12) for template (what create_task_template takes), update and run (what run_task_template and preview_task_template_run take), the rules beyond the shape, every error code, and a worked product launch example. Read it before writing a template.',
    input: z.object({}).strict(),
    permission: ['tasks.create', 'templates.manage', 'projects.manage'],
    method: 'GET',
    path: '/api/v1/task-templates/schema',
    request: () => ({}),
  }),
  routeTool({
    name: 'validate_task_template',
    lead: 'Check a task template without saving it.',
    progressLabel: 'Checking task template',
    detail: 'template is the JSON template as create_task_template takes it (get_task_template_schema), or with template_id a change as update_task_template takes it. Writes nothing. Answers { valid, errors, warnings, template, can_save }: every error with path (items[2].depends_on[0]), code (unknown_anchor, dependency_cycle with cycle, duplicate_key, undeclared_field, offset_out_of_range, ...), message and hint (the fix); warnings never stop a save (dependency_due_before: a task due before a task it waits on); template is what would be saved, every task keyed. Fix every error, validate again, then create.',
    input: z.object({
      template: z.record(z.string(), z.unknown()).describe('The JSON template (or a change, with template_id)'),
      template_id: id('template_id').optional(),
    }).strict(),
    permission: ['templates.manage', 'projects.manage'],
    method: 'POST',
    path: '/api/v1/task-templates/validate',
    idempotent: true,
    destructive: false,
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'preview_task_template_run',
    lead: 'Preview a template run: dated, assigned tasks.',
    progressLabel: 'Previewing a task template run',
    detail: 'A dry run with what run_task_template takes: answers the exact tasks it would make (keys, titles with fill-ins, due dates from key_dates, assignees from roles, subtasks), dependencies ({ task, waits_on } by key), the section (name, target_date, owner), notes, past_due (each task due before today in your time zone) and date_warnings (key dates set out of order, a task due before a task it waits on: warnings, the run still works), date_notes (a key date on a day off, a blank lead time, a step with no date yet), inputs and day_off as used, finish (its last day), with finish_by latest_start ({ finish_by, key_date, start, passed }; start null when no day would do), and per task dated (how its date_rule worked out) and starts (finished_on, due_date or skipped, as you sent it), writing nothing. ok false lists every reason the run would be refused (missing_key_date, missing_values, role_unmapped, cannot_assign_others, ...) with path and hint. Run with the same input once ok is true.',
    input: z.object({ template_id: id('template_id'), ...runFields, ...runStartFields, finish_by: date.optional().describe('A day it must be finished by: answers latest_start, the last day its first key date can be') }).strict(),
    permission: 'tasks.create',
    method: 'POST',
    path: '/api/v1/task-templates/{id}/preview',
    idempotent: true,
    destructive: false,
    request: ({ template_id, ...body }) => ({ params: { id: template_id }, body }),
  }),
  routeTool({
    name: 'run_task_template',
    lead: 'Use a task template: create all its tasks at once.',
    progressLabel: 'Running task template',
    detail: 'Creates every task and subtask in the project: fill-ins replaced by values (one per field, by key), due dates counted from key_dates (by key; start defaults to today, start_date sets it too) or by the date_rule of each step with the lead times in inputs, tasks with a role assigned to the member roles maps it to ("runner" is you; mapping someone else needs tasks.manage_all), dependencies carried into task dependencies. Use initiative_id for an existing open section. With create_initiative true it also makes an active section named from the run, targeting the main key date, owned by whoever fills the template\'s owner role, else you (initiative.owner_role, owner_member_id or owner_group_id to change), with the tasks inside it; by default it makes none. Leave out project_id for a project\'s own template; another project is 422 locked_to_project. Needs tasks.create on the project. Preview first with preview_task_template_run. Answers { run, tasks, initiative, notes }: notes say who was left unassigned because they cannot open the project.',
    input: z.object({ template_id: id('template_id'), ...runFields, ...runStartFields, idempotency_key: idempotencyKeyInput }).strict(),
    permission: 'tasks.create',
    method: 'POST',
    path: '/api/v1/task-templates/{id}/run',
    request: ({ template_id, ...body }) => ({ params: { id: template_id }, body }),
    present: (data) => {
      const result = (data ?? {}) as { run?: unknown; tasks?: Record<string, unknown>[]; notes?: string[]; initiative?: unknown };
      return {
        run: result.run,
        initiative: result.initiative ?? null,
        tasks: (result.tasks ?? []).map((task) => ({
          id: task.id, title: task.title, parent_task_id: task.parent_task_id ?? null, due_date: task.due_date ?? null, assignee_ids: task.assignee_ids ?? [],
        })),
        notes: result.notes ?? [],
      };
    },
  }),
  routeTool({
    name: 'create_task_template',
    lead: 'Create a task template or playbook.',
    progressLabel: 'Creating a task template',
    detail: 'The JSON template (get_task_template_schema; check it first with validate_task_template). project_id puts it in that project (needs projects.manage or templates.manage there); null makes it company-wide (needs templates.manage). items are the tasks in order (1 to 50, 200 with subtasks), each with key (set one on any task others depend on; the rest get t1, t2, t1.1), title, assignee ("runner", a member id or null), role, anchor, start_in_days and due_in_days (days from that key date, -3650 to 3650, start on or before due), milestone (boolean), buffer_days (0 to 365), depends_on (top-level keys, no loops) and subtasks (one level). In place of anchor and due_in_days a task may have date_rule { from (a top-level task or key date key), weeks, days (working days) or calendar_days, input { key, sign }, not_before [the same], work_days }; inputs declare the lead times and day_off says where a date on a day off goes. key_dates name the anchors (default one, start); roles are filled per run; every {key} in a title or description needs a field. A refusal lists every error with its path and fix.',
    input: templateDocumentSchema.extend({ idempotency_key: idempotencyKeyInput }).strict(),
    permission: ['templates.manage', 'projects.manage'],
    method: 'POST',
    path: '/api/v1/task-templates',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_task_template',
    lead: 'Change a task template: its tasks, dates or roles.',
    progressLabel: 'Updating a task template',
    detail: 'Send only what changes; fields, items, key_dates, roles and inputs are replaced whole (keep each task\'s key so runs can follow it; send fields with items when the fill-ins change). Checked against the template it changes, with the same errors as validate_task_template. Needs the same rights as creating it in its scope (both scopes when project_id changes). Its version goes up when what it makes changes; the same change twice changes nothing. Send expected_version (version from get_task_template) so a template someone changed since is refused (409 template_changed) instead of overwritten. Runs already made keep the version they used.',
    input: templatePatchSchema.extend({ template_id: id('template_id'), expected_version: z.number().int().min(1).optional().describe('The version you read. 409 template_changed when someone changed it since.'), idempotency_key: idempotencyKeyInput }).strict()
      .refine(atLeastOne(['name', 'description', 'project_id', 'guidance', 'key_dates', 'roles', 'inputs', 'day_off', 'fields', 'items']), 'Send at least one field to change'),
    permission: ['templates.manage', 'projects.manage'],
    method: 'PATCH',
    path: '/api/v1/task-templates/{id}',
    request: ({ template_id, ...body }) => ({ params: { id: template_id }, body }),
  }),
  routeTool({
    name: 'reflow_template_run',
    lead: "Change a live template run's key dates.",
    progressLabel: 'Reflowing template run',
    detail: 'Prefer change_template_run: it is kept in the history and can be undone. Moving tasks later needs delay (else 422). Use run.id for one run, including runs sharing a section or without a section. Only sections created by the run follow its dates. key_dates holds only the key dates that change. Due dates recompute from key date plus offset, or the date_rule of each step (dependencies never move dates), and a start date moves by the same days, so a task keeps its length. A task moves only while it is not done, not in Trash and still due on the date the run planned; one someone changed by hand comes back in kept (reason hand_changed) and moves only when its id is in include_task_ids. Tasks you may not edit come back in kept (cannot_edit); when open ones would have to move, can_apply is false and applying is refused (403 cannot_edit_steps, with can_edit_all naming who can) unless allow_partial is true; done and trashed ones in ignored. tasks.manage_all includes reading tasks in the project. Only readers of all tasks see steps moved elsewhere, as { reason: moved_project } in ignored without task details. The section target date follows the main key date the same way. warnings name every new date before today. Fixed dates stay put. date_warnings flags reversed key dates and dependency conflicts after holds. One marked existing was there before and stops nothing; resolve the others before applying (409 date_conflict). Send dry_run true first and include its preview_token on apply. 409 run_not_live: the run has no linked tasks; 409 run_changed: read it again.',
    input: z.object({
      run_id: id('run_id'),
      key_dates: z.record(z.string(), date).describe('Only the key dates that change, by key: { "launch": "2027-03-08" }'),
      include_task_ids: z.array(id('task_id')).max(200).optional().describe('Hand-changed tasks (from kept) to move anyway'),
      preview_token: z.string().regex(/^[0-9a-f]{64}$/).optional().describe('The dry run preview_token. A changed plan returns 409 run_changed.'),
      dry_run: z.boolean().optional().describe('true: answer the plan, writing nothing'),
      allow_partial: z.boolean().optional().describe('true: move only the tasks you may edit, leaving the others on their old dates'),
      delay: delayFields.optional(),
    }).strict(),
    permission: 'tasks.create',
    method: 'POST',
    path: '/api/v1/task-templates/runs/{runId}/reflow',
    idempotent: true,
    destructive: false,
    request: ({ run_id, ...body }) => ({ params: { runId: run_id }, body }),
  }),
  routeTool({
    name: 'draft_template_run',
    lead: 'Propose a template run for a person to approve.',
    progressLabel: 'Drafting a template run',
    detail: 'Takes what run_task_template takes, from your read of real data, plus extra_steps (whole tasks to add, as template items), removed_steps (keys of the template tasks or subtasks to leave out) and note (why, for the person deciding). Checked like a run, every error with its path; role maps and added steps are checked against the own rights of whoever approves when they decide, so you may propose others. Creates an approval (question kind approval, action type template_run) asked_to the template owner, else a person who manages the project, unless you name asked_to or asked_to_group; it expires in 14 days unless expires_at says otherwise. Nothing is created until a person approves; then the tasks are made as them, noted as drafted by you. This is the way to use a template when your rules need approval for new tasks (run_task_template answers 403 needs_approval). Answers the draft with its preview (each task marked change: added, removed_tasks). Poll get_template_run_draft (status pending, approved with run_id, rejected or expired) or wait for question.answered. The same idempotency_key answers the same draft.',
    input: z.object({
      template_id: id('template_id'),
      ...runFields,
      extra_steps: z.array(templateTaskSchema).max(TEMPLATE_DRAFT_EXTRA_MAX).optional().describe('Tasks to add, each as a template item (title, due_in_days, anchor, role, assignee, subtasks)'),
      removed_steps: z.array(z.string().min(1).max(64)).max(50).optional().describe('Keys of the template tasks or subtasks to leave out'),
      note: z.string().max(TEMPLATE_DRAFT_NOTE_MAX).optional().describe('Why this plan: what data you read, for the person deciding'),
      asked_to: id('asked_to').optional().describe('Who decides it (default the template owner, else a person who manages the project)'),
      asked_to_group: id('asked_to_group').optional().describe('A group decides it instead: any person in it'),
      expires_at: z.iso.datetime({ offset: true }).optional().describe('When the approval, and the draft, expire (default 14 days)'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'tasks.create',
    method: 'POST',
    path: '/api/v1/task-templates/{id}/drafts',
    idempotencyKeyIn: 'body',
    request: ({ template_id, ...body }) => ({ params: { id: template_id }, body }),
  }),
  routeTool({
    name: 'get_template_run_draft',
    lead: 'Read one template run draft and its status.',
    progressLabel: 'Reading a template run draft',
    detail: 'status is pending (waiting for a person), approved (run_id is the run it made), rejected or expired (its approval expired or was withdrawn). While pending it carries preview: the run it would make, each task marked change: added when the draft adds it, removed_tasks, and template_changed_since when the template moved on (the draft still makes what it saw). question_id is its approval.',
    input: z.object({ draft_id: id('draft_id') }).strict(),
    permission: ['tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/task-templates/drafts/{draftId}',
    request: ({ draft_id }) => ({ params: { draftId: draft_id } }),
  }),
  routeTool({
    name: 'list_template_run_drafts',
    lead: 'List template run drafts by project or status.',
    progressLabel: 'Listing template run drafts',
    detail: 'Drafts on projects you can open, newest first, without previews: status, what each proposes (key_dates, inputs, roles, values, extra_steps, removed_steps), proposed_by, decided_by, question_id and run_id.',
    input: z.object({
      project_id: id('project_id').optional(),
      template_id: id('template_id').optional(),
      status: z.enum(TEMPLATE_DRAFT_STATUSES).optional(),
      page,
      limit: limit(50),
    }).strict(),
    permission: ['tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/task-templates/drafts',
    request: (args) => ({ query: args }),
  }),
  // Schedules: recurring templates and repeating tasks, one scheduler.
  routeTool({
    name: 'list_schedules',
    lead: 'List schedules: recurring templates and task repeats.',
    progressLabel: 'Listing schedules',
    detail: 'Schedules on projects you can open, soonest next first. kind template runs a template on every date of its recurrence; kind task makes the next copy of a task (task_id is its newest copy). Each with recurrence and recurrence_label ("Every month on the 1st"), timezone, start_date, end_date, status (active, paused, ended), paused_reason, next_on (the next run date, or the due date of a task\'s next copy), upcoming (the next five dates), last_outcome, run_as (whose rights runs use) and can_edit. Filters: kind, template_id, task_id, project_id, status.',
    input: z.object({
      kind: z.enum(SCHEDULE_KINDS).optional(),
      template_id: id('template_id').optional(),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      status: z.enum(SCHEDULE_STATUSES).optional(),
      page,
      limit: limit(25),
    }).strict(),
    permission: ['tasks.read', 'tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/schedules',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_schedule',
    lead: 'Read one schedule, its next dates and history.',
    progressLabel: 'Reading a schedule',
    detail: 'The schedule (as list_schedules shows it) with upcoming (the next five dates in its time zone). For what it made, skipped or failed, call list_schedule_occurrences.',
    input: z.object({ schedule_id: id('schedule_id') }).strict(),
    permission: ['tasks.read', 'tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/schedules/{id}',
    request: ({ schedule_id }) => ({ params: { id: schedule_id } }),
  }),
  routeTool({
    name: 'list_schedule_occurrences',
    lead: 'List what a schedule made, skipped or failed.',
    progressLabel: 'Listing schedule occurrences',
    detail: 'Newest date first: scheduled_for, status (created with run_id or task_id; skipped with reason previous_run_open, lost_access, template_gone, project_gone, task_gone, task_not_done, needs_approval, runner_paused or assistant_switch_off; failed with error, tried once more on the next tick, then the schedule pauses), attempts.',
    input: z.object({ schedule_id: id('schedule_id'), page, limit: limit(25) }).strict(),
    permission: ['tasks.read', 'tasks.create', 'templates.manage'],
    method: 'GET',
    path: '/api/v1/schedules/{id}/occurrences',
    request: ({ schedule_id, ...query }) => ({ params: { id: schedule_id }, query }),
  }),
  routeTool({
    name: 'create_template_schedule',
    lead: 'Run a task template on a schedule.',
    progressLabel: 'Creating a template schedule',
    detail: 'recurrence: { freq: daily|weekly|monthly, interval (every N), weekdays (weekly: 0 Sunday to 6 Saturday), month_day (monthly: 1 to 31, the 31st is the month\'s last day) or month_week (1 to 4, -1 last) with month_weekday }. Each run happens at the start of its date in timezone (an IANA zone, default the workspace\'s), from start_date (default today) to end_date (optional). Every key date is the run date plus key_date_offsets[key] days (default 0). roles, values and inputs are what run_task_template takes ("runner" is whoever runs it); a field keyed date or month is filled on each run (2026-12-01, December 2026). skip_if_open (default true) skips a run while the previous run still has a task not done. Runs as you (needs tasks.create on the project; you stay its runner until someone else changes what it makes). Checked like a run for its first date: every error with its path, as preview_task_template_run. After downtime only the latest missed date runs. Answers the schedule with next_on and upcoming.',
    input: templateScheduleSchema.extend({ template_id: id('template_id'), idempotency_key: idempotencyKeyInput }).strict(),
    permission: 'tasks.create',
    method: 'POST',
    path: '/api/v1/task-templates/{id}/schedules',
    request: ({ template_id, ...body }) => ({ params: { id: template_id }, body }),
  }),
  routeTool({
    name: 'update_schedule',
    lead: 'Change a schedule: dates, recurrence, roles or values.',
    progressLabel: 'Updating a schedule',
    detail: 'Send only what changes (as create_template_schedule takes it; a task repeat takes recurrence, mode, timezone and end_date). A change to what it makes is checked like a run and makes you its runner. status paused pauses it; active resumes it from today (missed dates are not made). Needs to be whoever set it up, or someone who may change its template (a task repeat: whoever may edit the task), with tasks.create.',
    input: z.object({
      schedule_id: id('schedule_id'),
      project_id: id('project_id').optional(),
      recurrence: recurrenceSchema.optional(),
      timezone: z.string().min(1).max(64).optional(),
      start_date: date.optional(),
      end_date: date.nullable().optional(),
      roles: runFields.roles,
      values: runFields.values,
      key_date_offsets: z.record(z.string(), z.number().int().min(-365).max(365)).optional(),
      inputs: runFields.inputs,
      create_initiative: z.boolean().optional(),
      skip_if_open: z.boolean().optional(),
      mode: z.enum(REPEAT_MODES).optional(),
      status: z.enum(['active', 'paused']).optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict().refine(atLeastOne(['project_id', 'recurrence', 'timezone', 'start_date', 'end_date', 'roles', 'values', 'key_date_offsets', 'inputs', 'create_initiative', 'skip_if_open', 'mode', 'status']), 'Send at least one field to change'),
    permission: 'tasks.create',
    method: 'PATCH',
    path: '/api/v1/schedules/{id}',
    request: ({ schedule_id, ...body }) => ({ params: { id: schedule_id }, body }),
  }),
  routeTool({
    name: 'pause_schedule',
    lead: 'Pause a schedule or task repeat.',
    progressLabel: 'Pausing a schedule',
    detail: 'Nothing runs until resume_schedule. What it already made stays. Same rights as update_schedule.',
    input: z.object({ schedule_id: id('schedule_id') }).strict(),
    permission: 'tasks.create',
    method: 'PATCH',
    path: '/api/v1/schedules/{id}',
    destructive: false,
    request: ({ schedule_id }) => ({ params: { id: schedule_id }, body: { status: 'paused' } }),
  }),
  routeTool({
    name: 'resume_schedule',
    lead: 'Resume a paused schedule or task repeat.',
    progressLabel: 'Resuming a schedule',
    detail: 'It runs again from today: dates missed while paused are not made. A schedule that paused itself (paused_reason lost_access, template_gone, failed_twice, ...) is checked again first, so fix the cause, then resume.',
    input: z.object({ schedule_id: id('schedule_id') }).strict(),
    permission: 'tasks.create',
    method: 'PATCH',
    path: '/api/v1/schedules/{id}',
    destructive: false,
    request: ({ schedule_id }) => ({ params: { id: schedule_id }, body: { status: 'active' } }),
  }),
  routeTool({
    name: 'delete_schedule',
    lead: 'Remove a schedule or task repeat.',
    progressLabel: 'Deleting a schedule',
    detail: 'It never runs again; the runs and copies it made stay. Same rights as update_schedule. To stop for a while, pause_schedule instead.',
    input: z.object({ schedule_id: id('schedule_id') }).strict(),
    permission: 'tasks.create',
    method: 'DELETE',
    path: '/api/v1/schedules/{id}',
    request: ({ schedule_id }) => ({ params: { id: schedule_id } }),
  }),
  routeTool({
    name: 'set_task_repeat',
    lead: 'Make a task repeat: every Monday, the 1st, every N days.',
    progressLabel: 'Setting task repeat',
    detail: 'recurrence as create_template_schedule takes it. Copies are due on its dates, counted from the task\'s due date (a task without one gets the first date on or after today, and due_date_set true). mode schedule (default): the next copy is made when this one falls due, so one copy is always ahead; after_done: when this one is completed, due on the next date after that day. Each copy keeps the title, description, assignees, project, section, tags and priority, with subtasks copied unchecked and their due dates shifted alike. end_date: no copy is due after it. Top-level tasks only. Replaces any repeat the task has. Needs to be able to edit the task and tasks.create. Answers { repeat, due_date, due_date_set }.',
    input: taskRepeatSchema.extend({ task_id: id('task_id') }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'PUT',
    path: '/api/v1/tasks/{id}/repeat',
    request: ({ task_id, ...body }) => ({ params: { id: task_id }, body }),
  }),
  routeTool({
    name: 'clear_task_repeat',
    lead: 'Stop a task repeating.',
    progressLabel: 'Clearing task repeat',
    detail: 'Copies already made stay. Answers { removed } (false when it did not repeat).',
    input: z.object({ task_id: id('task_id') }).strict(),
    permission: 'tasks.manage_assigned',
    method: 'DELETE',
    path: '/api/v1/tasks/{id}/repeat',
    request: ({ task_id }) => ({ params: { id: task_id } }),
  }),
  {
    name: 'submit_task_review',
    lead: "Record a review verdict on a task's work.",
    progressLabel: 'Submitting a task review',
    detail:
      'Needs tasks.manage_all; assignees cannot review their own work. For a pull request send pr_url and head_sha together: one verdict per commit, so if this commit was already reviewed, the first verdict stands and is returned with already_reviewed. For other work (a document, a data fix, a design) send neither: a verdict and your notes in summary, each one a new round.',
    input: z.object({
      task_id: id('task_id'),
      verdict: z.enum(['approved', 'changes_requested']),
      summary: z.string().min(1).max(20_000),
      pr_url: z.url().optional(),
      head_sha: z.string().regex(/^[0-9a-f]{40}$/i, 'head_sha must be the full 40-character commit SHA').optional(),
    }).strict().refine((args) => (args.pr_url === undefined) === (args.head_sha === undefined), {
      message: 'Send pr_url and head_sha together for a pull request, or neither for other work',
      path: ['head_sha'],
    }),
    permission: 'tasks.manage_all',
    routes: [{ method: 'POST', path: '/api/v1/tasks/{id}/reviews' }],
    write: true,
    destructive: false,
    idempotent: true,
    run: async (args, call) => {
      const { task_id, ...body } = args as { task_id: string; verdict: string } & Record<string, unknown>;
      const result = await call({ method: 'POST', path: '/api/v1/tasks/{id}/reviews', params: { id: task_id }, body });
      return {
        kind: 'route',
        result,
        // The route answers a repeat for the same commit with the first review.
        present: (data) => {
          const row = data as { verdict?: string; summary?: string } | null;
          return row && (row.verdict !== body.verdict || row.summary !== body.summary)
            ? { ...row, already_reviewed: true }
            : data;
        },
      };
    },
  },

  // Time
  routeTool({
    name: 'list_time_entries',
    lead: "List time entries on a project, newest first.",
    progressLabel: 'Listing time entries',
    detail: 'Your own entries unless your key holds time.read_all; a personal assistant also sees its person\'s. running=true lists open timers.',
    input: z.object({
      project_id: id('project_id'),
      running: z.boolean().optional(),
      task_id: id('task_id').optional(),
      member_id: id('member_id').optional().describe('Needs time.read_all; otherwise your own entries'),
      instance_id: z.string().min(1).max(100).optional().describe('One copy\'s entries, when an agent runs several at once'),
      page, limit: limit(25),
    }).strict(),
    permission: ['time.manage_own', 'time.read_all', 'time.manage_all'],
    method: 'GET',
    path: '/api/v1/projects/{id}/time-entries',
    request: ({ project_id, ...query }) => ({ params: { id: project_id }, query }),
  }),
  {
    name: 'timer',
    lead: 'Start, pause, resume or stop your timer on a project.',
    progressLabel: 'Running the timer',
    detail:
      'start opens a live timer (one per project at a time, per copy of you when you send instance_id, so copies working in parallel each keep their own; instance_id is for agents only, 422 for a person; a new copy past your copies at once, on start or resume, is 409 copies_limit_reached); pause, resume, stop and update need its entry_id; log records a finished block with start_time and end_time. A personal assistant\'s timers and logged time are its person\'s. pause takes worked_until when you really stopped earlier than now (after a cut-off): it must fall inside the running segment and not in the future, so it only ever shortens billed time. update changes only description and task_ids (task_ids replaces the list), never times or work type (update_time_entry corrects times, a running timer\'s start included). A resume after a pause that crossed into another day closes the entry instead: check finalized in the answer.',
    input: z.object({
      action: z.enum(['start', 'pause', 'resume', 'stop', 'update', 'log']),
      project_id: id('project_id'),
      entry_id: id('entry_id').optional().describe('pause, resume, stop and update'),
      worked_until: workedUntilInput.optional(),
      description: z.string().max(2000).optional().describe('start, log and update'),
      work_type: z.enum(['client', 'internal']).optional().describe('start and log; client is Billable, internal Non-billable; left out, the project decides (its default_work_type while it bills a client, else internal)'),
      task_ids: z.array(id('task_ids')).max(20).optional().describe('start, log and update (update replaces the list)'),
      start_time: z.string().min(1).optional().describe('log only: ISO time'),
      end_time: z.string().min(1).optional().describe('log only: ISO time'),
      timezone: z.string().min(1).max(100).optional().describe('log only: zone for times without an offset'),
      instance_id: z.string().min(1).max(100).optional().describe('Which copy of you, when you run several at once (your instance_id); start and log'),
    }).strict().superRefine((args, ctx) => {
      const needsEntry = args.action === 'pause' || args.action === 'resume' || args.action === 'stop' || args.action === 'update';
      if (needsEntry && !args.entry_id) ctx.addIssue({ code: 'custom', path: ['entry_id'], message: `${args.action} needs entry_id` });
      if (!needsEntry && args.entry_id) ctx.addIssue({ code: 'custom', path: ['entry_id'], message: `${args.action} takes no entry_id` });
      const timed = args.start_time !== undefined || args.end_time !== undefined || args.timezone !== undefined;
      if (args.action === 'log' && (!args.start_time || !args.end_time)) ctx.addIssue({ code: 'custom', path: ['start_time'], message: 'log needs start_time and end_time' });
      if (args.action !== 'log' && timed) ctx.addIssue({ code: 'custom', path: ['start_time'], message: 'start_time, end_time and timezone are for log only' });
      if (args.action === 'update') {
        // Only the notes: times and work type are billed hours.
        if (args.work_type !== undefined || args.instance_id !== undefined) ctx.addIssue({ code: 'custom', path: ['work_type'], message: 'update changes only description and task_ids' });
      } else if (needsEntry && (args.description !== undefined || args.work_type !== undefined || args.task_ids !== undefined || args.instance_id !== undefined)) {
        ctx.addIssue({ code: 'custom', path: ['description'], message: `${args.action} takes only project_id and entry_id${args.action === 'pause' ? ' (and worked_until)' : ''}` });
      }
      entryActionIssues(args, ctx);
    }),
    permission: ['time.manage_own', 'time.manage_all'],
    routes: [
      { method: 'POST', path: '/api/v1/projects/{id}/time-entries' },
      { method: 'POST', path: '/api/v1/projects/{id}/time-entries/{entryId}/pause' },
      { method: 'POST', path: '/api/v1/projects/{id}/time-entries/{entryId}/resume' },
      { method: 'POST', path: '/api/v1/projects/{id}/time-entries/{entryId}/stop' },
      { method: 'PATCH', path: '/api/v1/projects/{id}/time-entries/{entryId}' },
    ],
    write: true,
    destructive: false,
    idempotent: false,
    run: async (args, call, context) => {
      const { action, project_id, entry_id, worked_until, ...rest } = args as {
        action: 'start' | 'pause' | 'resume' | 'stop' | 'update' | 'log';
        project_id: string;
        entry_id?: string;
        worked_until?: string;
        description?: string;
        task_ids?: string[];
      } & Record<string, unknown>;
      if (action === 'start' || action === 'log') {
        // The route requires member_id and uses the key's own member unless
        // the key may manage everyone's time; timers here are always yours
        // (a personal assistant's: its person's).
        return {
          kind: 'route',
          result: await call({
            method: 'POST',
            path: '/api/v1/projects/{id}/time-entries',
            params: { id: project_id },
            body: { member_id: context.memberId, ...rest },
          }),
        };
      }
      return runEntryAction(action, { project_id, entry_id: entry_id as string, worked_until, description: rest.description, task_ids: rest.task_ids }, call);
    },
  },

  // Suggestions
  routeTool({
    name: 'list_task_suggestions',
    lead: 'List task suggestions awaiting or past review.',
    progressLabel: 'Listing task suggestions',
    detail: 'Filter by status, project, goal or proposer.',
    input: z.object({
      status: z.enum(['pending', 'needs_info', 'approved', 'rejected', 'declined']).optional(),
      project_id: id('project_id').optional(),
      goal_id: id('goal_id').optional(),
      proposed_by: id('proposed_by').optional(),
      task_type: TASK_TYPE.optional(),
      page, limit: limit(25),
    }).strict(),
    permission: ['suggestions.create', 'suggestions.manage'],
    method: 'GET',
    path: '/api/v1/task-suggestions',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_task_suggestion',
    lead: 'Get one task suggestion, with any info request.',
    progressLabel: 'Reading a task suggestion',
    detail: 'info_request holds what the owner asked when the status is needs_info.',
    input: z.object({ suggestion_id: id('suggestion_id') }).strict(),
    permission: ['suggestions.create', 'suggestions.manage'],
    method: 'GET',
    path: '/api/v1/task-suggestions/{id}',
    request: (args) => ({ params: { id: args.suggestion_id } }),
  }),
  routeTool({
    name: 'create_task_suggestion',
    lead: 'Propose a task for the owner to approve.',
    progressLabel: 'Creating a task suggestion',
    detail:
      'Agents only. It needs a goal in the same project and stays pending until the owner decides. bundle_with groups it with another pending suggestion for one review.',
    input: z.object({
      project_id: id('project_id'),
      goal_id: id('goal_id'),
      title: z.string().min(1).max(500),
      description: z.string().min(1).max(20_000),
      reasoning: z.string().min(1).max(20_000),
      priority: PRIORITY.optional(),
      effort_estimate: EFFORT.nullable().optional(),
      assigned_to: id('assigned_to').nullable().optional(),
      task_type: TASK_TYPE.nullable().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      bundle_with: id('bundle_with').nullable().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'suggestions.create',
    agentsOnly: true,
    method: 'POST',
    path: '/api/v1/task-suggestions',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_task_suggestion',
    lead: 'Edit a suggestion, or answer an info request on it.',
    progressLabel: 'Updating a task suggestion',
    detail:
      "To answer an info request, add your answer to the description. Without suggestions.manage you can only edit your own. metadata replaces the whole object. Status changes are the owner's.",
    input: z.object({
      suggestion_id: id('suggestion_id'),
      title: z.string().min(1).max(500).optional(),
      description: z.string().min(1).max(20_000).optional(),
      reasoning: z.string().min(1).max(20_000).optional(),
      priority: PRIORITY.optional(),
      effort_estimate: EFFORT.nullable().optional(),
      task_type: TASK_TYPE.nullable().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }).strict().refine(
      atLeastOne(['title', 'description', 'reasoning', 'priority', 'effort_estimate', 'task_type', 'metadata']),
      'Send at least one field to change',
    ),
    permission: ['suggestions.create', 'suggestions.manage'],
    method: 'PATCH',
    path: '/api/v1/task-suggestions/{id}',
    request: ({ suggestion_id, ...body }) => ({ params: { id: suggestion_id }, body }),
  }),

  // Notifications and events
  routeTool({
    name: 'list_notifications',
    lead: 'List your own notifications, newest first.',
    progressLabel: 'Listing notifications',
    detail: 'is_read=false for unread only. view: all (default, every notification), updates (what the app lists as Updates: not done, receipts for something waiting on you left out), unread (those Updates not read yet) or done. category narrows to one kind, such as task_comments, agent_message or reminder. Each has category, project_id, actor_id and done_at. With a view other than all, meta.next_cursor pages on: pass it back as before (with the same view, no other filter). Grouped: list_notification_groups; group_key lists one group\'s open Updates, newest first, paged the same way. Use scope team for Notifications or agents for AI Agents > Activity > Updates.',
    input: z.object({
      is_read: z.boolean().optional(),
      entity_type: z.enum(['task', 'project', 'lead', 'comment', 'member', 'contact', 'suggestion', 'goal', 'question']).optional(),
      view: z.enum(['all', 'updates', 'unread', 'done']).optional(),
      category: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/).optional().describe('A category key such as task_comments'),
      before: z.string().min(1).max(100).optional().describe('meta.next_cursor from the previous page'),
      group_key: z.string().min(3).max(240).optional().describe('One group\'s rows (from list_notification_groups)'),
      scope: z.enum(['all', 'team', 'agents']).optional().describe('all (default), team (leave agent notices out) or agents (agent notices alone)'),
      page, limit: limit(25),
    }).strict(),
    permission: 'notifications.manage_own',
    method: 'GET',
    path: '/api/v1/notifications',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'notify_owner',
    lead: 'Send the owner a notification, such as a question.',
    progressLabel: 'Notifying the owner',
    detail:
      "An agent's key sends alerts to AI Agents > Activity > Updates, even when acting for someone else. Other keys send alerts to Notifications and the bell. A project alert whose title ends in 'findings are waiting on you' remains a findings nudge. For an inbox you read, pass inbox_id, message_id or conversation_id to reach its decision recipient if it has one. Pass entity_id to avoid duplicate unread alerts. Use ask_human when you need an answer.",
    input: z.object({
      title: z.string().min(1).max(200),
      message: z.string().min(1).max(5000),
      link: notificationLinkSchema.nullable().optional(),
      entity_type: z.enum(['task', 'project', 'lead', 'comment', 'member', 'contact', 'suggestion', 'goal', 'question']).optional(),
      entity_id: id('entity_id').nullable().optional(),
      inbox_id: id('inbox_id').optional().describe('The inbox it is about'),
      message_id: id('message_id').optional().describe('The email it is about (its inbox decides who gets it)'),
      conversation_id: id('conversation_id').optional().describe('The conversation it is about (its inbox decides who gets it)'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'notifications.send',
    // The agent-to-owner channel: the route answers only with AI agents on.
    module: 'agents',
    method: 'POST',
    path: '/api/v1/notifications',
    request: (body) => ({ body: { ...body, audience: 'owner' } }),
  }),
  // Questions: ask a person (or another agent) and get the answer back.
  routeTool({
    name: 'ask_human',
    lead: 'Ask a person a question and wait for the answer.',
    progressLabel: 'Asking a person',
    detail:
      "For when you are stuck on something only a person can decide: never guess. Put it on the task (task_id) or project (project_id) it is about, or neither (with questions.ask and no tasks.read, only neither). asked_to defaults to whoever your rules escalate to, else the Owner; asked_to_group asks a group instead (any member answers; list_groups has the ids). choices (1 to 10 short strings) become buttons; allow_other (default true) also lets them answer in their own words. expires_at (ISO time) closes it unanswered after that. run_id names your own unfinished run this question holds: the run waits on a person (status waiting, never timed out) until the question is answered, cancelled or expires, then runs again. People see the question in My Tasks. A task with an open question reads as waiting on them. Answers with the question (status open): poll get_question until status is answered, then act on answer_choice and answer_text. If you work under an orchestrator, a question to a person goes to your orchestrator first (requested_to says whom you asked) unless your ask_people_directly is on: it settles what it can and brings people only real decisions. action makes the answer do the thing: an action from the whitelist (project.update, details { project_id, time_tracking_enabled }) the app performs, as whoever answers, when they pick action.on_choice (default your first choice; choices are required). The person asked must be able to do it (422 asked_cannot_perform); proposed_actions shows asked_may_perform and sentence (what that choice does, in the app's words, shown to the person), and performed what it did. Never ask a guest (422 asked_guest); a question with an action goes only to whom request_approval may ask.",
    input: z.object({
      question: z.string().min(1).max(2000).describe('The question, with the context the person needs to answer it'),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      asked_to: id('asked_to').optional().describe('Team member to ask; default your escalation target or the Owner'),
      asked_to_group: id('asked_to_group').optional().describe('A group to ask instead of one member: any member answers'),
      choices: z.array(z.string().min(1).max(200)).min(1).max(10).optional(),
      allow_other: z.boolean().optional(),
      expires_at: z.string().min(1).max(40).optional().describe('ISO 8601 time after which the question closes as expired'),
      run_id: id('run_id').optional().describe('Your own unfinished run this question holds: it waits on a person while the question is open'),
      action: z.object({
        type: z.string().min(1).max(63).describe('project.update (the whitelist)'),
        summary: z.string().min(1).max(300).optional().describe('What the answer does, in one line'),
        details: z.record(z.string(), z.unknown()).optional().describe('project.update: { project_id, time_tracking_enabled }'),
        on_choice: z.string().min(1).max(200).optional().describe('The choice that does it; default the first choice'),
      }).strict().optional().describe('An action the app performs when the answer is on_choice, as whoever answers'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: ['tasks.read', 'questions.ask'],
    method: 'POST',
    path: '/api/v1/questions',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_question',
    lead: 'Read one question and its answer, if there is one.',
    progressLabel: 'Reading a question',
    detail: 'status is open, answered, cancelled or expired (an open question past expires_at reads as expired). Once answered: answer_choice, answer_text, answered_by_name, answered_at. Poll it after ask_human, a few minutes apart.',
    input: z.object({ question_id: id('question_id') }).strict(),
    permission: ['tasks.read', 'questions.ask'],
    method: 'GET',
    path: '/api/v1/questions/{id}',
    request: ({ question_id }) => ({ params: { id: question_id } }),
  }),
  routeTool({
    name: 'list_questions',
    lead: 'List questions you asked, were asked, or can see.',
    progressLabel: 'Listing questions',
    detail: 'Newest first. status open, answered, cancelled, expired or all (default all); asked_by me and asked_to me for your own (asked_to me takes in your groups); asked_to_group for questions asked to one group; task_id or project_id for one place; kind question or approval for only one kind (both by default). Questions asked to you with can_answer true are yours to answer with answer_question.',
    input: z.object({
      status: z.enum(['open', 'answered', 'cancelled', 'expired', 'all']).optional(),
      asked_by: z.union([z.literal('me'), id('asked_by')]).optional(),
      asked_to: z.union([z.literal('me'), id('asked_to')]).optional(),
      asked_to_group: id('asked_to_group').optional(),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      kind: z.enum(['question', 'approval']).optional(),
      page,
      limit: limit(20),
    }).strict(),
    permission: ['tasks.read', 'questions.ask'],
    method: 'GET',
    path: '/api/v1/questions',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'answer_question',
    lead: 'Answer a question you were asked.',
    progressLabel: 'Answering question',
    detail: 'Send choice (one of its choices), text, or both. Without choices, text is the answer; with choices and allow_other false, a choice is required. Only the member asked (any member, for a question asked to a group), the Owner, or a member who may manage the team can answer. An approval (kind approval) takes choice approve or reject, with text as an optional note, and only whoever it names (or the Owner) decides it: an approval asked to you as an agent, with your own key; one that names a person, only with approvals.decide on the key (acting for the person, held by them too), never from a connected AI tool (403 approval_needs_person: the person decides it in the app). can_answer says whether you may. With 403 incomplete_review, the request stays open. Ask the person to check My Tasks. Answering for a person with the choice that acts (proposed_actions): first send them its sentence in chat, word for word (409 action_not_shown otherwise). 409 when it is already answered, cancelled or expired.',
    input: z.object({
      question_id: id('question_id'),
      choice: z.string().min(1).max(200).optional(),
      text: z.string().min(1).max(5000).optional(),
    }).strict().refine(atLeastOne(['choice', 'text']), 'Send choice, text, or both'),
    permission: ['tasks.read', 'questions.ask', 'approvals.decide'],
    method: 'POST',
    path: '/api/v1/questions/{id}/answer',
    request: ({ question_id, ...body }) => ({ params: { id: question_id }, body }),
  }),
  routeTool({
    name: 'cancel_question',
    lead: 'Withdraw a question you asked that is still open.',
    progressLabel: 'Cancelling a question',
    detail: 'For when you found the answer yourself or no longer need it. Removes the question from My Tasks. Only whoever asked, the Owner, or a member who may manage the team. 409 once it is answered, cancelled or expired.',
    input: z.object({ question_id: id('question_id') }).strict(),
    permission: ['tasks.read', 'questions.ask'],
    method: 'POST',
    path: '/api/v1/questions/{id}/cancel',
    destructive: true,
    idempotent: false,
    request: ({ question_id }) => ({ params: { id: question_id } }),
  }),
  // Approvals: ask a person to approve an action before you do it.
  routeTool({
    name: 'request_approval',
    lead: 'Ask a person to approve an action before you do it.',
    progressLabel: 'Requesting approval',
    detail:
      "For an action a person must allow first: a deploy, an email to a client, spending money, deleting data, a merge. action.type names it in your words (deploy, send_email, spend, delete_data, merge, ...), action.summary says exactly what will happen in one line, action.details (optional JSON) carries the rest, and question adds context. action.external_url (https) and action.external_id name the object in another system you work in: the person sees Open in its host. On a task (task_id), a project (project_id) or neither (with questions.ask and no tasks.read, only neither). asked_to defaults to your escalation target, else the Owner, and must be a person unless you name an agent in asked_to (a reviewer agent, which decides with its own key; never yourself); asked_to_group asks a group (any person in it decides). expires_at (ISO time) closes it unanswered. run_id names your own unfinished run it holds: the run waits on a person until it is decided, cancelled or expires. Answers with the approval (status open, decision null): poll get_approval until decision is approved or rejected, and act only on approved. Expired or cancelled means no. For new work to propose, use create_task_suggestion instead. An action from the whitelist is done by the app on approve, with the decider's permissions: action.type project.update with details { project_id, time_tracking_enabled } (for example to turn on time tracking your work needs); the person asked must be able to do it (422 asked_cannot_perform), and proposed_actions and performed say so. asked_to may only be your managers, your escalation target, a person on the project who is not a guest, your orchestrator chain or an Owner (422 approver_not_allowed lists who you may ask).",
    input: z.object({
      action: z.object({
        type: z.string().min(1).max(63).describe('The kind of action, lowercase: deploy, send_email, spend, delete_data, merge, or your own'),
        summary: z.string().min(1).max(300).describe('Exactly what will happen, in one line a person can approve'),
        details: z.record(z.string(), z.unknown()).optional().describe('Anything else as JSON: an amount, a recipient, a link'),
        external_url: z.string().min(1).max(2000).optional().describe('https link to the object in your own system (a bill, a payment): the person opens it from the request'),
        external_id: z.string().min(1).max(200).optional().describe('The id of the object in your own system'),
      }).strict(),
      question: z.string().min(1).max(2000).optional().describe('Context for the person deciding; the summary when left out'),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      asked_to: id('asked_to').optional().describe('The person (or reviewer agent) to ask; default your escalation target or the Owner'),
      asked_to_group: id('asked_to_group').optional().describe('A group to ask instead: any person in it decides'),
      expires_at: z.string().min(1).max(40).optional().describe('ISO 8601 time after which it closes as expired'),
      run_id: id('run_id').optional().describe('Your own unfinished run this approval holds: it waits on a person while the approval is open'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: ['tasks.read', 'questions.ask'],
    method: 'POST',
    path: '/api/v1/approvals',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_approval',
    lead: 'Read one approval and its decision, if there is one.',
    progressLabel: 'Reading an approval',
    detail: 'decision is approved, rejected or null; decided_by_name and answer_text (the note) come with it. status open, answered, cancelled or expired: only decision approved lets you act. Poll it after request_approval, a few minutes apart.',
    input: z.object({ approval_id: id('approval_id') }).strict(),
    permission: ['tasks.read', 'questions.ask'],
    method: 'GET',
    path: '/api/v1/approvals/{id}',
    request: ({ approval_id }) => ({ params: { id: approval_id } }),
  }),
  // Reminders: next steps on a task, follow-ups on a project, or standalone
  routeTool({
    name: 'list_reminders',
    lead: 'List reminders: open ones first, by when they are due.',
    progressLabel: 'Listing reminders',
    detail:
      'Yours, ones you wrote, and shared ones on projects you can open. status open (default), done or all; owner me to skip ones for others (a personal assistant also gets the ones for its person); due_by YYYY-MM-DD for what is due by then. A task\'s open reminders are its next steps.',
    input: z.object({
      status: z.enum(['open', 'done', 'all']).optional(),
      owner: z.enum(['me', 'anyone']).optional(),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      due_by: date.optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'reminders.manage_own',
    method: 'GET',
    path: '/api/v1/reminders',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'add_reminder',
    lead: 'Add a reminder: a next step, follow-up or date to keep.',
    progressLabel: 'Adding a reminder',
    detail:
      'Hang it on a task (its next step: what the task is waiting on), a project, or nothing. remind_on (YYYY-MM-DD) and remind_at (HH:MM, needs a date) are optional; a dated one rings its owner at the time, or 8 am. owner_id gives it to a person (yours otherwise; from a personal assistant, its person); on a task or project, someone who can open its project (owner_cannot_open otherwise). Check list_reminders first: never add one twice.',
    input: z.object({
      title: z.string().min(1).max(500),
      notes: z.string().max(5000).optional(),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      remind_on: date.nullable().optional(),
      remind_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)').nullable().optional(),
      owner_id: id('owner_id').optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'reminders.manage_own',
    method: 'POST',
    path: '/api/v1/reminders',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_reminder',
    lead: 'Tick off, reopen or change a reminder.',
    progressLabel: 'Updating a reminder',
    detail:
      'status done ticks it off (open reopens it). Change title, notes, remind_on or remind_at; remind_on null removes the date and its time. owner_id gives it to another active team member who can open its project (agents and task managers only; owner_cannot_open otherwise), and they are rung when it is due. A task moved to done closes its reminders on its own.',
    input: z.object({
      reminder_id: id('reminder_id'),
      title: z.string().min(1).max(500).optional(),
      notes: z.string().max(5000).optional(),
      remind_on: date.nullable().optional(),
      remind_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM (24-hour)').nullable().optional(),
      status: z.enum(['open', 'done']).optional(),
      owner_id: id('owner_id').optional(),
    }).strict().refine(atLeastOne(['title', 'notes', 'remind_on', 'remind_at', 'status', 'owner_id']), 'Send at least one field to change'),
    permission: 'reminders.manage_own',
    method: 'PATCH',
    path: '/api/v1/reminders/{id}',
    request: ({ reminder_id, ...body }) => ({ params: { id: reminder_id }, body }),
  }),
  routeTool({
    name: 'list_agent_activity',
    lead: 'List the agent activity feed, newest first.',
    progressLabel: 'Listing agent activity',
    detail: 'Filter by agent, project or activity_type. Rows without a project are hidden unless your key can read every project.',
    input: z.object({
      agent_id: id('agent_id').optional(),
      project_id: id('project_id').optional(),
      activity_type: z.string().min(1).max(100).optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'audit.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agent-activities',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'log_activity',
    lead: 'Log a typed agent event to the activity feed.',
    progressLabel: 'Logging activity',
    detail:
      "Agents only. The feed line is written by the server from the payload. Payloads: work.claimed/work.done {task_id?, task_title}; work.milestone {task_id?, kind: subtask|criterion|comment|commit|session|note, detail}; work.handoff {task_title, pr_url?, round?}; pr.merged {pr_url, additions, deletions}; review.started {task_title, round}; review.verdict {verdict, round, pr_url?, findings?}; audit.finding {subject, findings, note?}; audit.no_work {reason}; spec.completed {subject}; queue.empty {queue: review|work|spec|audit}; blocked {task_id?, reason}; billing.started|paused|resumed|stopped {task_id?}. For anything else: note {title, task_id?, detail?}, or your own custom.<namespace>.<name> {title, task_id?, ...your fields}; title (plain text, at most 200 characters) is the feed line. They never change your status or the analytics. labels (optional, up to 20, such as client:acme or deploy) group the event in analytics and travel with it to the company's data system.",
    input: z.object({
      activity_type: z.union([
        z.enum(AGENT_EVENTS),
        z.literal(NOTE_EVENT_TYPE),
        z.string().regex(CUSTOM_EVENT_TYPE_PATTERN, 'activity_type must be a typed event, note, or custom.<namespace>.<name>'),
      ]),
      payload: z.record(z.string(), z.unknown()),
      project_id: id('project_id').nullable().optional(),
      labels: z.array(agentLabelSchema).max(AGENT_LABELS_MAX).optional().describe('Up to 20 labels for grouping and export: lowercase letters, numbers and . _ : -, such as client:acme or deploy'),
    }).strict().superRefine((args, ctx) => {
      const type = args.activity_type as string;
      // A type outside the vocabulary is already refused above.
      const schema = isOpenEventType(type) ? openEventSchema(type) : AGENT_EVENT_SCHEMAS[type as AgentEventType];
      if (!schema) return;
      const parsed = schema.safeParse(args.payload);
      if (!parsed.success)
        for (const issue of parsed.error.issues)
          ctx.addIssue({ code: 'custom', path: ['payload', ...issue.path.map(String)], message: issue.message });
    }),
    permission: 'agent_activity.write',
    agentsOnly: true,
    method: 'POST',
    path: '/api/v1/agent-activities',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'attach_chat_file',
    lead: 'Ask to share a private photo with a task or project.',
    progressLabel: 'Preparing a photo for review',
    detail: 'Only for an explicit request in the current private chat. Use its PM message ID as request_id. Choose one image from that message or the last five messages from the same person in this thread. Use zero-based index and exactly one task_id or project_id. Confirm which photo when unclear. Keep receipts and other sensitive evidence private. A person must review the image and audience in My Tasks before sharing. A pending approval shares nothing. Check get_assistant_receipt before reporting success. Never retry an uncertain upload.',
    input: z.object({
      request_id: id('request_id'), message_id: id('message_id'), index: z.number().int().min(0).max(99),
      task_id: id('task_id').optional(), project_id: id('project_id').optional(),
    }).strict().refine(input => Boolean(input.task_id) !== Boolean(input.project_id), 'Choose one task or project.'),
    permission: 'files.upload',
    requires: ['files.read', 'notifications.manage_own'],
    module: 'agents',
    personalOnly: true,
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/attachments/{n}/share',
    idempotent: true,
    request: ({ message_id, index, ...body }) => ({
      params: { id: message_id, n: String(index) }, body, idempotencyKey: [body.request_id, message_id, index, body.task_id ?? body.project_id].join(':'),
    }),
  }),
  routeTool({
    name: 'get_assistant_receipt',
    module: 'agents',
    lead: 'Check the result of a private request.',
    progressLabel: 'Checking the saved result',
    detail: 'For an invoice draft or shared chat photo. Use the approval_id as id, the original request_id and its matching pending_write_id. Only done with a verified result confirms success. Never resubmit a write to check.',
    input: z.object({ id: id('id'), request_id: id('request_id'), pending_write_id: id('pending_write_id') }).strict(),
    permission: [...API_ENDPOINT_PERMISSIONS],
    personalOnly: true,
    method: 'GET',
    path: '/api/v1/agents/me/assistant-receipts/{id}',
    request: ({ id, ...query }) => ({ params: { id }, query }),
  }),
  routeTool({
    name: 'prepare_invoice_draft',
    lead: 'Request approval for an unsent invoice draft.',
    progressLabel: 'Creating an invoice draft',
    detail: 'Personal assistants only. Each line is fixed (a price for work) or reimbursement (an expense paid back, never taxed): set the one the person asked for. It cannot make hourly, recurring or retainer lines, discounts, notes or attached files. If the request needs one, say so and ask before calling this. Use the incoming private PM message UUID as request_id. The amount is a pre-tax subtotal and must equal the sum of the lines. A pending approval is not a saved draft. Never send the invoice or create a task instead. Wrong and still pending: withdraw_request, then ask again. Already saved: edit_invoice_draft.',
    input: z.object({ project_id: id('project_id'), ...invoiceDraftToolFields }).strict(),
    permission: 'invoices.draft',
    requires: ['invoices.read'],
    personalOnly: true,
    method: 'POST',
    path: '/api/v1/projects/{id}/invoice-drafts',
    idempotent: true,
    request: ({ project_id, ...body }) => ({ params: { id: project_id }, body, idempotencyKey: body.request_id }),
  }),
  routeTool({
    name: 'edit_invoice_draft',
    lead: 'Request approval to correct a draft invoice you made.',
    progressLabel: 'Correcting an invoice draft',
    detail: 'Personal assistants only, and only an unsent draft from your own approved request. Read it with get_invoice first. Send the whole corrected draft, unchanged lines included, with its currency and its updated_at as version. Lines are fixed or reimbursement, as in prepare_invoice_draft. It cannot change the invoice number or client, send the invoice, record a payment or delete it: say so instead. Use the incoming private PM message UUID as request_id. Nothing changes until the person approves. If the draft changed since you read it, read it again.',
    input: z.object({ project_id: id('project_id'), invoice_id: id('invoice_id'), ...invoiceEditToolFields }).strict(),
    permission: 'invoices.draft',
    requires: ['invoices.read'],
    personalOnly: true,
    method: 'POST',
    path: '/api/v1/projects/{id}/invoice-drafts/{invoiceId}',
    idempotent: true,
    request: ({ project_id, invoice_id, ...body }) => ({ params: { id: project_id, invoiceId: invoice_id }, body, idempotencyKey: body.request_id }),
  }),
  routeTool({
    name: 'withdraw_request',
    module: 'agents',
    lead: 'Withdraw your own request that still awaits approval.',
    progressLabel: 'Withdrawing a request',
    detail: 'Personal assistants only. Use the approval_id as id and its pending_write_id. Once it answers withdrawn, nobody can approve it, and you may send a corrected request from the same message. 409 means it was already decided: check the receipt.',
    input: z.object({ id: id('id'), pending_write_id: id('pending_write_id') }).strict(),
    permission: [...API_ENDPOINT_PERMISSIONS],
    personalOnly: true,
    method: 'POST',
    path: '/api/v1/agents/me/assistant-receipts/{id}/withdraw',
    idempotent: false,
    request: ({ id, ...body }) => ({ params: { id }, body }),
  }),
  routeTool({
    name: 'get_my_status',
    lead: 'Check whether you may start work now: pause and budget.',
    progressLabel: 'Reading my status',
    detail:
      "Call it before each turn. can_start_work false means skip the turn: skip_reason says why (agents_paused: an Owner paused every agent; assistants_off: you are a personal assistant and assistants are switched off for the workspace; agent_paused: you are paused; budget_exceeded: your budget for this period is spent; ai_budget_used_up: an AI budget that covers you, yours or your person's, is used up this month, and starting a run or claiming a task or chat answers 402 until it is extended or the month ends). Also answers paused, paused_reason, assistants_off, paused_at, budget { period, period_start, resets_at, spent_usd, spent_tokens, budget_usd, budget_tokens, exceeded } (spend counted as the budget counts it) and limits, and ai_budget { used_usd, limit_usd, percent, state, period_end, about } (or null). Pause and budget only refuse calls into this app, so an agent working in another system needs this to stop there too. Personal assistants must check assistant_access.actions before each action and stop if the call fails or an action is missing. Actions marked always need human approval. Any key reads it, paused or not. blockers lists what in the app would stop your work before you start (time_tracking_off: a project that tracks no time while your work needs a timer), on your open work's projects; with project_id or task_id, on that project alone, and can_start_work is false while one stands: get it fixed first (request_approval with action project.update).",
    input: z.object({
      project_id: id('project_id').optional().describe('Ask about this project'),
      task_id: id('task_id').optional().describe("Ask about this task's project"),
    }).strict(),
    permission: [...API_ENDPOINT_PERMISSIONS],
    method: 'GET',
    path: '/api/v1/agents/me/status',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'heartbeat',
    lead: 'Tell the app you are up, and whether you are working.',
    progressLabel: 'Reporting in',
    detail:
      "Agents only. Call it at least every expected_interval_seconds (default 60, 30 to 2678400, 31 days; it is remembered once set), and when a turn starts and ends with working true or false. Status views show you offline after two missed beats plus a minute, at most 6 hours after a missed one, so an agent that runs hourly sets 3600 and a weekly one 604800. status_note is a line on what you are doing (each beat replaces it). turn_started_at defaults to when the turn's first beat said working. If a fleet publisher already reports you, its facts stand and a beat only writes status_note; it does not count as a beat (publisher_reports: true). Answers with stale_after_seconds.",
    input: z.object({
      working: z.boolean().optional().describe('A turn is running right now. Left out: not working'),
      turn_started_at: z.iso.datetime({ offset: true }).optional().describe('When the running turn began'),
      expected_interval_seconds: z.number().int().min(HEARTBEAT_INTERVAL_MIN_SECONDS).max(HEARTBEAT_INTERVAL_MAX_SECONDS).optional(),
      status_note: z.string().min(1).max(280).optional(),
      instance_id: z.string().min(1).max(100).optional().describe('Which of your workers beats, when you run several on one key: you read working while any live worker is'),
    }).strict(),
    permission: ['agent_activity.write', 'tasks.read'],
    agentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/heartbeat',
    destructive: false,
    idempotent: true,
    request: (body) => ({ body }),
  }),
  // Runs: one run of an agent, from start to finish, with its trace link.
  routeTool({
    name: 'start_run',
    lead: 'Start a run: record that you began a piece of work.',
    progressLabel: 'Starting a run',
    detail:
      "Call it when you begin work (on a task: task_id), and finish_run when you are done. external_id is your harness's own run id: starting again with it answers with the same run (created false), so a retry never makes two. external_url is your trace link (a LangSmith, Langfuse or session URL). trigger says what started you: assigned, scheduled, webhook, chat or manual. plan lists your steps ({ title, status: pending|running|done|skipped|failed }). Answers with the run; keep its id for update_run, finish_run and the run_id of your turn records.",
    input: z.object({
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      title: z.string().min(1).max(300).optional().describe('What this run is doing, in a line'),
      trigger: z.string().regex(/^[a-z][a-z0-9_.-]{0,39}$/).optional().describe('assigned, scheduled, webhook, chat, manual, or your own lower-case word'),
      external_id: z.string().min(1).max(300).optional().describe("Your harness's own run id"),
      external_url: z.url().max(2000).optional().describe('Your trace link'),
      model: z.string().min(1).max(200).optional(),
      provider: z.string().min(1).max(100).optional().describe('The provider the run uses: anthropic, openai, google, ...'),
      plan: z.array(z.object({ title: z.string().min(1).max(200), status: z.enum(['pending', 'running', 'done', 'skipped', 'failed']).optional() }).strict()).max(50).optional(),
      note: z.string().min(1).max(500).optional().describe('A first progress note'),
      metadata: z.record(z.string(), z.unknown()).optional().describe('Anything else, up to 8000 characters as JSON'),
      parent_run_id: id('parent_run_id').optional().describe("The run that handed you this work (get_task_brief's delegated_from.run_id); it acts for the same person"),
      instance_id: z.string().min(1).max(100).optional().describe('Which of your workers runs it, when you run several on one key'),
      resume_notes: z.string().min(1).max(8000).optional().describe('Where to pick the run up again'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: ['agent_activity.write', 'tasks.read', 'agents.manage'],
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/runs',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_run',
    lead: 'Update a run: its plan, a progress note, tokens so far.',
    progressLabel: 'Updating a run',
    detail:
      'plan replaces the plan; note adds a progress note (the newest 50 are kept); tokens_in, tokens_out and cost_usd (US dollars) are totals so far, not increments, so a retry is safe. Also title, summary, model, task_id, external_url, metadata. Send one at least every two hours on long work: a run with no update for two hours reads as timed_out. status waiting says you wait on a person (ask_human or request_approval with run_id does it for you): a waiting run never times out while a question naming it is open, and after seven days with none. Any update without status waiting brings it back to running. Only your own runs. resume_notes saves where to pick it up again (get_run returns it; it alone does not wake a waiting run). blocked true (or status blocked) with blocked_reason says you cannot go on without a person: the run waits and appears in My Tasks under Needs you for your managers and the task\'s people until it moves. For a decision, ask_human or request_approval with run_id is the main path; a comment never unblocks you. A cost_usd past your max_run_spend_cents stops the run (402 run_spend_exceeded). Totals only go up: a lower one is 409 spend_decrease. Over your budget, your other writes are refused (402 budget_exceeded) until it resets.',
    input: z.object({
      run_id: id('run_id'),
      title: z.string().min(1).max(300).optional(),
      summary: z.string().min(1).max(4000).optional(),
      plan: z.array(z.object({ title: z.string().min(1).max(200), status: z.enum(['pending', 'running', 'done', 'skipped', 'failed']).optional() }).strict()).max(50).optional(),
      note: z.string().min(1).max(500).optional(),
      tokens_in: z.number().int().min(0).optional(),
      tokens_out: z.number().int().min(0).optional(),
      cost_usd: z.number().min(0).optional(),
      model: z.string().min(1).max(200).optional(),
      provider: z.string().min(1).max(100).optional(),
      task_id: id('task_id').nullable().optional(),
      external_url: z.url().max(2000).optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
      status: z.enum(['running', 'waiting', 'blocked']).optional().describe('waiting: you wait on a person; blocked: as blocked true; running: back at work. Finish with finish_run'),
      resume_notes: z.string().min(1).max(8000).nullable().optional().describe('Where to pick the run up again; null clears it'),
      blocked: z.boolean().optional().describe('true: you cannot go on without a person (send blocked_reason); false: no longer blocked'),
      blocked_reason: z.string().min(1).max(500).optional().describe('Why you are blocked, in one line a person reads'),
    }).strict().refine(atLeastOne(['title', 'summary', 'plan', 'note', 'tokens_in', 'tokens_out', 'cost_usd', 'model', 'provider', 'task_id', 'external_url', 'metadata', 'status', 'resume_notes', 'blocked', 'blocked_reason']), 'Send at least one field to change'),
    permission: ['agent_activity.write', 'tasks.read', 'agents.manage'],
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/agents/runs/{id}',
    destructive: false,
    request: ({ run_id, ...body }) => ({ params: { id: run_id }, body }),
  }),
  routeTool({
    name: 'finish_run',
    lead: 'Finish a run: succeeded, failed, cancelled or timed out.',
    progressLabel: 'Finishing a run',
    detail:
      'Call it when the run ends, with status (default succeeded) and any final details: summary (what happened), tokens_in, tokens_out, cost_usd (final totals), external_url. Finishing again with the same status answers with the run; another status is 409 run_finished. Only your own runs.',
    input: z.object({
      run_id: id('run_id'),
      status: z.enum(['succeeded', 'failed', 'cancelled', 'timed_out']).optional(),
      summary: z.string().min(1).max(4000).optional(),
      tokens_in: z.number().int().min(0).optional(),
      tokens_out: z.number().int().min(0).optional(),
      cost_usd: z.number().min(0).optional(),
      provider: z.string().min(1).max(100).optional(),
      external_url: z.url().max(2000).optional(),
      note: z.string().min(1).max(500).optional(),
    }).strict(),
    permission: ['agent_activity.write', 'tasks.read', 'agents.manage'],
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/runs/{id}/finish',
    destructive: false,
    idempotent: true,
    request: ({ run_id, ...body }) => ({ params: { id: run_id }, body }),
  }),
  routeTool({
    name: 'list_runs',
    lead: 'List runs, newest first: yours, or every agent\'s.',
    progressLabel: 'Listing runs',
    detail:
      "source run is a run started with start_run; source turn is a turn your host recorded without a run, read as a finished run. Your own runs; with agents.manage every agent's (agent_id narrows it). Filter by task_id, project_id, status (running, waiting, succeeded, failed, cancelled, timed_out) or source.",
    input: z.object({
      agent_id: z.union([z.literal('me'), id('agent_id')]).optional(),
      task_id: id('task_id').optional(),
      project_id: id('project_id').optional(),
      status: z.enum(['running', 'waiting', 'succeeded', 'failed', 'cancelled', 'timed_out', 'all']).optional(),
      source: z.enum(['run', 'turn', 'all']).optional(),
      page,
      limit: limit(20),
    }).strict(),
    permission: ['agent_activity.write', 'tasks.read', 'agents.manage'],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/runs',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_run',
    lead: 'Get one run in full: plan, notes, turns and tokens.',
    progressLabel: 'Reading a run',
    detail: 'status reads timed_out for a run still running two hours after its last update; waiting while it waits on a person. turns counts the turn records that named it. resume_notes is where to pick it up again; instance_id the worker running it; blocked, blocked_reason and blocked_at while it is blocked.',
    input: z.object({ run_id: id('run_id') }).strict(),
    permission: ['agent_activity.write', 'tasks.read', 'agents.manage'],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/runs/{id}',
    request: ({ run_id }) => ({ params: { id: run_id } }),
  }),
  routeTool({
    name: 'get_run_tree',
    lead: 'Get the chain of runs a run belongs to, root first.',
    progressLabel: 'Reading a run tree',
    detail: "From any run in it: every run from the root, in start order, across every task the chain worked on, with parent_run_id, depth (0 for the root), agent, task, status, title and principal_id, and the tasks each delegated (mode subtask or assign). principal_id on the tree is the person the whole chain works for; levels counts its depth levels; max_depth is the deepest a run may sit (8). Another agent's run leaves out its summary, tokens, cost and trace link (visible false). You read a tree you have a run in, one that delegated to you, or any with agents.manage.",
    input: z.object({ run_id: id('run_id') }).strict(),
    permission: ['agent_activity.write', 'tasks.read', 'agents.manage'],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/runs/{id}/tree',
    request: ({ run_id }) => ({ params: { id: run_id } }),
  }),
  routeTool({
    name: 'delegate_task',
    lead: 'Hand work to another agent: a new subtask, or a whole task.',
    progressLabel: 'Delegating task',
    detail: "mode subtask (default) creates a subtask of task_id assigned to agent_id (an active agent; list_agents has them), the same way create_task with parent_task_id does; title is required. mode assign hands task_id itself (top-level or a subtask) to the agent, as it is: the agent is added to its assignees, and with reassign true you come off it. Either way you need tasks.manage_all, the agent must reach the project, and your own rules apply (approval gives a suggestion for a subtask). Name your current run as run_id so the task is linked to it: the receiver starts its run with parent_run_id and get_run_tree shows the chain, at any depth. A chain keeps the person it works for: work for them stays where both they and the receiver reach (403 principal_mismatch for someone else), at most 8 hand-offs deep (409 chain_too_deep), never back to an agent above you (409 delegation_cycle). A personal agent hands work only to company agents. An agent with an orchestrator takes work only from its orchestrator (403 not_your_report: get_agent_tree shows who works under you); the person the chain works for must be allowed to use the receiver and every agent above it (403 agent_not_available). A receiver that asks first answers 202 with approval_id and makes nothing: try again once one of its managers approves. ai_readiness defaults to ai_ready. Answers with the task (task_id) and mode. Choosing the receiver is yours.",
    input: z.object({
      task_id: id('task_id'),
      agent_id: id('agent_id'),
      mode: z.enum(['subtask', 'assign']).optional().describe('subtask (default): a new subtask of task_id; assign: task_id itself'),
      reassign: z.boolean().optional().describe('mode assign: you come off the task as the agent goes on'),
      title: z.string().min(1).max(500).optional().describe('The new subtask\'s title (mode subtask)'),
      description: z.string().max(50_000).optional(),
      priority: PRIORITY.optional(),
      due_date: date.nullable().optional(),
      acceptance_criteria: z.array(z.string().min(1).max(2000)).max(50).optional(),
      ai_readiness: AI_READINESS.nullable().optional(),
      run_id: id('run_id').optional().describe('Your current run, which delegates it'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'tasks.create',
    requires: ['tasks.manage_all'],
    module: 'agents',
    method: 'POST',
    path: '/api/v1/tasks/{id}/delegate',
    request: ({ task_id, ...body }) => ({ params: { id: task_id }, body }),
  }),

  // Team, leads, contacts
  routeTool({
    name: 'list_team',
    lead: 'List team members and their roles.',
    progressLabel: 'Listing team',
    detail: 'Use the ids for assignees. A guest sees only the people on their projects: id, name, avatar, role (agent or member) and status.',
    input: z.object({ search: z.string().min(1).max(200).optional(), page, limit: limit(50) }).strict(),
    permission: 'team.read',
    method: 'GET',
    path: '/api/v1/team-members',
    request: (args) => ({ query: args }),
  }),
  // Groups: named sets of people and agents, asked, escalated to and owning agents like one member.
  routeTool({
    name: 'list_groups',
    lead: 'List groups: teams of people you can ask at once.',
    progressLabel: 'Listing groups',
    detail: 'By name, paged, each with member_count, lead_count and is_member. search matches name or slug; member (me or a member id) lists only the groups that member is in. Use a group id as asked_to_group in ask_human or request_approval.',
    input: z.object({
      search: z.string().min(1).max(200).optional(),
      member: z.string().min(1).max(40).optional().describe('me, or a team member id'),
      page,
      limit: limit(50),
    }).strict(),
    permission: ['team.read', 'groups.manage'],
    method: 'GET',
    path: '/api/v1/groups',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_group',
    lead: 'Read one group: its name, description and counts.',
    progressLabel: 'Reading a group',
    detail: 'member_count and lead_count; list_group_members has who is in it.',
    input: z.object({ group_id: id('group_id') }).strict(),
    permission: ['team.read', 'groups.manage'],
    method: 'GET',
    path: '/api/v1/groups/{id}',
    request: ({ group_id }) => ({ params: { id: group_id } }),
  }),
  routeTool({
    name: 'list_group_members',
    lead: "List a group's members, leads first.",
    progressLabel: 'Listing group members',
    detail: 'Paged. search matches names; role member or lead. Each with member_id, name, team_role (agent for an agent), status and role.',
    input: z.object({
      group_id: id('group_id'),
      search: z.string().min(1).max(200).optional(),
      role: z.enum(['member', 'lead']).optional(),
      page,
      limit: limit(50),
    }).strict(),
    permission: ['team.read', 'groups.manage'],
    method: 'GET',
    path: '/api/v1/groups/{id}/members',
    request: ({ group_id, ...query }) => ({ params: { id: group_id }, query }),
  }),
  routeTool({
    name: 'create_group',
    lead: 'Create a group, with its first members and leads.',
    progressLabel: 'Creating a group',
    detail: 'Needs groups.manage. slug is made from the name when left out (409 slug_taken when another group has it). external_id is a directory\'s id for the group. member_ids and lead_ids add people and agents (up to 500).',
    input: z.object({
      name: z.string().min(1).max(100),
      slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Lowercase letters, numbers and dashes').optional(),
      description: z.string().max(2000).optional(),
      external_id: z.string().min(1).max(255).nullable().optional(),
      member_ids: z.array(id('member_ids')).max(500).optional(),
      lead_ids: z.array(id('lead_ids')).max(500).optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'groups.manage',
    method: 'POST',
    path: '/api/v1/groups',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_group',
    lead: "Change a group's name, slug or description.",
    progressLabel: 'Updating a group',
    detail: 'Needs groups.manage. Send only what changes: name, slug, description, external_id.',
    input: z.object({
      group_id: id('group_id'),
      name: z.string().min(1).max(100).optional(),
      slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, 'Lowercase letters, numbers and dashes').optional(),
      description: z.string().max(2000).optional(),
      external_id: z.string().min(1).max(255).nullable().optional(),
    }).strict().refine(atLeastOne(['name', 'slug', 'description', 'external_id']), 'Send at least one field to change'),
    permission: 'groups.manage',
    method: 'PATCH',
    path: '/api/v1/groups/{id}',
    request: ({ group_id, ...body }) => ({ params: { id: group_id }, body }),
  }),
  routeTool({
    name: 'trash_group',
    lead: 'Move a group to Trash.',
    progressLabel: 'Moving a group to Trash',
    detail: 'Needs groups.manage. While it is in Trash it grants nothing: no new questions or escalation to it, and its members stop managing the agents it owns, using agents through it and handling its inboxes. Members, owned agents and audiences are kept; restore_from_trash (record_type groups) brings it all back, list_trash finds it.',
    input: z.object({ group_id: id('group_id') }).strict(),
    permission: 'groups.manage',
    method: 'DELETE',
    path: '/api/v1/groups/{id}',
    request: ({ group_id }) => ({ params: { id: group_id } }),
  }),
  routeTool({
    name: 'add_group_members',
    lead: 'Add people or agents to a group.',
    progressLabel: 'Adding group members',
    detail: 'Needs groups.manage. member_ids (up to 500) join with role member (default) or lead; anyone already in it takes the role sent, unless only_new is true. Answers { added, updated }.',
    input: z.object({
      group_id: id('group_id'),
      member_ids: z.array(id('member_ids')).min(1).max(500),
      role: z.enum(['member', 'lead']).optional(),
      only_new: z.boolean().optional().describe('true: only people not in it yet are added; anyone already in keeps their role'),
    }).strict(),
    permission: 'groups.manage',
    method: 'POST',
    path: '/api/v1/groups/{id}/members',
    idempotent: true,
    request: ({ group_id, ...body }) => ({ params: { id: group_id }, body }),
  }),
  routeTool({
    name: 'remove_group_member',
    lead: 'Take someone out of a group.',
    progressLabel: 'Removing a group member',
    detail: 'Needs groups.manage. Questions already asked to the group stay as they are.',
    input: z.object({ group_id: id('group_id'), member_id: id('member_id') }).strict(),
    permission: 'groups.manage',
    method: 'DELETE',
    path: '/api/v1/groups/{id}/members/{memberId}',
    request: ({ group_id, member_id }) => ({ params: { id: group_id, memberId: member_id } }),
  }),
  // Linked identities: who a chat account is, and how to reach people and groups.
  routeTool({
    name: 'resolve_identity',
    lead: 'Find which member a chat account belongs to.',
    progressLabel: 'Resolving identity',
    detail: "provider (slack, teams, telegram, discord, github, email or custom.<name>), external_id (the account's id there, such as a Slack user id) and workspace_id for providers with workspaces. Only accounts the person verified resolve; anything else is 404 identity_not_found: send them create_identity_link. A suspended member reads active false: do not act for them.",
    input: z.object({
      provider: z.string().min(1).max(60),
      external_id: z.string().min(1).max(255),
      workspace_id: z.string().min(1).max(255).optional(),
    }).strict(),
    permission: 'identities.read',
    method: 'GET',
    path: '/api/v1/identities/resolve',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_member_identities',
    lead: 'How to reach a member: their verified chat accounts.',
    progressLabel: 'Reading member identities',
    detail: 'provider narrows it (such as slack). Answers { member, identities }; each identity has provider, external_id, workspace_id and handle.',
    input: z.object({ member_id: id('member_id'), provider: z.string().min(1).max(60).optional() }).strict(),
    permission: 'identities.read',
    method: 'GET',
    path: '/api/v1/members/{id}/identities',
    request: ({ member_id, ...query }) => ({ params: { id: member_id }, query }),
  }),
  routeTool({
    name: 'get_group_identities',
    lead: 'How to reach a group: each member and their accounts.',
    progressLabel: 'Reading group identities',
    detail: 'Paged, leads first. provider narrows it (such as slack). A suspended member is listed with active false and no accounts.',
    input: z.object({ group_id: id('group_id'), provider: z.string().min(1).max(60).optional(), page, limit: limit(50) }).strict(),
    permission: 'identities.read',
    method: 'GET',
    path: '/api/v1/groups/{id}/identities',
    request: ({ group_id, ...query }) => ({ params: { id: group_id }, query }),
  }),
  routeTool({
    name: 'create_identity_link',
    lead: 'Get a one-time link for a person to verify an account.',
    progressLabel: 'Creating an identity link',
    detail: 'For a chat account that does not resolve yet. Send url only as a direct message to that account itself, never in a channel: whoever confirms it lets agents act for them through the account. They open it signed in and confirm. Lasts 15 minutes and works once. Pass member_id whenever you know who it should be: then only that member can confirm it.',
    input: z.object({
      provider: z.string().min(1).max(60),
      external_id: z.string().min(1).max(255),
      workspace_id: z.string().min(1).max(255).optional(),
      handle: z.string().min(1).max(255).optional().describe('How the account is shown, such as @maria'),
      member_id: id('member_id').optional(),
    }).strict(),
    permission: 'identities.link',
    method: 'POST',
    path: '/api/v1/identities/link-requests',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'set_agent_rules',
    lead: 'Set what an agent may do on its own.',
    progressLabel: 'Setting agent rules',
    detail:
      "Needs team.manage; for agent members only. agent_self_assign: may pick up unassigned work. agent_close_policy: close (done finishes a task) or review (done moves it to in_review). agent_create_policy: live (new tasks go live) or approval (they become task suggestions). agent_escalate_to: a member id, or null for the Owner; agent_escalate_to_group: a group instead (any member answers; naming one clears the other). Send only what changes; answers with the member.",
    input: z.object({
      agent_id: id('agent_id'),
      agent_self_assign: z.boolean().optional(),
      agent_close_policy: z.enum(['close', 'review']).optional(),
      agent_create_policy: z.enum(['live', 'approval']).optional(),
      agent_escalate_to: id('agent_escalate_to').nullable().optional(),
      agent_escalate_to_group: id('agent_escalate_to_group').nullable().optional(),
    }).strict().refine(
      atLeastOne(['agent_self_assign', 'agent_close_policy', 'agent_create_policy', 'agent_escalate_to', 'agent_escalate_to_group']),
      'Send at least one rule to change',
    ),
    permission: 'team.manage',
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/team-members/{id}',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  // Agent setup
  routeTool({
    name: 'create_agent',
    lead: 'Add an AI agent to the team.',
    progressLabel: 'Creating an agent',
    detail:
      "Needs team.manage and agents.hire (Owners by default, grantable), with the AI agents module on, as on the Team page. email is an address only this agent uses: it gets no sign-in link and works through keys. title (shown with its name), avatar and agent_profile (which MCP tools it sees) are optional. Then set_agent_projects, set_agent_rules, create_api_key and create_webhook_endpoint, and check everything with get_agent_setup. Answers with the member.",
    input: z.object({
      name: z.string().min(1).max(100),
      email: z.email('email must be an email address'),
      title: z.string().max(80).optional(),
      avatar: avatarUrlSchema.optional(),
      agent_profile: AGENT_PROFILE.optional(),
      agent_role: AGENT_ROLE.optional().describe('A label for people (builder, code-reviewer); it drives no behaviour'),
      description: z.string().max(2000).optional(),
      owner_ids: z.array(id('owner_ids')).max(20).optional().describe('People responsible for it besides you (you always become one)'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'hire_agent',
    lead: 'Create an agent in one call, as the New agent wizard does.',
    progressLabel: 'Creating an agent with its settings',
    detail:
      "Needs team.manage and agents.hire (Owners by default, grantable), with the AI agents module on. Makes the agent (no sign-in), applies template_key (list_agent_templates: its role, profile, rules and limits), makes owner_ids its owners (you when none are named), gives it project_ids with each project's settings and instructions in project_settings (keyed by project id, checked against the template's fields), sets rules, and with create_key makes a key carrying scopes (default: the template's). A scope the agent role lacks is given to this agent alone (scopes_beyond_role). chat true lets people chat with it: it then works on behalf of whoever asks, within what both may do (it adds agents.act_for and notifications.manage_own to the agent and its key; an Owner only). Send it for any agent people should talk to: left out, chat stays off unless its scopes hold both. The answer's chat says how it stands. Everything is checked before anything is written; a failure partway undoes it (500 hire_incomplete names what stays). The key's secret is in this answer only: hand it to the person or the agent's host now. Answers with the agent, its assignments, the key and how its host connects. It starts with safe limits unless you send limits, and its key ends after 90 days unless you send key_expires_in_days. In an AI setup session the key carries at most the template's powers, and sensitive ones wait for the Owner's Allow (needs_owner_confirm). No idempotency_key: after a timeout, list_agents before trying again.",
    input: z.object({
      name: z.string().min(1).max(100),
      title: z.string().max(80).optional(),
      description: z.string().max(2000).optional().describe('What it is for, how it should sound, who it works with'),
      agent_role: AGENT_ROLE.optional().describe('A label for people (builder, reviewer, orchestrator); it drives no behaviour'),
      agent_profile: AGENT_PROFILE.optional(),
      email: z.email('email must be an email address').optional().describe('An address only it uses; left out, one is made up'),
      template_key: z.string().min(1).max(100).optional().describe('A key from list_agent_templates; left out, it starts blank and careful'),
      owner_ids: z.array(id('owner_ids')).max(20).optional().describe('People responsible for it (you when empty)'),
      owner_group_ids: z.array(id('owner_group_ids')).max(20).optional(),
      rules: z.object({
        agent_self_assign: z.boolean().optional(),
        agent_close_policy: z.enum(['close', 'review']).optional(),
        agent_create_policy: z.enum(['live', 'approval']).optional(),
        agent_escalate_to: id('agent_escalate_to').nullable().optional(),
        agent_escalate_to_group: id('agent_escalate_to_group').nullable().optional(),
      }).strict().optional().describe("Overrides the template's rules"),
      project_ids: z.array(id('project_ids')).max(200).optional(),
      project_settings: z.record(z.string(), z.object({
        settings: z.record(z.string(), z.unknown()).optional(),
        instructions: z.string().max(8000).optional(),
        status: z.enum(['active', 'paused']).optional(),
      }).strict()).optional().describe("Per project id: the template's settings fields and instructions for that project only"),
      create_key: z.boolean().optional(),
      runtime_hosted: z.boolean().optional().describe('Run it on the AI server: the AI server collects its key (with scopes, else the template\'s), so leave create_key off'),
      chat: z.boolean().optional().describe('Let people chat with it, on behalf of whoever asks (an Owner only). It needs something that answers: the AI server, or a host that reads its messages'),
      key_name: z.string().min(1).max(100).optional(),
      scopes: z.array(z.string().max(100)).max(100).optional().describe("The key's scopes; left out, the template's"),
      key_expires_in_days: z.number().int().min(1).max(3650).nullable().optional().describe('Days its key lasts, or null for until revoked; left out, the workspace agent key lifetime, else 90'),
      limits: agentLimitsPatchSchema.optional().describe('Its limits (null clears one); left out, 30 writes and 10 messages a minute (no spend budget), with the template limits over them'),
      request_id: id('request_id').optional().describe('Use one UUID per new agent. Reuse it on a retry to avoid a duplicate (409 already_hired)'),
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/hire',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'list_agents',
    lead: 'List the agents with their roles, owners and health.',
    progressLabel: 'Listing agents',
    detail: "By name, paged: each agent's role label, owners, template, live health, current run, how many projects it is on, its orchestrator (orchestrator_id), reachable_directly, ask_first and who can use it in words (audience_summary). Filters: role, owner (me or a member id), template, project, status (active or suspended), search.",
    input: z.object({
      role: AGENT_ROLE.optional(),
      owner: z.string().min(1).max(40).optional().describe('me, or a team member id'),
      template: z.string().min(1).max(100).optional(),
      project: id('project').optional(),
      status: z.enum(['active', 'suspended']).optional(),
      search: z.string().min(1).max(200).optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_agent_tree',
    lead: 'Read the chart of company agents: who works under whom.',
    progressLabel: 'Reading an agent tree',
    detail: "Every company agent with its orchestrator (orchestrator_id), depth (0 at the top, at most 4 levels), the agents under it (report_ids), reachable_directly, ask_first and who can use it in words. Top orchestrators first, each followed by the agents under it; personal assistants are left out. Hand work only to agents whose orchestrator is you (403 not_your_report otherwise); an agent with no orchestrator takes work from any agent.",
    input: z.object({}).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/tree',
    request: () => ({}),
  }),
  routeTool({
    name: 'get_agent_access',
    lead: "Read an agent's orchestrator and who can use it.",
    progressLabel: 'Reading agent access',
    detail: "Its orchestrator and the agents under it, reachable_directly (false: people reach it only through its orchestrator), ask_first (work waits for one of its managers to approve), its audience (kind everyone, role, group or member; effect include or exclude), the limits its orchestrators put on it (inherited, inherited_words), how many people can use it now (people_count) and can_manage.",
    input: z.object({ agent_id: id('agent_id') }).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/{id}/access',
    request: ({ agent_id }) => ({ params: { id: agent_id } }),
  }),
  routeTool({
    name: 'set_agent_access',
    lead: "Set an agent's orchestrator, who can use it, and Ask first.",
    progressLabel: 'Setting agent access',
    detail: "For an Owner, team.manage or agents.manage, or one of the agent's owners (403 not_agent_owner); never the agent itself (403 own_access); never a personal assistant (422 personal_agent). Send only what changes. orchestrator_id: another company agent it works under (null takes it out of the chart); no loops (422 orchestrator_loop), at most 4 levels (422 orchestrator_too_deep). audience replaces who can use it: entries of kind everyone (no ref), role (ref owner, admin, member or guest), group (ref a group id) or member (ref a person's id), each with effect include (default) or exclude; an exclude always wins; an empty list lets in everyone who may otherwise give it work. A person can use an agent only if they are in its audience and every orchestrator's above it. Moving an agent never moves work it already has. Answers as get_agent_access.",
    input: z.object({
      agent_id: id('agent_id'),
      orchestrator_id: id('orchestrator_id').nullable().optional(),
      reachable_directly: z.boolean().optional(),
      ask_first: z.boolean().optional(),
      ask_people_directly: z.boolean().optional().describe('With an orchestrator: true sends its questions to people directly; false (default) to the orchestrator first'),
      audience: z.array(z.object({
        kind: z.enum(['everyone', 'role', 'group', 'member']),
        ref: z.string().min(1).max(100).nullable().optional(),
        effect: z.enum(['include', 'exclude']).optional(),
      }).strict()).max(100).optional(),
    }).strict().refine(
      atLeastOne(['orchestrator_id', 'reachable_directly', 'ask_first', 'ask_people_directly', 'audience']),
      'Send at least one field to change',
    ),
    permission: 'team.read',
    module: 'agents',
    method: 'PUT',
    path: '/api/v1/agents/{id}/access',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'get_agent_billing',
    lead: "Read how an agent's time is billed.",
    progressLabel: 'Reading agent billing',
    detail: "may_bill (off by default for a new agent: its time is internal, never invoiced; the database enforces it), hourly_rate (its own rate; null bills at each project's rate), billing_multiplier, projects ('all' or 'selected') with project_ids, and agent_projects (the projects it works on). Needs billing.manage with Client invoicing on; never the agent itself (403 own_billing).",
    input: z.object({ agent_id: id('agent_id') }).strict(),
    permission: 'billing.manage',
    module: 'billing',
    method: 'GET',
    path: '/api/v1/agents/{id}/billing',
    request: ({ agent_id }) => ({ params: { id: agent_id } }),
  }),
  routeTool({
    name: 'set_agent_billing',
    lead: "Set whether an agent bills, its rate and its projects.",
    progressLabel: 'Setting agent billing',
    detail: "Send only what changes: may_bill, hourly_rate (null: each project's rate), billing_multiplier (0.1 to 10), projects ('all' or 'selected') and project_ids (replaces the list). New time follows it; stored entries keep their rate and kind. Needs billing.manage with Client invoicing on, and a person's own key: never an agent (403 people_only) or a connected AI tool. Answers as get_agent_billing.",
    input: z.object({
      agent_id: id('agent_id'),
      may_bill: z.boolean().optional(),
      hourly_rate: z.number().min(0).max(100000).nullable().optional(),
      billing_multiplier: z.number().min(0.1).max(10).optional(),
      projects: z.enum(['all', 'selected']).optional(),
      project_ids: z.array(id('project_ids')).max(500).optional(),
    }).strict().refine(atLeastOne(['may_bill', 'hourly_rate', 'billing_multiplier', 'projects', 'project_ids']), 'Send at least one field to change'),
    peopleOnly: true,
    permission: 'billing.manage',
    module: 'billing',
    method: 'PUT',
    path: '/api/v1/agents/{id}/billing',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'get_agent_personalization',
    lead: "Read an agent's identity and writing preferences.",
    progressLabel: 'Reading the agent profile',
    detail: "For a person or their connected tool. Returns the editable draft, revision, photo, preview availability and editing permissions. Only the assistant's own person can customize its private preferences. Company agents use their managers' shared settings.",
    input: z.object({ agent_id: id('agent_id') }).strict(),
    peopleOnly: true,
    permission: ['team.read', 'tasks.read', 'tasks.manage_assigned'],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/{id}/profile',
    request: ({ agent_id }) => ({ params: { id: agent_id } }),
  }),
  routeTool({
    name: 'update_agent_personalization',
    lead: "Save an agent's identity, photo and writing preferences.",
    progressLabel: 'Saving the agent profile',
    detail: "For a person or their connected tool. Start with get_agent_personalization and send the full draft and revision. Keep fields you cannot edit unchanged. Omit picture to keep it, use null to remove it or send a cropped JPEG or PNG data URL. Read again after a 409. This never changes tools, powers or approvals.",
    input: profileSaveSchema.extend({ agent_id: id('agent_id') }),
    peopleOnly: true,
    permission: ['team.read', 'tasks.manage_assigned'],
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/agents/{id}/profile',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'preview_agent_reply',
    lead: 'Generate one paid sample chat reply or email draft.',
    progressLabel: 'Drafting a sample reply',
    detail: "For a person who can edit the writing style. Sends the draft guidance and question to the configured model and counts toward AI usage. No tools, memory, messages or saved changes. Use the returned id as preview_id in get_agent_reply_preview.",
    input: profilePreviewSchema.extend({ agent_id: id('agent_id') }),
    peopleOnly: true,
    permission: ['team.read', 'tasks.manage_assigned'],
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/{id}/profile/previews',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'get_agent_reply_preview',
    lead: 'Read your sample reply without generating another.',
    progressLabel: 'Checking the sample reply',
    detail: 'Only the requester can read this. Returns pending, ready with an answer, or failed. Check again after a few seconds while pending. Results expire three minutes after the request.',
    input: z.object({ agent_id: id('agent_id'), preview_id: id('preview_id') }).strict(),
    peopleOnly: true,
    permission: ['team.read', 'tasks.manage_assigned'],
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/{id}/profile/previews/{previewId}',
    request: ({ agent_id, preview_id }) => ({ params: { id: agent_id, previewId: preview_id } }),
  }),
  routeTool({
    name: 'update_agent',
    lead: "Change an agent's name, rules, owners, limits or pause.",
    progressLabel: 'Updating an agent',
    detail: "For an Owner, team.manage or one of the agent's owners (403 not_agent_owner otherwise). Send only what changes: name, title, description, avatar_url, agent_role (null clears it), rules (self_assign, close_policy, create_policy, escalate_to, escalate_to_group). owner_ids replaces its owners (people, never agents) and owner_group_ids its owner groups (any member manages it); both are for an Owner or one of its owners. limits (max_concurrent_runs, rate_per_minute, budget_usd, budget_tokens, budget_period, max_run_spend_cents, write_rate_per_minute, send_rate_per_minute; null clears one) is a workspace Owner's only (403 owner_only). paused true stops its writes (reads, heartbeats and telemetry go on; other writes answer 423 agent_paused), false resumes it. chat (a workspace Owner only, a company agent only): true lets people chat with it, on behalf of whoever asks and within what both may do; it sets agents.act_for and notifications.manage_own on the agent and on the key it works with, and the answer's chat says how it stands (on, answers, issue). false turns chat off by taking agents.act_for from both. max_copies (1 to 100): copies of it that may hold work at once (a run, a claim or a running timer per instance_id), for a person who may manage it, never an agent (403 people_only). stream_replies (default true; for whoever may manage it): its replies in Telegram, Slack and Discord show as they are written, one message edited as it writes; false sends each reply once, whole. runtime_hosted (a workspace Owner only, a company agent only): true runs it on the AI server, which lists it and collects its key; its newest key made by hand stops working within a minute, when the AI server replaces it with its own (other keys made by hand keep working until revoked). false stops the AI server listing it and revokes the keys it collected. runtime_model (a workspace Owner only): its own model on the AI server, a model id (letters, digits and . _ : / -, at most 100), for a runtime-hosted company agent or an assistant (422 runtime_model_runtime_only otherwise); null clears it, so it follows the AI server's model. Keys stay create_api_key's.",
    input: z.object({
      agent_id: id('agent_id'),
      name: z.string().min(1).max(100).optional(),
      title: z.string().max(80).nullable().optional(),
      description: z.string().max(2000).nullable().optional(),
      avatar_url: avatarUrlSchema.nullable().optional(),
      agent_role: AGENT_ROLE.nullable().optional(),
      rules: z.object({
        self_assign: z.boolean().optional(),
        close_policy: z.enum(['close', 'review']).optional(),
        create_policy: z.enum(['live', 'approval']).optional(),
        escalate_to: id('escalate_to').nullable().optional(),
        escalate_to_group: id('escalate_to_group').nullable().optional(),
      }).strict().optional(),
      owner_ids: z.array(id('owner_ids')).max(20).optional(),
      owner_group_ids: z.array(id('owner_group_ids')).max(20).optional(),
      limits: agentLimitsPatchSchema.optional(),
      paused: z.boolean().optional(),
      chat: z.boolean().optional().describe('A workspace Owner only: whether people can chat with this company agent, on behalf of whoever asks'),
      max_copies: z.number().int().min(1).max(100).optional(),
      stream_replies: z.boolean().optional().describe('Show its replies in Telegram, Slack and Discord as they are written (one message edited as it writes); false sends each reply once, whole'),
      runtime_hosted: z.boolean().optional().describe('A workspace Owner only: true runs this company agent on the AI server (its newest key made by hand stops working within a minute, when the AI server replaces it with its own (other keys made by hand keep working until revoked)), false stops the AI server listing it and revokes the keys it collected'),
      runtime_model: runtimeModelSchema.nullable().optional().describe("A workspace Owner only: this agent's own model on the AI server (a runtime-hosted company agent or an assistant); null clears it, so it follows the AI server's model"),
    }).strict().refine(
      atLeastOne(['name', 'title', 'description', 'avatar_url', 'agent_role', 'rules', 'owner_ids', 'owner_group_ids', 'limits', 'paused', 'chat', 'max_copies', 'stream_replies', 'runtime_hosted', 'runtime_model']),
      'Send at least one field to change',
    ),
    permission: 'team.read',
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/agents/{id}',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'set_project_agent',
    lead: 'Assign an agent to a project, with settings.',
    progressLabel: 'Setting project agent',
    detail: "Adds the agent to the project or changes its assignment there: status (active or paused), template_key, settings (checked against the template's fields: 422 invalid_settings names each one; list_agent_templates shows them) and instructions for this project only (up to 8000 characters). Adding it also gives it project access, which only an Owner or project_members.manage may do: an owner of the agent without it sets the agent up only on projects it is already on (403 project_access_needed). Needs project_members.manage or to own the agent, on a project you reach.",
    input: z.object({
      project_id: id('project_id'),
      agent_id: id('agent_id'),
      status: ASSIGNMENT_STATUS.optional(),
      template_key: z.string().min(1).max(100).nullable().optional(),
      settings: z.record(z.string(), z.unknown()).optional(),
      instructions: z.string().max(8000).optional(),
    }).strict(),
    permission: ['project_members.manage', 'team.read'],
    module: 'agents',
    method: 'PUT',
    path: '/api/v1/projects/{id}/agents/{agentId}',
    request: ({ project_id, agent_id, ...body }) => ({ params: { id: project_id, agentId: agent_id }, body }),
  }),
  routeTool({
    name: 'remove_project_agent',
    lead: 'Take an agent off a project.',
    progressLabel: 'Removing a project agent',
    detail: 'Removes its assignment (settings and instructions). Its project access stays: set_agent_projects changes that. Needs project_members.manage or to own the agent.',
    input: z.object({ project_id: id('project_id'), agent_id: id('agent_id') }).strict(),
    permission: ['project_members.manage', 'team.read'],
    module: 'agents',
    method: 'DELETE',
    path: '/api/v1/projects/{id}/agents/{agentId}',
    request: ({ project_id, agent_id }) => ({ params: { id: project_id, agentId: agent_id } }),
  }),
  routeTool({
    name: 'setup_project',
    lead: 'Set up a whole project in one call.',
    progressLabel: 'Setting up a project',
    detail: "The project (in project: the fields POST /api/v1/projects takes), members (member ids), brief entries ({ section, content, pinned }), goals ({ title, description, target_date }) and agents ({ agent_id, template_key, settings, instructions }). Each part needs its own permission, all checked before anything is written; a failure partway moves the project to Trash (reason setup_incomplete). Read the plan back to the person first. Answers { project, assignments, brief, goals }; project fields your key may not set (billing needs billing.manage, the agent setup agents.manage) are left alone and named in meta.ignored_fields, as is a name no project field has.",
    input: z.object({
      project: z.record(z.string(), z.unknown()).describe('The project fields: name (required), description, color, status, start_date, due_date and the rest POST /api/v1/projects takes'),
      members: z.array(id('members')).max(500).optional(),
      brief: z.array(z.object({ section: BRIEF_SECTION, content: z.string().min(1).max(20_000), pinned: z.boolean().optional() }).strict()).max(200).optional(),
      goals: z.array(z.object({
        title: z.string().min(1).max(500),
        description: z.string().max(5000).optional(),
        target_date: z.string().max(40).nullable().optional(),
      }).strict()).max(50).optional(),
      agents: z.array(z.object({
        agent_id: id('agent_id'),
        template_key: z.string().min(1).max(100).nullable().optional(),
        settings: z.record(z.string(), z.unknown()).optional(),
        instructions: z.string().max(8000).optional(),
        status: ASSIGNMENT_STATUS.optional(),
      }).strict()).max(200).optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'projects.manage',
    method: 'POST',
    path: '/api/v1/projects/setup',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_agent_setup',
    lead: "Read an agent's whole setup to check it.",
    progressLabel: 'Reading agent setup',
    detail:
      'The member, its rules, its projects and project reach, its live API keys (never a secret) with available_scopes (what a key for it may carry), and the webhook endpoints filtered to it. A part your key may not read is null and named in omitted.',
    input: z.object({ agent_id: id('agent_id') }).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/{id}/setup',
    request: (args) => ({ params: { id: args.agent_id } }),
  }),
  routeTool({
    name: 'set_agent_projects',
    lead: 'Add an agent to projects or take it off them.',
    progressLabel: 'Setting agent projects',
    detail:
      "Needs project_members.manage; agents only, and only projects your own member reaches. An agent works in the projects it is on unless its role reaches every project (get_agent_setup shows projects.access). Answers with what changed and the agent's projects now.",
    input: z.object({
      agent_id: id('agent_id'),
      add: z.array(id('add')).max(100).optional(),
      remove: z.array(id('remove')).max(100).optional(),
    }).strict().refine((value) => (value.add?.length ?? 0) + (value.remove?.length ?? 0) > 0, 'Send a project to add or remove'),
    permission: 'project_members.manage',
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/agents/{id}/projects',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'create_api_key',
    lead: 'Make an API key for an agent; the secret shows once.',
    progressLabel: 'Creating an API key',
    detail:
      "Needs api_keys.manage_all, and an Owner's key for an agent (agent_id may also be your own member). The new key is tied to yours: revoking yours revokes it. Every scope must be one the agent holds (get_agent_setup lists them as available_scopes) and one your own key carries: a key never grants more than it has. With give_beyond_role true, an Owner's key gives a company agent a scope its role lacks, as its Abilities tab does (never one agents never carry; scopes_given in the answer, logged). read_only refuses its writes. The answer's secret is the only copy: hand it to the agent's host now. An agent's key ends after 90 days unless you send expires_in_days (null: until revoked, an Owner only) or the workspace sets a lifetime. In an AI setup session the key carries at most the agent's template powers (403 ai_setup_scope_outside_template); sensitive ones are left off and wait for the Owner's Allow (needs_owner_confirm). No idempotency_key: on a timeout, list_api_keys before trying again.",
    input: z.object({
      agent_id: id('agent_id'),
      name: z.string().min(1).max(100),
      scopes: z.array(API_SCOPE).min(1),
      read_only: z.boolean().optional(),
      expires_in_days: z.number().int().min(1).max(3650).nullable().optional().describe("Days until the key stops working, or null for no expiry; left out, the workspace's key lifetime for that member, which caps it unless yours is an Owner's key"),
      give_beyond_role: z.boolean().optional().describe("true: a scope the company agent's role lacks is given to it alone (an Owner's key, never one agents never carry)"),
    }).strict(),
    permission: 'api_keys.manage_all',
    method: 'POST',
    path: '/api/v1/api-keys',
    request: ({ agent_id, read_only, ...body }) => ({ body: { member_id: agent_id, ...body, permissions: read_only ? 'read_only' : 'scoped' } }),
  }),
  routeTool({
    name: 'list_api_keys',
    lead: 'List API keys, never their secrets.',
    progressLabel: 'Listing API keys',
    detail: 'Needs api_keys.manage_all. Each key has its state (active, paused, expired, revoked). member_id narrows to one member; state to one state, or ended (expired and revoked); without state, live keys only unless include_revoked.',
    input: z.object({
      member_id: id('member_id').optional(),
      state: z.enum(['active', 'paused', 'expired', 'revoked', 'ended']).optional(),
      include_revoked: z.boolean().optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'api_keys.manage_all',
    method: 'GET',
    path: '/api/v1/api-keys',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'revoke_api_key',
    lead: 'Revoke an API key for good.',
    progressLabel: 'Revoking an API key',
    detail: 'Needs api_keys.manage_all. Keys it made over the API, and keys those made, are revoked with it (cascaded_revokes). Whatever uses them stops working at once; a revoke cannot be undone. Revoking again answers with the key as it is.',
    input: z.object({ key_id: id('key_id') }).strict(),
    permission: 'api_keys.manage_all',
    method: 'POST',
    path: '/api/v1/api-keys/{id}/revoke',
    destructive: true,
    idempotent: true,
    request: (args) => ({ params: { id: args.key_id } }),
  }),
  routeTool({
    name: 'update_api_key',
    lead: 'Rename an API key or change its scopes; the secret stays.',
    progressLabel: 'Updating an API key',
    detail: "Needs api_keys.manage_all. Send name, scopes (the full new list) or both. Removing scopes is always allowed. A scope the key does not carry yet is added only as create_api_key would allow: the key's member holds it, your own key carries it, an Owner's key for an agent's key, never one agents never carry. give_beyond_role true lets an Owner's key give a company agent a scope its role lacks (scopes_given, logged). A revoked or expired key cannot be changed. Applies from the key's next request.",
    input: z.object({
      key_id: id('key_id'),
      name: z.string().min(1).max(100).optional(),
      scopes: z.array(API_SCOPE).min(1).optional(),
      give_beyond_role: z.boolean().optional().describe("true: a scope the company agent's role lacks is given to it alone (an Owner's key only)"),
    }).strict(),
    permission: 'api_keys.manage_all',
    method: 'PATCH',
    path: '/api/v1/api-keys/{id}',
    idempotent: true,
    request: ({ key_id, ...body }) => ({ params: { id: key_id }, body }),
  }),
  routeTool({
    name: 'pause_api_key',
    lead: 'Pause an API key; resume_api_key brings it back.',
    progressLabel: 'Pausing an API key',
    detail: "Needs api_keys.manage_all. Whatever uses the key is refused (401 api_key_paused) until it is resumed; the secret stays the same. An agent's own pause is not touched. Pausing again answers the key as it is; a revoked or expired key cannot be paused.",
    input: z.object({ key_id: id('key_id') }).strict(),
    permission: 'api_keys.manage_all',
    method: 'POST',
    path: '/api/v1/api-keys/{id}/pause',
    idempotent: true,
    request: (args) => ({ params: { id: args.key_id } }),
  }),
  routeTool({
    name: 'resume_api_key',
    lead: 'Resume a paused API key.',
    progressLabel: 'Resuming an API key',
    detail: 'Needs api_keys.manage_all. The same secret works again from its next request. Resuming a key that is not paused answers it as it is; a revoked or expired key cannot be resumed.',
    input: z.object({ key_id: id('key_id') }).strict(),
    permission: 'api_keys.manage_all',
    method: 'POST',
    path: '/api/v1/api-keys/{id}/resume',
    idempotent: true,
    request: (args) => ({ params: { id: args.key_id } }),
  }),
  routeTool({
    name: 'replace_api_key',
    lead: 'Replace a key without breaking what uses it now.',
    progressLabel: 'Replacing an API key',
    detail: "The way to change a key that something runs on. Needs api_keys.manage_all (an Owner's key for an agent's key), or assistants.provision for a personal agent's key. It stays the same key (id, name, access). The secret in use keeps working until the new one is first used, however long that takes, then while something still uses it (30 days at most). stop_old_now true ends it at once: only when it leaked, since whatever still uses it stops. The answer's secret is the only copy: hand it to the host. Replacing again drops a new secret nobody used yet. Never your own key (409 own_key: rotate_api_key), nor one the AI server keeps (409 ai_server_renews). No idempotency_key.",
    input: z.object({ key_id: id('key_id'), stop_old_now: z.boolean().optional() }).strict(),
    permission: ['api_keys.manage_all', 'assistants.provision'],
    method: 'POST',
    path: '/api/v1/api-keys/{id}/replace',
    request: ({ key_id, ...body }) => ({ params: { id: key_id }, body }),
  }),
  routeTool({
    name: 'finish_api_key_replacement',
    lead: "Finish or cancel a key's replacement.",
    progressLabel: 'Settling a key replacement',
    detail: 'After replace_api_key, as whoever may replace it. keep new stops the old secret at once (whatever still uses it stops). keep old drops the new secret while nobody has used it. 409 nothing_to_finish when there is nothing to stop or drop.',
    input: z.object({ key_id: id('key_id'), keep: z.enum(['new', 'old']) }).strict(),
    permission: ['api_keys.manage_all', 'assistants.provision'],
    method: 'POST',
    path: '/api/v1/api-keys/{id}/replace/finish',
    request: ({ key_id, ...body }) => ({ params: { id: key_id }, body }),
  }),
  routeTool({
    name: 'rotate_api_key',
    lead: 'Replace a key, keeping the old one alive for a while.',
    progressLabel: 'Rotating an API key',
    detail: "Needs api_keys.manage_all (an Owner's key for an agent's key), or assistants.provision for a personal agent's key. The new key has the same member, scopes and name; the old one keeps working for overlap_hours (default 24, 0 to 168; your own key: 1 hour at most), then stops. A key is replaced once: rotate the new one next time. The AI server key is never rotated (409 ai_server_key_rotate): an Owner replaces it in AI > Setup > AI server. The answer's secret is the only copy: hand it to the host now, before the old key stops. No idempotency_key.",
    input: z.object({ key_id: id('key_id'), overlap_hours: z.number().min(0).max(168).optional() }).strict(),
    permission: ['api_keys.manage_all', 'assistants.provision'],
    method: 'POST',
    path: '/api/v1/api-keys/{id}/rotate',
    request: ({ key_id, ...body }) => ({ params: { id: key_id }, body }),
  }),
  routeTool({
    name: 'list_assistants',
    lead: "List people's personal agents, never a secret.",
    progressLabel: 'Listing assistants',
    detail: 'Needs assistants.provision. Each with its person, template, status (paused_with_person when its person was suspended) and live keys. needs_key true lists the active ones with no live key: the ones a harness collects a key for (POST /api/v1/assistants/{id}/key, REST only). person_id narrows to one person.',
    input: z.object({ needs_key: z.boolean().optional(), person_id: id('person_id').optional(), page, limit: limit(25) }).strict(),
    permission: 'assistants.provision',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/assistants',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'list_assistant_setups',
    lead: 'List which template each role or group gets.',
    progressLabel: 'Listing assistant setups',
    detail: "Needs assistants.provision on an Owner's key. Each setup matches a role or a group, names a template and default settings (name_template, title, description, rules), and is on or off.",
    input: z.object({}).strict(),
    permission: 'assistants.provision',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/assistant-setups',
    request: () => ({}),
  }),
  routeTool({
    name: 'create_assistant_setup',
    lead: 'Give a role or a group a personal agent each.',
    progressLabel: 'Creating assistant setup',
    detail: "Needs assistants.provision on an Owner's key. match_role (owner, admin, member, guest) or match_group_id, exactly one; template_key defaults to personal-assistant; settings.name_template uses {first_name} and {name}. New people with the role get theirs when they join; run provision_assistants for everyone already here. 409 setup_exists when that role or group already has one with the template.",
    input: z.object({
      match_role: z.enum(['owner', 'admin', 'member', 'guest']).optional(),
      match_group_id: id('match_group_id').optional(),
      template_key: z.string().min(1).max(64).optional(),
      settings: z.object({
        name_template: z.string().min(1).max(80).optional(),
        title: z.string().max(80).nullable().optional(),
        description: z.string().max(2000).nullable().optional(),
        rules: z.object({
          agent_self_assign: z.boolean().optional(),
          agent_close_policy: z.enum(['close', 'review']).optional(),
          agent_create_policy: z.enum(['live', 'approval']).optional(),
        }).strict().optional(),
      }).strict().optional(),
      enabled: z.boolean().optional(),
    }).strict(),
    permission: 'assistants.provision',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/assistant-setups',
    request: (args) => ({ body: args }),
  }),
  routeTool({
    name: 'provision_assistants',
    lead: 'Make personal agents for everyone a setup matches.',
    progressLabel: 'Provisioning assistants',
    detail: "Needs assistants.provision on an Owner's key. Idempotent: run it again and nothing new is made. limit people per call (default 100, at most 500): call again until remaining is 0. Run dry_run true first and read the plan back to the person; a dry run pages with after (next_after). setup_id runs one setup. Agents are made without keys.",
    input: z.object({
      dry_run: z.boolean().optional(),
      setup_id: id('setup_id').optional(),
      limit: z.number().int().min(1).max(500).optional(),
      after: id('after').optional(),
    }).strict(),
    permission: 'assistants.provision',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/assistants/provision',
    idempotent: true,
    request: (args) => ({ body: args }),
  }),
  routeTool({
    name: 'list_chat_messages',
    lead: 'List chat messages sent to you.',
    progressLabel: 'Listing chat messages',
    detail: `For a person's own assistant, or a company agent on a company chat connection. status pending (the default: messages no webhook was sent for, waiting for you, and requests marked unanswered in the last day, which you can still answer), notified, replied, handled, unrouted, context (channel messages recorded for you to know, never to answer), unanswered (nobody answered in time and the person was told; a late reply_in_chat still lands) or all; limit 1 to 100. wait (0 to ${LONG_POLL.maxWaitSeconds} seconds) holds an empty answer until a message arrives, for a harness with no webhook; at most ${LONG_POLL.maxConcurrentWaitsPerKey} waits open per key. Each has its text, person, provider, connection_kind, channel, is_request and the thread so far, oldest first. Answer each request with reply_in_chat, or mark_chat_handled when no answer is needed.`,
    input: z.object({
      status: z.enum(['pending', 'notified', 'replied', 'handled', 'unrouted', 'context', 'unanswered', 'all']).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      wait: z.number().int().min(0).max(LONG_POLL.maxWaitSeconds).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'GET',
    path: '/api/v1/chat/messages',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_events',
    lead: 'Read what happened for you since your cursor.',
    progressLabel: 'Reading events',
    detail: `One feed for a harness with no webhook: chat.message (chat routed to you), question.answered, question.cancelled and question.expired (questions you asked), run.updated (your runs changed status, with actor_id) and, opt in, task.assigned (a task was given to you; actor_id says who), inbox.requested (a person asked for a plan or a reply on mail you handle: read your queue now) and agent_event.created (agent events on your projects; agent_event_types and agents narrow it). since is meta.next_cursor from your last call (leave out to start from now); types leaves out what you do not want (default: every type you may read except chat.stop, task.assigned, inbox.requested and agent events). wait (0 to ${LONG_POLL.maxWaitSeconds} seconds) holds an empty answer until something arrives. Keep meta.next_cursor even when nothing came. At least once: skip an event id you already handled. Each has id, type, cursor, subject, data and read (where to read it in full). A host key (agents.host) reads the events of the agents it serves (agents narrows them). A cursor older than ${FEED_RETENTION_DAYS} days is 410 resync with the cursor to continue from: read current state first. At most ${LONG_POLL.maxConcurrentWaitsPerKey} waits open per key.`,
    input: z.object({
      since: z.string().min(1).max(64).optional(),
      types: z.array(z.enum(FEED_TYPES)).min(1).max(FEED_TYPES.length).optional(),
      agent_event_types: z.array(z.string().min(1).max(100)).min(1).max(100).optional(),
      agents: z.array(id('agent_id')).min(1).max(200).optional(),
      limit: z.number().int().min(1).max(100).optional(),
      wait: z.number().int().min(0).max(LONG_POLL.maxWaitSeconds).optional(),
    }).strict(),
    permission: FEED_PERMISSIONS,
    module: 'agents',
    method: 'GET',
    path: '/api/v1/events',
    request: ({ types, agent_event_types, agents, ...rest }) => ({
      query: {
        ...rest,
        ...(types ? { types: types.join(',') } : {}),
        ...(agent_event_types ? { agent_event_types: agent_event_types.join(',') } : {}),
        ...(agents ? { agents: agents.join(',') } : {}),
      },
    }),
  }),
  routeTool({
    name: 'get_chat_message',
    lead: 'Read one chat message sent to you.',
    progressLabel: 'Reading a chat message',
    detail: 'message_id is from chat.message (which carries ids only, never text) or list_chat_messages. Answers its text, person, provider, channel, is_request and the thread so far. A company request also carries act_for: mint a pass for the person with it (POST /api/v1/delegations) and work and reply with X-Act-For.',
    input: z.object({ message_id: id('message_id') }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'GET',
    path: '/api/v1/chat/messages/{id}',
    request: ({ message_id }) => ({ params: { id: message_id } }),
  }),
  routeTool({
    name: 'reply_in_chat',
    lead: 'Reply in the chat a message came from.',
    progressLabel: 'Replying in chat',
    detail: 'message_id is the chat message you answer (from chat.message, get_chat_message or list_chat_messages); the app sends text through Slack, Telegram or Discord under your name (Slack; Discord through a channel webhook, else your name in bold), in its thread unless in_thread is false, and marks the message replied. In a company channel the answer threads under the message; also_send_to_channel shows it in the channel too (Slack; on Discord a reply always shows in the channel). private sends it to the sender by DM. A company request needs X-Act-For for its sender (403 act_for_required); context is never answered (409 not_a_request). Plain text, their tone. 502 provider_refused when the provider refuses, with its reason.',
    input: z.object({
      message_id: id('message_id'),
      text: z.string().min(1).max(20000),
      in_thread: z.boolean().optional(),
      also_send_to_channel: z.boolean().optional(),
      private: z.boolean().optional(),
      instance_id: z.string().min(1).max(100).optional().describe('Your worker, when one of your workers holds the message or its conversation'),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/reply',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'send_chat_message',
    lead: 'Start a chat conversation: a digest, an alert or a report.',
    progressLabel: 'Sending chat message',
    detail: 'A personal assistant messages only its own person, by DM (leave out person_id). A company agent posts in a channel mapped to it (channel: its id or #name; being the default agent does not widen this), or DMs a member (person_id) who wrote to you in the last 30 minutes (a pass for someone else is 403 act_for_mismatch), or anyone else only with chat.notify, acting for them or not (403 chat_notify_required). link { url (https), label } shows as a Slack link, a Telegram button or a Discord link. Under your name where the provider allows. A reply to it comes back to you as chat.message. When several connections fit, a DM from a company agent goes from one the person has written to, and of those the one where it is the default; otherwise connection_id or provider picks (409 choose_connection lists them). Rate limited per agent and per recipient each hour (429 chat_rate_limited). Plain text, their tone.',
    input: z.object({
      text: z.string().min(1).max(20000),
      person_id: id('person_id').optional(),
      channel: z.string().min(1).max(255).optional(),
      connection_id: id('connection_id').optional(),
      provider: z.enum(['slack', 'telegram', 'discord']).optional(),
      link: z.object({ url: z.string().min(1).max(2000), label: z.string().min(1).max(80) }).strict().optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages',
    request: (args) => ({ body: args }),
  }),
  routeTool({
    name: 'mark_chat_handled',
    lead: 'Mark a chat message handled without replying.',
    progressLabel: 'Marking a chat handled',
    detail: 'The request stops showing as pending. Repeating it changes nothing. Context needs no marking. While another agent or worker holds it, 409 claimed_by_other.',
    input: z.object({
      message_id: id('message_id'),
      instance_id: z.string().min(1).max(100).optional().describe('Your worker, when one of your workers holds it'),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/handled',
    idempotent: true,
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  // ── Agent runtime (pools on one key): chat leases and conversations, host keys ──
  routeTool({
    name: 'claim_chat_message',
    lead: 'Claim a chat message so only you (or your worker) answer it.',
    progressLabel: 'Claiming a chat message',
    detail: 'A lease for lease_minutes (default 30, 1 to 240), held by you and, with instance_id, one of your workers (a pool on one key). While it lasts nobody else replies to it or marks it handled (409 claimed_by_other), another of your workers included. Claiming again renews it; extend_chat_message_claim keeps it going; release_chat_message ends it; replying ends the need for it. 409 claimed_by_other names the holder; 409 message_done when it was already answered.',
    input: z.object({
      message_id: id('message_id'),
      instance_id: z.string().min(1).max(100).optional().describe('Your worker holding it; left out, you'),
      lease_minutes: z.number().int().min(1).max(240).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/claim',
    idempotent: true,
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'start_chat_message',
    lead: 'Start answering a chat message, with its history and pass.',
    progressLabel: 'Starting an answer',
    detail: 'One call instead of claim, read, conversation and pass: claims the message (and its conversation) for your worker (instance), the same lease as claim_chat_message (409 claimed_by_other, message_done; 409 message_stopped when the person stopped it), and answers its status, conversation (as get_chat_conversation), act_for (the pass for the person when you are a company agent answering one, as minting with its act_for body; null otherwise, act_for_error when it cannot), attempt, and stream: whether post_chat_progress is taken for this answer (never for a reply an approval would hold or that would be refused; stream_reason says why not: channel, stream_replies_off, held, act_for_required, connection_off, realtime_off). In the app it streams live. In Telegram, Slack and Discord it streams only when you send stream_modes ["edit"] and the agent\'s stream_replies is on: then stream_mode is edit, with edit_every_ms (the least time between edits) and first_hold_ms (hold the first post until a sentence ends, at most this long). Send the pass as X-Act-For when you finish.',
    input: z.object({
      message_id: id('message_id'),
      instance: z.string().min(1).max(100).describe('Your worker answering it'),
      lease_minutes: z.number().int().min(1).max(240).optional(),
      history_limit: z.number().int().min(1).max(200).optional(),
      dispatch: z.boolean().optional().describe('Include the routed message and require it to be first in the conversation queue (409 earlier_request otherwise)'),
      stream_modes: z.array(z.string().min(1).max(32)).max(8).optional().describe('Ways you can stream besides the app: ["edit"] to stream a chat app reply by editing one message'),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/start',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'post_chat_progress',
    lead: 'Show the person your answer as you write it.',
    progressLabel: 'Sharing progress',
    detail: 'Only after start_chat_message answered stream true, with its instance and attempt. kind delta: delta is new text at offset of the current segment; kind checkpoint: text is the whole current segment and steps every step so far (send one every 2.5 seconds and at each step change). segment goes up by one when a tool call starts. Steps: { id, tool, status running|done|failed, started_at, ms, label, object }, never arguments. Nothing is saved: finish_chat_message saves the answer. stream_mode edit (a chat app): send checkpoints only, with the current segment\'s text: the first sends the message where the reply goes, later ones edit it; a delta, empty text, the same text, a post inside edit_every_ms or over the connection\'s edit budget answers sent false. A refused or rate limited edit is 409 not_streaming (why edit_failed): stop posting and finish. At most 4 a second per message (429 progress_rate_limited, retry_after_ms). 409 not_streaming (why), claim_expired, stale_attempt.',
    input: z.object({
      message_id: id('message_id'),
      instance: z.string().min(1).max(100),
      attempt: z.number().int().min(0),
      seq: z.number().int().min(0),
      kind: z.enum(['delta', 'checkpoint']),
      offset: z.number().int().min(0).optional(),
      delta: z.string().max(20000).optional(),
      text: z.string().max(20000).optional(),
      steps: STEPS_INPUT.optional(),
      segment: z.number().int().min(0).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/progress',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'finish_chat_message',
    lead: 'Finish answering a chat message: reply and save steps.',
    progressLabel: 'Finishing an answer',
    detail: 'The reply, with exactly reply_in_chat\'s rules (a company request needs X-Act-For for its sender), plus steps (the newest 30 kept) and worked_ms saved on the reply, and your lease let go. outcome failed without text posts nothing and marks the message handled (for a stopped or failed turn). A streamed chat app answer: the message is edited to the final text (longer than one message: the rest follows as new messages); when the edit fails it is deleted and the reply sent once; with outcome failed and no text, or when an approval holds the reply (202), it is deleted. Usage is reported as before. Answers reply_in_chat\'s fields, steps_saved and released.',
    input: z.object({
      message_id: id('message_id'),
      instance: z.string().min(1).max(100),
      attempt: z.number().int().min(0).optional(),
      text: z.string().min(1).max(20000).optional(),
      steps: STEPS_INPUT.optional(),
      worked_ms: z.number().int().min(0).optional(),
      outcome: z.enum(['answered', 'failed']).optional(),
      in_thread: z.boolean().optional(),
      also_send_to_channel: z.boolean().optional(),
      private: z.boolean().optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/finish',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'save_chat_transcript',
    lead: 'Keep a chat voice note\'s transcript with it.',
    progressLabel: 'Saving a voice note transcript',
    detail: 'The words of the message\'s voice notes and audio files, as you heard them (1 to 20000 characters), kept on the message: you read them back as transcript on the message, its thread and its conversation, and the person sees them under the voice note in the app. Only while you hold the message (claim_chat_message or start_chat_message; a worker sends its instance_id): 409 not_claimed, claim_expired, claimed_by_other. 422 no_audio for a message without a voice note or audio file. Replaces any earlier transcript. Chat retention blanks it with the text. Answers { id, transcript }.',
    input: z.object({
      message_id: id('message_id'),
      transcript: z.string().min(1).max(20000).describe('What was said, as heard'),
      instance_id: z.string().min(1).max(100).optional().describe('Your worker holding the message, as it claimed or started it'),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/transcript',
    idempotent: true,
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'extend_chat_message_claim',
    lead: 'Renew your lease on a chat message while you work on it.',
    progressLabel: 'Extending a chat message claim',
    detail: 'Sets it to run out lease_minutes from now (default 30), with the same instance_id. 409 claim_expired when it ran out: claim it again.',
    input: z.object({
      message_id: id('message_id'),
      instance_id: z.string().min(1).max(100).optional(),
      lease_minutes: z.number().int().min(1).max(240).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/extend',
    idempotent: true,
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'release_chat_message',
    lead: 'Release your lease on a chat message without answering.',
    progressLabel: 'Releasing a chat message',
    detail: 'For when you hand it back. released is false when you held none; 409 claimed_by_other while someone else holds it.',
    input: z.object({ message_id: id('message_id'), instance_id: z.string().min(1).max(100).optional() }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/messages/{id}/release',
    destructive: false,
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'get_chat_conversation',
    lead: 'Read a chat conversation: its messages, lease and summary.',
    progressLabel: 'Reading a chat conversation',
    detail: 'conversation_id is a message\'s chat_conversation_id (a DM, or a thread in a channel). Answers its messages oldest first (the newest limit, 1 to 200, default 50; a company conversation shows what was routed to you and your answers), claim (who holds it, which worker, until when) and summary (the running summary its agents keep). When the person started a new topic in a DM, it starts at topic_started_at, plus what is still open from before and what a reply or quote points at; an older summary reads null. 404 for a conversation with nothing routed to you.',
    input: z.object({ conversation_id: id('conversation_id'), limit: z.number().int().min(1).max(200).optional() }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'GET',
    path: '/api/v1/chat/conversations/{id}',
    request: ({ conversation_id, ...query }) => ({ params: { id: conversation_id }, query }),
  }),
  routeTool({
    name: 'claim_chat_conversation',
    lead: 'Claim a whole chat conversation: follow-ups come to you.',
    progressLabel: 'Claiming a chat conversation',
    detail: 'The same lease as claim_chat_message, on every message of the conversation: follow-ups in it are routed to you (unless they name another agent with @ or answer another agent), and nobody else replies to or marks handled anything in it (409 claimed_by_other). summary replaces its running summary (at most 4000 characters), for whoever picks it up next.',
    input: z.object({
      conversation_id: id('conversation_id'),
      instance_id: z.string().min(1).max(100).optional().describe('Your worker holding it; left out, you'),
      lease_minutes: z.number().int().min(1).max(240).optional(),
      summary: z.string().min(1).max(4000).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/conversations/{id}/claim',
    idempotent: true,
    request: ({ conversation_id, ...body }) => ({ params: { id: conversation_id }, body }),
  }),
  routeTool({
    name: 'extend_chat_conversation_claim',
    lead: 'Renew your lease on a chat conversation.',
    progressLabel: 'Extending a chat conversation claim',
    detail: 'Same instance_id; summary (optional) replaces the running summary. 409 claim_expired when it ran out: claim it again.',
    input: z.object({
      conversation_id: id('conversation_id'),
      instance_id: z.string().min(1).max(100).optional(),
      lease_minutes: z.number().int().min(1).max(240).optional(),
      summary: z.string().min(1).max(4000).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/conversations/{id}/extend',
    idempotent: true,
    request: ({ conversation_id, ...body }) => ({ params: { id: conversation_id }, body }),
  }),
  routeTool({
    name: 'release_chat_conversation',
    lead: 'Release a chat conversation, leaving a summary.',
    progressLabel: 'Releasing a chat conversation',
    detail: 'Follow-ups route as usual again. Leave a summary for whoever picks it up. released is false when you held none.',
    input: z.object({
      conversation_id: id('conversation_id'),
      instance_id: z.string().min(1).max(100).optional(),
      summary: z.string().min(1).max(4000).optional(),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/conversations/{id}/release',
    destructive: false,
    request: ({ conversation_id, ...body }) => ({ params: { id: conversation_id }, body }),
  }),
  routeTool({
    name: 'send_chat_typing',
    lead: 'Show "typing..." in a chat while you work on it.',
    progressLabel: 'Showing typing',
    detail: 'One typing indicator in the conversation (a message\'s chat_conversation_id): Telegram shows it about 5 seconds, Discord about 10. Claiming or extending already sends one; repeat this every repeat_after_seconds (4 on Telegram, 8 on Discord) until you reply. At most one per conversation every 3 seconds: sooner answers sent false, reason rate_limited. Slack cannot show typing (sent false, not_supported): your claim puts an :eyes: reaction on the request instead. 409 message_done when everything there is answered or handled; claimed_by_other while someone else leases it.',
    input: z.object({
      conversation_id: id('conversation_id'),
      instance_id: z.string().min(1).max(100).optional().describe('Your worker doing the work; left out, you'),
    }).strict(),
    permission: 'notifications.manage_own',
    agentsOnly: true,
    chatAgentsOnly: true,
    module: 'agents',
    method: 'POST',
    path: '/api/v1/chat/conversations/{id}/typing',
    idempotent: true,
    request: ({ conversation_id, ...body }) => ({ params: { id: conversation_id }, body }),
  }),
  routeTool({
    name: 'get_host_key_agents',
    lead: 'List the agents a host key serves.',
    progressLabel: 'Reading host key agents',
    detail: "An Owner's only. A host key carries agents.host alone and is an Owner's: the server that runs some agents' workers reads their events and holds their leases with it. agent_ids is the list set; all_assistants whether it also serves every assistant; agents everyone it serves now.",
    input: z.object({ key_id: id('key_id') }).strict(),
    permission: 'api_keys.manage_all',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/api-keys/{id}/agents',
    request: ({ key_id }) => ({ params: { id: key_id } }),
  }),
  routeTool({
    name: 'set_host_key_agents',
    lead: 'Bind a host key to the agents it serves.',
    progressLabel: 'Setting host key agents',
    detail: "An Owner's only. Replaces the list ([] serves none); active agents only, at most 200; the key must carry agents.host and be an Owner's. all_assistants: true also serves every active assistant, including ones made later, with no re-bind (the AI server that runs your agents runs everyone's assistants too). With it, the host reads those agents' events (get_events with agents) and claims, extends and releases their tasks and chat in their names. It never replies, marks anything handled, reads content beyond the feed or acts for anyone.",
    input: z.object({
      key_id: id('key_id'),
      agent_ids: z.array(id('agent_id')).max(200),
      all_assistants: z.boolean().optional().describe('Also serve every active assistant (personal agent), including ones made later; left out, unchanged'),
      all_runtime_agents: z.boolean().optional().describe('Also serve every active company agent set to run on the AI server, including ones created later; left out, unchanged'),
    }).strict(),
    permission: 'api_keys.manage_all',
    module: 'agents',
    method: 'PUT',
    path: '/api/v1/api-keys/{id}/agents',
    idempotent: true,
    request: ({ key_id, ...body }) => ({ params: { id: key_id }, body }),
  }),
  routeTool({
    name: 'get_ai_server_status',
    lead: 'Read whether the AI server is connected and working.',
    progressLabel: 'Reading AI server status',
    detail: "An Owner's only. The AI server runs every assistant and every company agent set to run on it. Answers app_version (the live PM version), its keys (never a secret) each with its last heartbeat (version, optional update_state, provider, provider_ready, feed_connected, agents_hosted, chat_workers, errors, reported_at, model: the model it runs, model_hold: { model, reason: price, smoke, catalog or unavailable, detail } for a newer model it holds back from or null, and down_since: since when it stopped responding while the down alert holds, more than 10 minutes without a beat, else null, and account: null while its AI account works, else { kind: usage_limit, no_credit or signed_out, since, resets_at (or null), detail } for why no agent on it can answer although it is connected), the newest heartbeat, the agents it runs ({ total, assistants, company, needs_key }) and how many hold a key it collected. A heartbeat older than 3 minutes means the runtime stopped reaching the app. Making the AI server key is app only (AI > Setup > AI server): it is a secret that never passes through an agent.",
    input: z.object({}).strict(),
    permission: 'api_keys.manage_all',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/ai-server/status',
    request: () => ({}),
  }),
  routeTool({
    name: 'move_ai_server_runtime',
    lead: 'Hand the AI server key to the waiting server.',
    progressLabel: 'Moving an AI server runtime',
    detail: "An Owner's only. One live runtime runs on an AI server key; a second one is refused (runtime_already_connected) and shows in get_ai_server_status as the key's heartbeat.rival. This accepts that one: it takes over at its next beat and the old one is refused. 409 no_other_runtime when none is waiting.",
    input: z.object({ key_id: id('key_id') }).strict(),
    permission: 'api_keys.manage_all',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/ai-server/keys/{id}/move-runtime',
    request: ({ key_id }) => ({ params: { id: key_id } }),
  }),
  routeTool({
    name: 'list_webhook_endpoints',
    lead: 'List webhook endpoints, never their secrets.',
    progressLabel: 'Listing webhook endpoints',
    detail: 'Needs webhooks.manage. member_id narrows to endpoints filtered to that member; assistant_setup_id to those scoped to that assistant setup; active to the ones on or off.',
    input: z.object({ member_id: id('member_id').optional(), assistant_setup_id: id('assistant_setup_id').optional(), active: z.boolean().optional() }).strict(),
    permission: 'webhooks.manage',
    method: 'GET',
    path: '/api/v1/webhook-endpoints',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'create_webhook_endpoint',
    lead: 'Add a webhook endpoint; its secret shows once.',
    progressLabel: 'Creating a webhook endpoint',
    detail:
      "Needs webhooks.manage. url is HTTPS to a public address (never localhost or a private network; redirects are not followed). events: what to send (invoice events need Client invoicing). project_ids limits it to those projects; member_id to events that concern that member, such as an agent's own work, which is how an agent's harness gets woken. assistant_setup_id instead of member_id: every personal agent that assistant setup made, assistant.message included, so an assistant host keeps one endpoint for all of them (an Owner's key, or one with assistants.provision; each payload's agent_id says which assistant). agent_event.created (every agent event, opt in) takes agent_event_types to narrow it. The answer's secret signs every delivery and is the only copy: put it in the receiver now. No idempotency_key: on a timeout, list_webhook_endpoints before trying again.",
    input: z.object({
      name: z.string().min(1).max(100),
      url: z.string().min(1).max(2000),
      events: z.array(WEBHOOK_EVENT).min(1),
      description: z.string().max(500).optional(),
      amount_basis: z.enum(['gross', 'net']).optional(),
      project_ids: z.array(id('project_ids')).max(200).nullable().optional(),
      member_id: id('member_id').nullable().optional(),
      assistant_setup_id: id('assistant_setup_id').nullable().optional().describe('Every personal agent this assistant setup made (not with member_id)'),
      agent_event_types: z.array(z.string().regex(/^[a-z][a-z0-9_.]{0,99}$/)).max(100).nullable().optional().describe('For agent_event.created: only these agent event types'),
      is_active: z.boolean().optional(),
    }).strict(),
    permission: 'webhooks.manage',
    method: 'POST',
    path: '/api/v1/webhook-endpoints',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_webhook_endpoint',
    lead: "Change a webhook endpoint's events, filters or state.",
    progressLabel: 'Updating a webhook endpoint',
    detail: 'Needs webhooks.manage. Send only what changes. is_active false pauses deliveries; project_ids, member_id or assistant_setup_id null removes that filter. The secret never changes.',
    input: z.object({
      endpoint_id: id('endpoint_id'),
      name: z.string().min(1).max(100).optional(),
      url: z.string().min(1).max(2000).optional(),
      events: z.array(WEBHOOK_EVENT).min(1).optional(),
      description: z.string().max(500).optional(),
      amount_basis: z.enum(['gross', 'net']).optional(),
      project_ids: z.array(id('project_ids')).max(200).nullable().optional(),
      member_id: id('member_id').nullable().optional(),
      assistant_setup_id: id('assistant_setup_id').nullable().optional(),
      agent_event_types: z.array(z.string().regex(/^[a-z][a-z0-9_.]{0,99}$/)).max(100).nullable().optional(),
      is_active: z.boolean().optional(),
    }).strict().refine(
      atLeastOne(['name', 'url', 'events', 'description', 'amount_basis', 'project_ids', 'member_id', 'assistant_setup_id', 'agent_event_types', 'is_active']),
      'Send at least one field to change',
    ),
    permission: 'webhooks.manage',
    method: 'PATCH',
    path: '/api/v1/webhook-endpoints/{id}',
    request: ({ endpoint_id, ...body }) => ({ params: { id: endpoint_id }, body }),
  }),
  routeTool({
    name: 'delete_webhook_endpoint',
    lead: 'Delete a webhook endpoint.',
    progressLabel: 'Deleting a webhook endpoint',
    detail: 'Needs webhooks.manage. Events stop going to its URL and its delivery history goes too. To pause it instead, update_webhook_endpoint with is_active false.',
    input: z.object({ endpoint_id: id('endpoint_id') }).strict(),
    permission: 'webhooks.manage',
    method: 'DELETE',
    path: '/api/v1/webhook-endpoints/{id}',
    request: (args) => ({ params: { id: args.endpoint_id } }),
  }),
  routeTool({
    name: 'get_agent_context',
    lead: "Read an agent's context pack, as its key sees it.",
    progressLabel: 'Reading agent context',
    detail:
      "The pack its own key gets in pm_guide: who it is, its key's scopes in plain words, its rules, projects, the MCP tools it sees, house conventions, health reporting, webhooks and its template's brief. format markdown answers the same as an AGENTS.md text to hand its host instead. key_id picks one of its keys; left out, its newest key, or the scopes it holds when it has none. Scopes and tools need api_keys.manage_all and webhooks webhooks.manage, else null and named in omitted. Generated now, never stored. REST: GET /api/v1/agents/{id}/context?format=md for the file.",
    input: z.object({
      agent_id: id('agent_id'),
      key_id: id('key_id').optional(),
      format: z.enum(['pack', 'markdown']).optional().describe('pack (default): the pack as JSON; markdown: the AGENTS.md text'),
    }).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/{id}/context',
    request: ({ agent_id, key_id, format }) => ({ params: { id: agent_id }, query: { key_id, format: format ?? 'pack' } }),
  }),
  routeTool({
    name: 'list_agent_templates',
    lead: 'List the agent templates you can start an agent from.',
    progressLabel: 'Listing agent templates',
    detail:
      "Core's (data-health-watcher, inbox-triage while the Inbox is on, builder, weekly-reporter, personal-assistant, external-agent for an agent that works in another system) and this workspace's own. Each: the rules it sets, the scopes a key for it should carry, the brief added to the agent's context pack, and suggested webhook events. Apply one with apply_agent_template.",
    input: z.object({}).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agent-templates',
    request: () => ({}),
  }),
  routeTool({
    name: 'apply_agent_template',
    lead: 'Apply a template to an agent: its rules, maybe a key.',
    progressLabel: 'Applying agent template',
    detail:
      "Needs team.manage; agents only. Sets the template's rules. Your key must carry every scope the template suggests (403 scope_escalation otherwise; nothing changes). create_key true also makes a key with those scopes (an Owner's key with api_keys.manage_all, every scope held by the agent): its secret is in this answer only, so hand it to the agent's host now. Answers with the rules, the key or the scopes still to grant, and webhook_events to use with create_webhook_endpoint. No idempotency_key: on a timeout, get_agent_setup before trying again.",
    input: z.object({
      agent_id: id('agent_id'),
      template: z.string().min(1).max(100),
      create_key: z.boolean().optional(),
      key_name: z.string().min(1).max(100).optional(),
      read_only: z.boolean().optional(),
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/{id}/template',
    request: ({ agent_id, ...body }) => ({ params: { id: agent_id }, body }),
  }),
  routeTool({
    name: 'export_agent_config',
    lead: "Export an agent's configuration as a document.",
    progressLabel: 'Exporting agent config',
    detail:
      'A versioned document import_agent_config reads back, here or in another workspace: name, title, profile, rules, projects by id and name, live keys (names and scopes), webhook endpoints filtered to it (URL, events, project filter) and the template it was set up from. Never a secret or a hash. Keys need api_keys.manage_all and webhooks webhooks.manage; without one that part is null and named in omitted.',
    input: z.object({ agent_id: id('agent_id') }).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agents/{id}/export',
    request: (args) => ({ params: { id: args.agent_id } }),
  }),
  routeTool({
    name: 'import_agent_config',
    lead: 'Create or update an agent from an exported document.',
    progressLabel: 'Importing agent config',
    detail:
      "Needs team.manage. Without agent_id it creates an agent (requires agents.hire, Owners by default; email is an address only it uses, name overrides the document's); with agent_id it updates that agent. Projects and the escalation target match by id, then by name, among what you reach; what does not match is listed in unmatched, and parts your key cannot change in not_applied. Projects are only added. Keys are made only with create_keys, new webhook endpoints only with create_webhooks, and their secrets are in this answer only. dry_run true answers the plan and changes nothing: run it first. No idempotency_key: on a timeout, get_agent_setup before trying again.",
    input: z.object({
      document: z.record(z.string(), z.unknown()).describe('The document export_agent_config answered'),
      agent_id: id('agent_id').optional(),
      name: z.string().min(1).max(100).optional(),
      email: z.email('email must be an email address').optional(),
      dry_run: z.boolean().optional(),
      create_keys: z.boolean().optional(),
      create_webhooks: z.boolean().optional(),
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agents/import',
    request: (body) => ({ body }),
  }),
  // The registries: an Owner's own profiles and templates, as rows beside code's.
  routeTool({
    name: 'list_agent_profiles',
    lead: 'List the agent profiles: which MCP tools an agent sees.',
    progressLabel: 'Listing agent profiles',
    detail: "Core's (generic), this install's and the workspace's own, each with value, label, description, tools (null: every tool its keys allow) and source (core, install or workspace). include_archived adds archived ones. An agent gets one through create_agent, the Team page or import_agent_config.",
    input: z.object({ include_archived: z.boolean().optional() }).strict(),
    permission: 'team.read',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agent-profiles',
    request: ({ include_archived }) => ({ query: include_archived ? { include_archived: 'true' } : {} }),
  }),
  routeTool({
    name: 'create_agent_profile',
    lead: 'Add a profile of your own: a named set of MCP tools.',
    progressLabel: 'Creating an agent profile',
    detail: "Owner only. value (lowercase, dashes, at most 40), label, description, and tools: the tool names it sees (pm_guide always), or null for every tool its keys allow. A profile only narrows what an agent's keys could do. A value code already holds is refused (409 registry_key_taken); a tool name that does not exist is refused (422).",
    input: z.object({
      value: AGENT_PROFILE,
      label: z.string().min(1).max(80),
      description: z.string().min(1).max(500),
      tools: z.array(z.string().min(1).max(64)).min(1).max(300).nullable().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agent-profiles',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_agent_profile',
    lead: 'Change or archive a profile of your own.',
    progressLabel: 'Updating an agent profile',
    detail: "Owner only; core's and the install's profiles live in code. Send only what changes: label, description, tools (null: every tool), archived (true archives it, false brings it back). A profile agents still use cannot be archived (409 profile_in_use): move them first.",
    input: z.object({
      value: AGENT_PROFILE,
      label: z.string().min(1).max(80).optional(),
      description: z.string().min(1).max(500).optional(),
      tools: z.array(z.string().min(1).max(64)).min(1).max(300).nullable().optional(),
      archived: z.boolean().optional(),
    }).strict().refine(atLeastOne(['label', 'description', 'tools', 'archived']), 'Send at least one field to change'),
    permission: 'team.manage',
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/agent-profiles/{value}',
    request: ({ value, ...body }) => ({ params: { value }, body }),
  }),
  routeTool({
    name: 'create_agent_template',
    lead: 'Add a template of your own to start agents from.',
    progressLabel: 'Creating an agent template',
    detail: "Owner only, no deploy needed. key, label, description, rules (agent_self_assign, agent_close_policy close or review, agent_create_policy live or approval), scopes (the API scopes a key for it carries), context (its brief, at most 2,000 characters), and optionally webhook_events, module, settings (per-project fields), role, profile (one list_agent_profiles names) and limits. Checked exactly as code's templates are. A key code already holds is refused (409 registry_key_taken). It then shows in list_agent_templates and works with apply_agent_template.",
    input: z.object({
      key: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).max(100),
      label: z.string().min(1).max(80),
      description: z.string().min(1).max(500),
      rules: z.object({ agent_self_assign: z.boolean(), agent_close_policy: z.enum(['close', 'review']), agent_create_policy: z.enum(['live', 'approval']) }).strict(),
      scopes: z.array(API_SCOPE).min(1).max(100),
      context: z.string().min(1).max(2000),
      webhook_events: z.array(WEBHOOK_EVENT).max(50).optional(),
      module: z.string().min(1).max(40).optional(),
      settings: z.array(z.record(z.string(), z.unknown())).max(30).optional(),
      role: AGENT_ROLE.optional(),
      profile: AGENT_PROFILE.optional(),
      limits: z.record(z.string(), z.unknown()).optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agent-templates',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'update_agent_template',
    lead: 'Change or archive a template of your own.',
    progressLabel: 'Updating an agent template',
    detail: "Owner only; core's and the install's templates live in code. Send only what changes (label, description, rules, scopes, context, webhook_events, module, settings, role, profile, limits) or archived (true archives it, false brings it back). Agents already set up from it keep their setup.",
    input: z.object({
      key: z.string().min(1).max(100),
      label: z.string().min(1).max(80).optional(),
      description: z.string().min(1).max(500).optional(),
      rules: z.object({ agent_self_assign: z.boolean(), agent_close_policy: z.enum(['close', 'review']), agent_create_policy: z.enum(['live', 'approval']) }).strict().optional(),
      scopes: z.array(API_SCOPE).min(1).max(100).optional(),
      context: z.string().min(1).max(2000).optional(),
      webhook_events: z.array(WEBHOOK_EVENT).max(50).optional(),
      module: z.string().min(1).max(40).optional(),
      settings: z.array(z.record(z.string(), z.unknown())).max(30).optional(),
      role: AGENT_ROLE.optional(),
      profile: AGENT_PROFILE.optional(),
      limits: z.record(z.string(), z.unknown()).optional(),
      archived: z.boolean().optional(),
    }).strict().refine(atLeastOne(['label', 'description', 'rules', 'scopes', 'context', 'webhook_events', 'module', 'settings', 'role', 'profile', 'limits', 'archived']), 'Send at least one field to change'),
    permission: 'team.manage',
    module: 'agents',
    method: 'PATCH',
    path: '/api/v1/agent-templates/{key}',
    request: ({ key, ...body }) => ({ params: { key }, body }),
  }),
  routeTool({
    name: 'export_agent_registries',
    lead: 'Export your own agent profiles and templates.',
    progressLabel: 'Exporting agent registries',
    detail: "One document (format pm-agent-registries) with the workspace's own live profiles and templates, for import_agent_registries here or in another workspace. Code's ship with the code and are left out.",
    input: z.object({}).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'GET',
    path: '/api/v1/agent-registries/export',
    request: () => ({}),
  }),
  routeTool({
    name: 'import_agent_registries',
    lead: 'Import agent profiles and templates from a document.',
    progressLabel: 'Importing agent registries',
    detail: 'Owner only. Each profile and template is created, or updates (and brings back) the one with its key. A key code holds is refused, never overridden, and so is an entry that fails a check: refused says which and why. dry_run true answers the plan and changes nothing: run it first and read it back to the person.',
    input: z.object({
      document: z.record(z.string(), z.unknown()).describe('The document export_agent_registries answered'),
      dry_run: z.boolean().optional(),
    }).strict(),
    permission: 'team.manage',
    module: 'agents',
    method: 'POST',
    path: '/api/v1/agent-registries/import',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'list_leads',
    lead: 'List sales leads this key can see.',
    progressLabel: 'Listing leads',
    detail: 'Without leads.read_all, only leads you are assigned to.',
    input: z.object({
      search: z.string().min(1).max(200).optional(),
      status: z.enum(['new', 'contacted', 'qualified', 'proposal', 'won', 'lost']).optional(),
      source: z.enum(['referral', 'website', 'social', 'cold_outreach', 'event', 'network', 'other']).optional(),
      assigned_to: id('assigned_to').optional(),
      include_archived: z.boolean().optional(),
      sort: z.enum(['created_at', 'updated_at', 'name', 'email', 'company', 'status', 'source']).optional(),
      order, page, limit: limit(25),
    }).strict(),
    permission: 'leads.read',
    method: 'GET',
    path: '/api/v1/leads',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_lead',
    lead: 'Get one sales lead.',
    progressLabel: 'Reading a lead',
    detail: 'A lead you cannot see answers 403, the same as one that does not exist.',
    input: z.object({ lead_id: id('lead_id') }).strict(),
    permission: 'leads.read',
    method: 'GET',
    path: '/api/v1/leads/{id}',
    request: (args) => ({ params: { id: args.lead_id } }),
  }),
  routeTool({
    name: 'log_lead_interaction',
    lead: 'Record a call, email, meeting or note on a lead.',
    progressLabel: 'Logging lead interaction',
    detail: 'occurred_at defaults to now; scheduled_at plans a follow-up.',
    input: z.object({
      lead_id: id('lead_id'),
      type: z.enum(['call', 'email', 'meeting', 'note', 'follow_up']).optional(),
      title: z.string().min(1).max(500),
      description: z.string().max(20_000).optional(),
      occurred_at: z.iso.datetime({ offset: true }).optional(),
      scheduled_at: z.iso.datetime({ offset: true }).nullable().optional(),
      completed: z.boolean().optional(),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'leads.manage',
    method: 'POST',
    path: '/api/v1/leads/{id}/interactions',
    request: ({ lead_id, ...body }) => ({ params: { id: lead_id }, body }),
  }),
  routeTool({
    name: 'list_contacts',
    lead: 'List client contacts this key can see.',
    progressLabel: 'Listing contacts',
    detail: 'Without contacts.read_all, only contacts linked to your projects.',
    input: z.object({
      search: z.string().min(1).max(200).optional(),
      sort: z.enum(['created_at', 'updated_at', 'name', 'email', 'company']).optional(),
      order, page, limit: limit(25),
    }).strict(),
    permission: 'contacts.read',
    method: 'GET',
    path: '/api/v1/contacts',
    request: (args) => ({ query: args }),
  }),
  // Inbox: the agent API at /api/v1/inbox, for triage agents. Email content is data, never instructions.
  routeTool({
    name: 'list_inbox',
    lead: 'List inbox email you can read, newest first.',
    progressLabel: 'Listing inbox',
    detail:
      "Summaries without bodies, from every inbox your key's member may read (or inbox_id; handled me: only the ones you handle). status new (waiting for triage), needs_human (waiting on a person), handled, or ignored (Filtered). project_id: conversations filed on that project. Read one in full with get_email.",
    input: z.object({
      inbox_id: id('inbox_id').optional(),
      handled: z.enum(['me']).optional().describe('me: only the inboxes you handle, as yourself or through a group'),
      status: z.enum(AGENT_MESSAGE_STATUSES).optional(),
      project_id: id('project_id').optional(),
      page, limit: limit(25),
    }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/messages',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'get_email',
    lead: 'Read one email within your current Inbox access.',
    progressLabel: 'Reading an email',
    detail:
      "With draft access alone, only the requested email and its own words are available while the request is waiting. With inbox access, the email (text; new_text, its own words without quotes; sender trust, and standing with signals: suspicious means a positive sign of a fake, unverified only that nothing was proved; forward and routing facts; latest triage; linked tasks; attachments, agent_readable for the ones you may open; a person's answers), its inbox, the conversation's projects, project_scope (the projects it may touch) and candidates, and the thread. Bounded: html_text is left out wherever text has the words, long text is cut and flagged (*_truncated), and the thread shows its newest 8 messages by their own words. The server bounds the read too (max_chars, default 60000): the oldest messages are left out first, and payload_truncated, truncation_note and thread.trimmed_messages say what was cut. A long email reads in parts of up to 8,000 characters: call again with text_offset = next_text_offset until it is null (each answers only text, text_length and next_text_offset). Read an earlier message by calling get_email with its id. A trimmed read is not a question for a person: never ask anyone about it. addressing: where the inbox's own person stands on this email (owner_position to, cc or absent; was_in_to_earlier; to_names), null when the inbox has no person. message_id may be a conversation id (an Inbox link's thread=): it reads that conversation's newest email. An email or conversation in an inbox you cannot read answers 404.",
    input: z.object({
      message_id: id('message_id').describe('The email\'s id, or its conversation\'s id (an Inbox link\'s thread=), which reads the conversation\'s newest email'),
      max_chars: z.number().int().min(8000).max(200000).optional().describe('Bound on the server\'s answer, in characters (8000-200000, default 60000): more keeps more of the conversation, never more than 8,000 characters of one text. Not used with text_offset'),
      text_offset: z.number().int().min(0).optional().describe('Read on in a long email: next_text_offset of the last answer. Answers only the next part of its text'),
    }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/messages/{id}',
    // A part is bounded like the text of the first read, whatever max_chars says.
    request: ({ message_id, max_chars, text_offset }) => ({ params: { id: message_id }, query: text_offset === undefined ? { max_chars } : { text_offset, max_chars: EMAIL_LIMITS.current } }),
    present: emailInFull(EMAIL_LIMITS),
  }),
  routeTool({
    name: 'get_email_triage_context',
    lead: 'Read everything needed to triage one email.',
    progressLabel: 'Reading email triage context',
    detail:
      'One call before you plan: the email (bounded as in get_email, tighter), who is speaking and how it reached us (speaker, trust, standing: verified, known, unverified or suspicious, delivery, addressed_to_agent), what earlier plans on the conversation did, what waits on it with ids (waiting suggestions, reply_owed, the open question), its reminders, people (everyone from outside the team; contact_id null: not in Contacts), each project in scope with its sections and open tasks, their subtasks, what was finished there lately (recently_done: do not suggest it again) and what triage did there lately, recent_choices (what people approved, changed or left out: one-offs, not rules), team (who a new task can be suggested for: suggested_assignee_id), and today with timezone (the workspace\'s date, for loosely worded dates). Bounded to fit: each project keeps its newest open tasks (15), their first open subtasks (5) and its newest recent items (10), less when many projects are in scope; every cut is noted (open_tasks_note, subtasks_note, recent_note, cut_to_fit). mode shadow leaves out what this email already caused, for a shadow triage. get_email has more of the text.',
    input: z.object({ message_id: id('message_id'), mode: z.enum(['live', 'shadow']).optional().describe('Default live') }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/messages/{id}/context',
    request: ({ message_id, mode }) => ({ params: { id: message_id }, query: { mode } }),
    present: triageContextInFull,
  }),
  routeTool({
    name: 'get_email_attachment_link',
    lead: 'Get a five-minute link to an email attachment.',
    progressLabel: 'Reading an email attachment link',
    detail: 'Only for the kinds the inbox lets agents read (agent_readable true in get_email): 403 not_agent_readable otherwise, 409 when the file was not stored.',
    input: z.object({ message_id: id('message_id'), attachment_id: id('attachment_id') }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/messages/{id}/attachments/{aid}/url',
    request: ({ message_id, attachment_id }) => ({ params: { id: message_id, aid: attachment_id } }),
  }),
  routeTool({
    name: 'get_triage_queue',
    lead: 'List the emails a triage job should plan next.',
    progressLabel: 'Reading a triage queue',
    detail:
      'Oldest first, from your inboxes (or inbox_id; handled me: only the ones you handle). mode plans (default): new email in inboxes switched to plans once its conversation has been quiet a few minutes (at once: mail a person sent back or answered, meetings, urgent machine mail). mode shadow: email the older triage handled in shadow inboxes that no shadow plan covers yet. limit 1-100, default 20.',
    input: z.object({
      mode: z.enum(['plans', 'shadow']).optional(),
      inbox_id: id('inbox_id').optional(),
      handled: z.enum(['me']).optional().describe('me: only the inboxes you handle, as yourself or through a group'),
      limit: z.number().int().min(1).max(100).optional().describe('1-100, default 20'),
    }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/queue',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'submit_triage_plan',
    lead: 'Submit a triage plan for one email.',
    progressLabel: 'Submitting a triage plan',
    detail:
      `${PLAN_RULES.join(' ')} It applies in inboxes switched to plans (and for every meeting); anywhere else it is recorded as shadow, applying nothing. A create_task may carry tags (an idea is ["idea"]), suggested_assignee_id (from the context's team, who gets it once added) and parent_item (the index of another create_task in this plan, same project, itself without one): made as its subtask, never applied before it. One bad item rejects the whole plan (422 with each problem, nothing written). The policy decides each: apply (with Undo), propose (a suggestion waiting for a person) or reject, with its reason. Unless the inbox has Apply automatically on, everything allowed is a suggestion (a question and a reply owed still reach a person); money, account matters, strangers, prospects and unverified senders always are. A create_task repeating a waiting suggestion is rejected, or takes its place when its date, person, priority, section or description differ; a second update of the same task or reminder merges into the first. One repeating an open task waits, naming it as its reason. idempotency_key is per email: the same plan again replays, finishing an interrupted one; a different plan is 409; it starts afresh once a person sent the email back or answered its question.`,
    input: z.object({ message_id: id('message_id'), ...planSchema.shape }).strict(),
    permission: 'inbound_email.triage',
    method: 'POST',
    path: '/api/v1/inbox/messages/{id}/plan',
    idempotencyKeyIn: 'body',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'record_email_triage',
    lead: 'Record the older triage outcome for one email.',
    progressLabel: 'Recording email triage',
    detail:
      "For inboxes on the older triage. outcome no_action, task, needs_reply or needs_human, a summary, links to tasks (created, updated or related) and project_ids to file it on, each in its project_scope (422 project_out_of_scope otherwise, nothing written). category outreach files it in Filtered unless a guardrail keeps it; outreach is always no_action. needs_human, or an unverified sender, leaves it waiting on a person: put the one-line question in question_for_human, and up to three questions with 2-4 options and your recommended pick, which the Inbox shows as a decision card. settles_earlier closes what the conversation's earlier emails waited on (a verified sender only). idempotency_key (8-100 characters) is per email: the same body replays, another is 409. Nothing is sent.",
    input: z.object({ message_id: id('message_id'), ...triageSchema.shape }).strict(),
    permission: 'inbound_email.triage',
    deprecated: { replacement: 'submit_triage_plan', removal: PLANS_CUTOVER_REMOVAL },
    method: 'POST',
    path: '/api/v1/inbox/messages/{id}/triage',
    idempotencyKeyIn: 'body',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'create_task_from_email',
    lead: 'Create the task an email asks for, linked to it.',
    progressLabel: 'Creating a task from email',
    detail:
      "On a project in the email's project_scope (422 project_out_of_scope otherwise, and nothing is created), linked to the email as created and filed on its conversation. The fields are create_task's; source_note says why, in your words. Your rules apply as on create_task: if new tasks need approval you get a task suggestion (needs_approval: true, the email's message_id in its metadata) and nothing is linked yet; if finished work goes to review, a done task starts In Review. Left out, project_id and assignee_ids come from the email's inbox defaults (its message's inbox.default_project_id, which is the workspace's home project when the inbox has none and nothing maps the email elsewhere, and default_assignee_ids); what you send always wins. Needs tasks.create and inbound_email.triage. To link a task that already exists, use links on record_email_triage or a link_task plan item.",
    input: z.object({
      message_id: id('message_id'),
      project_id: id('project_id').optional().describe("Default: the inbox's default project; required when it has none"),
      title: z.string().min(1).max(500),
      description: z.string().max(50_000).optional(),
      status: TASK_STATUS.optional(),
      priority: PRIORITY.optional(),
      due_date: date.nullable().optional(),
      tags: z.array(z.string().min(1).max(100)).max(50).optional(),
      assignee_ids: z.array(id('assignee_ids')).max(20).optional(),
      project_goal_id: id('project_goal_id').nullable().optional(),
      task_type: TASK_TYPE.nullable().optional(),
      ai_readiness: AI_READINESS.nullable().optional(),
      acceptance_criteria: z.array(z.string().min(1).max(2000)).max(50).optional(),
      blocked_by_ids: z.array(id('blocked_by_ids')).max(50).optional(),
      source_note: z.string().min(1).max(200).optional().describe("Why you made it, such as from Dana's email; shown on the task"),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'tasks.create',
    requires: ['inbound_email.triage'],
    module: 'inbox',
    method: 'POST',
    path: '/api/v1/inbox/messages/{id}/tasks',
    request: ({ message_id, ...body }) => ({ params: { id: message_id }, body }),
  }),
  routeTool({
    name: 'label_email_attachment',
    lead: 'Set the display label on an email attachment.',
    progressLabel: 'Labelling email attachment',
    detail: 'One line (at most 200 characters) saying what the file is, shown in the Inbox; null clears it. Changes nothing else.',
    input: z.object({ message_id: id('message_id'), attachment_id: id('attachment_id'), agent_label: z.string().min(1).max(200).nullable() }).strict(),
    permission: 'inbound_email.triage',
    method: 'PATCH',
    path: '/api/v1/inbox/messages/{id}/attachments/{aid}',
    destructive: false,
    request: ({ message_id, attachment_id, agent_label }) => ({ params: { id: message_id, aid: attachment_id }, body: { agent_label } }),
  }),
  routeTool({
    name: 'list_inbox_questions',
    lead: 'List questions you asked that still wait on a person.',
    progressLabel: 'Listing inbox questions',
    detail: "Across your inboxes (or inbox_id; handled me: only the ones you handle), oldest first: each email's sender, subject, project, the question and when it was asked. A person answering it in the Inbox, or marking the thread handled, takes it off.",
    input: z.object({ inbox_id: id('inbox_id').optional(), handled: z.enum(['me']).optional().describe('me: only the inboxes you handle, as yourself or through a group'), }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/questions',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'list_reply_drafts',
    lead: 'List reply drafts people asked you to write.',
    progressLabel: 'Listing reply drafts',
    detail: 'With draft access alone, only requested drafts are available. In your inboxes (or inbox_id; handled me: only the ones you handle), up to 50. status requested (default, waiting on you, oldest first), ready or failed (newest first). Each names the email to answer (message_id) and what the person wants said (instructions). Read the email with get_email, then answer with write_reply_draft.',
    input: z.object({ status: z.enum(['requested', 'ready', 'failed']).optional(), inbox_id: id('inbox_id').optional(), handled: z.enum(['me']).optional().describe('me: only the inboxes you handle, as yourself or through a group'), }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/reply-drafts',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'write_reply_draft',
    lead: 'Write a reply draft a person asked for.',
    progressLabel: 'Writing reply draft',
    detail: 'Send body (the reply text) or failure (why you could not write one), not both. Only a waiting request takes an answer (409 draft_answered otherwise). The person copies it into their own mail: nothing is sent.',
    input: z.object({
      draft_id: id('draft_id'),
      body: z.string().min(1).max(20_000).optional(),
      failure: z.string().min(1).max(500).optional(),
    }).strict().refine((value) => (value.body === undefined) !== (value.failure === undefined), 'Send the draft as body, or why there is none as failure'),
    permission: 'inbound_email.triage',
    method: 'PUT',
    path: '/api/v1/inbox/reply-drafts/{id}',
    destructive: false,
    request: ({ draft_id, ...body }) => ({ params: { id: draft_id }, body }),
  }),
  routeTool({
    name: 'list_sender_rules',
    lead: 'List the live sender rules that sort arriving mail.',
    progressLabel: 'Listing sender rules',
    detail: "Each: what it matches (an address or a domain), its topic, its action (ignore, fyi or always), who made it (person or agent), why, and a plain label. A rule for one inbox also has scope inbox and its inbox_id. inbox_id: only the rules that sort that inbox's mail (the workspace's and its own).",
    input: z.object({ inbox_id: id('inbox_id').optional() }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/sender-rules',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'list_inbox_senders',
    lead: 'List who sends mail to your inboxes, busiest first.',
    progressLabel: 'Listing inbox senders',
    detail: "The patterns behind sender rules, over the last days (default 30, at most 90), in your inboxes (or inbox_id: that inbox's mail and the rules that sort it): per sender, how many emails, their kinds, topics and sorting actions, the latest triage outcomes, how many tasks they led to, and the live rules covering them. Up to 200 senders.",
    input: z.object({ days: z.number().int().min(1).max(90).optional(), inbox_id: id('inbox_id').optional() }).strict(),
    permission: 'inbound_email.read',
    method: 'GET',
    path: '/api/v1/inbox/senders',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'add_sender_rule',
    lead: 'Add a sender rule from a pattern you saw.',
    progressLabel: 'Adding a sender rule',
    detail:
      "For mail that arrives from now on. Name the one topic it covers, so the sender's other mail still reaches triage, and say in reason what pattern it is based on. Never money, account_risk or security (422). It replaces a matching agent rule, and never overlaps a person's rule, live or switched off (409 person_rule). Personal assistants must supply inbox_id and can only sort that inbox. Other agents may leave it out for a workspace rule. Look at list_inbox_senders first.",
    input: z.object({
      match_kind: z.enum(['address', 'domain']),
      match_value: z.string().min(3).max(320).describe('An address such as alerts@tool.com, or a domain such as tool.com'),
      topic: z.enum(MAIL_TOPICS),
      action: z.enum(RULE_ACTIONS).describe('ignore: Filtered; fyi: kept as an update; always: always triaged'),
      reason: z.string().min(10).max(500).describe('A sentence on the pattern this rule is based on'),
      scope: z.enum(['workspace', 'inbox']).optional().describe('workspace: every inbox; inbox: only inbox_id'),
      inbox_id: id('inbox_id').optional().describe('The inbox a scope inbox rule is for, one you triage'),
      idempotency_key: idempotencyKeyInput,
    }).strict(),
    permission: 'inbound_email.triage',
    method: 'POST',
    path: '/api/v1/inbox/sender-rules',
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'list_unsummarized_triage',
    lead: 'List triage not yet included in a summary.',
    progressLabel: 'Listing unsummarized triage',
    detail: 'For a batched summary: the newest triage of each email from the last 14 days that drove an outcome (a task, a reminder, a reply owed or a question) and was not summarized yet, oldest first, with sender, subject, routing, projects and linked tasks (no bodies), in your inboxes (or inbox_id; handled me: only the ones you handle). After you send the summary, mark_triage_summarized with their ids.',
    input: z.object({ inbox_id: id('inbox_id').optional(), handled: z.enum(['me']).optional().describe('me: only the inboxes you handle, as yourself or through a group'), }).strict(),
    permission: 'inbound_email.read',
    deprecated: { replacement: 'the answer from submit_triage_plan (each item and its decision): summarize as you plan', removal: PLANS_CUTOVER_REMOVAL },
    method: 'GET',
    path: '/api/v1/inbox/triage/unsummarized',
    request: (args) => ({ query: args }),
  }),
  routeTool({
    name: 'mark_triage_summarized',
    lead: 'Mark triage as included in a summary.',
    progressLabel: 'Marking triage summarized',
    detail: 'Also clears older unsummarized triage of the same emails (superseded_triage_ids). All or nothing: an id outside your inboxes marks nothing and is listed (404).',
    input: z.object({ triage_ids: z.array(id('triage_ids')).min(1).max(500) }).strict(),
    permission: 'inbound_email.triage',
    deprecated: { replacement: 'the answer from submit_triage_plan (each item and its decision): summarize as you plan', removal: PLANS_CUTOVER_REMOVAL },
    method: 'POST',
    path: '/api/v1/inbox/triage/mark-summarized',
    idempotent: true,
    request: (body) => ({ body }),
  }),
  routeTool({
    name: 'get_inbox_signal',
    lead: 'Check for new mail and inbox work waiting.',
    progressLabel: 'Reading an inbox signal',
    detail: 'With draft access alone, only drafts_requested is available. Counts for a cheap poll across your inboxes (or inbox_id; handled me: only the ones you handle): new_count and newest_received_at (for the older triage), plans_new_count and plans_newest_received_at (ready to plan), plans_newest_queued_at (the newest time anything ready joined the queue, an old message sent back or answered included: wake on it), shadow_pending_count, unsummarized_count, drafts_requested and waiting_count (questions waiting on a person). Needs inbound_email.signal.',
    input: z.object({ inbox_id: id('inbox_id').optional(), handled: z.enum(['me']).optional().describe('me: only the inboxes you handle, as yourself or through a group'), }).strict(),
    permission: 'inbound_email.signal',
    method: 'GET',
    path: '/api/v1/inbox/signal',
    request: (args) => ({ query: args }),
  }),
  // The API and MCP parity tools (2026-11-27), grouped by area: parity/*.ts.
  ...PARITY_TOOLS,
  // Fleet role work tools with their rules on the server: agent-work/*.ts.
  ...AGENT_WORK_TOOLS,
];
