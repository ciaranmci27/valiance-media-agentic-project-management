import { withApi } from '@/lib/api/middleware';
import { created, success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { createDelayReason, listDelayReasons } from '@/lib/api/task-delays';
import { createDelayReasonSchema, type CreateDelayReasonInput } from '@/lib/task-delays';

/** The reasons people pick from when work is late, in their order (archived ones last), and how the workspace asks. Permission: any of the four below. */
export const GET = withApi(async ({ supabase, teamMemberId, access, scopes }) =>
  success(await listDelayReasons(supabase, { memberId: teamMemberId, access, scopes })),
{ permission: ['tasks.manage_assigned', 'tasks.manage_all', 'delays.view', 'templates.manage'] });

/** Adds a reason to the list. Permission: templates.manage. */
export const POST = withApi<CreateDelayReasonInput>(async ({ supabase, body, teamMemberId, access, scopes, apiKeyId }) => {
  const reason = await createDelayReason(supabase, { memberId: teamMemberId, access, scopes }, body);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/delay-reasons', entityType: 'delay_reason', entityId: reason.id, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: reason, statusCode: 201 });
  return created(reason);
}, { schema: createDelayReasonSchema, permission: 'templates.manage' });
