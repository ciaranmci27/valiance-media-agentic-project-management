import type { Project, Task, TaskReview, TaskSuggestion } from '@/lib/types';
import { isOpenEventType } from '@/lib/agent-events';
import { pendingSuggestionsInReach } from '@/lib/suggestion-reach';

/**
 * The task's current independent review verdict: the newest review round,
 * or null when the reviewer has not looked yet. Null and 'changes_requested'
 * both mean "not mergeable on the reviewer's word"; the merge gate itself
 * re-checks the reviewed head SHA server-side, so this value is for display
 * and expectation-setting, never the merge decision.
 */
export function latestReview(task: Task): TaskReview | null {
  const reviews = task.reviews ?? [];
  if (reviews.length === 0) return null;
  return reviews.reduce((best, r) => {
    const dt = new Date(r.created_at).getTime() - new Date(best.created_at).getTime();
    return dt > 0 || (dt === 0 && r.round > best.round) ? r : best;
  });
}

/**
 * Task autonomy lanes: the answer to "will this task ever need a human?".
 *
 * The forecast is honest because it is computed from the same inputs the
 * merge gate actually decides with. An AI-ready task's future is determined
 * by whether the files it will touch match the project's sensitive-path
 * pattern: clean paths auto-merge and close themselves; sensitive paths end
 * in a held merge and one human click. We know the likely file footprint
 * because agent tasks carry a link to their source suggestion, whose
 * evidence cites the exact files.
 *
 * The pattern itself lives on the project row (`sensitive_paths`), which the
 * gate reads from the same project fetch it already makes. One value, two
 * consumers, no drift. The fallback below exists only for rows created
 * before the migration ran and mirrors the gate's own baked-in fallback.
 */

export type TaskLane =
  | 'autonomous'     // builds, merges, closes; the owner never hears about it
  | 'needs_merge'    // builds itself, then holds for one human merge click
  | 'merge_unknown'  // AI-ready but no file forecast; treated as may-need-merge
  | 'manual'         // a person's task (no readiness, or human_only)
  | 'needs_spec';    // meant for the dev agent; waiting on its spec

export const DEFAULT_SENSITIVE_PATHS =
  '(^|/)(migrations?|supabase/migrations)/|(^|/)\\.github/workflows/|\\.sql$|auth|permission|role|access|middleware|session|credential|secret|token|rls|billing|payment|invoice|stripe|payout|revenue|pdf|docx|document-generation|(^|/)email/|mailer|smtp|resend|sendgrid|twilio|sms|outbound|webhook';

function sensitiveMatcher(project: Project | undefined): RegExp {
  const pattern = project?.sensitive_paths?.trim() || DEFAULT_SENSITIVE_PATHS;
  try {
    return new RegExp(pattern, 'i');
  } catch {
    // A malformed custom pattern must fail toward the gate's real fallback,
    // never toward "nothing is sensitive".
    return new RegExp(DEFAULT_SENSITIVE_PATHS, 'i');
  }
}

function evidenceFiles(suggestion: TaskSuggestion | undefined): string[] {
  const evidence = (suggestion?.metadata as Record<string, unknown> | null | undefined)?.evidence;
  if (!Array.isArray(evidence)) return [];
  return evidence
    .map(item => (typeof (item as { file?: unknown })?.file === 'string' ? (item as { file: string }).file : ''))
    .filter(Boolean);
}

export function getTaskLane(
  task: Task,
  suggestion: TaskSuggestion | undefined,
  project: Project | undefined,
): TaskLane {
  // Only a deliberate needs_spec waits on a spec. No readiness is a normal
  // task a person does, the same as human_only: most tasks never get a label.
  if (task.ai_readiness === 'needs_spec') return 'needs_spec';
  if (task.ai_readiness !== 'ai_ready') return 'manual';

  const files = evidenceFiles(suggestion);
  if (files.length === 0) return 'merge_unknown';

  const matcher = sensitiveMatcher(project);
  return files.some(file => matcher.test(file)) ? 'needs_merge' : 'autonomous';
}

/** Lanes whose future includes a human action by the owner. */
export function laneNeedsOwner(lane: TaskLane): boolean {
  return lane === 'needs_merge' || lane === 'merge_unknown' || lane === 'manual' || lane === 'needs_spec';
}

export const LANE_LABEL: Record<TaskLane, string> = {
  autonomous: 'Autonomous',
  needs_merge: 'Auto + your merge',
  merge_unknown: 'Auto, merge unknown',
  manual: 'Manual',
  needs_spec: 'Needs spec',
};

export const LANE_HINT: Record<TaskLane, string> = {
  autonomous: 'Builds, merges, and closes itself; you will never hear about it',
  needs_merge: 'Builds itself, then holds for one merge click from you (touches sensitive paths)',
  merge_unknown: 'Agent task with no file forecast; may hold for your merge at the end',
  manual: 'A person does this task',
  needs_spec: 'Meant for the dev agent; waiting on its spec',
};

// ---------------------------------------------------------------------------
// Candidates for My Tasks. myAttention applies snoozes and splits urgent
// actions from work ready for review before counting anything.
// ---------------------------------------------------------------------------

import { parseDateOnly } from '@/lib/date-utils';
import type { QuestionView } from '@/lib/questions';
import { aiBudgetMonth, type AiBudgetUsage } from '@/lib/ai-budgets';
import { troubleHolds, type AgentTrouble } from '@/lib/agent-trouble';

export interface NeedsYouItem {
  kind: 'question' | 'blocked' | 'merge' | 'review' | 'due' | 'suggestions' | 'ai_server' | 'budget';
  task?: Task;
  /** budget only: a budget used up this month (its subject: a person with their assistants, or an agent), for someone who manages AI budgets. */
  budget?: AiBudgetUsage;
  /** ai_server only: the server runs, but its AI account cannot be used. */
  account?: AgentTrouble;
  lane?: TaskLane;
  count?: number;
  /** blocked only: the agent's question, verbatim. */
  question?: string;
  /** blocked only: the open question it raised, when the block names one. */
  questionId?: string;
  /** question only: an open question asked to you, answered in place. */
  openQuestion?: QuestionView;
  /** A live blocked run or the latest blocking event explicitly names this ask. */
  blocking?: boolean;
  /** merge only: the independent reviewer's current verdict, if any. */
  reviewerVerdict?: TaskReview | null;
  /** blocked only: the run the agent marked blocked (structured, not read from comments), and its agent. */
  runId?: string;
  agentId?: string;
  /** blocked only: the agent's blocked comment on the task, when that is how it said so. */
  commentId?: string;
  /** When it started waiting on a person, when known (the block, the comment; ai_server: its last heartbeat). */
  since?: string;
}

/**
 * A run its agent marked blocked (PATCH /api/v1/agents/runs/{id} with
 * blocked and blocked_reason), as pm.my_blocked_runs answers it for the
 * signed-in person: only runs of agents they manage or on tasks they are on.
 */
/**
 * An agent's comment saying it is stuck on a task (blocked: true, or a
 * "[BLOCKED]" start), as pm.my_blocked_comments answers it for the
 * signed-in person: agents they manage, tasks they are assigned to or made.
 * Only one not answered yet (no later comment from a person or the agent)
 * on a task that has not moved since.
 */
export interface BlockedCommentSignal {
  comment_id: string;
  task_id: string;
  task_title: string | null;
  project_id: string | null;
  agent_id: string;
  agent_name: string | null;
  text: string;
  created_at: string;
}

/** The "[BLOCKED]" start an agent's comment may carry instead of the blocked flag. */
export const BLOCKED_COMMENT_PREFIX = /^\s*\[blocked\]\s*:?\s*/i;

/** A blocked comment's ask: without its prefix, first line only. */
export function blockedCommentAsk(text: string): string {
  return text.replace(BLOCKED_COMMENT_PREFIX, '').split('\n').map((line) => line.trim()).find(Boolean) ?? '';
}

export interface BlockedRunSignal {
  run_id: string;
  agent_id: string;
  agent_name: string | null;
  task_id: string | null;
  blocked_reason: string | null;
  blocked_at: string;
}

// The blocked signal: the agent logs a typed blocked event (activity_type
// "blocked", titled "Blocked: <reason>") when it raises a blocking question,
// or, before the typed vocabulary, an entry titled "BLOCKED: <question>". The
// first milestone it logs after resuming supersedes it, so the signal
// self-clears with no state to manage.
const LEGACY_BLOCKED_PREFIX = 'BLOCKED: ';
const TYPED_BLOCKED_PREFIX = /^blocked:\s*/i;

type BlockSignal = { activity_type?: string; title: string; description: string; metadata?: Record<string, unknown> | null };

/** Whether an activity row says its agent is blocked: the typed event, or the legacy title. */
export function isBlockedSignal(row: Pick<BlockSignal, 'activity_type' | 'title'>): boolean {
  return row.activity_type === 'blocked' || row.title.startsWith(LEGACY_BLOCKED_PREFIX);
}

/** The agent's words for a block: its description, the typed reason, or the title without its prefix. */
export function blockedReason(row: BlockSignal): string {
  if (row.description?.trim()) return row.description.trim();
  const reason = row.metadata && typeof row.metadata.reason === 'string' ? row.metadata.reason.trim() : '';
  if (reason) return reason;
  return row.title.startsWith(LEGACY_BLOCKED_PREFIX)
    ? row.title.slice(LEGACY_BLOCKED_PREFIX.length)
    : row.title.replace(TYPED_BLOCKED_PREFIX, '');
}

/**
 * Questions and approvals whose task or project is still out of Trash. The
 * server leaves out the ones already in Trash when it lists them; this
 * catches a place moved to Trash since (the list is cached), and lets one
 * back in when the place is restored. Only a place the viewer can open is
 * judged (its name is shown to them): one they cannot open is never among
 * their tasks or projects, so its absence says nothing.
 */
export function questionsOnLivePlaces(
  questions: QuestionView[],
  tasks: Pick<Task, 'id'>[],
  projects: Pick<Project, 'id'>[],
): QuestionView[] {
  const taskIds = new Set(tasks.map((task) => task.id));
  const projectIds = new Set(projects.map((project) => project.id));
  return questions.filter((question) =>
    !(question.task_id && question.task_title != null && !taskIds.has(question.task_id))
    && !(question.project_id && question.project_name != null && !projectIds.has(question.project_id)));
}

export function computeNeedsYou(input: {
  tasks: Task[];
  suggestions: TaskSuggestion[];
  projects: Project[];
  teamMemberId: string | null;
  includeSuggestions: boolean;
  /**
   * The viewer oversees agent work (agents.manage): merges held agent PRs and
   * reviews finished human work. Everyone else sees only their own actions;
   * a merge row they cannot click, or their own finished task labelled as
   * "waiting on your review", is noise that inflates the badge.
   */
  oversight: boolean;
  agentActivity?: { activity_type?: string; reference_type: string | null; reference_id: string | null; title: string; description: string; metadata?: Record<string, unknown> | null; created_at: string }[];
  /** Open questions the viewer can see; the ones asked to them are theirs to answer. */
  questions?: QuestionView[];
  /** Runs marked blocked that wait on the viewer (they manage the agent, or are on its task). */
  blockedRuns?: BlockedRunSignal[];
  /** Agents' blocked comments that wait on the viewer (pm.my_blocked_comments). */
  blockedComments?: BlockedCommentSignal[];
  /**
   * tasks and projects are the whole live workspace the viewer reads (loaded,
   * Trash left out), so a question naming a place they can open that is not
   * among them went to Trash after the questions were read. Leave it false
   * while they load or when they are a slice.
   */
  placesLoaded?: boolean;
  /**
   * The AI server, for an Owner only (the one who can open AI > Setup):
   * down_since while it stopped responding (pm.ai_server_watch), account
   * while its AI account cannot be used (lib/agent-trouble.ts). Left out
   * for everyone else.
   */
  aiServer?: { down_since: string | null; account?: AgentTrouble | null } | null;
  /**
   * The viewer manages AI budgets (agents.budgets), and this month's budgets
   * that are used up: one row each ("Dana's AI budget is used up", Extend).
   */
  manageBudgets?: boolean;
  usedUpBudgets?: readonly AiBudgetUsage[];
  now?: Date;
}): NeedsYouItem[] {
  const { tasks, suggestions, projects, teamMemberId, includeSuggestions, oversight, agentActivity = [], blockedRuns = [], blockedComments = [], placesLoaded = false } = input;
  const questions = placesLoaded
    ? questionsOnLivePlaces(input.questions ?? [], tasks, projects)
    : input.questions ?? [];
  const suggestionById = new Map(suggestions.map(s => [s.id, s]));
  const projectById = new Map(projects.map(p => [p.id, p]));
  const laneOf = (task: Task) =>
    getTaskLane(
      task,
      task.source_task_suggestion_id ? suggestionById.get(task.source_task_suggestion_id) : undefined,
      projectById.get(task.project_id),
    );

  const items: NeedsYouItem[] = [];
  const now = input.now ?? new Date();
  const today = new Date(now);
  today.setHours(23, 59, 59, 999);

  // The AI server stopped responding: nothing an assistant or agent does
  // works until it is back, so it outranks everything. Not snoozable: it
  // leaves on its own when the server is back.
  const account = input.aiServer?.account;
  if (teamMemberId && input.aiServer?.down_since) items.push({ kind: 'ai_server', since: input.aiServer.down_since });
  else if (teamMemberId && account && troubleHolds(account, now.getTime())) items.push({ kind: 'ai_server', since: account.since, account });

  // Questions asked to you come first: whoever asked is waiting on the
  // answer, and each is one action (answer it in place). One row per question.
  const asks = new Map<string, NeedsYouItem>();
  const openQuestionIds = new Set<string>();
  const runs = new Map(blockedRuns.map(run => [run.run_id, run]));
  const blockedTasks = new Set<string>();
  const runsWithAsks = new Set<string>();
  for (const question of questions) {
    if (question.status !== 'open' || (question.expires_at && Date.parse(question.expires_at) <= now.getTime())) continue;
    openQuestionIds.add(question.id);
    if (question.run_id) runsWithAsks.add(question.run_id);
    // Asked by name, or to a group the person is in (any member answers).
    const askedToYou = question.asked_to === teamMemberId || question.asked_to_you === true;
    if (!teamMemberId || !askedToYou || !question.can_answer || asks.has(question.id)) continue;
    const item: NeedsYouItem = { kind: 'question', openQuestion: question };
    const run = question.run_id && runs.get(question.run_id);
    if (run) {
      item.blocking = true;
      if (run.task_id) blockedTasks.add(run.task_id);
    }
    asks.set(question.id, item);
    items.push(item);
  }

  // Blocked agents come next: a blocker stalls the whole serial pipeline
  // until answered, so nothing on this list outranks it. A block that names
  // a question shows only while that question is open, and not when the
  // question is already on this list (asked to you): one thing, counted once.
  const milestones = new Map<string, typeof agentActivity[number]>();
  for (const event of agentActivity) {
    if (event.reference_type !== 'task' || !event.reference_id || isOpenEventType(event.activity_type ?? '')) continue;
    const last = milestones.get(event.reference_id);
    if (!last || event.created_at > last.created_at) milestones.set(event.reference_id, event);
  }
  for (const task of tasks) {
    if (!teamMemberId || task.status !== 'in_progress') continue;
    const latest = milestones.get(task.id);
    if (!latest || !isBlockedSignal(latest)) continue;
    const questionId = latest.metadata?.question_id;
    if (typeof questionId === 'string' && questionId) {
      // A historical milestone is not itself a block. Only a live question
      // supersedes the run or comment, even if snoozed or assigned elsewhere.
      const ask = asks.get(questionId);
      if (ask) ask.blocking = true;
      if (openQuestionIds.has(questionId)) blockedTasks.add(task.id);
      continue;
    }
    // Activity, unlike the blocked run and comment RPCs, is project-wide.
    if (!oversight && task.created_by !== teamMemberId && !task.assignee_ids.includes(teamMemberId)) continue;
    if (blockedTasks.has(task.id)) continue;
    blockedTasks.add(task.id);
    items.push({
      kind: 'blocked',
      task,
      question: blockedReason(latest),
      since: latest.created_at,
    });
  }

  // Runs their agents marked blocked (the structured state, never read from
  // comments), until the run moves. One row per task: a task already listed
  // as blocked is that same block. A run on no task shows under Runs.
  const tasksById = new Map(tasks.map((task) => [task.id, task]));
  for (const run of [...blockedRuns].sort((a, b) => (a.blocked_at < b.blocked_at ? 1 : -1))) {
    // An open ask on this run belongs to the named person or group.
    if (runsWithAsks.has(run.run_id)) continue;
    const task = run.task_id ? tasksById.get(run.task_id) : undefined;
    if (!teamMemberId || !task || task.status === 'done' || blockedTasks.has(task.id)) continue;
    blockedTasks.add(task.id);
    items.push({ kind: 'blocked', task, question: run.blocked_reason ?? '', runId: run.run_id, agentId: run.agent_id, since: run.blocked_at });
  }

  // An agent's comment saying it is stuck, until a person answers or the
  // task moves (the older way to say it, and the one agents without runs
  // have). Still one row per task: a block already listed is the same one.
  for (const signal of [...blockedComments].sort((a, b) => (a.created_at < b.created_at ? 1 : -1))) {
    const task = tasksById.get(signal.task_id);
    if (!teamMemberId || !task || task.status === 'done' || blockedTasks.has(task.id)) continue;
    blockedTasks.add(task.id);
    items.push({
      kind: 'blocked', task, question: signal.text.replace(BLOCKED_COMMENT_PREFIX, ''),
      agentId: signal.agent_id, commentId: signal.comment_id, since: signal.created_at,
    });
  }

  // Budgets used up this month: their agents stop until someone extends one
  // or the month turns, so they come right after stuck work. Only for people
  // who manage budgets; one row per budget, gone once it is extended.
  if (teamMemberId && input.manageBudgets) {
    const { start, end } = aiBudgetMonth(now);
    const seen = new Set<string>();
    for (const budget of input.usedUpBudgets ?? []) {
      const period = Date.parse(budget.period_start);
      if (budget.state !== 'used_up' || seen.has(budget.subject.id) || !(period >= start.getTime() && period < end.getTime())) continue;
      seen.add(budget.subject.id);
      items.push({ kind: 'budget', budget, since: budget.reached_at ?? budget.period_start });
    }
  }

  // Agent PRs sitting in review: the build is done and the only remaining
  // step is (or may be) your merge click. The reviewer verdict rides along
  // so the row can say whether the reviewer has signed off yet; the item itself
  // always surfaces, because a reviewer outage must never bury a held merge.
  for (const task of tasks) {
    if (!oversight || !teamMemberId || task.status !== 'in_review') continue;
    const lane = laneOf(task);
    if (lane === 'needs_merge' || lane === 'merge_unknown') {
      const verdict = latestReview(task);
      // Changes requested: the agent is fixing it, so nothing waits on you yet.
      if (verdict?.verdict === 'changes_requested') continue;
      items.push({ kind: 'merge', task, lane, reviewerVerdict: verdict });
    }
  }

  // Human work waiting on your review. A subtask in review is not one of
  // these: it is a piece of its parent, which you are only waiting on, so it
  // rolls up into the parent on My Tasks and never counts as a thing to do.
  for (const task of tasks) {
    if (!oversight || task.status !== 'in_review' || !teamMemberId || task.parent_task_id) continue;
    const lane = laneOf(task);
    if (lane === 'manual' && task.assignee_ids.includes(teamMemberId)) {
      items.push({ kind: 'review', task, lane });
    }
  }

  // Your own queued tasks that are urgent or due: the "start this today"
  // nudge. In-progress work is deliberately excluded; you are already on it.
  // A needs_spec task assigned to you is yours until it is specced.
  for (const task of tasks) {
    if (!teamMemberId || task.status !== 'todo' || !task.assignee_ids.includes(teamMemberId)) continue;
    const lane = laneOf(task);
    if (lane !== 'manual' && lane !== 'merge_unknown' && lane !== 'needs_spec') continue;
    const due = task.due_date ? parseDateOnly(task.due_date) : null;
    if (task.priority === 'urgent' || (due && due <= today)) {
      items.push({ kind: 'due', task, lane });
    }
  }

  if (includeSuggestions) {
    const pending = pendingSuggestionsInReach(suggestions, projects).length;
    if (pending > 0) items.push({ kind: 'suggestions', count: pending });
  }

  return items;
}

// ---------------------------------------------------------------------------
// Review intelligence: everything the owner needs to act on a held merge,
// composed from data the system already records. No field here is invented;
// each line names its source.
// ---------------------------------------------------------------------------

import type { TimeEntry } from '@/lib/types';
import { getWorkedMs } from '@/lib/time-entry-utils';

// Display taxonomy for explaining WHY a task is held. The hold decision
// itself uses the project's own pattern (see getTaskLane); these labels
// exist to turn "matched the regex" into "touches billing paths".
const SENSITIVE_CATEGORIES: { label: string; re: RegExp }[] = [
  { label: 'migrations', re: /(^|\/)(migrations?|supabase\/migrations)\/|\.sql$/i },
  { label: 'auth & permissions', re: /auth|permission|role|access|middleware|session|rls/i },
  { label: 'credentials', re: /credential|secret|token/i },
  { label: 'billing & payments', re: /billing|payment|invoice|stripe|payout|revenue/i },
  { label: 'document generation', re: /pdf|docx|document-generation/i },
  { label: 'email & messaging', re: /(^|\/)email\/|mailer|smtp|resend|sendgrid|twilio|sms|outbound/i },
  { label: 'webhooks', re: /webhook/i },
];

export interface ReviewProfile {
  tier: string | null;             // suggestion metadata: bug_critical / feature / ...
  effort: string | null;           // suggestion effort_estimate: small / medium / large
  valueCategory: string | null;    // suggestion metadata: money_defect / ...
  billingCase: string | null;      // the one-sentence client justification
  criteriaDone: number;
  criteriaTotal: number;
  matchedCategories: string[];     // which sensitive areas the evidence touches
  reviewDepth: 'Quick skim' | 'Standard review' | 'Deep review';
  prUrl: string | null;            // from the agent's PR-link task comment
  hoursSpent: number;              // linked time entries, worked segments only
  reviewerVerdict: TaskReview | null; // newest independent review round, if any
}

export function getReviewProfile(
  task: Task,
  suggestion: TaskSuggestion | undefined,
  timeEntries: TimeEntry[],
): ReviewProfile {
  const metadata = (suggestion?.metadata ?? null) as Record<string, unknown> | null;
  const tier = typeof metadata?.tier === 'string' ? metadata.tier : null;
  const effort = suggestion?.effort_estimate ?? null;
  const valueCategory = typeof metadata?.value_category === 'string' ? metadata.value_category : null;
  const billingCase = typeof metadata?.billing_case === 'string' ? metadata.billing_case : null;

  const criteria = task.acceptance_criteria ?? [];
  const criteriaDone = criteria.filter(c => c.satisfied).length;

  const files = Array.isArray(metadata?.evidence)
    ? (metadata.evidence as { file?: string }[]).map(e => e.file || '').filter(Boolean)
    : [];
  const matchedCategories = SENSITIVE_CATEGORIES
    .filter(cat => files.some(file => cat.re.test(file)))
    .map(cat => cat.label);

  // Depth: a small, tightly-specced fix on a sensitive surface is a skim of
  // that surface; features and large diffs deserve a sit-down.
  const isFeature = tier === 'feature';
  const reviewDepth: ReviewProfile['reviewDepth'] =
    isFeature || effort === 'large' ? 'Deep review'
    : effort === 'small' ? 'Quick skim'
    : 'Standard review';

  // The agent posts the PR link as a task comment when it opens the PR.
  const comments = task.comments ?? [];
  let prUrl: string | null = null;
  for (let i = comments.length - 1; i >= 0; i--) {
    const match = (comments[i].text || '').match(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/);
    if (match) { prUrl = match[0]; break; }
  }

  const hoursSpent = timeEntries
    .filter(e => (e.task_ids || []).includes(task.id))
    .reduce((sum, e) => sum + getWorkedMs(e), 0) / 3_600_000;

  return {
    tier, effort, valueCategory, billingCase,
    criteriaDone, criteriaTotal: criteria.length,
    matchedCategories, reviewDepth, prUrl, hoursSpent,
    reviewerVerdict: latestReview(task),
  };
}
