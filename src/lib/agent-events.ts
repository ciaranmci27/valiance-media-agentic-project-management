import { z } from 'zod';

/**
 * The agent event contract: the single owner of the fleet's logging
 * vocabulary.
 *
 * Before this file existed the vocabulary lived in six places that did not
 * agree (the DB check, the API schema, and a private phrase table in each of
 * four agent plugins), so 259 of the last 500 activity rows were `custom`
 * prose and the dashboards parsed sentences with regexes to guess agent
 * state. The rules that fix that:
 *
 * - An event is `type + payload`. Agents and plugins never author titles of
 *   known types; `formatEventTitle` composes the one canonical sentence per
 *   type, so inconsistent prose is impossible rather than discouraged.
 * - The known vocabulary is closed: a known event this file cannot express
 *   is a one-line addition HERE, in git, reviewed. That is what keeps the
 *   dashboards and analytics truthful.
 * - Beside it sits an open, namespaced space for what core does not know:
 *   `note` (a plain line on what the agent did) and
 *   `custom.<namespace>.<name>` (an install's or harness's own event). Each
 *   carries a `title` (plain text, at most 200 characters) that becomes its
 *   feed line, and nothing reads more into it: open events never move an
 *   agent's state, and analytics leave them out unless asked.
 * - Every payload is schema-checked at the API door, so a verdict without a
 *   round or a blocked event without a reason is rejected, not stored. The
 *   database only checks the type's shape (lowercase words joined by dots);
 *   which types exist is this file's to say.
 *
 * Legacy types (`task_started`, `heartbeat`, `custom`, ...) remain readable
 * forever - historical rows are immutable. Writing them is deprecated: each
 * has its replacement in LEGACY_ACTIVITY_REPLACEMENTS below, and writes stop
 * being accepted after the triage plans cutover.
 */

const taskRef = {
  task_id: z.string().uuid().optional(),
  task_title: z.string().min(1).max(200).optional(),
};

// -- host telemetry (docs/12-telemetry.md in the agents repo) ---------------
//
// Host publishers post these with each agent's own key, retry a refused row
// every minute, and stop that agent's later events behind it. So these
// schemas are deliberately tolerant where the contract allows: unknown fields
// are stripped rather than refused, and an identifier the app only reads
// (task_id on host records) is a string, not a uuid, because one malformed
// value must not stall a whole agent's telemetry. Times use offset: true for
// python's isoformat ("+00:00").

const instant = z.string().datetime({ offset: true });

/**
 * A host payload: python publishers send `None` for a field they could not
 * read (a gap with no task, a fire with no start), and JSON carries it as
 * null. The contract treats a missing value as absent, so nulls are dropped
 * before validation (one level into nested objects such as `tokens`) rather
 * than refused, which would stall that agent's publisher for good.
 */
function dropNulls(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
    if (field === null) continue;
    out[key] = field && typeof field === 'object' && !Array.isArray(field)
      ? Object.fromEntries(Object.entries(field as Record<string, unknown>).filter(([, inner]) => inner !== null))
      : field;
  }
  return out;
}
const hostPayload = <T extends z.ZodRawShape>(shape: T) => z.preprocess(dropNulls, z.object(shape));

/** Free text the app only displays: trimmed to fit, never refused for length. */
const text = (max: number) => z.string().transform((value) => value.slice(0, max));

/** What a turn was, decided on the host from what it did. Never guessed. */
export const TURN_OUTCOMES = ['work', 'idle', 'waiting', 'blocked', 'skipped', 'unknown'] as const;
export type TurnOutcome = typeof TURN_OUTCOMES[number];

const turnTokens = z.object({
  input: z.number().int().min(0).optional(),
  output: z.number().int().min(0).optional(),
  cache_read: z.number().int().min(0).optional(),
  cache_write: z.number().int().min(0).optional(),
  reasoning: z.number().int().min(0).optional(),
});

/** The labelling a turn carries, shared by turn.completed and turn.outcome. */
const turnLabel = {
  outcome: z.enum(TURN_OUTCOMES).optional(),
  final_marker: text(60).optional(),
  job_name: text(200).optional(),
  trigger: z.enum(['schedule', 'direct']).optional(),
  session_id: text(300).optional(),
  model: text(200).optional(),
  tokens: turnTokens.optional(),
  tokens_scope: z.enum(['turn', 'session_usage']).optional(),
};

/** The turn.outcome fields merged onto a turn.completed (never source_turn_id). */
export const TURN_LABEL_FIELDS = Object.keys(turnLabel) as (keyof typeof turnLabel)[];

const looseId = text(300);
const timingMs = z.number().int().min(0).max(86_400_000).optional();

/** The publisher's own checkpoint key for an event beside turns: its identity. */
const sourceRef = { source_ref: z.string().min(1).max(500).optional() };

export const AGENT_EVENT_SCHEMAS = {
  // -- building ------------------------------------------------------------
  'work.claimed': z.object({ ...taskRef, task_title: z.string().min(1).max(200) }),
  'work.milestone': z.object({
    ...taskRef,
    kind: z.enum(['subtask', 'criterion', 'comment', 'commit', 'session', 'note']),
    detail: z.string().min(1).max(300),
    /** For un-completions: an unchecked criterion or reopened subtask. */
    undone: z.boolean().optional(),
  }),
  'work.handoff': z.object({
    ...taskRef,
    task_title: z.string().min(1).max(200),
    pr_url: z.string().url().optional(),
    round: z.number().int().min(1).optional(),
  }),
  'work.done': z.object({ ...taskRef, task_title: z.string().min(1).max(200) }),
  'pr.merged': z.object({
    ...taskRef,
    pr_url: z.string().url(),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    head_sha: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
    repository: z.string().min(1).max(300).optional(),
    // The pull request's title, when the merge publisher sends it. Analytics
    // finds reverts by it (GitHub titles a revert `Revert "<title>"`).
    title: z.string().min(1).max(300).optional(),
  }),

  // Emitted by the host-side publisher, never by an agent mid-turn.
  // source_usage_id is the idempotency key shared by the publisher and every
  // downstream analytics projection.
  'usage.recorded': z.object({
    ...taskRef,
    source_usage_id: z.string().min(1).max(300),
    model: z.string().min(1).max(200),
    input_tokens: z.number().int().min(0),
    output_tokens: z.number().int().min(0),
    cached_tokens: z.number().int().min(0).default(0),
    cost_usd: z.number().min(0),
    // The provider the usage was billed by (anthropic, openai, ...), when the
    // publisher knows it. Optional: older payloads carry none and read as
    // before (the model's "provider/" prefix, else not reported).
    provider: z.string().trim().min(1).max(100).nullish(),
    cost_status: z.string().min(1).max(100).optional(),
    cost_source: z.string().min(1).max(100).optional(),
    session_id: z.string().min(1).max(300).optional(),
    // offset: true accepts "+00:00" alongside "Z". The host publisher emits
    // python isoformat() timestamps, which carry the numeric offset form, and
    // both are valid ISO 8601 instants; rejecting one is contract brittleness,
    // observed live as every usage event bouncing 422.
    recorded_at: z.string().datetime({ offset: true }).optional(),
    // Usage that is part of a run names it, as a turn does: run_id (the
    // app's run id) or run_external_id (the harness's own). The server keeps
    // run_id only when it names one of this agent's runs. Spend then counts
    // the run's own totals and never adds this usage again (it stands in
    // only where the run reports no cost or tokens of its own); usage that
    // names no run adds on top (pm.agent_spend_facts).
    run_id: looseId.optional(),
    run_external_id: looseId.optional(),
    // Which worker of the agent spent it (a pool), as on its runs and beats.
    instance_id: looseId.optional(),
    // How the turn went, for turn-time reports (scripts/report-turn-times.ts),
    // when the publisher measured it: milliseconds from the turn's start to
    // its first streamed answer text, the model calls it made, and how many
    // tools the model was offered. Optional: older payloads carry none.
    first_text_ms: timingMs,
    // Optional chat timings on the same usage event. Process readiness and
    // agent setup are inside runner_ms, not additional work after it.
    queue_ms: timingMs,
    claim_ms: timingMs,
    prepare_ms: timingMs,
    process_ready_ms: timingMs,
    agent_setup_ms: timingMs,
    runner_ms: timingMs,
    delivery_ms: timingMs,
    rounds: z.number().int().min(0).max(10_000).optional(),
    tools_offered: z.number().int().min(0).max(10_000).optional(),
  }),

  // How long an agent actually RAN. An internal capacity metric, never a
  // billing input: only the builder agent bills, and only through project time entries tied
  // to real client work. Emitted by the host publisher from the scheduler's own
  // ledger (scheduled turns) and from message timing (directed turns), so a
  // 25 minute conversation with 15 minutes of processing records the 15.
  //
  // `outcome` labels the turn (work, idle, waiting, blocked, skipped,
  // unknown). Rows published before outcomes existed have none and read as
  // unlabelled: never as work, never as idle.
  //
  // A turn that is part of a run names it: run_id (the app's run id, from
  // start_run) or run_external_id (the harness's own run id). The server keeps
  // run_id only when it names one of this agent's runs; the turn is then
  // listed under that run instead of as a run of its own. It is never
  // refused for a run it cannot find.
  'turn.completed': hostPayload({
    source_turn_id: z.string().min(1).max(300),
    origin: z.enum(['scheduled', 'directed']),
    duration_ms: z.number().int().min(0),
    started_at: instant,
    finished_at: instant,
    ...turnLabel,
    run_id: looseId.optional(),
    run_external_id: looseId.optional(),
    // Which worker of the agent ran it (a pool).
    instance_id: looseId.optional(),
  }),
  // A late label for a turn.completed published before outcomes existed. It
  // carries no runtime: the API merges it onto the turn with the same
  // source_turn_id, and only keeps it as its own row when that turn has not
  // arrived (the turn absorbs it on arrival).
  'turn.outcome': hostPayload({
    source_turn_id: z.string().min(1).max(300),
    ...turnLabel,
    outcome: z.enum(TURN_OUTCOMES),
  }),
  // A scheduled fire that did not end cleanly. `has_completed_turn` marks a
  // completed_with_error fire whose runtime is already on its turn.completed.
  'turn.failed': hostPayload({
    source_turn_id: z.string().min(1).max(300),
    failure: z.enum(['failed', 'unknown', 'completed_with_error', 'dead']),
    has_completed_turn: z.boolean().default(false),
    started_at: instant.optional(),
    finished_at: instant.optional(),
    duration_ms: z.number().int().min(0).optional(),
    error: z.string().max(2000).transform((value) => value.slice(0, 300)).optional(),
    job_name: text(200).optional(),
    trigger: z.enum(['schedule', 'direct']).optional(),
  }),
  'agent.restarted': hostPayload({
    ...sourceRef,
    kind: z.enum(['container', 'gateway']),
    started_at: instant,
    deploy_commit: text(64).optional(),
  }),
  // A message that reached the Owner. Counted, never quoted: no text.
  'attention.message': hostPayload({
    ...sourceRef,
    kind: z.enum(['telegram_reply', 'cron_delivery', 'pm_notify', 'blocking_question', 'host_alert']),
    at: instant,
    solicited: z.boolean().default(false),
    session_id: looseId.optional(),
    job_name: text(200).optional(),
    task_id: looseId.optional(),
    script: text(200).optional(),
    alert_key: text(200).optional(),
  }),
  'dispatch.wake': hostPayload({
    ...sourceRef,
    kind: z.enum(['state_change', 'continuation', 'yielded']),
    at: instant,
    waited_seconds: z.number().int().min(0).optional(),
    ledger_quiet_seconds: z.number().int().min(0).optional(),
    schedule_in_seconds: z.number().int().min(0).optional(),
  }),
  // Work no billing segment covers, found by the billing audit. It never
  // creates or changes a time entry; the Owner reconciles or dismisses it.
  'billing.gap': hostPayload({
    start: instant,
    end: instant,
    minutes: z.number().min(0),
    phase: z.enum(['before_timer', 'mid_turn', 'after_timer', 'unbilled_turn']),
    origin: z.enum(['scheduled', 'directed']).optional(),
    source_turn_id: z.string().min(1).max(300),
    task_id: looseId.optional(),
  }),
  // One real run of a regression eval. Only `complete` runs are comparable.
  'eval.result': hostPayload({
    suite: z.string().min(1).transform((value) => value.slice(0, 100)),
    score: z.number().int().min(0),
    total: z.number().int().min(0),
    passed: z.number().int().min(0).optional(),
    failed: z.number().int().min(0).optional(),
    errors: z.number().int().min(0).optional(),
    skipped: z.number().int().min(0).optional(),
    failed_cases: z.array(z.union([z.string().max(200), z.number()]).nullable()).max(200).optional(),
    cases_selected: z.number().int().min(0).optional(),
    cases_in_suite: z.number().int().min(0).optional(),
    complete: z.boolean().default(false),
    model: text(200).optional(),
    // The evals fall back to their own stamp (20261010T190000Z) when it does
    // not parse, so these are kept as sent and parsed where they are read.
    started_at: z.string().min(1).max(64),
    finished_at: z.string().min(1).max(64).optional(),
    duration_seconds: z.number().int().min(0).optional(),
  }),

  // -- reviewing -----------------------------------------------------------
  'review.started': z.object({
    ...taskRef,
    task_title: z.string().min(1).max(200),
    round: z.number().int().min(1),
    pr_url: z.string().url().optional(),
  }),
  'review.verdict': z.object({
    ...taskRef,
    verdict: z.enum(['approved', 'changes_requested']),
    round: z.number().int().min(1),
    pr_url: z.string().url().optional(),
    head_sha: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
    findings: z.number().int().min(0).optional(),
  }),

  // -- auditing / speccing -------------------------------------------------
  'audit.finding': z.object({
    subject: z.string().min(1).max(200),
    findings: z.number().int().min(0),
    note: z.string().max(300).optional(),
  }),
  'audit.no_work': z.object({ reason: z.string().min(1).max(300) }),
  'spec.completed': z.object({ subject: z.string().min(1).max(200) }),

  // -- state the dashboards act on -----------------------------------------
  'queue.empty': z.object({
    queue: z.enum(['review', 'work', 'spec', 'audit']),
    note: z.string().max(200).optional(),
  }),
  blocked: z.object({
    ...taskRef,
    reason: z.string().min(1).max(300),
  }),

  // -- inbox (composed by the server at triage, never posted by an agent) ---
  // No subject, sender or summary: the feed is shown on agent views, and email
  // content stays in the Inbox.
  'email.triaged': z.object({
    message_id: z.string().uuid(),
    thread_id: z.string().uuid(),
    outcome: z.enum(['no_action', 'task', 'needs_reply', 'needs_human']),
    urgent: z.boolean(),
    links: z.number().int().min(0),
    channel: z.enum(['email', 'meeting']).optional(),
  }),

  // -- narration (composed by the server, never posted by an agent) --------
  // One line per successful write an agent makes through an MCP tool, written
  // after the answer (lib/mcp/narrate.ts). The tool's name, what it changed
  // when the answer says, and the feed line. It proves the agent ran and moves
  // nothing else: no task reference, so it never hides a block or counts as
  // a touch on a task.
  'agent.write': z.object({
    tool: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
    entity_type: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).optional(),
    entity_id: z.string().uuid().optional(),
    title: z.string().min(1).max(200),
  }),

  // -- bookkeeping (hidden from the live-floor feed by default) ------------
  'billing.started': z.object({ ...taskRef, description: z.string().max(200).optional() }),
  'billing.paused': z.object({ ...taskRef }),
  'billing.resumed': z.object({ ...taskRef }),
  'billing.stopped': z.object({ ...taskRef }),
} as const;

export type AgentEventType = keyof typeof AGENT_EVENT_SCHEMAS;
export type AgentEventPayload<T extends AgentEventType> = z.infer<(typeof AGENT_EVENT_SCHEMAS)[T]>;

export const AGENT_EVENT_TYPES = Object.keys(AGENT_EVENT_SCHEMAS) as AgentEventType[];

export function isAgentEventType(t: string): t is AgentEventType {
  return t in AGENT_EVENT_SCHEMAS;
}

/**
 * Events only the server composes (from the action that caused them), so the
 * activity endpoint and the MCP log_activity tool refuse them: an agent
 * claiming "I triaged that email" or "I updated that task" without doing it
 * would be a lie in the feed.
 */
export const SERVER_EVENT_TYPES: AgentEventType[] = ['email.triaged', 'agent.write'];

export function isServerEvent(t: string): boolean {
  return (SERVER_EVENT_TYPES as string[]).includes(t);
}

/** Bookkeeping events: real data, wrong altitude for the live-floor feed. */
export function isBookkeepingEvent(t: string): boolean {
  return t.startsWith('billing.');
}

/**
 * Machine measurement rather than narrative: usage counters and turn runtimes.
 *
 * These arrive from host publishers at a volume no reader wants in a feed (one
 * usage delta per model per session, one record per turn), and they compete for
 * the same rows as real events. Keeping them out of narrative queries is not
 * cosmetic: the browser store loads a bounded window of recent activity, and
 * within hours of the usage publisher going live every row in that window was
 * telemetry, which blanked the dashboard feed and starved the analytics read
 * model of the handoffs and reviews it counts. Analytics reads these types
 * directly, range-scoped, where they belong.
 */
export function isTelemetryEvent(t: string): boolean {
  return (TELEMETRY_EVENT_TYPES as string[]).includes(t);
}

/**
 * Records the host writes about an agent after the fact (a restart, a wake, a
 * message that reached the Owner, an audit finding, an eval run). Unlike a turn
 * or a usage delta they prove nothing about whether the agent is alive now:
 * a billing gap can be posted days after the work, by hand.
 */
export const HOST_RECORD_EVENT_TYPES: AgentEventType[] = [
  'turn.outcome', 'turn.failed', 'agent.restarted', 'attention.message',
  'dispatch.wake', 'billing.gap', 'eval.result',
];

export function isHostRecordEvent(t: string): boolean {
  return (HOST_RECORD_EVENT_TYPES as string[]).includes(t);
}

/** Every activity type analytics reads but no human should read in a feed. */
export const TELEMETRY_EVENT_TYPES: AgentEventType[] = ['usage.recorded', 'turn.completed', ...HOST_RECORD_EVENT_TYPES];

// -- legacy types -------------------------------------------------------------

/**
 * The legacy free-title activity types (schemas/agent-activity.ts accepts
 * them so older harnesses keep logging), each with what to write instead.
 * Deprecated: still accepted unchanged, and removed after the triage plans
 * cutover (lib/api/version.ts). Historical rows stay readable forever. The
 * docs list this map, and the legacy schema takes its types from it, so a
 * legacy type cannot exist without a replacement.
 */
export const LEGACY_ACTIVITY_REPLACEMENTS = {
  suggestion_created: 'nothing to post: POST /api/v1/task-suggestions records it (webhook suggestion.created)',
  task_started: 'work.claimed',
  task_completed: 'work.done, or work.handoff when the task goes to review',
  task_failed: 'blocked (with a reason), and finish_run with status failed',
  research_started: 'start_run (a run per piece of work), or note',
  research_completed: 'spec.completed when it produced a spec, else finish_run or note',
  suggestion_reviewed: 'nothing to post: deciding the suggestion records it (webhook suggestion.decided)',
  comment_added: 'work.milestone with kind comment (posting the comment fires comment.created)',
  status_changed: 'work.done or work.handoff for those moves; the task update records the rest (webhook task.updated)',
  agent_spawned: 'start_run with parent_run_id (delegate_task links the subtask)',
  agent_completed: 'finish_run with status succeeded',
  agent_failed: 'finish_run with status failed (turn.failed from a host publisher)',
  heartbeat: 'POST /api/v1/agents/heartbeat (the heartbeat tool)',
  system_check: 'POST /api/v1/agents/heartbeat, or eval.result for a regression eval',
  custom: 'note, or custom.<namespace>.<name>',
} as const;

export type LegacyActivityType = keyof typeof LEGACY_ACTIVITY_REPLACEMENTS;

export const LEGACY_ACTIVITY_TYPES = Object.keys(LEGACY_ACTIVITY_REPLACEMENTS) as [LegacyActivityType, ...LegacyActivityType[]];

// -- labels -----------------------------------------------------------------

/**
 * Labels on an event: the agent or its harness sets them (the app never
 * guesses one), so analytics can group and filter by them and a data system
 * receives them with every exported event. Lowercase letters, numbers and
 * . _ : - (a letter or number first), at most 64 characters, at most 20 per
 * event. The database checks the same (agent_activities_labels_shape).
 */
export const AGENT_LABEL_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/;
export const AGENT_LABELS_MAX = 20;

const labelMessage = 'A label is lowercase letters, numbers and . _ : - (a letter or number first), at most 64 characters';

/** One label, exactly as stored: never lowercased or trimmed for the sender. */
export const agentLabelSchema = z.string().regex(AGENT_LABEL_PATTERN, labelMessage);

/** A list of labels: duplicates collapse (the first place kept), at most 20 remain. */
export const agentLabelsSchema = z.array(agentLabelSchema).max(AGENT_LABELS_MAX * 4)
  .transform((labels) => [...new Set(labels)])
  .refine((labels) => labels.length <= AGENT_LABELS_MAX, `An event holds at most ${AGENT_LABELS_MAX} labels`);

// -- the open vocabulary ----------------------------------------------------

/** A plain line on what the agent did, for anything the known types do not cover. */
export const NOTE_EVENT_TYPE = 'note';

/** custom.<namespace>.<name>: lowercase letters, numbers and underscores, each part up to 40. */
export const CUSTOM_EVENT_TYPE_PATTERN = /^custom\.[a-z][a-z0-9_]{0,39}\.[a-z][a-z0-9_]{0,39}$/;

export const OPEN_EVENT_TITLE_MAX = 200;
export const NOTE_DETAIL_MAX = 2000;
/** A custom event's whole payload, as compact JSON. */
export const CUSTOM_EVENT_PAYLOAD_MAX = 4000;

export type OpenEventType = typeof NOTE_EVENT_TYPE | `custom.${string}.${string}`;

export function isCustomEventType(t: string): boolean {
  return CUSTOM_EVENT_TYPE_PATTERN.test(t);
}

/** note or custom.<namespace>.<name>: recorded and shown, never read for state or analytics. */
export function isOpenEventType(t: string): t is OpenEventType {
  return t === NOTE_EVENT_TYPE || isCustomEventType(t);
}

/**
 * An open event's title: plain text on one line. Control characters and runs
 * of whitespace become one space; empty or over 200 characters is refused.
 * The screens render it as text, so markup in it stays text.
 */
const openTitle = z.string()
  .transform((value) => value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ').replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(1, 'title cannot be empty').max(OPEN_EVENT_TITLE_MAX, `title is at most ${OPEN_EVENT_TITLE_MAX} characters`));

export const NOTE_EVENT_SCHEMA = z.object({
  ...taskRef,
  title: openTitle,
  detail: z.string().max(NOTE_DETAIL_MAX, `detail is at most ${NOTE_DETAIL_MAX} characters`).optional(),
});

/** A custom event: a title, an optional task, and any other fields the harness wants kept. */
export const CUSTOM_EVENT_SCHEMA = z.looseObject({
  ...taskRef,
  title: openTitle,
}).refine((payload) => JSON.stringify(payload).length <= CUSTOM_EVENT_PAYLOAD_MAX, {
  message: `A custom event's payload is at most ${CUSTOM_EVENT_PAYLOAD_MAX} characters of JSON`,
});

export function openEventSchema(type: OpenEventType) {
  return type === NOTE_EVENT_TYPE ? NOTE_EVENT_SCHEMA : CUSTOM_EVENT_SCHEMA;
}

/** An open event's feed line: its own title, already plain and bounded by the schema. */
export function formatOpenEventTitle(payload: Record<string, unknown>): string {
  return String(payload.title ?? '').slice(0, OPEN_EVENT_TITLE_MAX);
}

const short = (pr?: string) => {
  const m = pr ? /\/pull\/(\d+)/.exec(pr) : null;
  return m ? `PR #${m[1]}` : null;
};

/**
 * The one formatter. Every feed line for a typed event comes from here, so
 * the sim, the dashboard, and any future consumer read identical prose, and
 * changing a phrasing is one edit reviewed in git.
 */
export function formatEventTitle(type: AgentEventType, payload: Record<string, unknown>): string {
  const p = payload as Record<string, string | number | boolean | undefined>;
  const pr = short(p.pr_url as string | undefined);
  const round = p.round ? ` (round ${p.round})` : '';
  switch (type) {
    case 'work.claimed':
      return `Claimed: ${p.task_title}`;
    case 'work.milestone': {
      // A note's detail is already a complete phrase (the narration layer
      // sends "reassigned the task \"Launch\""); prefixing it would read as
      // stutter, so notes render verbatim with a capital.
      if (String(p.kind) === 'note') {
        const d = String(p.detail ?? '');
        return d.charAt(0).toUpperCase() + d.slice(1);
      }
      const verbs: Record<string, string> = {
        subtask: p.undone ? 'Reopened subtask' : 'Completed subtask',
        criterion: p.undone ? 'Unchecked criterion' : 'Verified criterion',
        comment: 'Commented',
        commit: 'Committed',
        session: 'Logged work session',
      };
      return `${verbs[String(p.kind)] ?? 'Progress'}: ${p.detail}`;
    }
    case 'work.handoff':
      return pr ? `${pr} ready for review${round}` : `Handed off for review: ${p.task_title}`;
    case 'work.done':
      return `Finished: ${p.task_title}`;
    case 'pr.merged':
      return pr ? `Merged ${pr}` : 'Merged pull request';
    case 'usage.recorded':
      return `Recorded ${Number(p.input_tokens) + Number(p.output_tokens)} tokens for ${p.model}`;
    case 'turn.completed': {
      const seconds = Math.round(Number(p.duration_ms) / 1000);
      const spell = seconds >= 60 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${seconds}s`;
      return `Ran ${spell} (${p.origin === 'directed' ? 'directed' : 'scheduled'})`;
    }
    case 'turn.outcome':
      return `Turn labelled ${p.outcome}`;
    case 'turn.failed': {
      const failures: Record<string, string> = {
        failed: 'Turn failed',
        unknown: 'Turn lost to a restart',
        completed_with_error: 'Turn completed with an error',
        dead: 'Turn died mid-run',
      };
      const label = failures[String(p.failure)] ?? 'Turn failed';
      return p.job_name ? `${label}: ${p.job_name}` : label;
    }
    case 'agent.restarted':
      return p.kind === 'gateway' ? 'Gateway restarted' : 'Container restarted';
    case 'attention.message': {
      const kinds: Record<string, string> = {
        telegram_reply: 'Replied in chat',
        cron_delivery: 'Sent a scheduled update',
        pm_notify: 'Sent a notification',
        blocking_question: 'Asked a blocking question',
        host_alert: 'Host alert',
      };
      const label = kinds[String(p.kind)] ?? 'Message to a person';
      return p.kind === 'host_alert' && p.alert_key ? `${label}: ${p.alert_key}` : label;
    }
    case 'dispatch.wake': {
      if (p.kind === 'continuation') return 'Woken to continue claimed work';
      if (p.kind === 'yielded') return 'Wake yielded to the schedule';
      return p.waited_seconds ? `Woken by a state change after ${p.waited_seconds}s` : 'Woken by a state change';
    }
    case 'billing.gap':
      return `Billing gap: ${p.minutes} min ${String(p.phase).replace(/_/g, ' ')}`;
    case 'eval.result':
      return `Eval ${p.suite}: ${p.score}/${p.total}${p.complete ? '' : ' (partial)'}`;
    case 'review.started': {
      // Both references are optional on a verdict-adjacent event; a missing
      // one must vanish, not render as the literal string "undefined"
      // (observed in the live feed: "Approved undefined (round 2)").
      const subject = pr ?? (p.task_title ? String(p.task_title) : null);
      return subject ? `Review round ${p.round} started: ${subject}` : `Review round ${p.round} started`;
    }
    case 'review.verdict': {
      const subject = pr ?? (p.task_title ? String(p.task_title) : null);
      return p.verdict === 'approved'
        ? (subject ? `Approved ${subject}${round}` : `Approved${round}`)
        : (subject ? `Changes requested on ${subject}${round}` : `Changes requested${round}`);
    }
    case 'audit.finding':
      return Number(p.findings) > 0
        ? `Audit found ${p.findings} issue${Number(p.findings) === 1 ? '' : 's'}: ${p.subject}`
        : `Audit clean: ${p.subject}`;
    case 'audit.no_work':
      return `No eligible audit work: ${p.reason}`;
    case 'spec.completed':
      return `Spec completed: ${p.subject}`;
    case 'queue.empty': {
      const nouns: Record<string, string> = {
        review: 'Nothing to review',
        work: 'No work queued',
        spec: 'Nothing to spec',
        audit: 'Nothing to audit',
      };
      return nouns[String(p.queue)] ?? 'Queue empty';
    }
    case 'blocked':
      return `Blocked: ${p.reason}`;
    case 'email.triaged': {
      const outcomes: Record<string, string> = {
        no_action: 'no action',
        task: 'task',
        needs_reply: 'reply drafted',
        needs_human: 'flagged for review',
      };
      return `${p.urgent ? 'Urgent: t' : 'T'}riaged ${p.channel === 'meeting' ? 'meeting' : 'email'}: ${outcomes[String(p.outcome)] ?? String(p.outcome)}`;
    }
    case 'agent.write':
      return String(p.title ?? '').slice(0, 200);
    case 'billing.started':
      return p.description ? `Billing started: ${p.description}` : 'Billing started';
    case 'billing.paused':
      return 'Billing paused';
    case 'billing.resumed':
      return 'Billing resumed';
    case 'billing.stopped':
      return 'Billing stopped';
  }
}

/**
 * How each typed event bears on agent state, consumed by the classifier in
 * agent-status.ts. One table instead of two regexes: `work` proves effort,
 * `done` and `no_work` land on the idle clock, `blocked` needs a human,
 * `silent` proves liveness only.
 */
export const EVENT_STATE: Record<AgentEventType, 'work' | 'done' | 'no_work' | 'blocked' | 'silent'> = {
  'work.claimed': 'work',
  'work.milestone': 'work',
  'work.handoff': 'done',
  'work.done': 'done',
  'pr.merged': 'done',
  'usage.recorded': 'silent',
  // Runtime is measurement, not state: a turn record arrives after the fact and
  // must never move an agent's mood. agent_health remains the status authority.
  'turn.completed': 'silent',
  // Host records describe the past; none of them may move a mood either.
  'turn.outcome': 'silent',
  'turn.failed': 'silent',
  'agent.restarted': 'silent',
  'attention.message': 'silent',
  'dispatch.wake': 'silent',
  'billing.gap': 'silent',
  'eval.result': 'silent',
  'review.started': 'work',
  'review.verdict': 'done',
  'audit.finding': 'work',
  'audit.no_work': 'no_work',
  'spec.completed': 'work',
  'queue.empty': 'no_work',
  blocked: 'blocked',
  'email.triaged': 'work',
  // Proof the agent ran, never a mood: a write made while blocked (a comment
  // on the task, a question) must not read as work resumed.
  'agent.write': 'silent',
  'billing.started': 'work',
  'billing.resumed': 'work',
  'billing.paused': 'silent',
  'billing.stopped': 'done',
};
