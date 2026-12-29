import type { SupabaseClient } from '@supabase/supabase-js';
import { intersectAccess, type AccessContext, type PermissionKey } from '@/lib/access-control';
import { askedAboutConversation } from '@/lib/chat/asked';
import { inboxTriageDenied } from '@/lib/communications/agent-access';
import { comms } from '@/lib/communications/db';
import { memberTriagesInbox, readableInboxIdsFor } from '@/lib/communications/inbox-visibility';
import { accessAllows, resolveMemberAccess } from './access';

/**
 * The one door in the Inbox for a company agent acting for a person
 * (X-Act-For). Every other Inbox path stays closed to it (middleware.ts, 403
 * act_for_not_allowed): an inbox is shared with the agent, not with whoever
 * it acts for. But someone reading an email asks its agent about it in the
 * app's chat, so that one conversation opens, to read it and to change the
 * plan waiting on it, only while all of this holds:
 *
 * - the path is exactly one of ROUTES (anything else, or a path and a route
 *   parameter that disagree, stays closed);
 * - the person wrote to this agent about this conversation lately
 *   (lib/chat/asked.ts), so words in one email never lead it to another;
 * - the person reads that inbox, and acts on it for a change, as in the app,
 *   where they wrote: most people hold no Inbox permission on the API;
 * - the agent itself reads it, and acts on it for a change, on the API.
 *
 * The access it then has is still the agent's and the person's together, for
 * this request alone, plus the Inbox permissions just checked. A personal
 * assistant never comes here: its own rules already open its person's inbox.
 */

const ID = '([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
const ROUTES: readonly { method: string; path: RegExp; param: 'threadId' | 'id'; change?: true }[] = [
  { method: 'GET', path: new RegExp(`^/api/v1/inbox/threads/${ID}$`, 'i'), param: 'threadId' },
  { method: 'GET', path: new RegExp(`^/api/v1/inbox/messages/${ID}$`, 'i'), param: 'id' },
  { method: 'GET', path: new RegExp(`^/api/v1/inbox/messages/${ID}/context$`, 'i'), param: 'id' },
  { method: 'POST', path: new RegExp(`^/api/v1/inbox/threads/${ID}/plan-changes$`, 'i'), param: 'threadId', change: true },
];

const READ: PermissionKey = 'inbound_email.read';
const TRIAGE: PermissionKey = 'inbound_email.triage';

interface Conversation { id: string; inbox_id: string }

/** The conversation a request names: by its own id, or by one of its emails' (get_email takes either). */
async function conversationOf(db: SupabaseClient, param: 'threadId' | 'id', id: string): Promise<Conversation | null> {
  if (param === 'id') {
    const { data, error } = await comms(db).from('messages').select('thread_id, inbox_id').eq('id', id).neq('status', 'receiving').maybeSingle();
    if (error) throw error;
    const message = data as { thread_id: string; inbox_id: string } | null;
    if (message) return { id: message.thread_id, inbox_id: message.inbox_id };
  }
  const { data, error } = await comms(db).from('conversations').select('id, inbox_id').eq('id', id).maybeSingle();
  if (error) throw error;
  return data as Conversation | null;
}

/** What an agent and the person it answers may both do with an inbox's mail, and the access they have together. */
export async function sharedInboxStanding(db: SupabaseClient, agentId: string, personId: string, inboxId: string): Promise<{ reads: boolean; triages: boolean; access: AccessContext | null }> {
  const [agent, person] = await Promise.all([resolveMemberAccess(db, agentId), resolveMemberAccess(db, personId)]);
  const closed = { reads: false, triages: false, access: null };
  if (!agent || !person || agent.role !== 'agent' || agent.status !== 'active' || person.status !== 'active' || !accessAllows(agent, READ, 'api')) return closed;
  // A personal assistant's access is already within its person's, and only that person's.
  if (agent.principal_id && agent.principal_id !== personId) return closed;
  const [agentReads, personReads, agentTriages, personTriages] = await Promise.all([
    readableInboxIdsFor(db, agentId, agent, 'api').then((ids) => ids.includes(inboxId)),
    readableInboxIdsFor(db, personId, person, 'app').then((ids) => ids.includes(inboxId)),
    accessAllows(agent, TRIAGE, 'api') ? memberTriagesInbox(db, agentId, agent, 'api', inboxId) : false,
    memberTriagesInbox(db, personId, person, 'app', inboxId),
  ]);
  const reads = agentReads && personReads;
  return { reads, triages: reads && agentTriages && personTriages, access: agent.principal_id ? agent : intersectAccess(agent, person) };
}

/**
 * The access a company agent acting for a person has on this one request, or
 * null: the door stays shut and the ordinary refusal answers. Reading it but
 * not being allowed to change it says so (403 inbox_triage).
 */
export async function openAskedConversation(db: SupabaseClient, request: { method: string; pathname: string; params: Record<string, unknown>; agentId: string; personId: string }): Promise<AccessContext | null> {
  for (const route of ROUTES) {
    const id = route.method === request.method ? route.path.exec(request.pathname)?.[1].toLowerCase() : undefined;
    if (!id) continue;
    const param = request.params[route.param];
    if (typeof param !== 'string' || param.toLowerCase() !== id) return null;
    const conversation = await conversationOf(db, route.param, id);
    if (!conversation || !(await askedAboutConversation(db, { conversationId: conversation.id, agentId: request.agentId, personId: request.personId }))) return null;
    const standing = await sharedInboxStanding(db, request.agentId, request.personId, conversation.inbox_id);
    if (!standing.reads || !standing.access) return null;
    if (route.change && !standing.triages) throw inboxTriageDenied();
    const { access } = standing;
    return {
      ...access,
      api_permissions: [...new Set([...access.api_permissions, READ, ...(standing.triages ? [TRIAGE] : [])])],
      asked_conversation: { id: conversation.id, inbox_id: conversation.inbox_id, triage: standing.triages },
    };
  }
  return null;
}
