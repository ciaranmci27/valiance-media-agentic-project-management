import { z } from 'zod';

/**
 * Questions: one member (an agent or a person) asks another and gets the
 * answer back, on a task, on a project, or on nothing. The same shape for the
 * API, MCP and the screens. Client-safe: no server code here.
 *
 * An answer is a choice, free text, or both:
 * - no choices: free text is the answer;
 * - choices with allow_other: a choice, your own words, or both;
 * - choices without allow_other: a choice is required, and text rides along
 *   as a note.
 *
 * An approval is a question of kind 'approval': an agent asks a person to
 * approve an action (a deploy, an email, a spend, a delete, a merge) before
 * it does it. Its choices are always approve and reject, text is an optional
 * note, and it carries the action ({ type, summary, details? }). Whoever it
 * names decides it (the member asked, a person in the group asked), or the
 * Owner. The fields only approvals have (kind, action, decision, decided_by,
 * decided_via) appear only on approvals, so a plain question reads exactly
 * as it always has.
 *
 * How an approval was decided (decided_via), by the door it came through:
 * - app: signed in to the app;
 * - api_key: a person's own API key that carries approvals.decide;
 * - agent: an agent asked by name, with its own key;
 * - act_for: an agent acting for the person (X-Act-For, or a personal agent),
 *   with approvals.decide on its key and held by the person too;
 * - chat: the person themselves, with a button on the app's message in their
 *   own linked chat (lib/chat/answers.ts), checked as they would be in the app.
 * A connected AI tool (Connect AI) never decides one.
 */

export const QUESTION_STATUSES = ['open', 'answered', 'cancelled', 'expired'] as const;
export type QuestionStatus = (typeof QUESTION_STATUSES)[number];

export const QUESTION_MAX = 2000;
export const ANSWER_MAX = 5000;
export const CHOICE_MAX = 200;
export const CHOICES_MAX = 10;

const choice = z.string().trim().min(1, 'A choice cannot be empty').max(CHOICE_MAX, `A choice is at most ${CHOICE_MAX} characters`);

export const askQuestionSchema = z.object({
  question: z.string().trim().min(1, 'question cannot be empty').max(QUESTION_MAX, `question is at most ${QUESTION_MAX} characters`),
  task_id: z.uuid('task_id must be a uuid').nullable().optional(),
  project_id: z.uuid('project_id must be a uuid').nullable().optional(),
  asked_to: z.uuid('asked_to must be a team member id').optional(),
  /** Ask a group instead: any member answers. Send asked_to or asked_to_group, not both. */
  asked_to_group: z.uuid('asked_to_group must be a group id').optional(),
  choices: z.array(choice).min(1, 'Send 1 to 10 choices, or leave choices out').max(CHOICES_MAX, `At most ${CHOICES_MAX} choices`)
    .refine((list) => new Set(list.map((c) => c.toLowerCase())).size === list.length, 'Each choice must be different')
    .optional(),
  allow_other: z.boolean().optional(),
  expires_at: z.iso.datetime({ offset: true, message: 'expires_at must be an ISO 8601 time' }).optional(),
  /** The asking agent's own unfinished run this question holds: while it is open, the run waits on a person. */
  run_id: z.uuid('run_id must be a run id').optional(),
  /**
   * An action from the app's whitelist (project.update) the answer performs,
   * as whoever answers, when they pick on_choice (default the first choice).
   * Needs choices. The one asked must be able to do it (422 asked_cannot_perform).
   */
  action: z.object({
    type: z.string().trim().min(1).max(63),
    summary: z.string().trim().min(1).max(300).optional(),
    details: z.record(z.string(), z.unknown()).optional(),
    on_choice: z.string().trim().min(1).max(CHOICE_MAX).optional(),
  }).strict().optional(),
}).strict();
export type AskQuestionInput = z.infer<typeof askQuestionSchema>;

export const QUESTION_KINDS = ['question', 'approval'] as const;
export type QuestionKind = (typeof QUESTION_KINDS)[number];

/** An approval's two choices, in the order the screens show them. */
export const APPROVAL_CHOICES = ['approve', 'reject'] as const;
export type ApprovalChoice = (typeof APPROVAL_CHOICES)[number];
export type ApprovalDecision = 'approved' | 'rejected';

/** How an approval was decided: the door the decision came through. */
export const DECIDED_VIA = ['app', 'api_key', 'agent', 'act_for', 'chat'] as const;
export type DecidedVia = (typeof DECIDED_VIA)[number];

/** The permission a key needs to decide, over the API, an approval that names a person. */
export const APPROVALS_DECIDE = 'approvals.decide';

export const APPROVAL_SUMMARY_MAX = 300;
/** The action's details, as compact JSON. */
export const APPROVAL_DETAILS_MAX = 4000;

/**
 * What an approval is for. type names the kind of action in your own words
 * (deploy, send_email, spend, delete_data, merge, ...); summary says exactly
 * what will happen, in one line a person can approve; details carries
 * anything else (an amount, a recipient, a PR link) as JSON.
 */
export const APPROVAL_EXTERNAL_URL_MAX = 2000;
export const APPROVAL_EXTERNAL_ID_MAX = 200;

/** An https link with a host, no credentials in it. */
export function isSafeExternalUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' && !!url.hostname && !url.username && !url.password;
}

/**
 * The object an approval is about in another system (a bill in an
 * accounting app): external_url opens it, external_id is its id there.
 */
const externalUrl = z.string().trim()
  .max(APPROVAL_EXTERNAL_URL_MAX, `action.external_url is at most ${APPROVAL_EXTERNAL_URL_MAX} characters`)
  .refine(isSafeExternalUrl, 'action.external_url must be an https link');
const externalId = z.string().trim().min(1, 'action.external_id cannot be empty')
  .max(APPROVAL_EXTERNAL_ID_MAX, `action.external_id is at most ${APPROVAL_EXTERNAL_ID_MAX} characters`);

export const approvalActionSchema = z.object({
  type: z.string().trim().regex(/^[a-z][a-z0-9_.-]{0,62}$/, 'action.type is lowercase letters, numbers, dots, dashes and underscores (for example deploy or send_email), at most 63 characters'),
  summary: z.string().trim().min(1, 'action.summary cannot be empty').max(APPROVAL_SUMMARY_MAX, `action.summary is at most ${APPROVAL_SUMMARY_MAX} characters`),
  details: z.record(z.string(), z.unknown())
    .refine((details) => JSON.stringify(details).length <= APPROVAL_DETAILS_MAX, `action.details is at most ${APPROVAL_DETAILS_MAX} characters of JSON`)
    .optional(),
  /** Where a person opens the object in the other system: https only. */
  external_url: externalUrl.optional(),
  /** The object's id in the other system. */
  external_id: externalId.optional(),
}).strict();
export type ApprovalAction = z.infer<typeof approvalActionSchema>;

/**
 * The host an approval's external link opens ("app.example.com"), or null
 * when it has none or the stored link is not a safe https link. The screens
 * show "Open in {host}" only for a link this answers.
 */
export function externalLinkHost(action: Pick<ApprovalAction, 'external_url'> | null | undefined): string | null {
  const url = action?.external_url;
  if (typeof url !== 'string' || !isSafeExternalUrl(url)) return null;
  return new URL(url).hostname.replace(/^www\./, '');
}

export const requestApprovalSchema = z.object({
  action: approvalActionSchema,
  /** Context for the person deciding; the action's summary when left out. */
  question: z.string().trim().min(1, 'question cannot be empty').max(QUESTION_MAX, `question is at most ${QUESTION_MAX} characters`).optional(),
  task_id: z.uuid('task_id must be a uuid').nullable().optional(),
  project_id: z.uuid('project_id must be a uuid').nullable().optional(),
  asked_to: z.uuid('asked_to must be a team member id').optional(),
  /** Ask a group instead: any person in it decides. */
  asked_to_group: z.uuid('asked_to_group must be a group id').optional(),
  expires_at: z.iso.datetime({ offset: true, message: 'expires_at must be an ISO 8601 time' }).optional(),
  /** The asking agent's own unfinished run this approval holds: while it is open, the run waits on a person. */
  run_id: z.uuid('run_id must be a run id').optional(),
}).strict();
export type RequestApprovalInput = z.infer<typeof requestApprovalSchema>;

export const APPROVAL_DETAIL_KEY_MAX = 60;
export const APPROVAL_DETAIL_VALUE_MAX = 200;
export const APPROVAL_DETAIL_ROWS_MAX = 20;

/** An action type as a label: send_email reads "Send email". */
export function approvalTypeLabel(type: string): string {
  const words = type.replace(/[_.-]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/**
 * An approval's details as rows a person reads before deciding: each key with
 * its value as plain text (a string as it is, anything else as compact JSON),
 * cut to a bounded length. At most 20 rows; hidden counts the rest, and
 * truncated says whether anything (a row, a key or a value) was left out or
 * cut. With all, every row comes back whole, for a person who wants to read
 * every fact before deciding. The screens render these as text, never as
 * markup.
 */
export function approvalDetailRows(
  action: Pick<ApprovalAction, 'details'> | null | undefined,
  options: { all?: boolean } = {},
): { rows: { key: string; value: string }[]; hidden: number; truncated: boolean } {
  const entries = Object.entries(action?.details ?? {}).map(([key, value]) => ({
    key,
    value: typeof value === 'string' ? value : JSON.stringify(value) ?? String(value),
  }));
  if (options.all) return { rows: entries, hidden: 0, truncated: false };
  const rows = entries.slice(0, APPROVAL_DETAIL_ROWS_MAX).map(({ key, value }) => ({
    key: cut(key, APPROVAL_DETAIL_KEY_MAX),
    value: cut(value, APPROVAL_DETAIL_VALUE_MAX),
  }));
  const hidden = Math.max(0, entries.length - rows.length);
  const truncated = hidden > 0 || entries.some(({ key, value }) => key.length > APPROVAL_DETAIL_KEY_MAX || value.length > APPROVAL_DETAIL_VALUE_MAX);
  return { rows, hidden, truncated };
}

/**
 * Whether a person may approve yet: every detail row of what they approve
 * must have been on their screen. A short list shows whole, so it is ready
 * at once; a list cut to fit (rows left out, or rows shortened) waits until
 * Show all opened it. Never "N more not shown" under a live Approve.
 */
export function approvalReady(action: Pick<ApprovalAction, 'details'> | null | undefined, shownAll: boolean): boolean {
  return shownAll || !approvalDetailRows(action).truncated;
}

/** How many detail rows an approval carries in all (for "Show all 24"). */
export function approvalDetailCount(action: Pick<ApprovalAction, 'details'> | null | undefined): number {
  return Object.keys(action?.details ?? {}).length;
}

/** The decision an approval's answer carries: approved, rejected, or none yet. */
export function approvalDecision(answerChoice: string | null | undefined): ApprovalDecision | null {
  if (answerChoice === 'approve') return 'approved';
  if (answerChoice === 'reject') return 'rejected';
  return null;
}

export const answerQuestionSchema = z.object({
  choice: z.string().trim().min(1).max(CHOICE_MAX).optional(),
  text: z.string().trim().min(1, 'text cannot be empty').max(ANSWER_MAX, `text is at most ${ANSWER_MAX} characters`).optional(),
}).strict().refine((a) => a.choice !== undefined || a.text !== undefined, { message: 'Send choice, text, or both' });
export type AnswerQuestionInput = z.infer<typeof answerQuestionSchema>;

export const cancelQuestionSchema = z.object({}).strict();

/** A question as the API and the screens show it. */
export interface QuestionView {
  id: string;
  project_id: string | null;
  project_name: string | null;
  task_id: string | null;
  task_title: string | null;
  asked_by: string;
  asked_by_name: string | null;
  /** Null when the question is asked to a group (asked_to_group). */
  asked_to: string | null;
  asked_to_name: string | null;
  question: string;
  choices: string[] | null;
  allow_other: boolean;
  /** An open question past expires_at reads as expired. */
  status: QuestionStatus;
  answer_choice: string | null;
  answer_text: string | null;
  answered_by: string | null;
  answered_by_name: string | null;
  answered_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  expires_at: string | null;
  created_at: string;
  updated_at: string;
  /** For the member reading it: may they answer, may they cancel. */
  can_answer: boolean;
  can_cancel: boolean;
  /** Approvals only: absent on a plain question. */
  kind?: 'approval';
  action?: ApprovalAction;
  /** Only on the signed-in decision maker's open approval. */
  write_review?: import('./agent-write-preview').WriteReview;
  /** approved or rejected once decided (the answer's choice), else null. */
  decision?: ApprovalDecision | null;
  /** Who decided (answered_by), once decided. */
  decided_by?: string | null;
  decided_by_name?: string | null;
  /** How it was decided, once decided; null for one decided before this was recorded. */
  decided_via?: DecidedVia | null;
  /** A group's question only: the group, its name, and whether the reader is in it. */
  asked_to_group?: string;
  asked_to_group_name?: string | null;
  asked_to_you?: boolean;
  /** Set when an agent asked it for someone (X-Act-For): that person. */
  principal_id?: string;
  principal_name?: string | null;
  /** Set when it holds one of the asker's runs: that run waits on a person while it is open. */
  run_id?: string;
  /** Set when it expired before its time: asked_member_suspended (the member asked was suspended; ask someone else). */
  expired_reason?: 'asked_member_suspended';
  /**
   * The action the answer performs (an approval's approve, or a question's
   * on_choice), and whether whoever it is asked of may do it. Only on a
   * question or approval that carries one from the app's whitelist.
   */
  proposed_actions?: {
    type: string;
    summary: string | null;
    details: Record<string, unknown>;
    on_choice: string;
    asked_may_perform: boolean;
    reason?: string;
    /** What answering with on_choice does, in the app's words (never the agent's): shown on that choice. */
    sentence?: string;
    /** Whether the one reading may do it; when false, that choice is off for them and you_cannot says why. */
    you_may_perform?: boolean;
    you_cannot?: string;
  }[];
  /** What the answer did, once it did it. */
  /** status failed: an agent's held write was approved but refused when run (result.error says why). */
  performed?: { type: string; status: 'done' | 'failed'; by: string; at: string; result: Record<string, unknown> } | null;
  /**
   * Set when an agent's question went to its orchestrator first: whom the
   * agent asked (a member, or a group). The orchestrator answers, or brings
   * it to them.
   */
  requested_to?: string | null;
  requested_to_group?: string | null;
}

/** The status a reader sees: an open question past its expiry is expired. */
export function effectiveQuestionStatus(row: { status: string; expires_at?: string | null }, now = Date.now()): QuestionStatus {
  if (row.status === 'open' && row.expires_at && new Date(row.expires_at).getTime() <= now) return 'expired';
  return (QUESTION_STATUSES as readonly string[]).includes(row.status) ? row.status as QuestionStatus : 'open';
}

/** Whether free text is accepted as the answer on its own. */
export function textAnswers(question: Pick<QuestionView, 'choices' | 'allow_other'>): boolean {
  return !question.choices?.length || question.allow_other;
}

/** How an approval was decided, in a few words after the name ("in the app"); empty for an agent's own decision. */
const DECIDED_VIA_WORDS: Record<DecidedVia, string> = {
  app: 'in the app',
  api_key: 'with an API key',
  agent: '',
  act_for: 'through an agent',
  chat: 'in chat',
};

/**
 * A decided approval in one plain line: "Approved by Mia in the app",
 * "Rejected by Reviewer AI", "You approved through an agent: note". Yours
 * reads "You approved", with how only when it was not the app.
 */
export function decisionLine(
  approval: Pick<QuestionView, 'decision' | 'decided_by_name' | 'decided_via' | 'answer_text'> & Partial<Pick<QuestionView, 'performed' | 'action'>>,
  yours: boolean,
): string {
  // A held agent write is declined, not rejected: the same word as its button.
  const no = approval.action?.type === 'agent.write' ? 'declined' : 'rejected';
  const decided = approval.decision === 'approved' ? 'approved' : no;
  const via = approval.decided_via ? DECIDED_VIA_WORDS[approval.decided_via] ?? '' : '';
  const how = via && !(yours && approval.decided_via === 'app') ? ` ${via}` : '';
  const who = yours
    ? `You ${decided}`
    : `${decided.charAt(0).toUpperCase()}${decided.slice(1)}${approval.decided_by_name ? ` by ${approval.decided_by_name}` : ''}`;
  const failure = approval.decision === 'approved' ? performedFailure(approval) : null;
  if (failure) return `${who}${how}, but it couldn't be done: ${failure}`;
  return `${who}${how}${approval.answer_text ? `: ${approval.answer_text}` : ''}`;
}

/**
 * Why an approved action could not be done, when the app tried and the
 * change was refused (performed.status failed: a held agent write the server
 * turned down, a revoked key, a spent budget). Null when it was done or not tried.
 */
export function performedFailure(question: Partial<Pick<QuestionView, 'performed'>>): string | null {
  const performed = question.performed;
  if (!performed || performed.status !== 'failed') return null;
  const error = (performed.result as { error?: { message?: unknown } } | null)?.error;
  const message = typeof error?.message === 'string' ? error.message.trim().replace(/\.+$/, '') : '';
  return message || 'it was refused';
}

/** The answer in one plain line: "Yes", "Yes: ship Friday", or the text. */
export function answerLine(question: Pick<QuestionView, 'answer_choice' | 'answer_text'>): string {
  if (question.answer_choice && question.answer_text) return `${question.answer_choice}: ${question.answer_text}`;
  return question.answer_choice ?? question.answer_text ?? '';
}
