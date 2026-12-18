import type { SupabaseClient } from '@supabase/supabase-js';
import { badRequest, forbidden } from './errors';
import { assistantClientUpdate, assistantPortalUpdate } from '@/lib/schemas/assistant-delivery';

/** Validate the destination before asking and on execution. Never load portal credentials. */
export async function checkAssistantDelivery(db: SupabaseClient, path: string, body: unknown) {
  const route = /^\/api\/v1\/projects\/([^/]+)\/(client-notifications|portal\/updates)\/?$/.exec(path.split('?')[0]);
  if (!route) throw forbidden();
  const [, project, target] = route;
  if (target === 'portal/updates') {
    if (!assistantPortalUpdate.safeParse(body).success) throw badRequest('Use a plain text title and update without links.');
    const { data, error } = await db.from('portal_settings').select('id').eq('project_id', project)
      .eq('enabled', true).eq('show_updates', true).maybeSingle();
    if (error) throw error;
    if (!data) throw forbidden('Portal updates are unavailable for this project.');
    return;
  }
  const parsed = assistantClientUpdate.safeParse(body);
  if (!parsed.success) throw badRequest('Supply the primary contact ID, their email and a plain text summary without links.');
  const { data, error } = await db.from('project_contacts').select('contact_id, contact:contacts!inner(email)')
    .eq('project_id', project).eq('is_primary_client', true).is('contact.deleted_at', null).limit(2);
  if (error) throw error;
  const client = data?.length === 1 ? data[0] : null;
  const contact = client?.contact as unknown as { email: string } | null;
  if (!client || client.contact_id !== parsed.data.contact_id || contact?.email !== parsed.data.recipient) {
    throw forbidden('The recipient must match the current primary client for this project.');
  }
}

/** Old queued writes without the full delivery review cannot authorize sending. */
export async function approvedDelivery(db: SupabaseClient, agentId: string, personId: string | null, writeId?: string) {
  if (!writeId || !personId) throw forbidden('An in-app review is required.');
  const { data: write, error } = await db.from('agent_pending_writes').select('question_id')
    .eq('id', writeId).eq('agent_id', agentId).eq('principal_id', personId).eq('status', 'running').maybeSingle();
  if (error) throw error;
  if (!write?.question_id) throw forbidden('The approval is no longer active.');
  const { data: question, error: decisionError } = await db.from('questions').select('action')
    .eq('id', write.question_id).eq('asked_by', agentId).eq('answered_by', personId)
    .eq('kind', 'approval').eq('status', 'answered').eq('answer_choice', 'approve').eq('decided_via', 'app')
    .is('deleted_at', null).maybeSingle();
  if (decisionError) throw decisionError;
  if (question?.action?.type !== 'agent.write' || question.action.details?.personal_delivery !== true
    || question.action.details.pending_write_id !== writeId) throw forbidden('A current in-app delivery review is required.');
  return writeId;
}
