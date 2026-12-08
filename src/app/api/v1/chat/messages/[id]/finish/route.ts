import type { NextRequest } from 'next/server';
import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { logAudit } from '@/lib/api/audit';
import { success } from '@/lib/api/response';
import { chatFinishSchema, finishChatMessage, finishHeld, type ChatFinishInput } from '@/lib/chat/stream';

export const dynamic = 'force-dynamic';

/**
 * Finishes answering a chat request: the reply, with exactly /reply's rules,
 * gates and holds (X-Act-For for a company request from a person, 409
 * not_a_request, claimed_by_other, 502 provider_refused, 202 when an
 * approval holds it), with steps (the newest 30 kept) and worked_ms stored
 * on the reply, the worker's lease let go, and open screens told to show
 * the saved reply. outcome failed without text posts nothing and marks the
 * request handled. Usage is reported with POST /api/v1/agents/usage, as
 * before. Answers /reply's fields plus steps_saved and released. A reply
 * streamed into a chat app (stream_mode edit) edits its draft to the final
 * text; when an approval holds it (202), the draft is removed.
 *
 * Permission: notifications.manage_own, with the AI agents module on. Agents only.
 */
const handled = withApi<ChatFinishInput, { id: string }>(async ({ supabase, params, body, access, teamMemberId, principalId, apiKeyId }) => {
  requireAgentsEnabled(access);
  const done = await finishChatMessage(supabase, { memberId: teamMemberId, access, principalId }, params.id, body);
  logAudit(supabase, {
    method: 'POST', endpoint: `/api/v1/chat/messages/${params.id}/finish`, entityType: 'chat_message', entityId: done.id, apiKeyId, teamMemberId,
    requestBody: { reply_to: params.id, characters: body.text?.length ?? 0, steps: body.steps?.length ?? 0, worked_ms: body.worked_ms ?? null, outcome: body.outcome ?? 'answered' }, statusCode: body.text ? 201 : 200,
  });
  return success(done, body.text ? 201 : 200);
}, { schema: chatFinishSchema, permission: 'notifications.manage_own' });

export async function POST(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const response = await handled(request, context);
  // An approval held the reply before it ran (withApi): a streamed draft must not stay showing.
  if (response.status === 202) {
    const held = await response.clone().json().catch(() => null) as { data?: { agent_id?: unknown } } | null;
    const { id } = await context.params;
    if (typeof held?.data?.agent_id === 'string') finishHeld(held.data.agent_id, id);
  }
  return response;
}
