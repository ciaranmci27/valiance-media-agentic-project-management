/**
 * A person asked the agent for something on a mailbox (a plan now, a reply
 * draft, a message sent back): tell the agents that read it, so they start at
 * once instead of at their next check of the queue. It goes the way a chat
 * message does, on the event feed (inbox.requested, ids only). The work itself
 * is where it always was, on the queue and among the requested drafts, so an
 * agent that misses this, or a host too old to know it, finds it at its next
 * check.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { probeNow } from '@/lib/api/long-poll';
import { inboxHandlerRows } from './inbox-handlers';
import { inboxOwnerOf } from './inbox-visibility';

/** plan: a message to read and plan now. reply: a reply draft to write. */
export type InboxWakeReason = 'plan' | 'reply';

/** The active agents that work this inbox: its handlers (themselves or through a group), and a personal inbox's own assistant, which writes its drafts. */
async function agentsOf(db: SupabaseClient, inboxId: string): Promise<string[]> {
  const [handlers, owner] = await Promise.all([inboxHandlerRows(db, [inboxId]), inboxOwnerOf(db, inboxId)]);
  const groups = handlers.map((row) => row.handler_group_id).filter((id): id is string => !!id);
  const members = groups.length ? await db.from('group_members').select('member_id').in('group_id', groups) : { data: [], error: null };
  if (members.error) throw members.error;
  const ids = new Set([
    ...handlers.map((row) => row.handler_member_id).filter((id): id is string => !!id),
    ...((members.data ?? []) as { member_id: string }[]).map((row) => row.member_id),
  ]);
  const either = [...(ids.size ? [`id.in.(${[...ids].join(',')})`] : []), ...(owner ? [`delegate_of.eq.${owner}`] : [])];
  if (!either.length) return [];
  const { data, error } = await db.from('team_members').select('id').eq('role', 'agent').eq('status', 'active').or(either.join(','));
  if (error) throw error;
  return ((data ?? []) as { id: string }[]).map((row) => row.id);
}

/** Tell them. Only makes it faster: a failure is logged, never thrown. */
export async function wakeInboxAgent(db: SupabaseClient, inboxId: string, reason: InboxWakeReason): Promise<void> {
  try {
    const agents = await agentsOf(db, inboxId);
    if (!agents.length) return;
    const { error } = await db.from('event_feed').insert(agents.map((id) => ({
      event_type: 'inbox.requested', member_id: id, agent_id: id, subject_type: 'inbox', subject_id: inboxId,
      data: { inbox: { id: inboxId }, reason },
    })));
    if (error) throw error;
    for (const id of agents) probeNow(id);
  } catch (error) {
    console.error('[inbox] could not wake the agent:', (error as { code?: string })?.code ?? error);
  }
}
