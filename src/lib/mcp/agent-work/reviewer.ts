import { z } from 'zod';
import { idempotencyKeyInput, routeTool, type CallRoute, type PmTool, type RouteResult, type ToolOutcome } from '../core';
import { id, limit } from '../parity/shared';
import { readEvery } from './read-every';

/**
 * A reviewer agent's work tools: the work waiting for its review, and a
 * verdict recorded in a fixed order, so the task, its comment trail and the
 * row the merge gate trusts never disagree. Each step is the v1 route REST
 * uses, run as the caller's key, so withApi still decides who may do what.
 */

const TASK_PATH = '/api/v1/tasks/{id}';
const COMMENTS_PATH = '/api/v1/tasks/{id}/comments';
const CRITERIA_PATH = '/api/v1/tasks/{id}/acceptance-criteria';
const REVIEWS_PATH = '/api/v1/tasks/{id}/reviews';
const REVIEW_TARGETS_PATH = '/api/v1/tasks/review-targets';

const FINDINGS_MAX = 20;

/** Text compared as a person reads it: Unicode-normalized, whitespace collapsed, case folded. */
function normalized(value: unknown): string {
  return String(value ?? '').normalize('NFC').split(/\s+/).filter(Boolean).join(' ').toLowerCase();
}

/**
 * The comment's first line, which marks this verdict on this commit, so a
 * rerun finds it instead of posting a second one. Written with spaces
 * ("changes requested"), as the fleet's reviewer plugin always wrote it;
 * either spelling is found.
 */
function marker(verdict: string, headSha: string): string {
  return `[REVIEW] ${verdict.replace(/_/g, ' ')} at ${headSha.slice(0, 12)}`;
}
const markerKey = (line: string) => normalized(line.replace(/_/g, ' '));

function fail(status: number, code: string, message: string, details: Record<string, unknown>): ToolOutcome {
  return { kind: 'route', result: { status, envelope: { success: false, error: { code, message, details } } } };
}

type TaskRead = {
  status?: string;
  assignee_ids?: string[];
  acceptance_criteria?: { criterion?: string }[];
};
type Review = { id?: string; round?: number; verdict?: string; summary?: string; head_sha?: string | null };

const recordVerdictInput = z.object({
  task_id: id('task_id'),
  verdict: z.enum(['approved', 'changes_requested']),
  summary: z.string().min(1).max(8_000).refine((value) => value.trim().length > 0, 'summary cannot be blank'),
  pr_url: z.url().max(2_000).describe('The pull request reviewed: the round counter is per PR'),
  head_sha: z.string().regex(/^[0-9a-f]{40}$/i, 'head_sha must be the full 40-character commit SHA').describe('The commit reviewed, in full: the merge gate compares it to the PR head exactly'),
  findings: z.array(z.string().max(2_000)).max(FINDINGS_MAX).optional()
    .describe(`changes_requested: what must change, one per item (at most ${FINDINGS_MAX}); each becomes an acceptance criterion. approved: none`),
  idempotency_key: idempotencyKeyInput,
}).strict();

type RecordVerdictArgs = z.infer<typeof recordVerdictInput>;

async function recordVerdict(args: RecordVerdictArgs, call: CallRoute, memberId: string): Promise<ToolOutcome> {
  const taskId = args.task_id;
  const headSha = args.head_sha.toLowerCase();
  const summary = args.summary.trim();
  const findings = (args.findings ?? []).map((finding) => finding.trim()).filter(Boolean);
  const idempotency = args.idempotency_key ? { idempotencyKey: args.idempotency_key } : {};

  const read = await call({ method: 'GET', path: TASK_PATH, params: { id: taskId } });
  if (read.status !== 200 || !read.envelope?.success) return { kind: 'route', result: read };
  const task = (read.envelope.data ?? {}) as TaskRead;

  // 1. An assignee never reviews its own work. The reviews route refuses it
  // too, but only at the last step, after the comment, criteria and flip.
  if ((task.assignee_ids ?? []).includes(memberId)) {
    return fail(403, 'FORBIDDEN', 'You are assigned to this task, and an assignee never reviews their own work. Nothing was written.', {
      reason: 'assignee_cannot_review',
      hint: 'Ask a person to take you off the task, or to review it themselves.',
    });
  }
  // 2. A rejection says what to change; an approval has nothing left to change.
  if (args.verdict === 'changes_requested' && findings.length === 0) {
    return fail(422, 'VALIDATION_ERROR', 'changes_requested needs findings: each becomes an acceptance criterion the builder must meet. Nothing was written.', { reason: 'findings_required' });
  }
  if (args.verdict === 'approved' && findings.length > 0) {
    return fail(422, 'VALIDATION_ERROR', 'approved carries no findings: if something still needs fixing, the verdict is changes_requested. Nothing was written.', { reason: 'findings_not_allowed' });
  }

  // 3. One verdict per commit: the first stands, and nothing more is written.
  // One exception: a task handed off again with no new commit after its
  // rejection goes back to the builder, or it would wait in review forever.
  const reviews = await readEvery<Review>(call, REVIEWS_PATH, taskId);
  if ('stopped' in reviews) return { kind: 'route', result: reviews.stopped };
  const recorded = reviews.rows.find((row) => (row.head_sha ?? '').toLowerCase() === headSha);
  if (recorded) {
    const standing = String(recorded.verdict).replace(/_/g, ' ');
    let statusFlipped = false;
    if (recorded.verdict === 'changes_requested' && task.status === 'in_review') {
      const flipped = await call({ method: 'PATCH', path: TASK_PATH, params: { id: taskId }, body: { status: 'in_progress' } });
      if (flipped.status !== 200) {
        if (flipped.status < 400) return { kind: 'route', result: flipped };
        const error = flipped.envelope?.error ?? {};
        return fail(flipped.status, error.code ?? 'INTERNAL_ERROR',
          `This commit's changes requested verdict stands, but the task, handed off again without a new commit, could not move back to in_progress (${error.message ?? 'no answer'}). Nothing else was written: call record_verdict again to finish the move.`,
          { reason: 'status_flip_failed', step: 'status', already_reviewed: true, review_written: false });
      }
      statusFlipped = true;
    }
    return {
      kind: 'payload',
      payload: {
        ok: true,
        data: {
          review: recorded, round: recorded.round ?? null, comment_id: null, comment_reused: false,
          criteria_added: 0, status_flipped: statusFlipped, already_reviewed: true,
          note: statusFlipped
            ? `This commit already has a ${standing} verdict, and it was handed off again without a new commit, so the task is back in progress for its findings. No comment, criterion or review was written. A new verdict belongs on a new commit.`
            : `This commit already has a ${standing} verdict; it stands, and nothing was written. A new verdict belongs on a new commit.`,
        },
      },
    };
  }

  // Every step below is safe to run again: the comment and criteria are
  // found instead of doubled, and the row the merge gate trusts is written
  // last, only once the steps it stands for have landed.
  const progress = { comment_id: null as string | null, comment_reused: false, criteria_added: 0, status_flipped: false };
  const stopped = (result: RouteResult, step: string): ToolOutcome => {
    if (result.status < 400) return { kind: 'route', result };
    const error = result.envelope?.error ?? {};
    const details = error.details && typeof error.details === 'object' && !Array.isArray(error.details) ? error.details as Record<string, unknown> : {};
    return fail(result.status, error.code ?? 'INTERNAL_ERROR', error.message ?? 'Something went wrong on the server.', {
      ...details, step, ...progress, comment_posted: !!progress.comment_id || progress.comment_reused, review_written: false,
      hint: 'No review row was written. Call record_verdict again with the same arguments: it finds what is already done and finishes the rest.',
    });
  };

  // 4. The comment: the record people read, unless a run already posted it.
  const line = marker(args.verdict, headSha);
  const comments = await readEvery<{ text?: string | null }>(call, COMMENTS_PATH, taskId);
  if ('stopped' in comments) return { kind: 'route', result: comments.stopped };
  progress.comment_reused = comments.rows.some((comment) => markerKey(String(comment.text ?? '').split('\n', 1)[0]) === markerKey(line));
  if (!progress.comment_reused) {
    const text = [line, args.pr_url, '', summary, ...(findings.length ? ['', ...findings.map((finding, i) => `${i + 1}. ${finding}`)] : [])].join('\n');
    const posted = await call({ method: 'POST', path: COMMENTS_PATH, params: { id: taskId }, body: { user_id: memberId, text }, ...idempotency });
    if (posted.status !== 201 && posted.status !== 200) return stopped(posted, 'comment');
    progress.comment_id = String((posted.envelope?.data as { id?: string } | undefined)?.id ?? '') || null;
  }

  if (args.verdict === 'changes_requested') {
    // 5. Each finding the task does not already hold becomes a criterion.
    const held = new Set((task.acceptance_criteria ?? []).map((row) => normalized(row.criterion)));
    for (const finding of findings) {
      if (held.has(normalized(finding))) continue;
      const added = await call({ method: 'POST', path: CRITERIA_PATH, params: { id: taskId }, body: { criterion: finding } });
      if (added.status !== 201 && added.status !== 200) return stopped(added, 'criteria');
      held.add(normalized(finding));
      progress.criteria_added++;
    }
    // 6. Back to the builder. Without the flip the task would sit in review
    // with a rejection no one picks up, so a failed flip writes no row.
    if (task.status !== 'in_progress') {
      const flipped = await call({ method: 'PATCH', path: TASK_PATH, params: { id: taskId }, body: { status: 'in_progress' } });
      if (flipped.status !== 200) {
        if (flipped.status < 400) return { kind: 'route', result: flipped };
        const error = flipped.envelope?.error ?? {};
        return fail(flipped.status, error.code ?? 'INTERNAL_ERROR',
          `The comment and criteria are in place, but the task could not move back to in_progress (${error.message ?? 'no answer'}). No review row was written: call record_verdict again with the same arguments and it finishes the flip and the verdict.`,
          { reason: 'status_flip_failed', step: 'status', ...progress, comment_posted: !!progress.comment_id || progress.comment_reused, review_written: false });
      }
      progress.status_flipped = true;
    }
  }

  // 7. The row, last: the reviews route counts the round per PR.
  const written = await call({
    method: 'POST', path: REVIEWS_PATH, params: { id: taskId },
    body: { verdict: args.verdict, summary, pr_url: args.pr_url, head_sha: headSha }, ...idempotency,
  });
  if (written.status !== 201 && written.status !== 200) return stopped(written, 'review');
  const review = (written.envelope?.data ?? {}) as Review;
  return {
    kind: 'payload',
    payload: {
      ok: true,
      data: {
        review, round: review.round ?? null, ...progress,
        // Another run recorded this commit between the check and the write: its verdict stands.
        already_reviewed: review.verdict !== args.verdict || review.summary !== summary,
      },
    },
  };
}

export const REVIEWER_TOOLS: PmTool[] = [
  routeTool({
    name: 'list_review_targets',
    lead: 'List work waiting for your review, oldest first.',
    progressLabel: 'Listing review targets',
    detail:
      "Tasks in in_review that are ai_ready (agent-built), whose latest review is not approved, and that you are not assigned to, in projects you can open. Each: task_id, title, project_id, pr_url (the first PR link in its newest comment that has one, or null), acceptance_criteria and latest_review (null before the first). meta.total is how many wait. Record what you find with record_verdict.",
    input: z.object({ project_id: id('project_id').optional(), limit: limit(25) }).strict(),
    permission: 'tasks.read',
    method: 'GET',
    path: REVIEW_TARGETS_PATH,
    request: (query) => ({ query }),
  }),
  {
    name: 'record_verdict',
    lead: "Record your review verdict on a task's pull request.",
    progressLabel: 'Recording a review verdict',
    detail:
      'In this order, each step only once: refuses if you are assigned to the task; changes_requested needs findings and approved takes none; if this commit (head_sha) already has a verdict, writes nothing and answers it with already_reviewed (except that a task back in in_review under a changes_requested verdict on that commit moves to in_progress, status_flipped true); posts a comment starting "[REVIEW] <verdict> at <first 12 of head_sha>" unless one is there; on changes_requested adds each finding that is not already a criterion and moves the task back to in_progress; writes the review row last (the round counts per PR). If a step fails, no row is written: call it again with the same arguments and it finishes. Answers { review, round, comment_id, comment_reused, criteria_added, status_flipped, already_reviewed }. Needs tasks.manage_all.',
    input: recordVerdictInput,
    permission: 'tasks.manage_all',
    routes: [
      { method: 'GET', path: TASK_PATH },
      { method: 'GET', path: REVIEWS_PATH },
      { method: 'GET', path: COMMENTS_PATH },
      { method: 'POST', path: COMMENTS_PATH },
      { method: 'POST', path: CRITERIA_PATH },
      { method: 'PATCH', path: TASK_PATH },
      { method: 'POST', path: REVIEWS_PATH },
    ],
    write: true,
    destructive: false,
    idempotent: true,
    run: (args, call, context) => recordVerdict(args as RecordVerdictArgs, call, context.memberId),
  },
];
