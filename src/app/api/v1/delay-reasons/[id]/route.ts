import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { updateDelayReason } from '@/lib/api/task-delays';
import { updateDelayReasonSchema, type UpdateDelayReasonInput } from '@/lib/task-delays';

/** Renames, moves, archives or brings back a reason. Delays keep the reason they were given. Permission: templates.manage. */
export const PATCH = withApi<UpdateDelayReasonInput, { id: string }>(async ({ supabase, params, body, teamMemberId, access, scopes, apiKeyId }) => {
  const reason = await updateDelayReason(supabase, { memberId: teamMemberId, access, scopes }, params.id, body);
  logAudit(supabase, { method: 'PATCH', endpoint: `/api/v1/delay-reasons/${params.id}`, entityType: 'delay_reason', entityId: reason.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: reason, statusCode: 200 });
  return success(reason);
}, { schema: updateDelayReasonSchema, permission: 'templates.manage' });
