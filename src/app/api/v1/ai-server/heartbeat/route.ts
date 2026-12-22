import { acceptAgentBeats } from '@/lib/api/heartbeat-batch';
import { withApi } from '@/lib/api/middleware';
import { currentVersion } from '@/lib/updates/config';
import { success } from '@/lib/api/response';
import { aiServerHeartbeatSchema, recordAiServerHeartbeat, type AiServerHeartbeatInput } from '@/lib/api/ai-server';

/**
 * The AI server reports its health, about once a minute: { version,
 * provider, provider_ready, feed_connected, agents_hosted, chat_workers,
 * errors?, model?, model_hold?, capacity?, update_state? }. The last one is kept per key; the AI
 * server card's live check reads it (GET /api/v1/ai-server/status). A new
 * model, or a new hold on a newer one, is told to the workspace Owners once. An agent can include its
 * health with a receipt from its own POST /api/v1/agents/heartbeat.
 *
 * Permission: agents.host, on the AI server key only (403 ai_server_key_only).
 */
export const POST = withApi<AiServerHeartbeatInput>(async ({ supabase, body, access, scopes, apiKeyId, teamMemberId }) => {
  const beat = await recordAiServerHeartbeat(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, body);
  // Only advertise the version serving this workspace, never a staged release.
  const report = { ...beat, app_version: currentVersion(), linked_updates: true };
  if (!body.agent_beats) return success(report);
  const accepted = body.instance_id && body.instance_id === beat.instance_id
    ? await acceptAgentBeats(supabase, apiKeyId, body.instance_id, body.agent_beats).catch(() => [])
    : [];
  return success({ ...report, accepted_beats: accepted });
}, { schema: aiServerHeartbeatSchema, permission: 'agents.host' });
