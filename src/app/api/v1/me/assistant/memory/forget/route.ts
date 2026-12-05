import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { forgetMemory } from '@/lib/api/assistant-setup';
import { forgetMemorySchema, type ForgetMemory } from '@/lib/assistant-setup';

export const dynamic = 'force-dynamic';

/**
 * Forgets the person's own memories: entry_ids (up to 500), or all true for
 * every one. Ids that are not theirs are skipped. Forgotten notes leave the
 * assistant's context at once and are deleted for good after 24 hours;
 * until then POST /api/v1/me/assistant/memory/restore brings them back.
 * Answers { forgotten }.
 *
 * Permission: context.memory, on a person's own key.
 */
export const POST = withApi<ForgetMemory>(async ({ supabase, body, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  const result = await forgetMemory(supabase, teamMemberId, access, body);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/me/assistant/memory/forget', entityType: 'project_context', entityId: teamMemberId, apiKeyId, teamMemberId, requestBody: body, afterSnapshot: result, statusCode: 200 });
  return success(result);
}, { schema: forgetMemorySchema, permission: 'context.memory' });
