import { NextResponse } from 'next/server';
import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { collectAiServerAgentKey } from '@/lib/api/ai-server';
import { ROTATION_OVERLAP_MAX_HOURS } from '@/lib/api/key-rotate';

const rotateSchema = z.object({
  /** Hours the old key keeps working: default 24, 0 ends it at once, at most 168. */
  overlap_hours: z.number().min(0).max(ROTATION_OVERLAP_MAX_HOURS).optional(),
}).strict();

/**
 * The AI server replaces an agent's newest live key, any time before it
 * expires: a new key with the same scopes, and the old one keeps working
 * overlap_hours more (default 24; 0 revokes it at once). 409 no_key when it
 * has none (collect one first). The same as POST
 * /api/v1/ai-server/agents/{id}/key with rotate: true. Answers { key,
 * secret, left_out: [], replaced_key_id, old_key_expires_at }.
 *
 * Permission: assistants.provision, on the AI server key only (403
 * ai_server_key_only), with the AI agents module on.
 */
export const POST = withApi<z.infer<typeof rotateSchema>, { id: string }>(async ({ supabase, params, body, access, scopes, apiKeyId, teamMemberId, headers }) => {
  const made = await collectAiServerAgentKey(supabase, { memberId: teamMemberId, access, scopes, apiKeyId }, params.id, { rotate: true, overlap_hours: body?.overlap_hours }, headers.get('x-runtime-instance'));
  return NextResponse.json({ success: true, data: made }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
}, { schema: rotateSchema, optionalBody: true, permission: 'assistants.provision', returnsSecret: true });
