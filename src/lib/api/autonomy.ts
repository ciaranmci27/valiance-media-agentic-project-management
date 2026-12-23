import { invoiceDraftTarget } from '@/lib/invoice-draft-path';
import { isDraftReceipt, otherFields, readablePreview, receiptSummary, RECEIPT_EFFECT, reviewText, reviewWrite, wholePreview } from '@/lib/agent-write-preview';
import { logoKind, reviewRoute } from '@/lib/agent-write-targets';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';
import { z } from 'zod';
import { afterResponse } from './after-response';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isModuleEnabled, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { accessAllows, resolveMemberAccess } from './access';
import { managerToAsk, memberManagesAgent } from './agent-access';
import { canChangeOwners, canManageAgent, type AgentCaller } from './agent-owners';
import { ApiError, forbidden, notFound } from './errors';
import { apiRequestContext } from './request-context';
import { success } from './response';
import type { ActionPerformer, Performs } from './question-actions';
import {
  AUTONOMY_LEVELS, OUTSIDE_CONTENT_MINUTES, PENDING_WRITE_BODY_MAX, PENDING_WRITE_DAYS, WRITE_DECLINED_HOURS,
  askedClasses, asksFor, canonicalJson, describeWrite, nextLevel, riskNeedsBody, isPeopleOnlyWrite, peopleOnlyNeedsBody, riskOf,
  type AutonomyLevel, type RiskClass,
} from './write-risk';

/**
 * Autonomy levels on the server (spec 2026-12-05): how much each agent asks
 * before it changes things. lib/api/write-risk.ts has the classes and which
 * level asks for which.
 *
 * - The gate (autonomyGate, in withApi just before the handler): an agent's
 *   write its level asks for is stored in pm.agent_pending_writes and becomes
 *   one approval (a pm.questions approval with action agent.write, asked by
 *   the agent), and the request answers 202 awaiting_approval. A retry of the
 *   same write (method, path, body) gets the same approval; a declined one is
 *   refused for 24 hours (403 write_declined). People's keys never come here.
 * - On approve (performPendingWrite, from question-actions): the write runs
 *   once, in process, as the agent (its key must still be live, the agent
 *   active and unpaused, within its budget), for the same person it acted
 *   for. A 2xx is done, a 4xx failed (the approval stays answered); a 5xx
 *   reopens the approval.
 * - Setting a level is for people only: anyone who manages the agent sets
 *   Ask me first or Ask for risky things; Fully autonomous needs
 *   agents.autonomy, and a manager without it can request it (one approval
 *   to each person who holds it; the first decision closes the rest).
 *
 * A database before 20261207000000 has no levels: the gate is off, reads
 * answer the default, and setting a level is 503 migration_pending.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export const AGENT_WRITE_ACTION = 'agent.write';
export const AGENT_AUTONOMY_ACTION = 'agent.autonomy';

/** Trust more: at least this many approved writes the next level would let through, in this many days. */
export const TRUST_HINT_MIN = 5;
export const TRUST_HINT_DAYS = 30;
/** How many people a request for full autonomy asks at most. */
const REQUEST_ASKS_MAX = 25;
const PREVIEW_MAX = 300;

/** A column or table the database does not have yet (new code before the migration). */
export const missingAutonomy = (error: { code?: string; message?: string } | null) =>
  !!error && (['42703', '42P01', 'PGRST204', 'PGRST205'].includes(error.code ?? '')
    || (/does not exist|could not find/i.test(error.message ?? '') && /autonomy|outside_content_at|agent_pending_writes|delegation_token_id/.test(error.message ?? '')));

const migrationPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Autonomy levels work once the database update 20261207000000_agent_autonomy.sql is applied', {
  reason: 'migration_pending',
});

const tainted = (outsideAt: string | null | undefined) =>
  !!outsideAt && Date.now() - new Date(outsideAt).getTime() < OUTSIDE_CONTENT_MINUTES * 60_000;

const outsideUntil = (outsideAt: string | null | undefined) =>
  (tainted(outsideAt) ? new Date(new Date(outsideAt as string).getTime() + OUTSIDE_CONTENT_MINUTES * 60_000).toISOString() : null);

export const bodySha = (body: unknown) => createHash('sha256').update(canonicalJson(body ?? null)).digest('hex');

interface AgentAutonomyRow {
  id: string;
  name: string;
  role: string;
  status: string;
  delegate_of: string | null;
  autonomy: AutonomyLevel;
  autonomy_set_by: string | null;
  autonomy_set_at: string | null;
  autonomy_hint_dismissed_at: string | null;
  outside_content_at: string | null;
  agent_create_policy: string | null;
}

const AUTONOMY_COLUMNS = 'id, name, role, status, delegate_of, autonomy, autonomy_set_by, autonomy_set_at, autonomy_hint_dismissed_at, outside_content_at, agent_create_policy';

/** The agent's level and marks in one read; null on a database before the migration (or no such member). */
async function loadAutonomy(db: SupabaseClient, agentId: string): Promise<AgentAutonomyRow | null> {
  const { data, error } = await db.from('team_members').select(AUTONOMY_COLUMNS).eq('id', agentId).maybeSingle();
  if (error) {
    if (missingAutonomy(error)) return null;
    throw error;
  }
  const row = data as Row | null;
  if (!row) return null;
  return {
    id: row.id, name: row.name ?? '', role: row.role, status: row.status ?? 'active', delegate_of: row.delegate_of ?? null,
    autonomy: (AUTONOMY_LEVELS as readonly string[]).includes(row.autonomy) ? row.autonomy : 'ask_risky',
    autonomy_set_by: row.autonomy_set_by ?? null, autonomy_set_at: row.autonomy_set_at ?? null,
    autonomy_hint_dismissed_at: row.autonomy_hint_dismissed_at ?? null, outside_content_at: row.outside_content_at ?? null,
    agent_create_policy: row.agent_create_policy ?? null,
  };
}

// ── The gate ─────────────────────────────────────────────────────────────

/** What a write that waits answers (202), the same shape as an ask-first wait. */
export interface AutonomyPending {
  status: 'awaiting_approval';
  reason: 'autonomy';
  approval_id: string;
  pending_write_id: string;
  agent_id: string;
  risk_class: RiskClass;
  level: AutonomyLevel;
  asked_to: string | null;
  asked_to_name: string | null;
  asked_to_group: string | null;
  expires_at: string | null;
  message: string;
}

export interface AutonomyGateInput {
  agentId: string;
  keyId: string;
  principalId: string | null;
  /** A standing relationship is different from a company's X-Act-For. */
  principalPersonal?: boolean;
  /** The X-Act-For token it came with, checked again when it runs. */
  delegationTokenId?: string | null;
  method: string;
  pathname: string;
  /** The query string as called, with its ?, or empty. */
  search: string;
  /** The request body as text (read only when the gate needs it). */
  bodyText: () => Promise<string>;
  /** The route's own permission(s), which a class 4 or 5 approver must hold. */
  requireApproval?: boolean;
  permissions: PermissionKey[];
  via: 'rest' | 'mcp';
  replay: { pendingWriteId: string } | null;
  /** The key's member, access and scopes: what the route's own checks read (refusedAnyway). */
  caller?: AgentCaller;
}

/** Fields of PATCH /agents/{id} that change the agent's profile (canManageAgent decides them). */
const AGENT_PROFILE_FIELDS = ['name', 'title', 'description', 'avatar_url', 'agent_role', 'rules', 'paused'];

/**
 * Whether the route refuses this agent's write whatever a person would
 * approve (an approved write runs again as the agent, through the same
 * checks): PATCH /agents/{id} of an agent it may not manage (403
 * not_agent_owner), or of owners it may not change (an agent never rewrites
 * its own, nor owns another). Held, it would ask a person to approve what
 * then fails; refused at once, the agent hears why.
 */
async function refusedAnyway(db: SupabaseClient, input: AutonomyGateInput, body: unknown): Promise<boolean> {
  if (!input.caller || input.method.toUpperCase() !== 'PATCH' || !body || typeof body !== 'object' || Array.isArray(body)) return false;
  const target = input.pathname.match(new RegExp(`^/api/v1/agents/(${UUID})/?$`, 'i'))?.[1];
  if (!target) return false;
  const sent = body as Record<string, unknown>;
  const sets = (field: string) => sent[field] !== undefined;
  if ((sets('owner_ids') || sets('owner_group_ids')) && !(await canChangeOwners(db, input.caller, target))) return true;
  if (AGENT_PROFILE_FIELDS.some(sets) && !(await canManageAgent(db, input.caller, target))) return true;
  return false;
}

export function pendingResponse(pending: AutonomyPending): Response {
  return success(pending, 202);
}

function parseBody(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    throw new ApiError(400, 'BAD_REQUEST', 'Request body must be valid JSON');
  }
}

/** Keep notifications short. An omitted field must never look like an unchanged one. */
export function writePreview(body: unknown, sensitive = true): string | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (!sensitive) {
    const key = ['text', 'message', 'body', 'content', 'subject', 'title', 'name', 'summary', 'description']
      .find(name => typeof record[name] === 'string' && (record[name] as string).trim());
    const text = key && readablePreview(record[key]);
    if (text) {
      // One text is never passed off as the whole change.
      const others = otherFields(record, key);
      const rest = others.length ? ` Also: ${others.slice(0, 6).join(', ')}${others.length > 6 ? ` and ${others.length - 6} more` : ''}. Review all changes in My Tasks.` : '';
      const room = PREVIEW_MAX - rest.length;
      return (text.length > room ? text.slice(0, room - 1) + '…' : text) + rest;
    }
  }
  const review = reviewWrite(body);
  const facts = reviewText(review);
  const omitted = review.hidden.length ? 'Not shown: ' + review.hidden.join(', ') : '';
  const preview = [omitted, facts].filter(Boolean).join(' · ');
  if (preview.length <= PREVIEW_MAX) return preview || null;
  const warning = 'Partial preview. Review all changes in My Tasks. ';
  return warning + preview.slice(0, PREVIEW_MAX - warning.length - 1) + '…';
}

const declinedRefusal = (agentName: string, approvalId: string | null) => forbidden(`A person declined this change from ${agentName || 'this agent'}. Do not try it again today; ask them if it still matters.`, {
  reason: 'write_declined', approval_id: approvalId,
  hint: `The same change is refused for ${WRITE_DECLINED_HOURS} hours after a decline.`,
});

/** What a held write changes, named for the approver: its type, its title, and the project it sits in. */
export interface WriteTarget {
  type: string;
  id: string;
  title: string | null;
  project: string | null;
}

const UUID = '[0-9a-f-]{36}';
/** A project's sub-resources, by their path segment, as a person says them. */
const PROJECT_PARTS: Record<string, string> = {
  'time-entries': 'time entry', goals: 'goal', initiatives: 'section', contacts: 'project contact', context: 'project note',
  'email-addresses': 'project email address', 'email-domains': 'project email domain', 'email-senders': 'project email sender',
  credentials: 'shared credential', agents: 'project agent', communications: 'client email', 'client-notifications': 'client email',
  portal: 'client portal', archive: 'project', members: 'project member', invoices: 'invoice', 'billing-plan': 'billing plan',
  'hourly-rates': 'hourly rate', retainers: 'retainer',
};
/** Top-level records with a name of their own: path segment, type, table, title column. */
const NAMED: Array<[string, string, string, string]> = [
  ['leads', 'lead', 'leads', 'name'], ['contacts', 'contact', 'contacts', 'name'], ['api-keys', 'key', 'api_keys', 'name'],
  ['webhook-endpoints', 'webhook', 'webhook_endpoints', 'name'], ['agents', 'agent', 'team_members', 'name'],
  ['team-members', 'team member', 'team_members', 'name'], ['members', 'team member', 'team_members', 'name'],
  ['task-templates', 'template', 'task_templates', 'name'], ['task-suggestions', 'task suggestion', 'task_suggestions', 'title'],
];

async function titleOf(db: SupabaseClient, table: string, column: string, id: string): Promise<string | null> {
  // trash-checked: only names the write's target in the approval question; the route itself refuses a record in Trash.
  const { data, error } = await db.from(table).select(column).eq('id', id).maybeSingle();
  if (error) return null;
  const value = (data as Row | null)?.[column];
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : null;
}

/** The record a write's path names, or null when the path names none (a create, a workspace setting). */
export async function writeTarget(db: SupabaseClient, pathname: string): Promise<WriteTarget | null> {
  const parts = pathname.replace(/^\/api\/v1\//, '').replace(/\/$/, '').split('/');
  const isId = (value: string | undefined) => !!value && new RegExp(`^${UUID}$`, 'i').test(value);
  if (parts[0] === 'tasks' && isId(parts[1])) {
    // includes-deleted: only names the task in the approval question; the route itself refuses a task in Trash.
    const { data } = await db.from('tasks').select('title, project:projects(name)').eq('id', parts[1]).maybeSingle();
    const row = data as Row | null;
    const sub = parts[2];
    const type = sub === 'comments' ? 'comment on task' : sub === 'files' ? 'file on task' : sub === 'subtasks' ? 'subtask of task' : 'task';
    return { type, id: parts[1], title: typeof row?.title === 'string' ? row.title.slice(0, 120) : null, project: ((row?.project as Row | null)?.name as string | undefined) ?? null };
  }
  if (parts[0] === 'projects' && isId(parts[1])) {
    const project = await titleOf(db, 'projects', 'name', parts[1]);
    const sub = parts[2];
    if (!sub || sub === 'archive') return { type: 'project', id: parts[1], title: project, project: null };
    if (sub === 'invoices' && isId(parts[3])) return { type: 'invoice', id: parts[3], title: await titleOf(db, 'project_invoices', 'invoice_number', parts[3]), project };
    return { type: PROJECT_PARTS[sub] ?? sub.replace(/-/g, ' '), id: isId(parts[3]) ? parts[3] : parts[1], title: null, project };
  }
  for (const [segment, type, table, column] of NAMED) {
    if (parts[0] === segment && isId(parts[1])) return { type, id: parts[1], title: await titleOf(db, table, column, parts[1]), project: null };
  }
  return null;
}

/** "delete task "Homepage" in Acme Site": what it does, with its target named. */
export function describeTarget(does: string, target: WriteTarget | null): string {
  if (!target) return does;
  // "comment on task" names the comment when deleting it; otherwise the change is on the task itself.
  const deleting = does === 'delete something';
  const type = deleting ? target.type : target.type.replace(/^.* (on|of) /, '');
  const named = `${type}${target.title ? ` "${target.title}"` : ''}${target.project ? ` in ${target.project}` : ''}`;
  if (deleting) return `delete ${named}`;
  return `${does}: ${named}`;
}

async function memberName(db: SupabaseClient, id: string | null): Promise<string | null> {
  if (!id) return null;
  const { data } = await db.from('team_members').select('name').eq('id', id).maybeSingle();
  return (data as Row | null)?.name ?? null;
}

/** The approval a pending row waits on, if it is still open and live. */
async function openApproval(db: SupabaseClient, questionId: string | null): Promise<Row | null> {
  if (!questionId) return null;
  const { data, error } = await db.from('questions').select('id, status, asked_to, asked_to_group, expires_at').eq('id', questionId).maybeSingle();
  if (error) throw error;
  const row = data as Row | null;
  if (!row || row.status !== 'open') return null;
  if (row.expires_at && new Date(row.expires_at).getTime() <= Date.now()) return null;
  return row;
}

async function pendingOf(db: SupabaseClient, agent: AgentAutonomyRow, write: Row, approval: Row): Promise<AutonomyPending> {
  const askedName = await memberName(db, approval.asked_to ?? null);
  return {
    status: 'awaiting_approval',
    reason: 'autonomy',
    approval_id: approval.id,
    pending_write_id: write.id,
    agent_id: agent.id,
    risk_class: write.risk_class as RiskClass,
    level: write.level as AutonomyLevel,
    asked_to: approval.asked_to ?? null,
    asked_to_name: askedName,
    asked_to_group: approval.asked_to_group ?? null,
    expires_at: approval.expires_at ?? null,
    message: `This change waits on ${askedName ?? 'a person'}'s approval: your autonomy level asks before it. Nothing was done yet. Do not retry: tell the person it is waiting, and act on question.answered (or read GET /api/v1/questions/${approval.id}). On approve the app makes the change for you.`,
  };
}

/** Who decides an agent's write: an assistant's person, else its manager; for money and access, someone who may do it. */
async function approverFor(db: SupabaseClient, agent: AgentAutonomyRow, performs: Performs, cls: RiskClass): Promise<{ asked_to: string | null; asked_to_group: string | null }> {
  const { askedMayPerform } = await import('./question-actions');
  let to: { asked_to: string | null; asked_to_group: string | null } | null = agent.delegate_of
    ? { asked_to: agent.delegate_of, asked_to_group: null }
    : await managerToAsk(db, agent.id, [agent.id]);
  if (to && cls >= 4 && !(await askedMayPerform(db, performs, to, agent.id)).allowed) to = null;
  if (!to) {
    const { data, error } = await db.from('team_members').select('id').eq('role', 'owner').eq('status', 'active').order('created_at').order('id').limit(1);
    if (error) throw error;
    const owner = ((data ?? []) as Row[])[0]?.id as string | undefined;
    if (!owner) {
      throw new ApiError(409, 'CONFLICT', `${agent.name} asks before this change, and there is no one to ask.`, {
        reason: 'no_approver', hint: 'Ask an Owner to give the agent an owner, or to change how much it asks.',
      });
    }
    to = { asked_to: owner, asked_to_group: null };
  }
  return to;
}

/**
 * The gate for one write from an agent: null when it may go on; the pending
 * approval (202) when its level asks for it. Throws 403 write_declined for a
 * write declined in the last 24 hours, 413 approval_body_too_large for a body
 * too large to keep.
 */
export async function autonomyGate(db: SupabaseClient, input: AutonomyGateInput): Promise<AutonomyPending | null> {
  // A write only a person makes: the route refuses the agent at once, nothing to ask about.
  if (isPeopleOnlyWrite(input.method, input.pathname)) return null;
  // Its own access and powers: the route refuses an agent at once (own_access, own_powers).
  if (new RegExp(`^/api/v1/agents/${input.agentId}/(access|powers)/?$`, 'i').test(input.pathname)) return null;
  const needsBody = riskNeedsBody(input.method, input.pathname) || peopleOnlyNeedsBody(input.method, input.pathname);
  const route = riskOf(input.method, input.pathname);
  if (route.class === 1 && !needsBody) return null;
  const agent = await loadAutonomy(db, input.agentId);
  if (!agent || agent.role !== 'agent') return null;
  const personal = !!agent.delegate_of;
  if ((input.principalPersonal !== undefined && input.principalPersonal !== personal)
    || (personal && agent.delegate_of !== input.principalId)) {
    throw forbidden('The assistant’s person changed.', { reason: 'principal_changed' });
  }
  const outside = tainted(agent.outside_content_at);
  let text: string | null = null;
  let body: unknown = null;
  if (needsBody) {
    text = await input.bodyText();
    body = parseBody(text);
    // A field only a person sets (an agent's copies, where it runs): refused at once, as above.
    if (isPeopleOnlyWrite(input.method, input.pathname, body)) return null;
    // A change the route refuses this agent whoever approves it: refused at once too.
    if (await refusedAnyway(db, input, body)) return null;
  }
  const risk = needsBody ? riskOf(input.method, input.pathname, body) : route;
  const needsApproval = input.requireApproval || asksFor(agent.autonomy, risk.class, outside);
  const receipt = isDraftReceipt(input.method, input.pathname);
  // An older release held even routine receipts. Honour those pending decisions and recent declines.
  if (!needsApproval && !receipt) return null;
  // A new task under the approval create policy is already a suggestion: never asked twice.
  if (input.method === 'POST' && risk.template === '/api/v1/tasks' && agent.agent_create_policy === 'approval') return null;
  if (text === null) {
    text = await input.bodyText();
    body = parseBody(text);
  }
  if (Buffer.byteLength(text, 'utf8') > PENDING_WRITE_BODY_MAX) {
    throw new ApiError(413, 'PAYLOAD_TOO_LARGE', `This change waits on an approval, and its body is over ${PENDING_WRITE_BODY_MAX / 1024} KB, too large to keep until then.`, {
      reason: 'approval_body_too_large', max_bytes: PENDING_WRITE_BODY_MAX,
      hint: 'Send it in smaller parts, or ask a person to raise how much this agent may do on its own.',
    });
  }
  const review = risk.class >= 4 || input.requireApproval ? reviewRoute(input.method, input.pathname) : null;
  // Different logo variants share a path and often an empty body. Preserve
  // older pending decisions and declines only for the same stored variant.
  const logo = review?.logo ? logoKind(input.search) : null;
  if (review?.logo && (!logo || input.search.length > 4000)) {
    throw new ApiError(400, 'BAD_REQUEST', 'Choose one valid logo kind.', { reason: 'invalid_kind' });
  }
  const legacy = bodySha(body);
  const sha = logo ? bodySha([logo, body]) : legacy;
  const sameTarget = (row: Row) => row.principal_id === input.principalId && personalOrigin(row) === personal
    && (!logo || logoKind(row.query) === logo);

  // The approved write, run again as the agent: it goes through, once.
  if (input.replay) {
    const { data, error } = await db.from('agent_pending_writes')
      .select('id, agent_id, method, path, query, body_sha, status, principal_id, delegation_token_id, origin_personal')
      .eq('id', input.replay.pendingWriteId).maybeSingle();
    if (error) throw error;
    const row = data as Row | null;
    if (row && row.status === 'running' && row.agent_id === agent.id && row.method === input.method && row.path === input.pathname
      && sameTarget(row) && (row.body_sha === sha || row.body_sha === legacy)) return null;
    throw forbidden('The change no longer matches the approved request.', { reason: 'approval_changed' });
  }

  const same = () => {
    const query = db.from('agent_pending_writes').select('id, question_id, query, status, risk_class, level, decided_at, principal_id, delegation_token_id, origin_personal')
      .eq('agent_id', agent.id).eq('method', input.method).eq('path', input.pathname)
      .in('status', ['pending', 'declined']).order('created_at', { ascending: false }).limit(10);
    return logo ? query.in('body_sha', [sha, legacy]) : query.eq('body_sha', sha);
  };
  const { data: earlier, error: earlierError } = await same();
  if (earlierError) {
    if (!personal && !/origin_personal/.test(earlierError.message) && missingAutonomy(earlierError)) return null;
    throw earlierError;
  }
  for (const row of (earlier ?? []) as Row[]) {
    if (!sameTarget(row)) continue;
    if (row.status === 'declined' && row.decided_at && Date.now() - new Date(row.decided_at).getTime() < WRITE_DECLINED_HOURS * 3_600_000) {
      throw declinedRefusal(agent.name, row.question_id ?? null);
    }
    if (row.status === 'pending') {
      const approval = await openApproval(db, row.question_id);
      if (approval) return pendingOf(db, agent, row, approval);
      // Its approval closed without the trigger seeing it (expired by time): this row is done with.
      if (row.question_id) await db.from('agent_pending_writes').update({ status: 'expired' }).eq('id', row.id).eq('status', 'pending');
    }
  }

  if (!needsApproval) return null;
  const { data: inserted, error: insertError } = await db.from('agent_pending_writes').insert({
    agent_id: agent.id, api_key_id: input.keyId, principal_id: input.principalId, origin_personal: personal,
    delegation_token_id: input.delegationTokenId ?? null,
    method: input.method, path: input.pathname, query: input.search.slice(0, 4000), body, body_sha: sha,
    risk_class: risk.class, level: agent.autonomy, status: 'pending',
  }).select('id, risk_class, level').single();
  if (insertError) {
    if (!personal && !/origin_personal/.test(insertError.message) && missingAutonomy(insertError)) return null;
    // The same write a moment ago (one pending row per write): answer its approval.
    if (insertError.code === '23505') {
      const { data: again } = await same();
      const row = ((again ?? []) as Row[]).find((r) => r.status === 'pending' && sameTarget(r));
      const approval = row ? await openApproval(db, row.question_id) : null;
      if (row && approval) return pendingOf(db, agent, row, approval);
      throw new ApiError(409, 'CONFLICT', 'The same change is being asked for right now. Try again in a moment.', { reason: 'approval_in_progress' });
    }
    throw insertError;
  }
  const write = inserted as Row;
  try {
    // Preserve the named task deletion summary. For other sensitive writes,
    // keep the record names in the viewer's review, not the shared question.
    const deletingTask = input.method === 'DELETE' && /^\/api\/v1\/tasks\/[^/]+\/?$/.test(input.pathname);
    const action = deletingTask ? undefined : review?.action;
    const target = action ? null : await writeTarget(db, input.pathname);
    const projectName = target ? (target.type === 'project' ? target.title : target.project) : null;
    // The project is already in the words when the class names it ("change tasks in Acme Site").
    const named = target && risk.does.includes('{project}') ? { ...target, project: null } : target;
    const does = receipt ? receiptSummary(body)
      : action ?? describeTarget(describeWrite(risk.does, { project: projectName }), named).slice(0, 300);
    const invoiceDraft = invoiceDraftTarget(input.pathname);
    const personalDelivery = input.requireApproval && !invoiceDraft;
    const photo = risk.template === '/api/v1/chat/messages/{id}/attachments/{n}/share';
    const preview = photo ? 'Review the photo, destination and who can see it in My Tasks.'
      : personalDelivery ? 'Review the project and exact message in My Tasks before it reaches the client.'
      : invoiceDraft?.invoice ? 'Review what changes on the draft in My Tasks. Nothing will be sent.'
      : invoiceDraft ? 'Review the project, amount and invoice lines in My Tasks. Nothing will be sent.'
      : receipt ? RECEIPT_EFFECT : writePreview(body, risk.class >= 4);
    const details = {
      pending_write_id: write.id, agent_id: agent.id, agent_name: agent.name, risk_class: risk.class,
      ...(personalDelivery ? { personal_delivery: true } : {}),
      does, method: input.method, path: input.pathname, permissions: input.permissions, via: input.via,
      ...(target ? { target: { type: target.type, id: target.id, title: target.title, project: target.project } } : {}),
      ...(preview ? { preview } : {}),
      ...(!receipt && !personalDelivery && risk.class < 4 && target?.title && wholePreview({ method: input.method, path: input.pathname, body, actor: agent.id }, preview)
        ? { whole_preview: true } : {}),
    };
    const performs: Performs = { type: AGENT_WRITE_ACTION, details, on_choice: 'approve', summary: does };
    const to = await approverFor(db, agent, performs, risk.class);
    if (personal && to.asked_to !== input.principalId) throw forbidden('Only the original requester can review this action.');
    const access = await resolveMemberAccess(db, agent.id);
    if (!access) throw notFound('Agent');
    const { requestAppApproval } = await import('./questions');
    let expires = Date.now() + PENDING_WRITE_DAYS * 86_400_000;
    if (invoiceDraft || photo) {
      const { data: request, error } = await db.from('chat_messages').select('created_at')
        .eq('id', (body as { request_id: string }).request_id).maybeSingle();
      if (error) throw error;
      expires = Date.parse(request?.created_at) + 86_400_000;
      if (!(expires > Date.now())) throw forbidden('Ask for a new private request.');
    }
    const view = await requestAppApproval({ db, access, memberId: agent.id, channel: 'api', scopes: [], connection: false }, {
      action: { type: AGENT_WRITE_ACTION, summary: does.slice(0, 200), details },
      question: `${agent.name} wants to ${does}.${preview ? ` ${preview}` : ''}`.slice(0, 2000),
      ...(to.asked_to ? { asked_to: to.asked_to } : { asked_to_group: to.asked_to_group as string }),
      expires_at: new Date(expires).toISOString(),
    });
    const { error: linkError } = await db.from('agent_pending_writes').update({ question_id: view.id }).eq('id', write.id);
    if (linkError) throw linkError;
    return pendingOf(db, agent, write, { id: view.id, asked_to: view.asked_to ?? null, asked_to_group: view.asked_to_group ?? null, expires_at: view.expires_at ?? null });
  } catch (error) {
    // Nothing waits: the row goes, so the next try asks again.
    await db.from('agent_pending_writes').delete().eq('id', write.id).is('question_id', null);
    throw error;
  }
}

// ── Running an approved write ────────────────────────────────────────────

/** The route module behind a concrete path, and its parameters by name. */
async function routeFor(method: string, pathname: string): Promise<{ handler: (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>; params: Record<string, string> } | null> {
  // Loaded on demand: the route modules build on withApi, which builds on this one.
  const { ROUTE_MODULES } = await import('@/lib/mcp/handlers');
  let best: { template: string; literal: number } | null = null;
  for (const template of Object.keys(ROUTE_MODULES)) {
    const regex = new RegExp(`^${template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '([^/]+)')}/?$`);
    if (!regex.test(pathname)) continue;
    const literal = template.split('/').filter((part) => part && !part.startsWith('{')).length;
    if (!best || literal > best.literal) best = { template, literal };
  }
  if (!best) return null;
  const handler = ROUTE_MODULES[best.template]?.[method as 'POST'];
  if (typeof handler !== 'function') return null;
  const names = [...best.template.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
  const values = new RegExp(`^${best.template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{[^}]+\}/g, '([^/]+)')}/?$`).exec(pathname)?.slice(1) ?? [];
  return { handler: handler as never, params: Object.fromEntries(names.map((name, i) => [name, decodeURIComponent(values[i] ?? '')])) };
}

const SECRET_KEY = /secret|token|password|^key$|api_key$/i;

/** What is kept of an answer: never a secret it shows once, and small enough for the approval. */
function keptData(value: unknown, depth = 0): unknown {
  if (depth > 6 || value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => keptData(item, depth + 1));
  return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([key, item]) => [
    key, SECRET_KEY.test(key) && typeof item === 'string' ? '(not kept: shown once)' : keptData(item, depth + 1),
  ]));
}

function smallData(data: unknown): unknown {
  const kept = keptData(data);
  const json = JSON.stringify(kept) ?? 'null';
  if (json.length <= 5000) return kept;
  const id = kept && typeof kept === 'object' && !Array.isArray(kept) ? (kept as Row).id ?? null : null;
  return { truncated: true, ...(id ? { id } : {}) };
}

// Older standing requests have a person and no token. A token could
// accompany either kind of agent, so an unmarked token is ambiguous.
function personalOrigin(row: Row): boolean | null {
  if (row.delegation_token_id) return row.principal_id ? row.origin_personal ?? null : null;
  // Only a standing relationship can supply a person without a token.
  const standing = !!row.principal_id;
  return row.origin_personal == null || row.origin_personal === standing ? standing : null;
}

/** Validate the approved identity even if a route no longer needs approval
 * or an idempotency receipt would otherwise skip the autonomy gate. */
export async function assertApprovalReplay(db: SupabaseClient, writeId: string, keyId: string, agentId: string,
  principalId: string | null, personal: boolean) {
  const { data, error } = await db.from('agent_pending_writes')
    .select('principal_id, delegation_token_id, origin_personal, question_id')
    .eq('id', writeId).eq('status', 'running').eq('agent_id', agentId).eq('api_key_id', keyId).maybeSingle();
  if (error) throw error;
  if (!data || personalOrigin(data) !== personal || data.principal_id !== principalId) {
    throw forbidden('The assistant or its person changed.', { reason: 'principal_changed' });
  }
  if (!personal) return;
  if (!principalId || !data.question_id) throw forbidden('Missing personal approval.');
  const decision = await db.from('questions').select('action').eq('id', data.question_id)
    .eq('asked_by', agentId).eq('asked_to', principalId).eq('answered_by', principalId)
    .eq('kind', 'approval').eq('status', 'answered').eq('answer_choice', 'approve').is('deleted_at', null).maybeSingle();
  if (decision.error) throw decision.error;
  const action = decision.data?.action;
  if (action?.type !== AGENT_WRITE_ACTION || action.details?.pending_write_id !== writeId || action.details.agent_id !== agentId) {
    throw forbidden('The original person must approve this action.', { reason: 'approval_required' });
  }
}

export interface PendingWriteOutcome {
  outcome: 'done' | 'failed';
  status: number;
  data?: unknown;
  error?: { code: string; message: string; reason: string | null };
  pending_write_id: string;
}

/**
 * Runs an approved write once, as the agent (question-actions performs it
 * for agent.write). A 2xx is done; a 4xx failed (answered, not reopened);
 * a server error reopens it unless the requested effect already committed.
 */
export async function performPendingWrite(db: SupabaseClient, pendingWriteId: string, via: 'rest' | 'mcp' = 'rest'): Promise<PendingWriteOutcome> {
  const now = new Date().toISOString();
  const { data: claimed, error: claimError } = await db.from('agent_pending_writes')
    .update({ status: 'running', decided_at: now }).eq('id', pendingWriteId).eq('status', 'pending').select('*').maybeSingle();
  if (claimError) throw claimError;
  const row = claimed as Row | null;
  if (!row) {
    throw new ApiError(409, 'CONFLICT', 'This change is no longer waiting: it was already done, declined, cancelled or expired.', { reason: 'pending_write_gone' });
  }
  const finish = async (status: 'done' | 'failed', result: Record<string, unknown>) => {
    const { error } = await db.from('agent_pending_writes').update({ status, result, performed_at: new Date().toISOString() }).eq('id', row.id);
    if (error) console.error('[autonomy] could not record a run write', row.id, error.code);
  };
  try {
    // Made for a person (X-Act-For): it runs only while their delegation still stands.
    if (row.delegation_token_id) {
      const { data: token, error: tokenError } = await db.from('delegation_tokens').select('revoked_at')
        .eq('id', row.delegation_token_id).eq('agent_id', row.agent_id).eq('principal_id', row.principal_id).maybeSingle();
      if (tokenError) throw tokenError;
      const live = token as Row | null;
      // Only a revoke ends it: a delegation token lives 15 minutes and an approval can take days,
      // so natural expiry still stands (the replay re-checks the key, agents.act_for and the person).
      if (!live || live.revoked_at) {
        const error = { code: 'FORBIDDEN', message: "The person's permission for this agent has ended, so the change was not made. Ask them again.", reason: 'act_for_ended' };
        await finish('failed', { status: 403, error });
        return { outcome: 'failed', status: 403, error, pending_write_id: row.id };
      }
    }
    const route = await routeFor(row.method, row.path);
    if (!route) {
      const error = { code: 'NOT_FOUND', message: 'The app cannot make this change from an approval. Ask the agent to try again.', reason: 'route_not_replayable' };
      await finish('failed', { status: 404, error });
      return { outcome: 'failed', status: 404, error, pending_write_id: row.id };
    }
    const origin = (process.env.NEXT_PUBLIC_APP_URL || 'http://localhost').replace(/\/+$/, '');
    const send = (idempotent: boolean) => {
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (idempotent) headers['idempotency-key'] = `autonomy:${row.id}`;
      return apiRequestContext.run({
        via,
        replay: { pendingWriteId: row.id, keyId: row.api_key_id, principalId: row.principal_id ?? null },
      }, () => route.handler(new NextRequest(`${origin}${row.path}${row.query ?? ''}`, {
        method: row.method,
        headers,
        ...(row.body !== null && row.body !== undefined ? { body: JSON.stringify(row.body) } : {}),
      }), { params: Promise.resolve(route.params) }));
    };
    let response = await send(row.method === 'POST' || row.method === 'PATCH');
    let envelope = (await response.clone().json().catch(() => null)) as Row | null;
    // A route whose answer holds a secret takes no Idempotency-Key (nothing ran): run it without one.
    if (response.status === 400 && envelope?.error?.details?.reason === 'idempotency_not_supported') {
      response = await send(false);
      envelope = (await response.clone().json().catch(() => null)) as Row | null;
    }
    if (response.status >= 500) {
      throw new ApiError(response.status, envelope?.error?.code ?? 'INTERNAL_ERROR', envelope?.error?.message ?? 'The change failed on the server. Try approving again.', {
        reason: 'pending_write_server_error',
      });
    }
    if (response.status >= 400) {
      const error = {
        code: String(envelope?.error?.code ?? 'ERROR'),
        message: String(envelope?.error?.message ?? 'It was refused.'),
        reason: (envelope?.error?.details?.reason as string | undefined) ?? null,
      };
      await finish('failed', { status: response.status, error });
      return { outcome: 'failed', status: response.status, error, pending_write_id: row.id };
    }
    const data = smallData(envelope?.data ?? null);
    await finish('done', { status: response.status, data });
    return { outcome: 'done', status: response.status, data, pending_write_id: row.id };
  } catch (error) {
    const undo = db.from('agent_pending_writes').update({ status: 'pending', decided_at: null }).eq('id', row.id).eq('status', 'running');
    if (row.origin_personal && row.method === 'POST') {
      const { sharePhotoPath } = await import('./assistant-photo');
      const { savedAssistantResult, uncertain } = await import('./assistant-results');
      const photo = sharePhotoPath.test(row.path);
      if (photo || invoiceDraftTarget(row.path)) {
        // Wait on the publication transaction's lock. If the reset wins the
        // race, the save can no longer use this approval. Otherwise reconcile
        // the durable file or invoice before considering a retry.
        const reset = await (photo ? undo.is('shared_photo_id', null) : undo).select('id').maybeSingle();
        const saved = await savedAssistantResult(db, row.agent_id, row.principal_id, row.id, row.path, row.body);
        if (!saved) throw reset.data ? error : uncertain();
        await finish('done', { status: 201, data: saved });
        return { outcome: 'done', status: 201, data: saved, pending_write_id: row.id };
      }
    }
    await undo;
    throw error;
  }
}

/**
 * Only an answer from someone who manages the agent counts (an Owner, its
 * managers, an assistant's own person). Answers why not, or null.
 */
export async function writeApproverRefusal(db: SupabaseClient, agentId: string, memberId: string, access: AccessContext,
  writeId?: string): Promise<string | null> {
  if (access.role === 'agent' || access.status !== 'active') return 'not a manager';
  const { data, error } = await db.from('team_members').select('delegate_of').eq('id', agentId).maybeSingle();
  if (error) throw error;
  if (!data) return 'the agent no longer exists';
  if (writeId) {
    const write = await db.from('agent_pending_writes').select('principal_id, origin_personal, delegation_token_id')
      .eq('id', writeId).eq('agent_id', agentId).eq('status', 'pending').maybeSingle();
    if (write.error) throw write.error;
    if (!write.data || personalOrigin(write.data) !== !!data.delegate_of
      || (data.delegate_of && (write.data.principal_id !== data.delegate_of || data.delegate_of !== memberId))) {
      return 'the assistant and the person must still match the original request';
    }
  }
  if (access.role === 'owner' || data.delegate_of === memberId) return null;
  return (await memberManagesAgent(db, agentId, memberId)) ? null : 'not a manager';
}

// ── Levels ───────────────────────────────────────────────────────────────

/** PUT /agents/{id}/autonomy's body. */
export const setAutonomySchema = z.object({ level: z.enum(AUTONOMY_LEVELS) }).strict();

export interface AutonomyCaller {
  memberId: string;
  access: AccessContext;
  channel: 'app' | 'api';
  scopes?: string[] | null;
}

/** Whether the caller may choose Fully autonomous (agents.autonomy; over the API on the key too). */
export function holdsAutonomy(caller: AutonomyCaller): boolean {
  if (caller.access.role === 'agent') return false;
  if (!accessAllows(caller.access, 'agents.autonomy', caller.channel)) return false;
  return caller.channel === 'app' || (caller.scopes ?? []).includes('agents.autonomy');
}

/**
 * People only: an agent's key is refused here, so an agent never raises its
 * own autonomy (or another agent's).
 */
function assertPerson(access: AccessContext) {
  if (access.role === 'agent') {
    throw forbidden('Only a person sets how much an agent asks', {
      reason: 'people_only', hint: 'An agent never changes its own autonomy. Ask a person who manages it.',
    });
  }
}

function requireAgents(access: AccessContext) {
  if (!isModuleEnabled(access, 'agents')) {
    throw new ApiError(403, 'MODULE_OFF', 'AI agents are switched off in this workspace.', { reason: 'module_off', module: 'agents' });
  }
}

/** The agent, as the caller may see it: guests never; another person's assistant only for its person, its managers and Owners. */
async function visibleAgent(db: SupabaseClient, caller: AutonomyCaller, agentId: string): Promise<{ agent: AgentAutonomyRow; manages: boolean }> {
  requireAgents(caller.access);
  if (caller.access.role === 'guest') throw notFound('Agent');
  if (!/^[0-9a-f-]{36}$/i.test(agentId)) throw notFound('Agent');
  const agent = await loadAutonomy(db, agentId);
  if (!agent) {
    // A database before the migration still has the agent: say what is missing.
    const { data } = await db.from('team_members').select('id, role').eq('id', agentId).maybeSingle();
    if ((data as Row | null)?.role === 'agent') throw migrationPending();
    throw notFound('Agent');
  }
  if (agent.role !== 'agent') throw notFound('Agent');
  const manages = caller.access.role !== 'agent' && (caller.access.role === 'owner' || agent.delegate_of === caller.memberId
    || await memberManagesAgent(db, agent.id, caller.memberId));
  if (agent.delegate_of && !manages && caller.memberId !== agent.id) throw notFound('Agent');
  return { agent, manages };
}

export interface AutonomyView {
  agent_id: string;
  name: string;
  personal: boolean;
  level: AutonomyLevel;
  set_by: { id: string; name: string } | null;
  set_at: string | null;
  /** The classes it asks for now (2 internal, 3 outward, 4 money, 5 deleting, access and keys). */
  asks_for: RiskClass[];
  /** Until when it also asks before outward changes, having read outside content; null when it does not. */
  outside_content_until: string | null;
  /** The levels the viewer may choose. */
  may_set: AutonomyLevel[];
  /** The viewer may request Fully autonomous (they manage it, cannot choose it, and it is not already). */
  can_request: boolean;
  /** An open request for full autonomy: whom it asked, when. */
  open_request: { approval_ids: string[]; asked: { id: string; name: string }[]; requested_by: { id: string; name: string } | null; requested_at: string } | null;
  /** Its writes people approved in the last 30 days, by class. */
  approved_30d: Record<'2' | '3' | '4' | '5', number>;
  /** Trust more: shown to its managers when it qualifies. */
  hint: { approved: number; next_level: AutonomyLevel; needs_request: boolean } | null;
}

async function openRequests(db: SupabaseClient, agentId: string): Promise<Row[]> {
  const { data, error } = await db.from('questions').select('id, asked_by, asked_to, created_at, expires_at')
    .eq('kind', 'approval').eq('status', 'open').is('deleted_at', null)
    .eq('performs->>type', AGENT_AUTONOMY_ACTION).eq('performs->details->>agent_id', agentId)
    .order('created_at').limit(REQUEST_ASKS_MAX);
  if (error) {
    if (['42703', 'PGRST204'].includes(error.code ?? '')) return [];
    throw error;
  }
  return ((data ?? []) as Row[]).filter((row) => !row.expires_at || new Date(row.expires_at).getTime() > Date.now());
}

async function approvedCounts(db: SupabaseClient, agentId: string): Promise<Record<'2' | '3' | '4' | '5', number>> {
  const since = new Date(Date.now() - TRUST_HINT_DAYS * 86_400_000).toISOString();
  const counts = { 2: 0, 3: 0, 4: 0, 5: 0 } as Record<'2' | '3' | '4' | '5', number>;
  const { data, error } = await db.from('agent_pending_writes').select('risk_class')
    .eq('agent_id', agentId).in('status', ['done', 'failed']).gte('decided_at', since).limit(1000);
  if (error) {
    if (missingAutonomy(error)) return counts;
    throw error;
  }
  for (const row of (data ?? []) as Row[]) {
    const key = String(row.risk_class) as '2' | '3' | '4' | '5';
    if (key in counts) counts[key] += 1;
  }
  return counts;
}

/**
 * Trust more: at least TRUST_HINT_MIN approved writes in 30 days that the
 * next level up would have let through (at Ask me first: classes 2 and 3; at
 * Ask for risky things: class 3), not dismissed in the last 30 days. Pure.
 */
export function trustHint(input: { level: AutonomyLevel; approved: Record<'2' | '3' | '4' | '5', number>; dismissedAt: string | null; holds: boolean; now?: number }): AutonomyView['hint'] {
  const next = nextLevel(input.level);
  if (!next) return null;
  const now = input.now ?? Date.now();
  if (input.dismissedAt && now - new Date(input.dismissedAt).getTime() < TRUST_HINT_DAYS * 86_400_000) return null;
  const approved = input.level === 'ask_all' ? input.approved['2'] + input.approved['3'] : input.approved['3'];
  if (approved < TRUST_HINT_MIN) return null;
  return { approved, next_level: next, needs_request: next === 'autonomous' && !input.holds };
}

export async function autonomyView(db: SupabaseClient, caller: AutonomyCaller, agentId: string): Promise<AutonomyView> {
  const { agent, manages } = await visibleAgent(db, caller, agentId);
  const holds = holdsAutonomy(caller);
  const [setByName, requests, approved] = await Promise.all([
    memberName(db, agent.autonomy_set_by),
    openRequests(db, agent.id),
    approvedCounts(db, agent.id),
  ]);
  const names = new Map<string, string>();
  const ids = [...new Set(requests.flatMap((row) => [row.asked_to, row.asked_by]).filter(Boolean))] as string[];
  if (ids.length) {
    const { data } = await db.from('team_members').select('id, name').in('id', ids);
    for (const row of (data ?? []) as Row[]) names.set(row.id, row.name ?? '');
  }
  const outside = tainted(agent.outside_content_at);
  const mayChange = manages || holds;
  return {
    agent_id: agent.id,
    name: agent.name,
    personal: !!agent.delegate_of,
    level: agent.autonomy,
    set_by: agent.autonomy_set_by ? { id: agent.autonomy_set_by, name: setByName ?? '' } : null,
    set_at: agent.autonomy_set_at,
    asks_for: askedClasses(agent.autonomy, outside),
    outside_content_until: outsideUntil(agent.outside_content_at),
    may_set: holds ? [...AUTONOMY_LEVELS] : mayChange ? ['ask_all', 'ask_risky'] : [],
    can_request: manages && !holds && agent.autonomy !== 'autonomous',
    open_request: requests.length ? {
      approval_ids: requests.map((row) => row.id as string),
      asked: requests.map((row) => ({ id: row.asked_to as string, name: names.get(row.asked_to) ?? '' })),
      requested_by: requests[0].asked_by ? { id: requests[0].asked_by, name: names.get(requests[0].asked_by) ?? '' } : null,
      requested_at: requests[0].created_at,
    } : null,
    approved_30d: approved,
    hint: manages || holds ? trustHint({ level: agent.autonomy, approved, dismissedAt: agent.autonomy_hint_dismissed_at, holds }) : null,
  };
}

/** Closes the open requests for full autonomy of an agent (one was decided, or it was set). */
async function closeRequests(db: SupabaseClient, agentId: string, by: string, keep?: string): Promise<string[]> {
  const ids = (await openRequests(db, agentId)).map((row) => row.id as string).filter((id) => id !== keep);
  if (!ids.length) return [];
  const { error } = await db.from('questions').update({ status: 'cancelled', cancelled_by: by, cancelled_at: new Date().toISOString() })
    .in('id', ids).eq('status', 'open');
  if (error) console.error('[autonomy] could not close open requests', error.code);
  return ids;
}

/**
 * Sets an agent's level. People only. Anyone who manages the agent (an
 * Owner, team.manage, its owners, an assistant's own person) sets Ask me
 * first or Ask for risky things; Fully autonomous needs agents.autonomy
 * (403 autonomy_needs_permission), and a holder may set any level on any
 * agent. Anyone else: 403 not_your_agent.
 */
export async function setAutonomy(db: SupabaseClient, caller: AutonomyCaller, agentId: string, level: AutonomyLevel): Promise<{ before: AutonomyLevel; view: AutonomyView }> {
  assertPerson(caller.access);
  const { agent, manages } = await visibleAgent(db, caller, agentId);
  const holds = holdsAutonomy(caller);
  if (level === 'autonomous' && !holds) {
    throw forbidden('Choosing Fully autonomous needs the permission to let agents work fully on their own', {
      reason: 'autonomy_needs_permission', needs: 'agents.autonomy',
      hint: 'Request full autonomy instead (POST /api/v1/agents/{id}/autonomy/request): the people who hold agents.autonomy are asked.',
    });
  }
  if (!manages && !holds) {
    throw forbidden(`Only someone who manages ${agent.name} can change how much it asks`, { reason: 'not_your_agent' });
  }
  await writeLevel(db, agent.id, level, caller.memberId);
  if (level === 'autonomous') await closeRequests(db, agent.id, caller.memberId);
  return { before: agent.autonomy, view: await autonomyView(db, caller, agent.id) };
}

async function writeLevel(db: SupabaseClient, agentId: string, level: AutonomyLevel, by: string) {
  const { error } = await db.from('team_members').update({ autonomy: level, autonomy_set_by: by, autonomy_set_at: new Date().toISOString() }).eq('id', agentId).eq('role', 'agent');
  if (error) {
    if (missingAutonomy(error)) throw migrationPending();
    throw error;
  }
}

/** Not now: the Trust more hint stays hidden for 30 days. Its managers and holders only. */
export async function dismissTrustHint(db: SupabaseClient, caller: AutonomyCaller, agentId: string): Promise<AutonomyView> {
  assertPerson(caller.access);
  const { agent, manages } = await visibleAgent(db, caller, agentId);
  if (!manages && !holdsAutonomy(caller)) throw forbidden(`Only someone who manages ${agent.name} can do this`, { reason: 'not_your_agent' });
  const { error } = await db.from('team_members').update({ autonomy_hint_dismissed_at: new Date().toISOString() }).eq('id', agent.id);
  if (error) {
    if (missingAutonomy(error)) throw migrationPending();
    throw error;
  }
  return autonomyView(db, caller, agent.id);
}

/** The active people who hold agents.autonomy in the app, oldest first (Owners hold it by role). */
async function autonomyHolders(db: SupabaseClient, except: string): Promise<string[]> {
  const { data, error } = await db.from('team_members').select('id, role').eq('status', 'active').neq('role', 'agent').neq('role', 'guest')
    .neq('id', except).order('created_at').order('id').limit(500);
  if (error) throw error;
  const out: string[] = [];
  for (const row of (data ?? []) as Row[]) {
    if (out.length >= REQUEST_ASKS_MAX) break;
    if (row.role === 'owner') {
      out.push(row.id);
      continue;
    }
    const access = await resolveMemberAccess(db, row.id);
    if (access && access.status === 'active' && accessAllows(access, 'agents.autonomy', 'app')) out.push(row.id);
  }
  return out;
}

/**
 * Request full autonomy: someone who manages the agent but cannot choose it
 * asks every active person who holds agents.autonomy, each with one
 * approval (action agent.autonomy). Asking again while one is open asks
 * nobody twice (created false). 409 already_autonomous, can_set_yourself,
 * no_approver. People only.
 */
export async function requestFullAutonomy(db: SupabaseClient, caller: AutonomyCaller, agentId: string): Promise<{ created: boolean; approval_ids: string[]; view: AutonomyView }> {
  assertPerson(caller.access);
  const { agent, manages } = await visibleAgent(db, caller, agentId);
  if (agent.autonomy === 'autonomous') throw new ApiError(409, 'CONFLICT', `${agent.name} already works fully on its own.`, { reason: 'already_autonomous' });
  if (holdsAutonomy(caller)) {
    throw new ApiError(409, 'CONFLICT', 'You can choose Fully autonomous yourself.', { reason: 'can_set_yourself', hint: 'Set the level with PUT /api/v1/agents/{id}/autonomy.' });
  }
  if (!manages) throw forbidden(`Only someone who manages ${agent.name} can ask for this`, { reason: 'not_your_agent' });
  const open = await openRequests(db, agent.id);
  if (open.length) return { created: false, approval_ids: open.map((row) => row.id as string), view: await autonomyView(db, caller, agent.id) };
  const holders = await autonomyHolders(db, caller.memberId);
  if (!holders.length) {
    throw new ApiError(409, 'CONFLICT', 'Nobody else can let agents work fully on their own, so there is no one to ask.', {
      reason: 'no_approver', hint: 'An Owner gives someone the permission in Settings > Roles & permissions.',
    });
  }
  const requester = (await memberName(db, caller.memberId)) ?? 'Someone';
  const { requestAppApproval } = await import('./questions');
  const ids: string[] = [];
  for (const holder of holders) {
    try {
      const view = await requestAppApproval({ db, access: caller.access, memberId: caller.memberId, channel: 'app' }, {
        action: { type: AGENT_AUTONOMY_ACTION, summary: `let ${agent.name} work fully on its own`, details: { agent_id: agent.id, agent_name: agent.name } },
        question: `${requester} asks to let ${agent.name} work fully on its own. Approve to make it Fully autonomous: it still asks before money, deleting and access changes.`,
        asked_to: holder,
      });
      ids.push(view.id);
    } catch (error) {
      // The same request a moment ago (one open per agent and approver): already asked.
      if ((error as { code?: string })?.code === '23505') continue;
      throw error;
    }
  }
  return { created: ids.length > 0, approval_ids: ids, view: await autonomyView(db, caller, agent.id) };
}

/**
 * Approving a request for full autonomy (question-actions performs it as the
 * approver, who holds agents.autonomy): the agent becomes Fully autonomous,
 * set by the approver; the other open requests close; whoever asked hears.
 */
export async function approveAutonomyRequest(db: SupabaseClient, performer: ActionPerformer, agentId: string): Promise<Record<string, unknown>> {
  const { data, error } = await db.from('team_members').select('id, name, role').eq('id', agentId).maybeSingle();
  if (error) throw error;
  const agent = data as Row | null;
  if (!agent || agent.role !== 'agent') throw new ApiError(409, 'CONFLICT', 'This agent is gone.', { reason: 'agent_gone' });
  await writeLevel(db, agentId, 'autonomous', performer.memberId);
  const { data: asked } = await db.from('questions').select('asked_by').eq('id', performer.questionId).maybeSingle();
  const closed = await closeRequests(db, agentId, performer.memberId, performer.questionId);
  const requester = (asked as Row | null)?.asked_by as string | undefined;
  if (requester && requester !== performer.memberId) {
    const approver = (await memberName(db, performer.memberId)) ?? 'Someone';
    const { error: notifyError } = await db.rpc('upsert_notification', {
      p_user_id: requester, p_title: `${agent.name} now works fully on its own`.slice(0, 200),
      p_message: `${approver} approved your request. It still asks before money, deleting and access changes.`.slice(0, 500),
      p_link: `/agents/${agentId}`, p_entity_type: 'member', p_entity_id: agentId,
    });
    if (notifyError) console.error('[autonomy] could not tell the requester', notifyError.code);
  }
  return { agent_id: agentId, level: 'autonomous', closed_request_ids: closed };
}

// ── For the agent itself ─────────────────────────────────────────────────

/** GET /agents/me/status's autonomy: its level, the classes it asks for, and until when outside content makes it ask more. */
export async function autonomyStatus(db: SupabaseClient, agentId: string): Promise<{ level: AutonomyLevel; asks_for: RiskClass[]; outside_content_until: string | null }> {
  const agent = await loadAutonomy(db, agentId);
  const level = agent?.autonomy ?? 'ask_risky';
  return { level, asks_for: askedClasses(level, tainted(agent?.outside_content_at)), outside_content_until: outsideUntil(agent?.outside_content_at) };
}

/**
 * The agent read outside content (an email body, a chat from a stranger):
 * for 60 minutes a fully autonomous agent asks before outward changes.
 * Written at most once a minute; a database before the migration ignores it.
 */
/**
 * An agent read outside content (an email body or snippet, a chat from
 * someone who is not a member): marked after the answer, so the read is
 * never slowed. People's reads are not marked.
 */
export function noteOutsideRead(db: SupabaseClient, access: { role: string } | null | undefined, agentId: string): void {
  if (access?.role !== 'agent') return;
  afterResponse('outside content mark', () => markOutsideContent(db, agentId));
}

export async function markOutsideContent(db: SupabaseClient, agentId: string): Promise<void> {
  const now = new Date().toISOString();
  const minuteAgo = new Date(Date.now() - 60_000).toISOString();
  // At most once a minute: never marked, or marked over a minute ago (two plain filters, no `or` on a write).
  const mark = () => db.from('team_members').update({ outside_content_at: now }).eq('id', agentId).eq('role', 'agent');
  const results = await Promise.all([mark().is('outside_content_at', null), mark().lt('outside_content_at', minuteAgo)]);
  for (const { error } of results) {
    if (error && !missingAutonomy(error)) console.error('[autonomy] could not mark outside content', error.code);
  }
}
