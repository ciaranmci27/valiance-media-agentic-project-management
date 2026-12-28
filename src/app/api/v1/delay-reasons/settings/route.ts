import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { updateDelaySettings } from '@/lib/api/task-delays';
import { delaySettingsSchema, type DelaySettingsInput } from '@/lib/task-delays';

/** How the workspace asks about delays: whether a reason or details are required, and when the work's owner is told. Permission: templates.manage. */
export const PATCH = withApi<DelaySettingsInput>(async ({ supabase, body, teamMemberId, access, scopes, apiKeyId }) => {
  const settings = await updateDelaySettings(supabase, { memberId: teamMemberId, access, scopes }, body);
  logAudit(supabase, { method: 'PATCH', endpoint: '/api/v1/delay-reasons/settings', entityType: 'business_settings', apiKeyId, teamMemberId, requestBody: body, afterSnapshot: settings, statusCode: 200 });
  return success(settings);
}, { schema: delaySettingsSchema, permission: 'templates.manage' });
