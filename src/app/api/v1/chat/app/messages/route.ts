import { withApi } from '@/lib/api/middleware';
import { created } from '@/lib/api/response';
import { logAudit } from '@/lib/api/audit';
import { requireAgentsEnabled } from '@/lib/api/agents';
import { assertPersonCaller } from '@/lib/api/people-only';
import { forbidden } from '@/lib/api/errors';
import { currentConnection } from '@/lib/api/request-context';
import { sendAppMessage } from '@/lib/chat/app';
import { appChatSendSchema, type AppChatSendInput } from '@/lib/chat/app-chat';

export const dynamic = 'force-dynamic';

/**
 * A person writes to an agent from the app (in-app chat): their own
 * assistant, or a company agent they may reach (it may act for people, and
 * its audience, orchestrator and ask-first rules let them). The agent hears
 * it as any chat message (chat.message on its event feed and webhook,
 * provider app), claims it, shows it is working and answers with
 * POST /api/v1/chat/messages/{id}/reply. context (task_id, project_id or
 * conversation_id, an Inbox conversation, one the person can open) says what it is about; refs (at most 5 tasks, projects,
 * sections or people they can open) what it points at; quotes (at most 5
 * parts of messages in this conversation, or of emails they read (source
 * inbox), each with the reply tied to it;
 * 422 quote_not_found for one that is not) what it quotes, and text is then
 * the general message (quote_of, deprecated: one whole message). client_id makes a retry the
 * same message. Answers 201 { message, delivery (sent, held, awaiting_approval,
 * not_sent), notice }. 404 for an agent that is not yours to write to; 403
 * agent_cannot_act_for, agent_suspended; an agent's key is refused (403
 * people_only): an agent never writes as a person. A connected AI tool writes
 * to its person's own assistant only (403 own_assistant_only): what a person
 * writes to a company agent is their say-so for it to act for them.
 *
 * Permission: notifications.manage_own, on a person's own key, with the AI agents module on.
 */
export const POST = withApi<AppChatSendInput>(async ({ supabase, body, access, teamMemberId, apiKeyId, scopes }) => {
  assertPersonCaller(access);
  requireAgentsEnabled(access);
  if (currentConnection()) {
    const { data: own, error } = await supabase.from('team_members').select('id').eq('id', body.agent_id).eq('delegate_of', teamMemberId).maybeSingle();
    if (error) throw error;
    if (!own) throw forbidden('A connected AI tool can write to your own assistant only', { reason: 'own_assistant_only', hint: 'Write to a company agent in the app.' });
  }
  const sent = await sendAppMessage(supabase, { id: teamMemberId, access, channel: 'api', scopes }, body);
  // Never the text: the record says who wrote to which agent.
  logAudit(supabase, {
    method: 'POST', endpoint: '/api/v1/chat/app/messages', entityType: 'chat_message', entityId: sent.message.id, apiKeyId, teamMemberId,
    requestBody: { agent_id: body.agent_id, text: `${body.text.length} characters`, context: body.context ?? null, refs: body.refs?.length ?? 0, quote_of: body.quote_of ?? null, quotes: body.quotes?.length ?? 0 }, afterSnapshot: { delivery: sent.delivery }, statusCode: 201,
  });
  return created(sent);
}, { schema: appChatSendSchema, permission: 'notifications.manage_own' });
