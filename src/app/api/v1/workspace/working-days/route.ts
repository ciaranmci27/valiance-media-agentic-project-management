import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { assertOwnerCaller, assertPersonCaller } from '@/lib/api/people-only';
import { success } from '@/lib/api/response';
import { readWorkspaceDays, saveWorkspaceDays } from '@/lib/api/working-days';
import { auditSettingsForKey } from '@/lib/api/workspace-settings';
import { workspaceDaysSchema } from '@/lib/working-days';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ calendar: workspaceDaysSchema.nullable() }).strict();

/**
 * Settings > Workspace > Working days over the API. GET (any key that reads
 * projects): { ready, calendar: { weekdays, holidays, day_off } | null }. PUT
 * { calendar } replaces it: an Owner's own key or connected AI tool that carries settings.manage, never an agent's.
 */
export const GET = withApi(async ({ supabase }) => success(await readWorkspaceDays(supabase)), { permission: 'projects.read' });

export const PUT = withApi<z.output<typeof bodySchema>>(async ({ supabase, access, body, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  assertOwnerCaller(access, 'changes the working days');
  const before = await readWorkspaceDays(supabase);
  const after = await saveWorkspaceDays(supabase, body.calendar);
  auditSettingsForKey(supabase, '/api/v1/workspace/working-days', { apiKeyId, teamMemberId }, JSON.stringify(before) === JSON.stringify(after) ? null : {
    method: 'PUT', entity_type: 'business_settings', request_body: body,
    before_snapshot: { working_calendar: before.calendar }, after_snapshot: { working_calendar: after.calendar },
  });
  return success(after);
}, { permission: 'settings.manage', schema: bodySchema });
