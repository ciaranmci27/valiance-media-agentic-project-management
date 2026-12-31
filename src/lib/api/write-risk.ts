/**
 * How risky each write from an agent is, in one table (autonomy levels,
 * 2026-12-05). An agent's level (team_members.autonomy) decides which classes
 * wait on a person's approval (lib/api/autonomy.ts):
 *
 * 1. Read and talk: every read, its own telemetry and runs, questions and
 *    approvals, chat claims and typing, task claims, its own notes and bell.
 *    Never asks.
 * 2. Internal: tasks, comments, projects, time, contacts and leads, inbox
 *    triage and drafts (a draft is never sent), suggestions, schedules,
 *    files, restoring from Trash, chat replies and DMs to members.
 * 3. Outward: an email to a client, the client portal, a chat channel where
 *    people outside the company may be. Every write not in this table.
 * 4. Money: invoices, payments, payroll, billing, budgets and limits.
 * 5. Deleting, access and keys: every DELETE (moving to Trash too), keys,
 *    webhooks, chat connections, people, groups, an agent's powers and
 *    access, settings and mail setup.
 *
 * Levels: ask_all asks for 2 to 5, ask_risky (the default) for 3 to 5,
 * autonomous for 4 and 5, and for 3 too while the agent has read outside
 * content in the last 60 minutes (outside content never authorizes 3 to 5).
 *
 * Keyed by "METHOD template", the template as the route folders name it
 * (/api/v1/tasks/{id}). Pure, so the server, the MCP catalog and the tests
 * read the same table. scripts/verify-agent-autonomy.ts checks every v1
 * write route is tagged here (or is a DELETE, class 5 by rule).
 */

import { isProjectViewWrite } from '@/lib/agent-write-targets';

export const AUTONOMY_LEVELS = ['ask_all', 'ask_risky', 'autonomous'] as const;
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];
export const DEFAULT_AUTONOMY: AutonomyLevel = 'ask_risky';

export const isAutonomyLevel = (value: unknown): value is AutonomyLevel =>
  typeof value === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(value);

export type RiskClass = 1 | 2 | 3 | 4 | 5;

/** For how long after reading outside content a fully autonomous agent asks before outward changes. */
export const OUTSIDE_CONTENT_MINUTES = 60;
/** How long an agent's write waits for a decision before its approval expires. */
export const PENDING_WRITE_DAYS = 7;
/** How long a decline holds: the same write is refused (403 write_declined) for this long. */
export const WRITE_DECLINED_HOURS = 24;
/** The largest body a write that waits on an approval may carry (413 approval_body_too_large). */
export const PENDING_WRITE_BODY_MAX = 256 * 1024;

/** The words for each class, for the approval's meta line ("Risky: outward"). */
export const RISK_CLASS_WORDS: Record<RiskClass, string> = {
  1: 'read and talk',
  2: 'internal',
  3: 'outward',
  4: 'money',
  5: 'deleting, access or keys',
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a body is read field by field
type Body = Record<string, any> | null | undefined;

export interface WriteRisk {
  class: RiskClass;
  /** What it does, after "Approving lets Aria ...": {project} is the project's name. */
  does: string;
  /** For a route whose class depends on what it is sent. */
  byBody?: (body: Body) => { class: RiskClass; does: string } | null;
}

const P = '/api/v1';
const table: Record<string, WriteRisk> = {};
function tag(cls: RiskClass, does: string, ...keys: string[]) {
  for (const key of keys) {
    const space = key.indexOf(' ');
    table[`${key.slice(0, space)} ${P}${key.slice(space + 1)}`] = { class: cls, does };
  }
}

// ── 1. Read and talk ──────────────────────────────────────────────────────
tag(1, 'report what it is doing', 'POST /agent-activities', 'POST /agents/heartbeat', 'POST /agents/health', 'POST /ai-server/heartbeat');
// Only the AI server key handles these operations. They never ask for approval.
tag(1, 'return a sample reply', 'POST /ai-server/profile-previews/{id}/claim', 'POST /ai-server/profile-previews/{id}/complete');
tag(1, 'back up the AI server', 'POST /ai-server/backups', 'POST /ai-server/backups/{id}/complete');
tag(1, 'record its own run', 'POST /agents/runs', 'PATCH /agents/runs/{id}', 'POST /agents/runs/{id}/finish');
tag(1, 'ask a question', 'POST /questions', 'POST /approvals', 'POST /questions/{id}/answer', 'POST /questions/{id}/cancel');
tag(1, 'handle a chat message', 'POST /chat/messages/{id}/start', 'POST /chat/messages/{id}/progress', 'POST /chat/messages/{id}/transcript', 'POST /chat/messages/{id}/stop', 'POST /chat/messages/{id}/claim', 'POST /chat/messages/{id}/extend', 'POST /chat/messages/{id}/release', 'POST /chat/messages/{id}/handled',
  'POST /chat/conversations/{id}/claim', 'POST /chat/conversations/{id}/extend', 'POST /chat/conversations/{id}/release', 'POST /chat/conversations/{id}/typing',
  'POST /assistant/messages/{id}/handled', 'POST /chat/app/conversations/{id}/read', 'POST /chat/app/conversations/{id}/topics');
// Minting a pass to act for the person who just wrote to it (and dropping it) is how an agent answers
// that person; its own checks (agents.act_for, a recent message) bound it, and every write made with it is gated.
tag(1, 'act for the person who wrote to it', 'POST /delegations', 'DELETE /delegations/{id}');
// Asking to link an identity starts a handshake (a one-time link) the person confirms themselves:
// that confirmation is the approval, so the request never waits on another.
tag(1, 'ask to link an identity', 'POST /identities/link-requests');
tag(1, 'claim a task', 'POST /tasks/{id}/claim', 'POST /tasks/{id}/claim/extend', 'DELETE /tasks/{id}/claim');
tag(1, 'keep its own notes', 'POST /context', 'PATCH /context/{entryId}', 'DELETE /context/{entryId}', 'POST /context/clear', 'POST /context/restore');
tag(1, 'tidy its own notifications', 'POST /notifications/done', 'POST /notifications/mark-all-read', 'POST /notifications/snoozes', 'DELETE /notifications/snoozes/{kind}/{itemId}',
  'PATCH /notifications/{id}', 'DELETE /notifications/{id}');
tag(1, 'preview something', 'POST /task-templates/validate', 'POST /task-templates/{id}/preview', 'POST /workspace/retention-preview');

// ── 2. Internal ───────────────────────────────────────────────────────────
// This only records a reminder already passed on. It changes what appears on the next team check.
tag(2, 'mark draft invoice reminders as passed on', 'POST /billing/draft-notices/relayed');
tag(2, 'change tasks in {project}', 'POST /tasks', 'PATCH /tasks/{id}', 'POST /tasks/reorder', 'POST /tasks/{id}/subtasks', 'PATCH /tasks/{id}/subtasks/{subtaskId}', 'PUT /tasks/{id}/subtasks/reorder',
  'POST /tasks/{id}/acceptance-criteria', 'PATCH /tasks/{id}/acceptance-criteria/{criterionId}', 'PUT /tasks/{id}/repeat', 'POST /tasks/{id}/delegate', 'POST /tasks/{id}/reviews');
tag(2, 'comment on a task', 'POST /tasks/{id}/comments', 'PATCH /tasks/{id}/comments/{commentId}');
tag(2, 'add or change files', 'POST /tasks/{id}/files', 'POST /tasks/{id}/files/uploads', 'PATCH /tasks/{id}/files/{fileId}', 'POST /entity-files', 'PATCH /entity-files/{fileId}',
  'POST /agents/{id}/picture', 'POST /team-members/{id}/avatar', 'POST /contacts/{id}/photo');
tag(2, 'change a project', 'POST /projects', 'POST /projects/setup', 'PATCH /projects/{id}', 'POST /projects/{id}/archive', 'DELETE /projects/{id}/archive',
  'POST /projects/{id}/context', 'PATCH /projects/{id}/context/{entryId}', 'POST /projects/{id}/goals', 'PATCH /projects/{id}/goals/{goalId}',
  'POST /projects/{id}/initiatives', 'PATCH /projects/{id}/initiatives/{initiativeId}', 'POST /projects/{id}/initiatives/{initiativeId}/entries',
  'PATCH /projects/{id}/initiatives/{initiativeId}/entries/{entryId}', 'POST /projects/{id}/contacts', 'PATCH /projects/{id}/contacts/{contactId}',
  'PATCH /projects/{id}/communications/{communicationId}');
tag(2, 'log time on {project}', 'POST /projects/{id}/time-entries', 'PATCH /projects/{id}/time-entries/{entryId}', 'POST /projects/{id}/time-entries/{entryId}/pause',
  'POST /projects/{id}/time-entries/{entryId}/resume', 'POST /projects/{id}/time-entries/{entryId}/stop', 'POST /projects/{id}/time-entries/review');
tag(2, 'change contacts and leads', 'POST /contacts', 'PATCH /contacts/{id}', 'PUT /contacts/{id}/emails', 'POST /leads', 'PATCH /leads/{id}', 'POST /leads/{id}/archive',
  'DELETE /leads/{id}/archive', 'POST /leads/{id}/contacts', 'PATCH /leads/{id}/contacts/{contactId}', 'POST /leads/{id}/convert', 'PUT /leads/{id}/fields',
  'POST /leads/{id}/home-items', 'POST /leads/{id}/interactions', 'PATCH /leads/{id}/interactions/{interactionId}', 'POST /leads/{id}/proposals',
  'PATCH /leads/{id}/proposals/{proposalId}');
tag(2, 'sort the inbox', 'POST /inbox/messages/{id}/triage', 'POST /inbox/messages/{id}/tasks', 'POST /inbox/messages/{id}/plan', 'PATCH /inbox/messages/{id}/attachments/{aid}',
  'PUT /inbox/reply-drafts/{id}', 'POST /inbox/triage/mark-summarized', 'POST /inbox/plan-items/{id}/accept', 'POST /inbox/plan-items/{id}/dismiss',
  'POST /inbox/plan-items/{id}/restore', 'POST /inbox/plan-items/{id}/undo', 'POST /inbox/plans/{id}/undo', 'POST /inbox/reply-points/{id}/resolve',
  'POST /inbox/threads/{threadId}/add-all', 'POST /inbox/threads/{threadId}/agent-work', 'POST /inbox/threads/{threadId}/agent-work/restore',
  'POST /inbox/threads/{threadId}/answer', 'POST /inbox/threads/{threadId}/confirm-sender', 'POST /inbox/threads/{threadId}/draft',
  'POST /inbox/threads/{threadId}/draft/copied', 'POST /inbox/threads/{threadId}/handled', 'POST /inbox/threads/{threadId}/handled/undo', 'POST /inbox/threads/{threadId}/links',
  'POST /inbox/threads/{threadId}/move-tasks', 'POST /inbox/threads/{threadId}/move-to-inbox', 'POST /inbox/threads/{threadId}/nothing-to-do',
  'POST /inbox/threads/{threadId}/nothing-to-do/undo', 'POST /inbox/threads/{threadId}/projects', 'POST /inbox/threads/{threadId}/reopen', 'POST /inbox/threads/{threadId}/report-fake',
  'POST /inbox/threads/{threadId}/replied', 'POST /inbox/threads/{threadId}/replied/undo', 'POST /inbox/threads/{threadId}/plan-now',
  'POST /inbox/threads/{threadId}/change-project', 'POST /inbox/threads/{threadId}/change-project/undo',
  'POST /inbox/threads/{threadId}/approve', 'POST /inbox/threads/{threadId}/approve/undo', 'POST /inbox/habits/{id}',
  'POST /inbox/threads/{threadId}/plan-changes', 'POST /inbox/plan-changes/{id}/undo',
  'POST /inbox/threads/{threadId}/send-back', 'POST /inbox/threads/{threadId}/sender-check/undo', 'POST /inbox/meetings',
  'POST /inbound-emails/{id}/triage', 'POST /inbound-emails/{id}/tasks', 'PATCH /inbound-emails/{id}/attachments/{aid}', 'PUT /inbound-emails/reply-drafts/{id}',
  'POST /inbound-emails/triage/mark-summarized', 'POST /inbox/sender-rules', 'PATCH /inbox/sender-rules/{id}', 'POST /inbound-emails/sender-rules');
tag(2, 'suggest or review tasks', 'POST /task-suggestions', 'PATCH /task-suggestions/{id}', 'POST /task-suggestions/{id}/approve', 'POST /task-suggestions/{id}/decline',
  'POST /task-suggestions/{id}/reject', 'POST /task-suggestions/{id}/request-info', 'POST /task-suggestions/bulk-approve', 'POST /task-suggestions/bulk-decline',
  'POST /task-suggestions/bulk-reject');
tag(2, 'run or plan templates', 'POST /task-templates', 'PATCH /task-templates/{id}', 'POST /task-templates/{id}/run', 'POST /task-templates/{id}/drafts',
  'POST /task-templates/{id}/schedules', 'POST /task-templates/drafts/{draftId}/approve', 'POST /task-templates/drafts/{draftId}/reject',
  'POST /task-templates/runs/{runId}/reflow', 'POST /task-templates/runs/{runId}/change', 'POST /task-templates/runs/{runId}/changes/{changeId}/undo',
  'PUT /task-templates/runs/{runId}/changes/{changeId}/delay', 'POST /tasks/{id}/delays', 'POST /delays/{id}/correct',
  'POST /delay-reasons', 'PATCH /delay-reasons/{id}', 'PATCH /delay-reasons/settings',
  'POST /template-groups', 'PATCH /template-groups/{id}', 'POST /template-groups/{id}/restore', 'PUT /task-templates/{id}/group',
  'POST /task-templates/{id}/versions/{version}/restore', 'PATCH /schedules/{id}');
tag(2, 'restore something from Trash', 'POST /trash/{type}/{recordId}/restore');
tag(2, "edit an agent's profile", 'PATCH /agents/{id}/profile');
tag(2, 'notify team members', 'POST /notifications', 'POST /agent-activities/{id}/labels', 'POST /reminders', 'PATCH /reminders/{id}');
tag(2, 'reply in chat', 'POST /chat/messages/{id}/reply', 'POST /chat/messages/{id}/finish', 'POST /assistant/messages/{id}/reply', 'POST /chat/app/messages', 'POST /chat/app/uploads', 'PATCH /chat/app/settings');
tag(2, 'change your own settings', 'PATCH /me/assistant', 'POST /me/assistant/memory/forget', 'POST /me/assistant/memory/restore', 'POST /me/assistant/request',
  'POST /me/assistant/undo', 'PATCH /me/notification-preferences');

// ── 3. Outward ────────────────────────────────────────────────────────────
tag(3, 'share a private chat photo', 'POST /chat/messages/{id}/attachments/{n}/share');
tag(3, "email {project}'s client", 'POST /projects/{id}/client-notifications');
tag(3, "change {project}'s client portal", 'PUT /projects/{id}/portal', 'POST /projects/{id}/portal/updates', 'PATCH /projects/{id}/portal/updates/{updateId}',
  'POST /projects/{id}/portal/updates/{updateId}/attachments');
tag(3, 'import data from another tool', 'POST /imports/asana/jobs', 'POST /imports/asana/jobs/{id}/cancel', 'POST /imports/asana/jobs/{id}/pause', 'POST /imports/asana/jobs/{id}/resume',
  'PUT /imports/asana/people/{id}');

tag(1, 'report the outcome of an assistant routine', 'PUT /agents/me/assistant-routines/{id}/outcome');
tag(1, 'report installed assistant tools', 'PUT /agents/me/assistant-support');
tag(1, 'withdraw its own request for approval', 'POST /agents/me/assistant-receipts/{id}/withdraw');
tag(4, 'save an unsent invoice draft for {project}', 'POST /projects/{id}/invoice-drafts');
tag(4, 'correct an unsent invoice draft for {project}', 'POST /projects/{id}/invoice-drafts/{invoiceId}');

// ── 4. Money ──────────────────────────────────────────────────────────────
tag(4, 'create an invoice for {project}', 'POST /projects/{id}/invoices');
tag(4, 'edit an invoice for {project}', 'PATCH /projects/{id}/invoices/{invoiceId}');
tag(4, 'record an invoice payment for {project}', 'POST /projects/{id}/invoices/{invoiceId}/payments');
tag(4, "change {project}'s billing", 'PATCH /projects/{id}/billing-plan', 'POST /projects/{id}/hourly-rates', 'POST /projects/{id}/retainers',
  'PATCH /projects/{id}/retainers/{retainerId}', 'POST /projects/{id}/retainers/{retainerId}/amounts', 'POST /projects/{id}/retainers/{retainerId}/periods');
tag(4, 'change the company details on invoices', 'PATCH /billing/invoice-details');
tag(4, 'change automatic approval for new hours', 'PATCH /time/hour-approvals');
tag(4, 'change AI budgets', 'PUT /ai-budgets', 'POST /ai-budgets/extend');
tag(4, 'adjust team pay', 'POST /payroll/adjustments');
tag(4, 'record a payroll payment', 'POST /payroll/payouts');
tag(4, 'set a pay rate', 'POST /payroll/rates');
tag(4, 'run a paid sample reply', 'POST /agents/{id}/profile/previews');
tag(4, "change an agent's billing or spend", 'PUT /agents/{id}/billing', 'PUT /workspace/provider-plans');

// ── 5. Deleting, access and keys ──────────────────────────────────────────
tag(5, 'change API keys', 'POST /api-keys', 'PATCH /api-keys/{id}', 'PUT /api-keys/{id}/agents', 'POST /api-keys/{id}/pause', 'POST /api-keys/{id}/resume',
  'POST /api-keys/{id}/revoke', 'POST /api-keys/{id}/rotate', 'POST /api-keys/{id}/replace', 'POST /api-keys/{id}/replace/finish', 'POST /api-keys/revoke-unused', 'POST /assistants/{id}/key', 'POST /assistants/bind',
  'POST /assistants/for-person', 'POST /assistants/provision', 'PATCH /assistants/settings', 'POST /assistant-setups', 'PATCH /assistant-setups/{id}',
  'POST /ai-server/agents/{id}/key', 'POST /ai-server/agents/{id}/key/rotate', 'POST /ai-server/keys/{id}/move-runtime', 'PUT /imports/asana/token');
tag(5, 'change webhooks', 'POST /webhook-endpoints', 'PATCH /webhook-endpoints/{id}', 'POST /webhook-endpoints/{id}/secret', 'POST /webhook-endpoints/{id}/deliveries/{deliveryId}/requeue');
tag(5, 'change chat connections', 'PATCH /chat/connections/{id}', 'PUT /chat/connections/{id}/agents', 'POST /chat/connections/{id}/channels',
  'PATCH /chat/connections/{id}/channels/{channelId}');
tag(5, 'change who has access', 'POST /team-members', 'PATCH /team-members/{id}', 'POST /team-members/{id}/invite', 'POST /team-members/{id}/email',
  'POST /groups', 'PATCH /groups/{id}', 'POST /groups/{id}/members', 'PATCH /groups/{id}/members/{memberId}',
  'POST /identities', 'POST /identities/{id}/move', 'PUT /projects/{id}/agents/{agentId}', 'PATCH /agents/{id}/projects',
  'PUT /projects/{id}/credentials/{credentialId}/members', 'POST /projects/{id}/credentials', 'PATCH /projects/{id}/credentials/{credentialId}');
tag(5, 'create or change agents', 'POST /agents', 'POST /agents/hire', 'POST /agents/import', 'POST /agents/{id}/template', 'PUT /agents/{id}/powers', 'PUT /agents/{id}/access',
  'POST /agents/{id}/retire', 'POST /agents/{id}/restore', 'PUT /agents/pause-all', 'POST /agent-profiles', 'PATCH /agent-profiles/{value}', 'POST /agent-templates',
  'PATCH /agent-templates/{key}', 'POST /agent-registries/import');
tag(5, 'change how much an agent asks', 'PUT /agents/{id}/autonomy', 'POST /agents/{id}/autonomy/request', 'POST /agents/{id}/autonomy/hint/dismiss');
tag(5, 'change workspace settings', 'PUT /workspace/analytics-exclusions', 'PUT /workspace/audit-settings', 'PATCH /workspace/brand', 'POST /workspace/brand/logo',
  'PUT /workspace/data-retention', 'PATCH /workspace/key-settings', 'PATCH /workspace/key-settings/personal', 'PUT /workspace/modules', 'PUT /workspace/projects-mode',
  'PATCH /workspace/region', 'PUT /workspace/webhook-retries', 'PUT /workspace/working-days');
tag(5, 'change mail settings', 'POST /inbox/addresses', 'POST /inbox/addresses/ignored', 'PATCH /inbox/addresses/{id}', 'POST /inbox/domains', 'POST /inbox/inboxes',
  'PATCH /inbox/inboxes/{id}', 'PUT /inbox/inboxes/{id}', 'POST /inbox/inboxes/{id}/make-personal', 'POST /inbox/inboxes/{id}/members', 'POST /inbox/inboxes/{id}/members/me', 'PUT /inbox/personal-policy',
  'PUT /inbox/relay-domain', 'POST /me/email', 'POST /me/inboxes',
  'PUT /me/inboxes/{id}', 'POST /projects/{id}/email-domains',
  'POST /projects/{id}/email-senders');

// ── By what is sent ───────────────────────────────────────────────────────
// A schedule preview only reads. Applying or undoing a date change goes
// through the same approvals as other task and schedule changes.
table[`POST ${P}/projects/{id}/schedule`] = {
  class: 2,
  does: 'change task dates in {project}',
  byBody: body => body?.action === 'preview' ? { class: 1, does: 'preview task dates in {project}' } : null,
};
// A private layout affects only the caller. Shared presentation changes are
// settings writes, including when the caller has not supplied a valid scope.
table[`PUT ${P}/project-experience`] = {
  class: 5,
  does: 'change project defaults',
  byBody: body => body?.scope === 'personal' || body?.scope === 'member' ? { class: 2, does: 'save a personal project view' } : null,
};
// A chat message: a DM to a member is internal; into a channel, where
// people outside the company may be, it is outward.
table[`POST ${P}/chat/messages`] = {
  class: 3,
  does: 'post in a chat channel',
  byBody: (body) => (body && typeof body.channel === 'string' && body.channel.trim()
    ? { class: 3, does: 'post in a chat channel' }
    : { class: 2, does: 'message a team member in chat' }),
};
// A client communication: a preview sends nothing; send emails the client.
table[`POST ${P}/projects/{id}/communications`] = {
  class: 3,
  does: "email {project}'s client",
  byBody: (body) => (body?.action === 'preview' ? { class: 1, does: 'preview an email' } : null),
};
// An agent's setup: its limits are money; anything else changes what it may do.
table[`PATCH ${P}/agents/{id}`] = {
  class: 5,
  does: 'change an agent',
  byBody: (body) => {
    const fields = Object.keys(body ?? {});
    return fields.length > 0 && fields.every((field) => field === 'limits') ? { class: 4, does: "change an agent's limits" } : null;
  },
};

/**
 * Writes only a person makes: the handler refuses an agent's key (403
 * people_only, assertPersonCaller), so the gate never asks about them; the
 * agent hears the refusal at once. verify-agent-autonomy keeps this list in
 * step with the routes.
 */
const PEOPLE_ONLY = new Set([
  'PATCH /agents/{id}/profile', 'POST /agents/{id}/profile/previews',
  'DELETE /agents/{id}', 'DELETE /imports/asana/token', 'DELETE /inbox/threads/{threadId}/links', 'DELETE /inbox/threads/{threadId}/projects/{projectId}',
  'DELETE /me/inboxes/{id}', 'DELETE /projects/{id}/email-domains/{domainId}',
  'DELETE /projects/{id}/email-senders/{senderId}', 'PATCH /chat/app/settings', 'PATCH /me/assistant',
  'POST /agents/{id}/autonomy/hint/dismiss', 'POST /agents/{id}/autonomy/request', 'POST /agents/{id}/restore', 'POST /agents/{id}/retire',
  'POST /chat/app/conversations/{id}/read', 'POST /chat/app/conversations/{id}/topics', 'POST /chat/app/messages', 'POST /chat/app/uploads', 'POST /chat/messages/{id}/stop', 'POST /inbox/inboxes/{id}/members/me',
  'POST /inbox/plan-items/{id}/accept', 'POST /inbox/plan-items/{id}/dismiss', 'POST /inbox/plan-items/{id}/restore', 'POST /inbox/plan-items/{id}/undo',
  'POST /inbox/plans/{id}/undo', 'POST /inbox/reply-points/{id}/resolve', 'POST /inbox/threads/{threadId}/add-all', 'POST /inbox/threads/{threadId}/agent-work',
  'POST /inbox/threads/{threadId}/agent-work/restore', 'POST /inbox/threads/{threadId}/answer', 'POST /inbox/threads/{threadId}/confirm-sender',
  'POST /inbox/threads/{threadId}/draft', 'POST /inbox/threads/{threadId}/draft/copied', 'POST /inbox/threads/{threadId}/handled', 'POST /inbox/threads/{threadId}/handled/undo',
  'POST /inbox/threads/{threadId}/links', 'POST /inbox/threads/{threadId}/move-tasks', 'POST /inbox/threads/{threadId}/move-to-inbox',
  'POST /inbox/threads/{threadId}/nothing-to-do', 'POST /inbox/threads/{threadId}/nothing-to-do/undo', 'POST /inbox/threads/{threadId}/projects',
  'POST /inbox/threads/{threadId}/reopen', 'POST /inbox/threads/{threadId}/report-fake', 'POST /inbox/threads/{threadId}/send-back', 'POST /inbox/threads/{threadId}/sender-check/undo',
  'POST /inbox/threads/{threadId}/replied', 'POST /inbox/threads/{threadId}/replied/undo', 'POST /inbox/threads/{threadId}/plan-now',
  'POST /inbox/threads/{threadId}/change-project', 'POST /inbox/threads/{threadId}/change-project/undo',
  'POST /inbox/threads/{threadId}/approve', 'POST /inbox/threads/{threadId}/approve/undo', 'POST /inbox/habits/{id}',
  'POST /me/assistant/memory/forget', 'POST /me/assistant/memory/restore', 'POST /me/assistant/request', 'POST /me/assistant/undo', 'POST /me/email', 'POST /me/inboxes',
  'POST /payroll/adjustments', 'POST /payroll/payouts', 'POST /payroll/rates', 'POST /projects/{id}/email-domains',
  'POST /projects/{id}/email-senders', 'PUT /agents/{id}/autonomy', 'PUT /ai-budgets', 'POST /ai-budgets/extend', 'PUT /imports/asana/token', 'PUT /inbox/personal-policy', 'PUT /me/inboxes/{id}',
  'PUT /projects/{id}/credentials/{credentialId}/members', 'PUT /workspace/projects-mode', 'PUT /workspace/working-days', 'PUT /agents/{id}/billing'
].map((key) => key.replace(' ', ` ${P}`)));

/**
 * Writes a person alone makes when the body sets one of these fields (the
 * handler refuses an agent's key for them, 403 people_only): an agent's
 * copies at once, where it runs and its model there. Skipped by the gate the same way, by
 * the body sent; verify-agent-autonomy keeps it in step with the code.
 */
const PEOPLE_ONLY_FIELDS: Record<string, readonly string[]> = Object.fromEntries(Object.entries({
  'PATCH /agents/{id}': ['max_copies', 'runtime_hosted', 'runtime_model'],
}).map(([key, fields]) => [key.replace(' ', ` ${P}`), fields]));

/**
 * Whether an agent is refused this write anyway (people only): nothing to
 * ask about, so the agent hears 403 people_only at once and no person is
 * asked to approve what no agent may do. With the body for a write refused
 * only for some fields (peopleOnlyNeedsBody).
 */
export function isPeopleOnlyWrite(method: string, pathname: string, body?: unknown): boolean {
  const upper = method.toUpperCase();
  if (PEOPLE_ONLY_MATCHERS.some((m) => m.method === upper && m.regex.test(pathname))) return true;
  // writeExperience only permits a person to set workspace-wide defaults.
  if (isProjectViewWrite(upper, pathname) && (body as Body)?.scope === 'workspace') return true;
  const fields = PEOPLE_ONLY_FIELD_MATCHERS.find((m) => m.method === upper && m.regex.test(pathname))?.fields;
  if (!fields || !body || typeof body !== 'object' || Array.isArray(body)) return false;
  return fields.some((field) => (body as Record<string, unknown>)[field] !== undefined);
}

/** Whether this write's being people only depends on its body. */
export function peopleOnlyNeedsBody(method: string, pathname: string): boolean {
  const upper = method.toUpperCase();
  return isProjectViewWrite(upper, pathname) || PEOPLE_ONLY_FIELD_MATCHERS.some((m) => m.method === upper && m.regex.test(pathname));
}
export const PEOPLE_ONLY_WRITES: ReadonlySet<string> = PEOPLE_ONLY;
export const PEOPLE_ONLY_FIELD_WRITES: Readonly<Record<string, readonly string[]>> = PEOPLE_ONLY_FIELDS;

/** Every tagged write, by "METHOD template". */
export const WRITE_RISK: Readonly<Record<string, WriteRisk>> = table;

/** What every untagged write is: outward, so it asks unless the agent is fully autonomous. */
const UNTAGGED: WriteRisk = { class: 3, does: 'make this change' };
const DELETED: WriteRisk = { class: 5, does: 'delete something' };

const templateRegex = (template: string) => new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '[^/]+')}/?$`);

const MATCHERS: { method: string; template: string; regex: RegExp; specificity: number }[] = Object.keys(table).map((key) => {
  const [method, template] = key.split(' ');
  // A literal segment beats a parameter (/tasks/reorder before /tasks/{id}).
  const specificity = template.split('/').filter((part) => part && !part.startsWith('{')).length;
  return { method, template, regex: templateRegex(template), specificity };
}).sort((a, b) => b.specificity - a.specificity);

const PEOPLE_ONLY_MATCHERS = [...PEOPLE_ONLY].map((key) => {
  const [method, template] = key.split(' ');
  return { method, regex: templateRegex(template) };
});
const PEOPLE_ONLY_FIELD_MATCHERS = Object.entries(PEOPLE_ONLY_FIELDS).map(([key, fields]) => {
  const [method, template] = key.split(' ');
  return { method, regex: templateRegex(template), fields };
});

/** The table's template for a concrete path, or null when it has none. */
export function writeTemplate(method: string, pathname: string): string | null {
  const upper = method.toUpperCase();
  return MATCHERS.find((m) => m.method === upper && m.regex.test(pathname))?.template ?? null;
}

/** Whether the class of this write depends on its body (riskOf needs it). */
export function riskNeedsBody(method: string, pathname: string): boolean {
  const template = writeTemplate(method, pathname);
  return !!template && !!table[`${method.toUpperCase()} ${template}`]?.byBody;
}

/**
 * The class of one request: a read is 1; a tagged write its table entry
 * (by its body where that decides); any other DELETE 5; anything else 3.
 */
export function riskOf(method: string, pathname: string, body?: unknown): { class: RiskClass; template: string | null; does: string } {
  const upper = method.toUpperCase();
  if (upper === 'GET' || upper === 'HEAD' || upper === 'OPTIONS') return { class: 1, template: null, does: 'read' };
  const template = writeTemplate(upper, pathname);
  const entry = template ? table[`${upper} ${template}`] : upper === 'DELETE' ? DELETED : UNTAGGED;
  const decided = entry.byBody?.(body && typeof body === 'object' ? body as Body : null) ?? null;
  return { class: decided?.class ?? entry.class, template, does: decided?.does ?? entry.does };
}

/** Whether an agent at this level asks before a write of this class (tainted: it read outside content lately). */
export function asksFor(level: AutonomyLevel, cls: RiskClass, tainted: boolean): boolean {
  if (cls <= 1) return false;
  if (cls >= 4) return true;
  if (level === 'ask_all') return true;
  if (level === 'ask_risky') return cls >= 3;
  return cls === 3 && tainted;
}

/** The classes this level asks for, for GET /agents/me/status and the autonomy view. */
export function askedClasses(level: AutonomyLevel, tainted: boolean): RiskClass[] {
  return ([2, 3, 4, 5] as RiskClass[]).filter((cls) => asksFor(level, cls, tainted));
}

/** The next level up (Trust more), or null at the top. */
export function nextLevel(level: AutonomyLevel): AutonomyLevel | null {
  const at = AUTONOMY_LEVELS.indexOf(level);
  return at >= 0 && at < AUTONOMY_LEVELS.length - 1 ? AUTONOMY_LEVELS[at + 1] : null;
}

/** "change tasks in {project}" with the project's name, or a plain stand-in. */
export function describeWrite(does: string, names: { project?: string | null }): string {
  return does.replace(/\{project\}/g, names.project?.trim() || 'a project');
}

/** Sorted-key JSON, so a body hashes the same however its keys were ordered (jsonb reorders them). */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}
