import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { assertPersonCaller } from '@/lib/api/people-only';
import { assistantRequestView, requestAssistant } from '@/lib/api/assistant-setup';

export const dynamic = 'force-dynamic';

/**
 * Where the key's person's ask for an assistant stands, as AI > Your
 * assistant shows it: state none, pending, declined or unavailable, at, and
 * reason (has_assistant, assistants_off, owner, no_owner, agents_off, guest).
 *
 * Permission: tasks.read, on a person's own key.
 */
export const GET = withApi(async ({ supabase, access, teamMemberId }) => {
  assertPersonCaller(access);
  return success(await assistantRequestView(supabase, teamMemberId, access));
}, { permission: 'tasks.read' });

/**
 * Asks every active Owner for the person's own assistant: each gets an
 * approval (action assistant.create) in Needs you, and approving gives it.
 * Asking again while an ask is open changes nothing (created false). 409
 * has_assistant, owner (an Owner makes their own), no_owner; 423
 * assistants_off; 403 guest. Answers the ask's view with created.
 *
 * Permission: tasks.manage_assigned, on a person's own key.
 */
export const POST = withApi(async ({ supabase, access, teamMemberId, apiKeyId }) => {
  assertPersonCaller(access);
  const result = await requestAssistant(supabase, teamMemberId, access);
  logAudit(supabase, { method: 'POST', endpoint: '/api/v1/me/assistant/request', entityType: 'team_member', entityId: teamMemberId, apiKeyId, teamMemberId, requestBody: {}, afterSnapshot: result, statusCode: 200 });
  return success(result);
}, { permission: 'tasks.manage_assigned' });
