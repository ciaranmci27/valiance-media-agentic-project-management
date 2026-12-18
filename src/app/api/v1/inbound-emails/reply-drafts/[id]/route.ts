import { draftOnly } from '@/lib/communications/assistant-drafts';
import { assertAssistantThread } from '@/lib/communications/assistant-mail';
import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { requireAssistantSwitch } from '@/lib/api/assistant';
import { success } from '@/lib/api/response';
import { ApiError, notFound } from '@/lib/api/errors';
import { logInboxAudit } from '@/lib/communications/inbox-audit';
import { assertUuid, inboxTriageDenied, memberInboxIds, memberTriageInboxIds } from '@/lib/communications/agent-access';
import { DRAFT_COLUMNS, notifyDraftReady } from '@/lib/communications/inbox-drafts';
import { comms } from '@/lib/communications/db';

export const dynamic = 'force-dynamic';

const draftResultSchema = z.object({
  body: z.string().trim().min(1).max(20_000).optional(),
  failure: z.string().trim().min(1).max(500).optional(),
}).strict().refine((value) => (value.body === undefined) !== (value.failure === undefined), { message: 'Send the draft as body, or why there is none as failure' });
type DraftResult = z.infer<typeof draftResultSchema>;

/**
 * The agent answers a draft request: the reply text (body), or why it could
 * not write one (failure). Only a waiting request takes an answer (409
 * otherwise). The person copies the draft into their own mail; nothing is
 * sent. A written draft notifies the inbox's primary handler when a person,
 * else its decision recipient, else the Owners.
 */
export const PUT = withApi<DraftResult, { id: string }>(async ({ supabase, params, body, teamMemberId, apiKeyId, access, assistantActions }) => {
  const id = assertUuid(params.id, 'id');
  // A personal assistant whose person turned off "Draft replies" writes none.
  await requireAssistantSwitch(supabase, teamMemberId, access, 'draft_replies');
  const { data: draft, error } = await comms(supabase).from('reply_drafts').select(DRAFT_COLUMNS).eq('id', id).maybeSingle();
  if (error) throw error;
  const limited = draftOnly(assistantActions);
  if (limited && (!access.principal_id || draft?.status !== 'requested' || draft.requested_by !== access.principal_id)) throw notFound('Reply draft');
  const { data: message, error: messageError } = draft
    ? await comms(supabase).from('messages').select('inbox_id, thread_id, status').eq('id', draft.message_id).maybeSingle()
    : { data: null, error: null };
  if (messageError) throw messageError;
  // A draft in an inbox the key cannot read is 404, like one that does not exist.
  const granted = await memberInboxIds(supabase, teamMemberId, access);
  if (!draft || !message || !granted.includes(message.inbox_id)) throw notFound('Reply draft');
  if (limited && (message.thread_id !== draft.thread_id || message.status === 'receiving')) throw notFound('Reply draft');
  await assertAssistantThread(supabase, access, draft.thread_id);
  // Answering a draft acts on the inbox: read only under the Owners switch, or without triage on someone else's personal inbox.
  if (!(await memberTriageInboxIds(supabase, teamMemberId, access)).includes(message.inbox_id)) throw inboxTriageDenied();
  if (draft.status !== 'requested') {
    throw new ApiError(409, 'CONFLICT', 'This draft request is already answered', { reason: 'draft_answered', status: draft.status });
  }
  const { data: updated, error: updateError } = await comms(supabase).from('reply_drafts').update({
    status: body.body !== undefined ? 'ready' : 'failed',
    body: body.body ?? null,
    failure: body.failure ?? null,
    drafted_by: teamMemberId,
    completed_at: new Date().toISOString(),
  }).eq('id', id).eq('status', 'requested').select(DRAFT_COLUMNS).maybeSingle();
  if (updateError) throw updateError;
  if (!updated) throw new ApiError(409, 'CONFLICT', 'This draft request is already answered', { reason: 'draft_answered' });
  // A written draft rings whoever copies and sends it (inbox-drafts.ts); a failed bell never undoes the draft.
  if (body.body !== undefined) {
    await notifyDraftReady(supabase, draft, message.inbox_id, teamMemberId).catch((notifyError) => {
      console.error(`[inbox] reply draft ${id}: the ready notice failed:`, notifyError);
    });
  }
  // A personal inbox's audit line keeps ids and the outcome, never the draft.
  await logInboxAudit(supabase, message.inbox_id, {
    method: 'PUT',
    endpoint: `/api/v1/inbound-emails/reply-drafts/${id}`,
    entityType: 'email_reply_draft',
    entityId: id,
    apiKeyId,
    teamMemberId,
    requestBody: body,
    afterSnapshot: updated,
    statusCode: 200,
  }, { draft_id: id, message_id: draft.message_id, status: (updated as { status?: string } | null)?.status ?? null });
  return success(limited ? { id, status: updated.status } : updated);
}, { schema: draftResultSchema, permission: 'inbound_email.triage' });
