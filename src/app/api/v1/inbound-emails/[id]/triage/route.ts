import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { withApi } from '@/lib/api/middleware';
import { created, success } from '@/lib/api/response';
import { ApiError, notFound } from '@/lib/api/errors';
import { logInboxAudit } from '@/lib/communications/inbox-audit';
import { afterResponse } from '@/lib/api/after-response';
import { accessAllowsProject } from '@/lib/api/access';
import { formatEventTitle } from '@/lib/agent-events';
import { isGoneError, loadTriageableMessage, type AccessibleMessage } from '@/lib/communications/agent-access';
import { triageSchema, type TriageRequest } from '@/lib/communications/schemas';
import { comms } from '@/lib/communications/db';
import { outreachPlacement } from '@/lib/communications/outreach';
import { messageFacts } from '@/lib/communications/speaker';
import { requeuedSince } from '@/lib/communications/requeued';
import type { MailTopic, SortAction } from '@/lib/communications/sorting';
import { standingOf } from '@/lib/communications/sender-standing';

export const dynamic = 'force-dynamic';

function unprocessable(message: string, details?: unknown) {
  return new ApiError(422, 'VALIDATION_ERROR', message, details);
}

function idempotencyConflict(triageId?: string) {
  return new ApiError(409, 'CONFLICT', 'This idempotency_key was already used for a different triage of this email', {
    reason: 'idempotency_conflict',
    ...(triageId ? { triage_id: triageId } : {}),
  });
}

/** The projects a triage names, project_ids and the older project_id together, once each, sorted. */
function namedProjects(body: TriageRequest): string[] {
  return [...new Set([...(body.project_ids ?? []), ...(body.project_id ? [body.project_id] : [])].map((id) => id.toLowerCase()))].sort();
}

/**
 * The same request, however its optional fields and links are spelled, hashes
 * the same; one project named either way hashes as the older project_id did,
 * so a retry across versions replays instead of conflicting.
 */
function requestHash(body: TriageRequest): string {
  const links = [...new Set(body.links.map((link) => `${link.task_id.toLowerCase()}:${link.relation}`))].sort();
  const projects = namedProjects(body);
  return createHash('sha256').update(JSON.stringify([
    body.outcome,
    body.urgent,
    body.summary,
    body.question_for_human ?? null,
    body.suggested_reply ?? null,
    projects.length <= 1 ? projects[0] ?? null : projects,
    links,
    body.thread_summary ?? null,
    // Only when given, so a retry from before categories hashes as it did.
    ...(body.category ? [body.category] : []),
    ...(body.questions?.length ? [body.questions] : []),
    ...(body.settles_earlier ? ['settles_earlier'] : []),
  ])).digest('hex');
}

interface Recorded {
  triage: { id: string; project_ids?: string[] };
  status: string;
  thread: { id: string; project_id: string | null; project_source: string | null; projects?: { project_id: string; source: string }[] };
  replayed: boolean;
}

/** The conversation as a triage response shows it: its strongest project and every project. */
async function conversationJson(supabase: SupabaseClient, conversationId: string): Promise<Recorded['thread']> {
  const { data, error } = await comms(supabase).rpc('conversation_projects_json', { p_conversation_id: conversationId });
  if (error) throw error;
  if (!data) throw notFound('Email');
  return data as Recorded['thread'];
}

/**
 * A retry of a key already used on this email: the first triage, unchanged.
 * A triage from before the email went back to New (sent back, or its question
 * answered) is not a retry of this request: its key is released and the
 * request is new work.
 */
async function priorTriage(supabase: SupabaseClient, message: AccessibleMessage, key: string, hash: string): Promise<Recorded | null> {
  const { data: prior, error } = await comms(supabase).from('triage').select('*')
    .eq('message_id', message.id).eq('idempotency_key', key).maybeSingle();
  if (error) throw error;
  if (!prior) return null;
  if (await requeuedSince(supabase, message.id, (prior as { created_at: string }).created_at)) {
    const { error: releaseError } = await comms(supabase).from('triage').update({ idempotency_key: null })
      .eq('id', (prior as { id: string }).id).eq('idempotency_key', key);
    if (releaseError) throw releaseError;
    return null;
  }
  const { request_hash: priorHash, ...triage } = prior as { id: string; request_hash: string | null };
  if (priorHash !== hash) throw idempotencyConflict(triage.id);
  return { triage, status: message.status, thread: await conversationJson(supabase, message.thread_id), replayed: true };
}

/**
 * The conversation moved on: a person replied from their own mail, or the
 * decision was made in the thread. What its earlier emails waited on closes,
 * questions and owed replies alike. Only a verified sender's email can say so,
 * and an untrusted earlier email stays for a person, so a spoofed "already
 * approved" closes nothing. Returns how many emails it closed; a retry finds none.
 */
async function settleEarlier(supabase: SupabaseClient, message: AccessibleMessage, memberId: string): Promise<number> {
  const { data, error } = await comms(supabase).from('messages')
    .select('id, status, auth, received_at, reviewed_at').eq('thread_id', message.thread_id).neq('status', 'receiving');
  if (error) throw error;
  const thread = (data ?? []) as { id: string; status: string; auth: { trust?: string } | null; received_at: string; reviewed_at: string | null }[];
  const current = thread.find((row) => row.id === message.id);
  if (!current || current.status === 'ignored' || current.auth?.trust !== 'trusted') return 0;
  const earlier = thread.filter((row) => Date.parse(row.received_at) < Date.parse(current.received_at) && row.auth?.trust !== 'untrusted');
  const asked = earlier.filter((row) => row.status === 'needs_human').map((row) => row.id);
  const unreviewed = earlier.filter((row) => (row.status === 'needs_human' || row.status === 'handled') && !row.reviewed_at).map((row) => row.id);
  if (asked.length > 0) {
    const { error: closeError } = await comms(supabase).from('messages').update({ status: 'handled' }).in('id', asked).eq('status', 'needs_human');
    if (closeError) throw closeError;
  }
  if (unreviewed.length > 0) {
    const { error: reviewError } = await comms(supabase).from('messages')
      .update({ reviewed_at: new Date().toISOString(), reviewed_by: memberId }).in('id', unreviewed).is('reviewed_at', null);
    if (reviewError) throw reviewError;
  }
  return new Set([...asked, ...unreviewed]).size;
}

/**
 * Outreach goes to Filtered unless a guardrail keeps it (outreach.ts): who
 * the sender is, an always rule, money or security, or a conversation we
 * are already in. Kept, it is triaged like any other email.
 */
async function filtersAsOutreach(
  supabase: SupabaseClient,
  message: AccessibleMessage,
  row: { topic: MailTopic | null; sort_action: SortAction | null },
  body: TriageRequest,
): Promise<boolean> {
  if (body.category !== 'outreach') return false;
  const [facts, ours, linked] = await Promise.all([
    messageFacts(supabase, message.id),
    comms(supabase).from('messages').select('id').eq('thread_id', message.thread_id).neq('id', message.id)
      .or('sender_member_id.not.is.null,kind.eq.team').limit(1),
    comms(supabase).from('task_links').select('message_id, message:messages!inner(thread_id)')
      .eq('message.thread_id', message.thread_id).limit(1),
  ]);
  if (ours.error) throw ours.error;
  if (linked.error) throw linked.error;
  return outreachPlacement({
    speaker: facts.speaker,
    sortAction: row.sort_action,
    topic: row.topic,
    ourSideWrote: (ours.data ?? []).length > 0,
    hasTasks: (linked.data ?? []).length > 0,
  }).filter;
}

/**
 * Records a triage (history is kept; the newest wins) and sets the email's
 * status: ignored (Filtered) when it is outreach no guardrail keeps;
 * needs_human when the outcome is needs_human, or the sender is suspicious
 * and it is not a notification left alone; otherwise handled.
 * A triage files the email on every project it names (project_ids, or the
 * older project_id) and on every linked task's project, each within the
 * email's project scope (pm.scope_source: the conversation's
 * projects, its project addresses, its sender's mappings, and any project
 * taking mail once a verified teammate, verified meeting notes or a person's
 * answer is behind it). The database refuses anything else and writes
 * nothing then (422 project_out_of_scope, with the scope). A project named
 * now must be active unless the conversation is already on it. It never
 * creates a contact or domain mapping. With an idempotency_key already used
 * on this email, the same body returns the first triage (200, nothing
 * recorded, no second activity) and a different body is 409. With
 * settles_earlier it also closes what the conversation's earlier emails
 * waited on (see settleEarlier). Nothing here sends email.
 */
export const POST = withApi<TriageRequest, { id: string }>(async ({ supabase, params, body, teamMemberId, apiKeyId, access }) => {
  const message = await loadTriageableMessage(supabase, teamMemberId, access, params.id);
  const key = body.idempotency_key ?? null;
  const hash = key ? requestHash(body) : null;
  if (key && hash) {
    const replay = await priorTriage(supabase, message, key, hash);
    // Settling runs again on a retry: the first try may have stopped between the two writes.
    if (replay) return success(body.settles_earlier ? { ...replay, settled_earlier: await settleEarlier(supabase, message, teamMemberId) } : replay);
  }

  const [{ data: row, error: rowError }, { data: filedRows, error: filedError }] = await Promise.all([
    comms(supabase).from('messages').select('auth, kind, topic, sort_action').eq('id', message.id).single(),
    comms(supabase).from('conversation_projects').select('project_id').eq('conversation_id', message.thread_id),
  ]);
  // Deleted while this request ran: the same 404 as an id that never existed.
  if (rowError) throw isGoneError(rowError) ? notFound('Email') : rowError;
  if (filedError) throw filedError;
  const filed = new Set(((filedRows ?? []) as { project_id: string }[]).map((r) => r.project_id));

  // Named projects: real, open to this key, active unless already filed.
  const named = namedProjects(body);
  if (named.length > 0) {
    const { data: projects, error } = await supabase.from('projects').select('id, status, archived_at').in('id', named).is('deleted_at', null);
    if (error) throw error;
    const byId = new Map(((projects ?? []) as { id: string; status: string; archived_at: string | null }[]).map((p) => [p.id, p]));
    for (const projectId of named) {
      const project = byId.get(projectId);
      // A project this key cannot open answers as one that does not exist.
      if (!project || !accessAllowsProject(access, projectId, 'api')) throw unprocessable('project_id does not name a project', { project_id: projectId });
      if (!filed.has(projectId) && (project.status !== 'active' || project.archived_at)) {
        throw unprocessable('This project is not active, so email cannot be filed to it. Choose an active project, or leave it out and flag it as needs_human.', {
          reason: 'project_inactive',
          project_id: projectId,
          status: project.status,
          archived: !!project.archived_at,
        });
      }
    }
  }

  // Links: real tasks, each on a project this key may open.
  const links = body.links ?? [];
  if (links.length > 0) {
    const taskIds = [...new Set(links.map((link) => link.task_id))];
    const { data: tasks, error } = await supabase.from('tasks').select('id, project_id, project:projects!inner(id)').in('id', taskIds).is('deleted_at', null).is('project.deleted_at', null);
    if (error) throw error;
    const byId = new Map(((tasks ?? []) as { id: string; project_id: string }[]).map((task) => [task.id, task]));
    for (const link of links) {
      const task = byId.get(link.task_id);
      // A task this key cannot open answers as one that does not exist: never its project.
      if (!task || !accessAllowsProject(access, task.project_id, 'api')) throw unprocessable('Each link must name an existing task', { task_id: link.task_id });
    }
  }

  // A suspicious sender is never acted on unchecked: a person's email, or
  // any email that touched a task, waits for a person. A suspicious
  // notification read and left alone does not. An unverified sender (nothing
  // proved either way) follows the outcome, as a verified one does.
  const suspicious = standingOf(row.auth).standing === 'suspicious';
  const machine = row.kind === 'notification' || row.kind === 'marketing';
  const status = await filtersAsOutreach(supabase, message, row as { topic: MailTopic | null; sort_action: SortAction | null }, body)
    ? 'ignored'
    : body.outcome === 'needs_human' || (suspicious && (!machine || links.length > 0)) ? 'needs_human' : 'handled';
  const { data, error } = await comms(supabase).rpc('record_triage', {
    p_message_id: message.id,
    p_member_id: teamMemberId,
    p_triage: {
      outcome: body.outcome,
      urgent: body.urgent,
      summary: body.summary,
      question_for_human: body.question_for_human ?? null,
      suggested_reply: body.suggested_reply ?? null,
      thread_summary: body.thread_summary ?? null,
      category: body.category ?? null,
      questions: body.questions?.length ? body.questions : null,
    },
    p_links: links,
    p_project_ids: named,
    p_status: status,
    p_idempotency_key: key,
    p_request_hash: hash,
  });
  if (error) {
    const text = error.message ?? '';
    if (text.includes('EMAIL_PROJECT_OUT_OF_SCOPE')) {
      const { data: scope } = await comms(supabase).rpc('message_scope', { p_message_id: message.id });
      throw unprocessable('This email may not touch that project: file it on a project in its scope, or flag it as needs_human and ask which project.', {
        reason: 'project_out_of_scope',
        project_id: (error as { details?: string }).details ?? null,
        project_scope: scope ?? null,
      });
    }
    if (text.includes('EMAIL_IDEMPOTENCY_CONFLICT')) throw idempotencyConflict();
    if (text.includes('EMAIL_LINK_TASK_NOT_FOUND')) throw unprocessable('Each link must name an existing task', { reason: 'reference_deleted' });
    if (isGoneError(error)) throw notFound('Email');
    // A linked task or a named project was deleted after the checks above.
    if (error.code === '23503') {
      throw unprocessable('A task or project named in this triage no longer exists', { reason: 'reference_deleted' });
    }
    throw error;
  }
  const settled = body.settles_earlier ? { settled_earlier: await settleEarlier(supabase, message, teamMemberId) } : {};
  const recorded = data as Recorded;
  // A concurrent retry of the same key recorded it first: nothing new happened.
  if (recorded.replayed) return success({ ...recorded, ...settled });

  if (access.role === 'agent') {
    const projectIds = recorded.triage.project_ids ?? [];
    const payload = { message_id: message.id, thread_id: message.thread_id, channel: message.channel === 'meeting' ? 'meeting' as const : 'email' as const, outcome: body.outcome, urgent: body.urgent, links: links.length };
    afterResponse('email.triaged activity', async () => {
      const { error: activityError } = await supabase.from('agent_activities').insert({
        agent_id: teamMemberId,
        // One project lands on that project's feed; several on none, listed in the metadata.
        project_id: projectIds.length === 1 ? projectIds[0] : projectIds.length === 0 ? recorded.thread.project_id : null,
        activity_type: 'email.triaged',
        title: formatEventTitle('email.triaged', payload),
        description: '',
        reference_type: null,
        reference_id: null,
        metadata: { ...payload, project_ids: projectIds },
      });
      if (activityError) throw activityError;
    });
  }
  // A personal inbox's audit line keeps ids and the outcome, never the summary or questions.
  await logInboxAudit(supabase, message.inbox_id, {
    method: 'POST',
    endpoint: `/api/v1/inbound-emails/${message.id}/triage`,
    entityType: 'email_triage',
    entityId: recorded.triage.id,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    afterSnapshot: recorded,
    statusCode: 201,
  }, { message_id: message.id, triage_id: recorded.triage.id, outcome: body.outcome, urgent: body.urgent, links: links.length, project_ids: recorded.triage.project_ids ?? [] });
  return created({ ...recorded, ...settled });
}, { schema: triageSchema, permission: 'inbound_email.triage' });
