import { NextResponse } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { aiServerKeySchema, collectAiServerAgentKey, type AiServerKeyInput } from '@/lib/api/ai-server';

/**
 * The AI server collects an agent's key, once (409 key_exists while it has
 * a live one), or rotates its newest live key with rotate: true (409 no_key
 * when it has none). An assistant follows POST /api/v1/assistants/{id}/key's
 * rules; a company agent must be set to run on the AI server (else 404),
 * active (422 agent_suspended) and not retired (422 agent_retired). The key
 * carries the agent's scopes narrowed to what it holds and the AI server key
 * carries (left_out names the rest), and records the AI server key, so
 * revoking that revokes it. The secret is in this answer only; the
 * Idempotency-Key header is refused. Answers { key, secret, left_out }, or
 * on rotate { key, secret, replaced_key_id, old_key_expires_at }.
 *
 * Permission: assistants.provision, on the AI server key only (403
 * ai_server_key_only), with the AI agents module on.
 */
export const POST = withApi<AiServerKeyInput, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId, headers }) => {
  const made = await collectAiServerAgentKey(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, params.id, body ?? {}, headers.get('x-runtime-instance'));
  return NextResponse.json({ success: true, data: made }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}, { schema: aiServerKeySchema, optionalBody: true, permission: 'assistants.provision', returnsSecret: true });
