import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * What a person asked an agent for in the app's chat lately, as proof for
 * what the agent then does because of it: a change to an email's plan names
 * the message that asked, and an agent of a shared inbox opens the one email
 * the person asked about (lib/api/act-for-inbox.ts). Kept apart from app.ts
 * so the Inbox can use it. Server only.
 */

/** How long a message still counts as asking. */
export const CHAT_ASK_HOURS = 24;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** This person's requests that reached this agent lately. One held or waiting on an approval (unrouted) reached nobody. */
const askedLately = (db: SupabaseClient, agentId: string, personId: string) => db.from('chat_messages').select('id')
  .eq('direction', 'inbound').eq('is_request', true).eq('agent_id', agentId).eq('member_id', personId).neq('status', 'unrouted')
  .gte('created_at', new Date(Date.now() - CHAT_ASK_HOURS * 3600_000).toISOString());

/** Whether this is a message this person sent this agent lately. Anything else, another person's message included, is false. */
export async function isChatMessageFor(db: SupabaseClient, ask: { chatMessageId: string | null | undefined; agentId: string; personId: string | null | undefined }): Promise<boolean> {
  if (!ask.chatMessageId || !ask.personId || !UUID.test(ask.chatMessageId)) return false;
  const { data, error } = await askedLately(db, ask.agentId, ask.personId).eq('id', ask.chatMessageId).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Whether this person wrote to this agent about this Inbox conversation lately: with it as what the message is about, or quoting it. */
export async function askedAboutConversation(db: SupabaseClient, ask: { conversationId: string; agentId: string; personId: string }): Promise<boolean> {
  const [about, quoted] = await Promise.all([
    askedLately(db, ask.agentId, ask.personId).contains('app_context', { kind: 'inbox', id: ask.conversationId }).limit(1),
    askedLately(db, ask.agentId, ask.personId).contains('quotes', JSON.stringify([{ source: 'inbox', thread_id: ask.conversationId }])).limit(1),
  ]);
  if (about.error) throw about.error;
  if (quoted.error) throw quoted.error;
  return (about.data ?? []).length > 0 || (quoted.data ?? []).length > 0;
}
