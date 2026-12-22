import 'server-only';
import { z } from 'zod';
import { ACT_FOR_HEADER } from '@/lib/delegation';
import { invoiceDraftTarget } from '@/lib/invoice-draft-path';
import { invoiceRequestSchema } from '@/lib/schemas/assistant-invoice';
import { accessAllowsProject } from './access';
import { keyAssistantPolicy } from './assistant-access';
import { requirePrivateRequest, requireReceiptRequest } from './assistant-chat-source';
import { savedAssistantResult, uncertain } from './assistant-results';
import { sharePhotoPath, sharePhotoSchema } from './assistant-photo';
import { assistantRouteActions } from './assistant-routes';
import { AGENT_WRITE_ACTION, bodySha } from './autonomy';
import { badRequest, conflict, forbidden, notFound } from './errors';
import type { ApiContext } from './middleware';
import { apiRequestContext } from './request-context';
import { liveTaskIds } from './task-guards';

const missing = () => notFound('Assistant receipt');
const uuid = z.uuid().transform(id => id.toLowerCase());
const identifiers = z.object({ id: uuid, pending_write_id: uuid, request_id: uuid }).strict();

async function destination(ctx: ApiContext, taskId: string | undefined, projectId: string | undefined) {
  if (taskId) {
    const { data, error } = await ctx.supabase.from('tasks').select('project_id,parent_task_id')
      .eq('id', taskId).is('deleted_at', null).maybeSingle();
    if (error) throw error;
    if (!data || (data.parent_task_id && !(await liveTaskIds(ctx.supabase, [taskId])).has(taskId))) throw missing();
    projectId = data.project_id;
  }
  if (!projectId || !accessAllowsProject(ctx.access, projectId, 'api')) throw missing();
  const { data, error } = await ctx.supabase.from('projects').select('id').eq('id', projectId).is('deleted_at', null).maybeSingle();
  if (error) throw error;
  if (!data) throw missing();
  return projectId;
}

type History = { id: string; direction: string; is_request?: boolean };
type Reference = {
  id: string; pending_write_id: string; request_id: string;
  action: 'invoices.draft' | 'attach_chat_file'; project_id: string; task_id?: string;
};

/** Private lookup hints for a later turn. Only consider requests already in
 * this response's visible history. Never pass a body or infer a result here.
 * An unavailable hint must not interrupt ordinary chat or a claimed turn. */
export async function receiptReferences(ctx: ApiContext, current: string, history: History[]) {
  const { supabase: db, teamMemberId: agent, principalId: person } = ctx;
  if (!ctx.principalPersonal || !person || ctx.access.principal_id !== person
    || ctx.headers.has(ACT_FOR_HEADER) || apiRequestContext.getStore()?.actFor != null) return;
  const prior = history.filter(item => item.direction === 'inbound' && item.is_request !== false && item.id !== current)
    .slice(-20).map(item => item.id);
  if (!prior.length) return;
  const { data: writes, error } = await db.from('agent_pending_writes')
    .select('id,question_id,path,body,body_sha,risk_class')
    .eq('agent_id', agent).eq('api_key_id', ctx.apiKeyId).eq('principal_id', person)
    .eq('origin_personal', true).is('delegation_token_id', null).eq('method', 'POST')
    .in('body->>request_id', prior).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(5);
  if (error || !writes?.length) return;
  const [request, policy] = await Promise.all([
    requirePrivateRequest(db, agent, person, current),
    keyAssistantPolicy(db, ctx.access, {
      id: ctx.apiKeyId, scopes: ctx.scopes, readOnly: ctx.permissions === 'read_only',
    }, { checkInbox: false }),
  ]);
  const actions = policy.capabilities.actions;
  const invoices = actions.includes('invoices.draft') && actions.includes('invoices.read');
  const photos = ['files.read', 'files.upload', 'chat.attachments.read'].every(action => actions.includes(action));
  if (!invoices && !photos) return;
  const refs = await Promise.all(writes.map(async (write): Promise<Reference | null> => {
    const invoice = invoiceDraftTarget(write.path);
    if (!write.question_id || !prior.includes(write.body?.request_id) || write.body_sha !== bodySha(write.body)) return null;
    if (invoice ? !invoices || write.risk_class !== 4 || !invoiceRequestSchema(write.path).safeParse(write.body).success
      : !photos || !sharePhotoPath.test(write.path) || !sharePhotoSchema.safeParse(write.body).success) return null;
    const required = assistantRouteActions('POST', write.path, write.body);
    if (!required?.length || !required.every(id => actions.includes(id))) return null;
    const task = invoice ? undefined : write.body.task_id;
    const project = invoice ? invoice.project : write.body.proof?.project;
    if (!project || !accessAllowsProject(policy.person, project, 'app')) return null;
    const previous = await requireReceiptRequest(db, agent, person, write.body.request_id);
    if (Date.parse(previous.created_at) >= Date.parse(request.created_at)
      || previous.connection_id !== request.connection_id || previous.conversation_id !== request.conversation_id
      || previous.thread_id !== request.thread_id || previous.chat_conversation_id !== request.chat_conversation_id
      || previous.identity_id !== request.identity_id || previous.external_user_id !== request.external_user_id) return null;
    if (await destination(ctx, task, project) !== project) return null;
    return { id: write.question_id, request_id: previous.id, pending_write_id: write.id,
      action: invoice ? 'invoices.draft' : 'attach_chat_file', project_id: project, ...(task ? { task_id: task } : {}) };
  }).map(read => read.catch(() => null)));
  const visible = refs.filter(ref => ref !== null);
  return visible.length ? visible : undefined;
}

/** A decision, a successful HTTP response and the requested effect are
 * separate facts. Only an exact live receipt proves the effect. */
export async function assistantReceipt(ctx: ApiContext) {
  const { supabase: db, teamMemberId: agent, principalId: person, apiKeyId, searchParams } = ctx;
  if (!ctx.principalPersonal || !person || ctx.access.role !== 'agent' || ctx.access.principal_id !== person
    || ctx.headers.has(ACT_FOR_HEADER) || apiRequestContext.getStore()?.actFor != null) {
    throw forbidden('Only a personal assistant can check its own receipt directly.');
  }
  const parsed = identifiers.safeParse({
    id: ctx.params.id, request_id: searchParams.get('request_id'), pending_write_id: searchParams.get('pending_write_id'),
  });
  if (!parsed.success || searchParams.size !== 2) throw badRequest('Supply one approval id, request_id and pending_write_id.');
  const { id, pending_write_id: writeId, request_id: requestId } = parsed.data;
  // Anchor every lookup to this exact write, including which of the agent's keys made it.
  const { data: write, error } = await db.from('agent_pending_writes')
    .select('path,body,body_sha,status,risk_class,result,withdrawn_at')
    .eq('id', writeId).eq('question_id', id).eq('agent_id', agent).eq('api_key_id', apiKeyId)
    .eq('principal_id', person).eq('origin_personal', true).is('delegation_token_id', null)
    .eq('method', 'POST').eq('body->>request_id', requestId).maybeSingle();
  if (error) throw error;
  if (!write || write.body_sha !== bodySha(write.body)) throw missing();
  const invoice = invoiceDraftTarget(write.path);
  const share = sharePhotoPath.exec(write.path);
  if (invoice) {
    if (!uuid.safeParse(invoice.project).success || (invoice.invoice && !uuid.safeParse(invoice.invoice).success) || write.risk_class !== 4 || !invoiceRequestSchema(write.path).safeParse(write.body).success) throw missing();
  } else if (!share || !uuid.safeParse(share[1]).success
    || (write.body.task_id != null) === (write.body.project_id != null)
    || !uuid.safeParse(write.body.task_id ?? write.body.project_id).success) throw missing();

  const { data: question, error: decisionError } = await db.from('questions')
    .select('principal_id,status,expires_at,answer_choice,answered_by,decided_via,action,performs,performed')
    .eq('id', id).eq('kind', 'approval').eq('asked_by', agent).eq('asked_to', person)
    .is('asked_to_group', null).is('deleted_at', null).maybeSingle();
  if (decisionError) throw decisionError;
  // App-owned questions can lack a principal stamp. The write always needs one.
  if (!question || (question.principal_id && question.principal_id !== person)
    || question.performs?.on_choice !== 'approve'
    || ![question.action, question.performs].every(action => action?.type === AGENT_WRITE_ACTION
      && action.details?.pending_write_id === writeId && action.details.agent_id === agent
      && action.details.path === write.path && action.details.method === 'POST' && action.details.risk_class === write.risk_class)) throw missing();

  const policy = await keyAssistantPolicy(db, ctx.access, {
    id: apiKeyId, scopes: ctx.scopes, readOnly: ctx.permissions === 'read_only',
  }, { checkInbox: false });
  const required = assistantRouteActions('POST', write.path, write.body);
  if (!required?.length || ![...required, invoice ? 'invoices.read' : 'files.read']
    .every(action => policy.capabilities.actions.includes(action))) throw forbidden('Assistant access changed.');
  const taskId: string | undefined = invoice ? undefined : write.body.task_id?.toLowerCase();
  const projectId = await destination(ctx, taskId, invoice ? invoice.project : write.body.project_id?.toLowerCase());
  if (!accessAllowsProject(policy.person, projectId, 'app')) throw missing();
  await requireReceiptRequest(db, agent, person, requestId);

  const receipt = { ...parsed.data, action: invoice ? 'invoices.draft' : 'attach_chat_file' };
  if (question.status === 'answered' && (question.answered_by !== person || question.decided_via !== 'app')) throw missing();
  const performed = question.performed;
  if (performed && (performed.type !== AGENT_WRITE_ACTION || performed.by !== person
    || performed.result?.pending_write_id !== writeId || performed.status !== performed.result.outcome)) throw uncertain();

  // Before looking for a result: the same private request may since have saved
  // its corrected replacement, which is not this request's result.
  if (write.withdrawn_at && question.status === 'cancelled' && !performed) return { ...receipt, status: 'withdrawn' };

  const result = await savedAssistantResult(db, agent, person, writeId, write.path, write.body);
  if (!result) {
    if (question.status === 'open' && write.status === 'pending') {
      const expired = question.expires_at && Date.parse(question.expires_at) <= Date.now();
      return { ...receipt, status: expired ? 'expired' : 'pending' };
    }
    if (['cancelled', 'expired'].includes(question.status) && question.status === write.status) return { ...receipt, status: 'expired' };
    if (question.status !== 'answered') throw missing();
    if (question.answer_choice === 'reject' && write.status === 'declined') return { ...receipt, status: 'declined' };
    if (question.answer_choice !== 'approve') throw missing();
    if (write.status === 'failed' && (!performed || performed.status === 'failed')) return { ...receipt, status: 'failed' };
    if (!['pending', 'running'].includes(write.status) || performed) throw uncertain();
    return { ...receipt, status: 'pending' };
  }
  if (result.project_id !== projectId || ('task_id' in result ? result.task_id : undefined) !== taskId
    || (performed && performed.status !== 'done')) throw uncertain();
  // A crash can leave one or both status records absent after commit.
  // A contradictory record always wins over a claim of success.
  for (const stored of [write.result, performed?.result]) {
    if (!stored) continue;
    const data = stored.data;
    if (![200, 201].includes(stored.status) || data?.id !== result.id || data.status !== result.status
      || (data.project_id != null && data.project_id !== projectId)
      || (data.task_id != null && data.task_id !== taskId)) throw uncertain();
  }
  return { ...receipt, status: 'done', result };
}

/** Takes back the caller's own request while it still waits. The approval and
 * the held write close in one transaction (pm.withdraw_assistant_write). */
export async function withdrawAssistantRequest(ctx: ApiContext, writeId: string) {
  const { supabase: db, teamMemberId: agent, principalId: person, apiKeyId } = ctx;
  if (!ctx.principalPersonal || !person || ctx.access.role !== 'agent' || ctx.access.principal_id !== person
    || ctx.headers.has(ACT_FOR_HEADER) || apiRequestContext.getStore()?.actFor != null) {
    throw forbidden('Only a personal assistant can withdraw its own request directly.');
  }
  const id = uuid.safeParse(ctx.params.id);
  if (!id.success) throw badRequest('Use the approval_id of your request.');
  const { data, error } = await db.rpc('withdraw_assistant_write', {
    p_agent: agent, p_person: person, p_key: apiKeyId, p_question: id.data, p_write: writeId,
  });
  if (error) throw error;
  if (data === null) throw missing();
  if (data !== 'withdrawn') {
    throw conflict('This request was already decided or has ended, so it cannot be withdrawn. Check its receipt and tell the person.', { reason: 'request_closed' });
  }
  return { id: id.data, pending_write_id: writeId, status: 'withdrawn' as const };
}
