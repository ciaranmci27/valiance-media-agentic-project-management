import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { convertLeadSchema } from '@/lib/schemas';
import { convertLeadById, type ConvertLeadInput } from '@/lib/api/lead-convert';
import { logAudit } from '@/lib/api/audit';

export const POST = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId }) => {
  const { id } = params as { id: string };
  // The one convert (lib/api/lead-convert.ts), also behind the app's session route.
  const { before, ...result } = await convertLeadById(supabase, id, body as ConvertLeadInput, null);

  logAudit(supabase, { method: 'POST', endpoint: `/api/v1/leads/${id}/convert`, entityType: 'lead', entityId: id, apiKeyId, teamMemberId, requestBody: body, beforeSnapshot: before, afterSnapshot: result, statusCode: 200 });

  return success({
    lead: result.lead,
    project: result.project,
    contact: result.contact,
    project_contact: result.projectContact,
  });
}, { schema: convertLeadSchema, permission: 'leads.manage' });
