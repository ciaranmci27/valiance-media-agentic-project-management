import { z } from 'zod';
import { withApi } from '@/lib/api/middleware';
import { success } from '@/lib/api/response';
import { instanceIdSchema } from '@/lib/agent-runs';
import { chatLeaseAgent } from '@/lib/chat/claim-routes';
import { sendChatTyping } from '@/lib/chat/working';

const chatTypingSchema = z.object({
  /** The worker doing the work; left out, the agent itself. */
  instance_id: instanceIdSchema.optional(),
  /** A host key (agents.host) only: the agent it acts for, one it serves. */
  agent_id: z.uuid('agent_id must be an agent id').optional(),
}).strict();
type ChatTypingInput = z.infer<typeof chatTypingSchema>;

/**
 * Shows the person "typing..." once in a conversation with a request routed
 * to the calling agent: Telegram for about 5 seconds, Discord about 10. The
 * worker repeats it every repeat_after_seconds while it works. At most one
 * per conversation every 3 seconds goes out: a call sooner answers 200 sent
 * false, reason rate_limited. Slack cannot show typing (sent false,
 * not_supported; its request gets a reaction on claim instead).
 * 404 for a conversation with nothing routed to you; 409 message_done when
 * every request there is answered or handled, claimed_by_other while
 * another agent or worker leases it, connection_off.
 * A host key (agents.host) sends agent_id, for an agent the key serves.
 *
 * Permission: notifications.manage_own (an agent's own key) or agents.host (a
 * host key), with the AI agents module on, as for claims. Not written to the audit log.
 */
export const POST = withApi<ChatTypingInput, { id: string }>(async (ctx) => {
  const input = ctx.body ?? {};
  const agentId = await chatLeaseAgent(ctx, input.agent_id);
  return success(await sendChatTyping(ctx.supabase, agentId, ctx.params.id, input.instance_id ?? null));
}, { schema: chatTypingSchema, optionalBody: true, permission: ['notifications.manage_own', 'agents.host'] });
