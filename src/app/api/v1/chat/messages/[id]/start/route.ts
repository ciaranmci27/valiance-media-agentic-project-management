import { withApi } from '@/lib/api/middleware';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { success } from '@/lib/api/response';
import { receiptReferences } from '@/lib/api/assistant-receipts';
import { chatStartSchema, startChatMessage, type ChatStartInput } from '@/lib/chat/stream';

export const dynamic = 'force-dynamic';

/**
 * Starts answering a chat request routed to the calling agent, in one call:
 * claims it for the worker (instance; the message and its conversation, the
 * same lease rules as /claim: 409 claimed_by_other, message_done), and
 * answers its status, the conversation (as GET /api/v1/chat/conversations/{id}),
 * the act-for pass for a company agent answering a person (as POST
 * /api/v1/delegations mints; null otherwise, with act_for_error when it
 * cannot), attempt, and stream: whether progress posts are taken (in-app
 * chat over Realtime; Telegram, Slack and Discord as one message edited in
 * place when stream_modes includes "edit" and the agent's stream_replies is
 * on, answering stream_mode "edit", edit_every_ms and first_hold_ms; never
 * for a reply that would be held or refused; stream_reason says why not). 409
 * message_stopped when the person stopped it (it is marked handled).
 * The answer holds the pass, shown once: never cached, no Idempotency-Key.
 *
 * Permission: notifications.manage_own, with the AI agents module on. Agents only.
 */
export const POST = withApi<ChatStartInput, { id: string }>(async ctx => {
  const { supabase, params, body, access, teamMemberId, principalId, apiKeyId, scopes } = ctx;
  requireAgentsEnabled(access);
  const started = await startChatMessage(supabase, { memberId: teamMemberId, access, principalId, keyId: apiKeyId, scopes }, params.id, body);
  const assistant_receipts = await receiptReferences(ctx, params.id, started.conversation?.messages ?? []).catch(() => undefined);
  const response = success(started.message
    ? { ...started, message: { ...started.message, assistant_receipts } }
    : { ...started, assistant_receipts });
  response.headers.set('Cache-Control', 'no-store');
  return response;
}, { schema: chatStartSchema, permission: 'notifications.manage_own', returnsSecret: true });
