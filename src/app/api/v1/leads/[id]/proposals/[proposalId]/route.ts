import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { updateLeadProposalSchema } from '@/lib/schemas';
import { notFound } from '@/lib/api/errors';
import { logAudit } from '@/lib/api/audit';
import { trashForApi } from '@/lib/api/trash';

export const GET = withApi(async ({ supabase, params }) => {
  const { id, proposalId } = params;
  const { data, error } = await supabase
    .from('lead_proposals')
    .select('*')
    .eq('id', proposalId)
    .eq('lead_id', id)
    .is('deleted_at', null)
    .maybeSingle();

  if (error) throw error;
  if (!data) throw notFound('Proposal');
  return success(data);
}, { permission: 'leads.read' });

export const PATCH = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId, principalPersonal }) => {
  const { id, proposalId } = params;
  const { data: before } = await supabase.from('lead_proposals').select('*').eq('id', proposalId).eq('lead_id', id).is('deleted_at', null).maybeSingle();
  if (!before) throw notFound('Proposal');

  let update = supabase
    .from('lead_proposals')
    .update(body)
    .eq('id', proposalId)
    .eq('lead_id', id)
    .is('deleted_at', null);
  // The proposal may have been sent since approval or even since the read above.
  if (principalPersonal) update = update.eq('status', 'draft').is('sent_at', null);
  const { data, error } = await update.select().maybeSingle();

  if (error) throw error;
  if (!data) throw notFound('Proposal');
  logAudit(supabase, { method: 'PATCH', endpoint: `/api/v1/leads/${id}/proposals/${proposalId}`, entityType: 'lead_proposal', entityId: proposalId, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: data, statusCode: 200 });
  return success(data);
}, { schema: updateLeadProposalSchema, permission: 'leads.manage' });

export const DELETE = withApi(async ({ supabase, params, apiKeyId, teamMemberId }) => {
  const { id, proposalId } = params;
  const { data: before } = await supabase.from('lead_proposals').select('*').eq('id', proposalId).eq('lead_id', id).is('deleted_at', null).maybeSingle();
  if (!before) throw notFound('Proposal');

  await trashForApi(supabase, 'lead_proposals', proposalId, teamMemberId, 'Proposal');
  logAudit(supabase, { method: 'DELETE', endpoint: `/api/v1/leads/${id}/proposals/${proposalId}`, entityType: 'lead_proposal', entityId: proposalId, apiKeyId, teamMemberId, beforeSnapshot: before, statusCode: 200 });
  return success({ deleted: true });
}, { permission: 'leads.manage' });
