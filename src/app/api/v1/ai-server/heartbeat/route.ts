import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { aiServerHeartbeatSchema, recordAiServerHeartbeat, type AiServerHeartbeatInput } from '@/lib/api/ai-server';

/**
 * The AI server reports its health, about once a minute: { version,
 * provider, provider_ready, feed_connected, agents_hosted, chat_workers,
 * errors?, model?, model_hold? }. The last one is kept per key; the AI
 * server card's live check reads it (GET /api/v1/ai-server/status). A new
 * model, or a new hold on a newer one, is told to the workspace Owners once. Each agent's own health stays on
 * POST /api/v1/agents/heartbeat with its own key.
 *
 * Permission: agents.host, on the AI server key only (403 ai_server_key_only).
 */
export const POST = withApi<AiServerHeartbeatInput>(async ({ supabase, body, access, scopes, apiKeyId, teamMemberId }) =>
  success(await recordAiServerHeartbeat(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, body)), { schema: aiServerHeartbeatSchema, permission: 'agents.host' });
