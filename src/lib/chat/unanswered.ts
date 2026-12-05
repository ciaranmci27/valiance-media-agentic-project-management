import type { SupabaseClient } from '@supabase/supabase-js';
import { getBrand } from '@/lib/brand/server';
import { APP_CHAT_PROVIDER } from './app-chat';
import { moduleEnabled } from '@/lib/modules/server';

/**
 * Unanswered chat (20261205300000_chat_unanswered.sql): a person's request
 * that no agent answered is said so, so nobody waits in silence.
 *
 * A request is unanswered when no agent claimed it within two minutes of
 * arriving (ten while its agent shows it is working: a live lease on any
 * open conversation or request, never a heartbeat, which host scripts send
 * even while an agent is hung; nobody holding its conversation), or its claim ran out without a
 * reply or a handled mark. pm.mark_unanswered_chat decides and marks in one
 * statement. Unanswered requests of the last day stay in the agent's default
 * pending list, so a busy agent still sees them. The sweep (pg_cron
 * every minute through POST /api/internal/chat/unanswered) marks each one
 * 'unanswered' once (a conditional update: two sweeps never both win), and:
 * - in the app, the person's screen shows "<Agent> couldn't answer this"
 *   with Try again (the status is the record; no line is added);
 * - in Telegram, Slack or Discord, one system reply in the person's linked
 *   chat, within its budgets;
 * - the agent's owners (pm.agent_people_to_tell) get one agent update per
 *   agent an hour, never the message text.
 * A late reply still works: the request becomes replied, and the app's line
 * goes with it (the chat app's notice stays). While the AI agents module is
 * off nothing is swept (nor kicked: pm.chat_unanswered_kick checks it too).
 * Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export const CHAT_UNANSWERED_AFTER_MS = 2 * 60_000;
/** One owner notice per agent in this long, however many messages it misses. */
export const CHAT_UNANSWERED_OWNER_EVERY_MS = 60 * 60_000;
/** "Couldn't answer" notices in a chat app, at most this many an hour per person: their own budget. */
export const CHAT_UNANSWERED_NOTICE_HOURLY_LIMIT = 3;
/** Misses in a row before an agent reads Not responding (until it answers again). */
export const CHAT_NOT_RESPONDING_AFTER = 3;

export const UNANSWERED_WORDS = {
  chatApp: (agent: string) => `Sorry, ${agent} couldn't answer this just now. Please try again in a minute.`,
  ownerTitle: (agent: string, count: number, person: string) =>
    count > 1 ? `${agent} missed ${count} messages` : `${agent} missed a message from ${person}`,
  ownerMessage: (agent: string, claimed: boolean) =>
    `${claimed ? 'It picked the message up but never answered.' : 'Nobody picked the message up.'} Check that ${agent} is running; the person was told to try again.`,
} as const;

export interface UnansweredSweep {
  marked: number;
  /** System replies sent in a chat app. */
  told: number;
  /** Agent updates raised for owners. */
  owners: number;
}

/** Marks overdue requests unanswered, once each, and tells whoever should know. Never throws for one message's notice. */
export async function sweepUnansweredChat(service: SupabaseClient, now: Date = new Date()): Promise<UnansweredSweep> {
  const out: UnansweredSweep = { marked: 0, told: 0, owners: 0 };
  // No agent answers chat while the AI agents module is off: nothing to mark or tell.
  if (!(await moduleEnabled(service, 'agents'))) return out;
  // One statement marks and re-tests each request as it goes (pm.mark_unanswered_chat):
  // a reply, a handled mark or a claim that lands meanwhile is never marked, and
  // only the rows it returns get a notice. All or nothing: an error marks none.
  const { data, error } = await service.rpc('mark_unanswered_chat', { p_limit: 200 });
  if (error) throw error;
  const won = ((data ?? []) as Row[]);
  out.marked = won.length;
  if (won.length === 0) return out;

  const agentIds = [...new Set(won.map((row) => row.agent_id as string))];
  const personIds = [...new Set(won.map((row) => row.member_id).filter(Boolean) as string[])];
  const [{ data: people }, { data: connections }] = await Promise.all([
    service.from('team_members').select('id, name, avatar').in('id', [...agentIds, ...personIds]),
    service.from('chat_connections').select('id, provider').in('id', [...new Set(won.map((row) => row.connection_id as string))]),
  ]);
  const nameOf = new Map(((people ?? []) as Row[]).map((row) => [row.id as string, row as Row]));
  const providerOf = new Map(((connections ?? []) as Row[]).map((row) => [row.id as string, row.provider as string]));

  // The person, in their chat app (the app shows it from the status).
  const brand = won.some((row) => providerOf.get(row.connection_id) !== APP_CHAT_PROVIDER && row.member_id) ? await getBrand().catch(() => ({ name: 'Your workspace' })) : null;
  for (const row of won) {
    if (!row.member_id || providerOf.get(row.connection_id) === APP_CHAT_PROVIDER) continue;
    try {
      const { sendSystemChatNotice } = await import('./outbound');
      const sent = await sendSystemChatNotice(service, row.member_id, {
        text: UNANSWERED_WORDS.chatApp(String(nameOf.get(row.agent_id)?.name ?? 'Your agent')),
        link: null,
        as: { username: brand?.name ?? 'Your workspace', iconUrl: null },
        // Its own small budget: these never spend what questions and approvals need.
        budget: { subject: `out:unanswered:member:${row.member_id}`, limit: CHAT_UNANSWERED_NOTICE_HOURLY_LIMIT },
      });
      if (sent.status === 'sent') out.told += 1;
    } catch (error) {
      console.error('[chat] unanswered notice failed', (error as { code?: string })?.code ?? 'error');
    }
  }

  // The agent's owners: one update per agent an hour.
  const since = new Date(now.getTime() - CHAT_UNANSWERED_OWNER_EVERY_MS).toISOString();
  for (const agentId of agentIds) {
    try {
      const mine = won.filter((row) => row.agent_id === agentId);
      const agentName = String(nameOf.get(agentId)?.name ?? 'An agent');
      const { data: toTell, error } = await service.rpc('agent_people_to_tell', { p_agent_id: agentId });
      if (error) throw error;
      const ids = ((toTell ?? []) as unknown[]).map((value) => (typeof value === 'string' ? value : (value as Row)?.agent_people_to_tell ?? (value as Row)?.id)).filter(Boolean) as string[];
      if (ids.length === 0) continue;
      const { data: recent } = await service.from('team_member_notifications').select('user_id')
        .in('user_id', ids).eq('entity_type', 'member').eq('entity_id', agentId).eq('category', 'agent_offline').like('title', `${agentName} missed%`).gte('created_at', since);
      const told = new Set(((recent ?? []) as Row[]).map((row) => row.user_id as string));
      const first = mine[0];
      const person = String(nameOf.get(first.member_id)?.name ?? 'someone');
      const rows = ids.filter((id) => !told.has(id) && id !== first.member_id).map((id) => ({
        user_id: id,
        title: UNANSWERED_WORDS.ownerTitle(agentName, mine.length, person),
        message: UNANSWERED_WORDS.ownerMessage(agentName, !!first.claimed_at),
        link: `/agent/${agentId}`,
        entity_type: 'member',
        entity_id: agentId,
        category: 'agent_offline',
      }));
      if (rows.length === 0) continue;
      const { error: insertError } = await service.from('team_member_notifications').insert(rows);
      if (insertError) throw insertError;
      out.owners += rows.length;
    } catch (error) {
      console.error('[chat] could not tell the owners about a missed message', (error as { code?: string })?.code ?? 'error');
    }
  }
  return out;
}

/** Of these agents, the ones whose last CHAT_NOT_RESPONDING_AFTER finished requests all went unanswered. */
export async function notRespondingAgents(service: SupabaseClient, agentIds: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (agentIds.length === 0) return out;
  const { data, error } = await service.from('chat_messages').select('agent_id, status, missed, created_at')
    .in('agent_id', agentIds).eq('direction', 'inbound').eq('is_request', true).in('status', ['replied', 'handled', 'unanswered'])
    .order('created_at', { ascending: false }).limit(Math.min(agentIds.length * 20, 500));
  if (error) return out;
  const seen = new Map<string, string[]>();
  for (const row of (data ?? []) as Row[]) {
    // Only a true miss counts: one marked after the longer wait while the agent was busy does not.
    if (row.status === 'unanswered' && row.missed !== true) continue;
    const list = seen.get(row.agent_id) ?? [];
    if (list.length < CHAT_NOT_RESPONDING_AFTER) list.push(row.status);
    seen.set(row.agent_id, list);
  }
  for (const [id, list] of seen) {
    if (list.length === CHAT_NOT_RESPONDING_AFTER && list.every((status) => status === 'unanswered')) out.add(id);
  }
  return out;
}
