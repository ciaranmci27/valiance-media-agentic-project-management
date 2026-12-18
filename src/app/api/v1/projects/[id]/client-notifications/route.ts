import { z } from 'zod';
import { approvedDelivery } from '@/lib/api/assistant-delivery';
import { badRequest } from '@/lib/api/errors';
import { assistantClientUpdate } from '@/lib/schemas/assistant-delivery';
import { sendAssistantClientUpdate } from '@/lib/email/assistant-client-update';
import { withApi } from '@/lib/api/middleware';
import { success, errorResponse } from '@/lib/api/response';
import { sendPortalWelcome, sendProjectSummary } from '@/lib/email/client-notifications';
import { logAudit } from '@/lib/api/audit';

const schema = z.object({
  ...assistantClientUpdate.omit({ type: true }).partial().shape,
  type: z.enum(['portal_welcome', 'project_summary']),
});

export const dynamic = 'force-dynamic';

export const POST = withApi(async ({ supabase, params, body, apiKeyId, teamMemberId, principalPersonal, principalId, approvedWriteId }) => {
  const { id } = params;
  const { type } = body;

  let result: { success: boolean; error?: string };

  if (principalPersonal) {
    const writeId = await approvedDelivery(supabase, teamMemberId, principalId, approvedWriteId);
    await sendAssistantClientUpdate(supabase, id, teamMemberId, writeId, assistantClientUpdate.parse(body));
    result = { success: true };
  } else if (body.summary !== undefined || body.contact_id !== undefined || body.recipient !== undefined) {
    throw badRequest('The reviewed summary fields are only available to personal assistants.');
  } else if (type === 'portal_welcome') {
    result = await sendPortalWelcome(id);
  } else {
    result = await sendProjectSummary(id);
  }

  if (!result.success) {
    return errorResponse(400, 'SEND_FAILED', result.error || 'Failed to send notification');
  }

  logAudit(supabase, {
    method: 'POST',
    endpoint: `/api/v1/projects/${id}/client-notifications`,
    entityType: 'client_communication',
    entityId: id,
    apiKeyId,
    teamMemberId,
    requestBody: { type },
    statusCode: 200,
  });

  return success({ sent: true, type });
}, { schema, permission: 'communications.manage' });
