import type { SupabaseClient } from '@supabase/supabase-js';
import { AGENT_EVENT_SCHEMAS, formatEventTitle, type AgentEventType } from '@/lib/agent-events';
import { isModuleEnabled, type AccessContext } from '@/lib/access-control';
import { afterResponse } from '@/lib/api/after-response';
import { getServiceClient } from '@/lib/api/supabase-service';
import type { PmTool, ToolOutcome } from './core';

/**
 * Narration: one feed line per successful write an agent makes through an
 * MCP tool, so a person reading an agent's activity sees what it changed
 * without the agent having to say so (and without it being able to say so
 * falsely: agent.write is a server event, refused from log_activity and REST).
 *
 * - Only agents (personal assistants included), only while the agents module
 *   is on. A person's own writes, a connected AI tool acting as a person, and
 *   every REST write are never narrated.
 * - Only a write that happened: a route that answered 2xx, not a replay of an
 *   earlier answer (Idempotency-Key, or a body key that answers replayed), not
 *   202 awaiting_approval, not a verdict already on that commit.
 * - Written after the answer (afterResponse), and any failure is logged and
 *   dropped: narration never slows a tool or fails it.
 * - Most tools get the generic agent.write line ("Updated a task: Launch
 *   page"). A few map to the typed event the fleet already reads
 *   (TYPED_NARRATION); bookkeeping that already writes its own row, or is
 *   noise, is silent (SILENT_WRITE_TOOLS). narrationDrift() fails a test for
 *   any write tool that falls through.
 */

/** Write tools that never get a narration line, each with why. */
export const SILENT_WRITE_TOOLS: Readonly<Record<string, string>> = {
  // The feed itself, and edits to it.
  log_activity: 'it is a feed row',
  label_agent_activity: 'labels an existing feed row',
  // Liveness and leases.
  heartbeat: 'liveness, recorded in agent health',
  claim_task: 'the claim writes work.claimed',
  start_task: 'its claim writes work.claimed',
  extend_claim: 'a lease renewal',
  // Runs are their own records, shown on the Runs tab.
  start_run: 'a run record',
  update_run: 'a run record',
  finish_run: 'a run record',
  // Asking writes the blocked event (lib/api/questions.ts).
  ask_human: 'the question writes blocked',
  request_approval: 'the question writes blocked',
  // Chat: the conversation is its own record; these are its moving parts.
  claim_chat_message: 'chat bookkeeping',
  start_chat_message: 'chat bookkeeping',
  post_chat_progress: 'chat progress',
  finish_chat_message: 'chat bookkeeping',
  save_chat_transcript: 'chat bookkeeping',
  extend_chat_message_claim: 'a lease renewal',
  release_chat_message: 'chat bookkeeping',
  claim_chat_conversation: 'chat bookkeeping',
  extend_chat_conversation_claim: 'a lease renewal',
  release_chat_conversation: 'chat bookkeeping',
  send_chat_typing: 'typing',
  mark_chat_handled: 'chat bookkeeping',
  attach_chat_file: 'a private approval request, not a published file',
  // Triage writes email.triaged; summaries are bookkeeping on it.
  submit_triage_plan: 'the triage writes email.triaged',
  record_email_triage: 'the triage writes email.triaged',
  mark_triage_summarized: 'triage bookkeeping',
  // The caller's own bell.
  mark_notification_read: "the caller's own bell",
  mark_all_notifications_read: "the caller's own bell",
  mark_notifications_done: "the caller's own bell",
  snooze_item: "the caller's own bell",
  unsnooze_item: "the caller's own bell",
  delete_notification: "the caller's own bell",
  update_notification_preferences: "the caller's own settings",
  mark_billing_draft_notices_relayed: 'relay bookkeeping',
  // POSTs that change nothing.
  validate_task_template: 'checks only',
  preview_task_template_run: 'a preview',
  preview_retention: 'a preview',
};

/** Write tools narrated as a typed event the fleet's dashboards already read, not agent.write. */
export const TYPED_NARRATION: Readonly<Record<string, string>> = {
  hand_off_task: 'work.handoff',
  record_verdict: 'review.verdict',
  submit_task_review: 'review.verdict',
  task_timer: 'billing.started, paused, resumed or stopped (update: agent.write)',
  timer: 'billing.started, paused, resumed or stopped (log: agent.write)',
};

/** The past tense of each progress label's first word: a generic line reads "<Past> <rest>". */
const PAST: Readonly<Record<string, string>> = {
  Accepting: 'Accepted', Adding: 'Added', Answering: 'Answered', Applying: 'Applied', Approving: 'Approved', Archiving: 'Archived',
  Asking: 'Asked', Binding: 'Bound', Bringing: 'Brought', Cancelling: 'Cancelled', Changing: 'Changed', Checking: 'Checked', Claiming: 'Claimed',
  Clearing: 'Cleared', Confirming: 'Confirmed', Converting: 'Converted', Correcting: 'Corrected', Creating: 'Created', Deciding: 'Decided', Declining: 'Declined',
  Delegating: 'Delegated', Deleting: 'Deleted', Dismissing: 'Dismissed', Drafting: 'Drafted', Extending: 'Extended', Finishing: 'Finished',
  Forgetting: 'Forgot', Handing: 'Handed', Ignoring: 'Ignored', Importing: 'Imported', Joining: 'Joined',
  Labelling: 'Labelled', Linking: 'Linked', Logging: 'Logged', Making: 'Made', Mapping: 'Mapped', Marking: 'Marked', Moving: 'Moved',
  Notifying: 'Notified', Pausing: 'Paused', Posting: 'Posted', Previewing: 'Previewed', Provisioning: 'Provisioned', Recording: 'Recorded',
  Reflowing: 'Reflowed', Reopening: 'Reopened', Rejecting: 'Rejected', Releasing: 'Released', Removing: 'Removed', Renaming: 'Renamed', Reordering: 'Reordered', Replying: 'Replied',
  Replacing: 'Replaced', Reporting: 'Reported', Requesting: 'Requested', Requeueing: 'Requeued', Resending: 'Resent', Resolving: 'Resolved', Restoring: 'Restored',
  Resuming: 'Resumed', Retiring: 'Retired', Reviewing: 'Reviewed', Revoking: 'Revoked', Rotating: 'Rotated', Running: 'Ran', Saving: 'Saved', Saying: 'Said',
  Scheduling: 'Scheduled', Sending: 'Sent', Setting: 'Set', Settling: 'Settled', Sharing: 'Shared', Showing: 'Showed', Snoozing: 'Snoozed', Starting: 'Started',
  Stopping: 'Stopped', Submitting: 'Submitted', Unarchiving: 'Unarchived', Undoing: 'Undid', Unlinking: 'Unlinked', Unmapping: 'Unmapped',
  Unsnoozing: 'Unsnoozed', Updating: 'Updated', Withdrawing: 'Withdrew', Writing: 'Wrote',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (value: unknown): string | undefined => (typeof value === 'string' && UUID.test(value) ? value : undefined);
const text = (value: unknown): string | undefined => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
const record = (value: unknown): Record<string, unknown> =>
  (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const TITLE_MAX = 200;
const clip = (value: string) => (value.length > TITLE_MAX ? `${value.slice(0, TITLE_MAX - 1)}…` : value);

/** A tool's generic feed line without the record's name: its progress label in the past tense. */
export function pastLabel(progressLabel: string): string | null {
  const [verb, ...rest] = progressLabel.trim().split(/\s+/);
  const past = PAST[verb];
  return past ? [past, ...rest].join(' ') : null;
}

/** time-entries -> time_entry, acceptance-criteria -> acceptance_criterion. */
function singular(segment: string): string {
  const word = segment.replace(/-/g, '_');
  if (word.endsWith('criteria')) return `${word.slice(0, -1)}on`;
  if (word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (/(sses|xes|ches|shes)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

const isParam = (segment: string) => /^\{\w+\}$/.test(segment);
const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

/**
 * What a write changed, from its route and answer: a record it created (a
 * POST to a collection answering a new id), else the record the route names
 * (the literal before its last parameter, with the matching argument).
 * Nothing when it cannot tell.
 */
export function writeEntity(tool: Pick<PmTool, 'routes'>, args: Record<string, unknown>, data: unknown): { type: string; id: string; name?: string } | null {
  const route = tool.routes.find((r) => r.method !== 'GET') ?? tool.routes[0];
  if (!route) return null;
  const segments = route.path.replace(/^\/api\/v1\//, '').split('/');
  const answer = record(data);
  const dataId = uuid(answer.id);
  const argIds = new Set(Object.values(args).filter((value): value is string => typeof value === 'string'));
  const name = text(answer.title) ?? text(answer.name);
  const last = segments[segments.length - 1];
  if (route.method === 'POST' && dataId && !argIds.has(dataId) && !isParam(last) && /[^s]s$/.test(last)) {
    return { type: singular(last), id: dataId, ...(name ? { name } : {}) };
  }
  let target: { collection: string; param: string } | null = null;
  for (let i = 0; i < segments.length - 1; i++) {
    if (!isParam(segments[i]) && isParam(segments[i + 1])) target = { collection: segments[i], param: segments[i + 1].slice(1, -1) };
  }
  if (!target) return null;
  const type = singular(target.collection);
  const id = uuid(args[target.param === 'id' ? `${type.split('_').pop()}_id` : snake(target.param)]) ?? uuid(args[`${type}_id`])
    ?? (dataId && !argIds.has(dataId) ? dataId : undefined);
  if (!id) return null;
  return { type, id, ...(name && id === dataId ? { name } : {}) };
}

/** What narration writes, before the after-response step fills a task's title and project. */
export interface NarrationPlan {
  type: AgentEventType;
  payload: Record<string, unknown>;
  /** The generic line, used when the typed payload cannot be completed. */
  fallback: Record<string, unknown>;
  projectId: string | null;
  /** A task whose title and project are read when the payload or the row lacks them. */
  taskId: string | null;
}

/** The generic agent.write payload for a tool, or null when its label has no past tense (narrationDrift reports that). */
function genericPayload(tool: Pick<PmTool, 'name' | 'progressLabel' | 'routes'>, args: Record<string, unknown>, data: unknown) {
  const label = pastLabel(tool.progressLabel);
  if (!label) return null;
  const entity = writeEntity(tool, args, data);
  return {
    payload: {
      tool: tool.name,
      ...(entity ? { entity_type: entity.type, entity_id: entity.id } : {}),
      title: clip(entity?.name ? `${label}: ${entity.name}` : label),
    },
    entity,
  };
}

/**
 * The narration for one successful write by an agent, or null for none
 * (a silent tool, or nothing new written). Pure: the caller decides whether
 * the caller and the write qualify.
 */
export function planNarration(tool: Pick<PmTool, 'name' | 'progressLabel' | 'routes'>, args: Record<string, unknown>, data: unknown): NarrationPlan | null {
  if (tool.name in SILENT_WRITE_TOOLS) return null;
  const answer = record(data);
  // A verdict already on that commit, or a body-keyed replay: nothing new.
  if (answer.already_reviewed === true || answer.replayed === true) return null;
  const generic = genericPayload(tool, args, data);
  if (!generic) return null;
  const projectOf = (...values: unknown[]) => values.map(uuid).find(Boolean) ?? null;
  const base = {
    fallback: generic.payload,
    projectId: projectOf(answer.project_id, args.project_id, generic.entity?.type === 'project' ? generic.entity.id : undefined),
    taskId: uuid(args.task_id) ?? (generic.entity?.type === 'task' ? generic.entity.id : null) ?? null,
  };
  const typed = (type: AgentEventType, payload: Record<string, unknown>, overrides: Partial<NarrationPlan> = {}): NarrationPlan =>
    ({ ...base, type, payload: Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined)), ...overrides });

  switch (tool.name) {
    case 'hand_off_task': {
      const task = record(answer.task);
      return typed('work.handoff', { task_id: uuid(args.task_id), task_title: text(task.title)?.slice(0, 200), pr_url: text(args.pr_url) },
        { projectId: projectOf(task.project_id) });
    }
    case 'record_verdict':
    case 'submit_task_review': {
      const review = record(answer.review);
      const round = Number(answer.round ?? review.round);
      return typed('review.verdict', {
        task_id: uuid(args.task_id),
        verdict: args.verdict,
        round: Number.isInteger(round) && round >= 1 ? round : undefined,
        pr_url: text(args.pr_url),
        head_sha: text(args.head_sha),
        findings: Array.isArray(args.findings) ? args.findings.length : undefined,
      });
    }
    case 'task_timer':
    case 'timer': {
      const entry = record(answer.entry);
      const taskIds = Array.isArray(args.task_ids) ? args.task_ids : [];
      const taskId = uuid(args.task_id) ?? (taskIds.length === 1 ? uuid(taskIds[0]) : undefined);
      const stopped = answer.finalized === true || entry.finalized === true;
      const kind: Record<string, AgentEventType> = {
        start: answer.resumed === true ? 'billing.resumed' : 'billing.started',
        pause: 'billing.paused',
        resume: stopped ? 'billing.stopped' : 'billing.resumed',
        stop: 'billing.stopped',
      };
      const type = kind[String(args.action)];
      if (!type) break;
      return typed(type, {
        task_id: taskId,
        ...(type === 'billing.started' && text(args.description) ? { description: text(args.description)!.slice(0, 200) } : {}),
      }, { projectId: projectOf(args.project_id, answer.project_id, entry.project_id), taskId: taskId ?? null });
    }
  }
  return { ...base, type: 'agent.write', payload: generic.payload };
}

/**
 * Write tools that would fall through narration: a label with no past tense
 * (add it to PAST), or a silent or typed entry naming no write tool.
 */
export function narrationDrift(tools: readonly Pick<PmTool, 'name' | 'progressLabel' | 'write'>[]): string[] {
  const writes = new Map(tools.filter((t) => t.write).map((t) => [t.name, t]));
  const problems: string[] = [];
  for (const tool of writes.values()) {
    if (tool.name in SILENT_WRITE_TOOLS) continue;
    if (!pastLabel(tool.progressLabel)) problems.push(`${tool.name}: no past tense for "${tool.progressLabel}" (add it to PAST in lib/mcp/narrate.ts, or make it silent)`);
  }
  for (const name of [...Object.keys(SILENT_WRITE_TOOLS), ...Object.keys(TYPED_NARRATION)]) {
    if (!writes.has(name)) problems.push(`${name}: listed in lib/mcp/narrate.ts but no write tool has that name`);
  }
  return problems;
}

/** One route a tool ran, as narration needs it. */
export interface RouteRun {
  method: string;
  status: number;
  replayed: boolean;
  data: unknown;
}

/** Whether any route the tool ran changed something now: 2xx, not a replay, not held for approval. */
export function changedSomething(runs: readonly RouteRun[]): boolean {
  return runs.some((run) => run.method !== 'GET' && run.status >= 200 && run.status < 300 && !run.replayed
    && !(run.status === 202 && record(run.data).status === 'awaiting_approval'));
}

/** Whether the caller's writes are narrated: an agent's key (a personal assistant's too), agents module on. */
export function narratesFor(access: AccessContext, connection?: boolean): boolean {
  return access.role === 'agent' && !connection && isModuleEnabled(access, 'agents');
}

/** The finished row: a typed payload completed from the task, or the generic line when it cannot be. */
export async function narrationRow(db: SupabaseClient, agentId: string, plan: NarrationPlan) {
  let { projectId } = plan;
  let payload = plan.payload;
  // Every typed narration takes the task's title (work.handoff needs it; the others read better with it).
  const needsTitle = plan.type !== 'agent.write' && !payload.task_title;
  if (plan.taskId && (!projectId || needsTitle)) {
    const { data } = await db.from('tasks').select('title, project_id').eq('id', plan.taskId).is('deleted_at', null).maybeSingle();
    const task = record(data);
    projectId = projectId ?? uuid(task.project_id) ?? null;
    if (needsTitle && text(task.title)) payload = { ...payload, task_title: text(task.title)!.slice(0, 200) };
  }
  const parsed = AGENT_EVENT_SCHEMAS[plan.type].safeParse(payload);
  const type: AgentEventType = parsed.success ? plan.type : 'agent.write';
  const metadata = (parsed.success ? parsed.data : plan.fallback) as Record<string, unknown>;
  // A typed event names its task as the REST door does; agent.write names
  // none, so it never hides a block or counts as a touch on the task.
  const taskId = type !== 'agent.write' ? uuid(metadata.task_id) : undefined;
  return {
    agent_id: agentId,
    project_id: projectId,
    activity_type: type,
    title: formatEventTitle(type, metadata),
    description: '',
    reference_type: taskId ? 'task' : null,
    reference_id: taskId ?? null,
    metadata,
  };
}

/** The data a tool answered with, as narration reads it. */
export function outcomeData(outcome: ToolOutcome): unknown {
  if (outcome.kind === 'payload') return 'data' in outcome.payload ? outcome.payload.data : outcome.payload;
  return outcome.result.envelope?.data;
}

/**
 * Narrates one finished tool call when it qualifies. Returns at once: the
 * row is written after the response, and nothing here can fail the call.
 */
export function narrateToolCall(input: {
  caller: { access: AccessContext; connection?: boolean; member: { id: string } };
  tool: Pick<PmTool, 'name' | 'progressLabel' | 'routes' | 'write'>;
  args: Record<string, unknown>;
  outcome: ToolOutcome;
  ok: boolean;
  runs: readonly RouteRun[];
}): void {
  try {
    const { caller, tool, args, outcome, ok, runs } = input;
    if (!tool.write || !ok || !narratesFor(caller.access, caller.connection) || !changedSomething(runs)) return;
    const plan = planNarration(tool, args, outcomeData(outcome));
    if (!plan) return;
    afterResponse(`narration of ${tool.name}`, async () => {
      const db = getServiceClient();
      // The reviews route answers a repeat on the same commit with the first
      // review (201 both times), so a verdict already on the feed for that
      // commit is not written twice.
      const sha = plan.type === 'review.verdict' ? text(plan.payload.head_sha) : undefined;
      if (sha && plan.taskId) {
        const { data: earlier } = await db.from('agent_activities').select('id').eq('agent_id', caller.member.id)
          .eq('activity_type', 'review.verdict').eq('reference_id', plan.taskId).eq('metadata->>head_sha', sha).limit(1);
        if (earlier?.length) return;
      }
      const { error } = await db.from('agent_activities').insert(await narrationRow(db, caller.member.id, plan));
      if (error) throw error;
    });
  } catch (failure) {
    console.error('[mcp] narration', failure);
  }
}
