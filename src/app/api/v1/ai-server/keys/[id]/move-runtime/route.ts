import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { moveAiServerRuntime } from '@/lib/api/ai-server';

/**
 * Move to this server: one live runtime runs on an AI server key, and a
 * second one is refused (409 runtime_already_connected). An Owner accepts
 * the refused one here, so it takes over at its next beat and the other is
 * refused instead. 409 no_other_runtime when none is waiting. Answers the
 * key's heartbeat with its new instance_id. MCP: move_ai_server_runtime.
 *
 * Permission: api_keys.manage_all, an Owner's key (403 owner_only).
 */
export const POST = withApi<unknown, { id: string }>(async ({ supabase, access, teamMemberId, params }) =>
  success(await moveAiServerRuntime(supabase, access, teamMemberId, params.id)), { permission: 'api_keys.manage_all', optionalBody: true });
