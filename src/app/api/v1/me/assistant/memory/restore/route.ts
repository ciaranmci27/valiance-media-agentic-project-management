import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { restoreMemory } from '@/lib/api/assistant-setup';
import { restoreMemorySchema, type RestoreMemory } from '@/lib/assistant-setup';

export const dynamic = 'force-dynamic';

/**
 * Brings forgotten memories back (the Undo of forget), within 24 hours.
 * Only the person's own. Answers { restored }.
 *
 * Permission: context.memory, on a person's own key.
 */
export const POST = withApi<RestoreMemory>(async ({ supabase, body, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  const result = await restoreMemory(supabase, teamMemberId, access, body.entry_ids);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/me/assistant/memory/restore', entityType: 'project_context', entityId: teamMemberId, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: result, statusCode: 200 });
  return success(result);
}, { schema: restoreMemorySchema, permission: 'context.memory' });
