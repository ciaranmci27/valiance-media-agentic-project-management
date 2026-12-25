import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import type { AccessContext } from '@/lib/access-control';
import { isFailedReply } from '@/lib/chat/failed-reply';
import { APP_PILOT_PREFIX } from '@/lib/chat/types';
import { requireAgentsEnabled } from './agents';
import { findPersonalAgent, readAssistantSettings, statesOf } from './assistant';
import { hasPilotSearch } from '@/lib/mcp/assistant-support';
import { assistantViews, requireAssistantJob } from './assistant-access';
import { assistantKeyManagement } from './assistant-connections';
import { ApiError, forbidden } from './errors';

const PROMPT = 'What needs my attention today? Please check my tasks and reply here without changing anything.';
const WINDOW = 10 * 60_000;
const marker = (agent: string, person: string) => `${APP_PILOT_PREFIX}${person}:${agent}:%`;

// Only PM's setup action creates this marker. An ordinary chat with the
// same words or a client-supplied message id is never a setup check.
function requests<T extends string>(db: SupabaseClient, agent: string, person: string, fields: T) {
  return db.from('chat_messages')
    .select(`${fields},chat_connections!inner(provider,kind)` as const)
    .eq('chat_connections.provider', 'app').eq('chat_connections.kind', 'personal')
    .eq('agent_id', agent).eq('member_id', person).eq('conversation_id', person)
    .eq('direction', 'inbound').eq('is_direct', true).eq('is_request', true).like('dedupe_key', marker(agent, person));
}

export async function isPilotMessage(db: SupabaseClient, agent: string, person: string | null | undefined, id: string | null | undefined) {
  if (!person || !id || !z.uuid().safeParse(id).success) return false;
  const { data, error } = await requests(db, agent, person, 'id').eq('id', id).maybeSingle();
  if (error) throw error;
  return !!data;
}

/** Only called after a permitted task list succeeded. Never record the tasks
 * themselves. A later read cannot replace the first key or prove an old reply. */
export async function recordPilotLookup(db: SupabaseClient, agent: string, person: string | null, key: string, id: string | null) {
  if (!person || !id || !await isPilotMessage(db, agent, person, id)) return;
  const { error } = await db.from('chat_messages').update({ assistant_lookup_at: 'now', assistant_lookup_key_id: key })
    .eq('id', id).eq('agent_id', agent).eq('member_id', person).like('dedupe_key', marker(agent, person))
    .in('status', ['pending', 'notified']).is('assistant_lookup_at', null)
    .gte('created_at', new Date(Date.now() - WINDOW).toISOString());
  if (error) throw error;
}

type PilotState = 'off' | 'missing' | 'manual' | 'connecting' | 'paused' | 'no_access' | 'available'
  | 'waiting' | 'looked_up' | 'failed' | 'unverified' | 'expired' | 'verified';
export interface AssistantPilotView {
  state: PilotState;
  ready: boolean;
  agent_id: string | null;
  message_id: string | null;
}

/** The signed-in Owner's own check. Return only state and ids. */
export async function readAssistantPilot(db: SupabaseClient, owner: AccessContext): Promise<AssistantPilotView> {
  requireAgentsEnabled(owner);
  if (owner.role !== 'owner' || owner.status !== 'active') throw forbidden('Only an active Owner can try setup.');
  const person = owner.member_id;
  const [settings, agent] = await Promise.all([readAssistantSettings(db), findPersonalAgent(db, person)]);
  const view = (state: PilotState, message: string | null = null): AssistantPilotView =>
    ({ state, ready: state === 'verified', agent_id: agent?.id ?? null, message_id: message });
  if (!settings.enabled) return view('off');
  if (!agent) return view('missing');
  if (await assistantKeyManagement(db, agent.id) === 'manual') return view('manual');
  const [states, search, { views }, latest] = await Promise.all([
    statesOf(db, [agent]), hasPilotSearch(db, agent.id), assistantViews(db, agent.id, owner, { inboxIds: [] }),
    requests(db, agent.id, person, 'id,status,created_at,connection_id,assistant_lookup_at,assistant_lookup_key_id')
      .order('created_at', { ascending: false }).order('id').limit(1).maybeSingle(),
  ]);
  if (latest.error) throw latest.error;
  const status = states.get(agent.id)?.state;
  if (status !== 'working') return view(status === 'paused' || status === 'on_hold' ? 'paused' : 'connecting');
  // A server-issued key may run a custom installation. The chat belongs
  // to the assistant, so any active custom worker could pick up the trial.
  if (views.some(v => v.runtime === 'custom')) return view('manual');
  const declared = views.filter(v => v.support_reported && v.runtime === 'stock' && v.supported_actions.includes('tasks.read'));
  if (!search || !declared.length) return view('connecting');
  const eligible = declared.filter(v => v.actions.includes('tasks.read'));
  if (!eligible.length) return view('no_access');
  const request = latest.data;
  if (request) {
    const end = Date.parse(request.created_at) + WINDOW;
    if (['pending', 'notified'].includes(request.status) && Date.now() < end) {
      return view(request.assistant_lookup_at ? 'looked_up' : 'waiting', request.id);
    }
    if (request.status === 'replied') {
      const { data, error } = await db.from('chat_messages').select('text')
        .eq('reply_to_id', request.id).eq('agent_id', agent.id).eq('direction', 'outbound')
        .order('created_at', { ascending: false }).limit(1).maybeSingle();
      if (error) throw error;
      // Looking the tasks up and then breaking is no answer.
      if (isFailedReply(data?.text)) return view('failed', request.id);
    }
    if (request.status === 'replied' && request.assistant_lookup_at && request.assistant_lookup_key_id
      && eligible.some(v => v.keyId === request.assistant_lookup_key_id)) {
      const { data, error } = await db.from('chat_messages').select('id')
        .eq('reply_to_id', request.id).eq('connection_id', request.connection_id)
        .eq('member_id', person).eq('agent_id', agent.id).eq('conversation_id', person)
        .eq('direction', 'outbound').eq('status', 'sent').eq('is_direct', true).is('dedupe_key', null).is('stop_requested_at', null)
        .gte('created_at', request.assistant_lookup_at).lte('created_at', new Date(end).toISOString()).limit(1);
      if (error) throw error;
      if (data?.length) {
        try {
          await requireAssistantJob(db, agent.id, ['tasks.read'], request.assistant_lookup_key_id, person);
          return view('verified', request.id);
        } catch (caught) {
          if (!(caught instanceof ApiError && caught.statusCode === 403)) throw caught;
        }
      }
    }
  }
  if (!request) return view('available');
  return view(request.status === 'replied' ? 'unverified' : 'expired', request.id);
}

export const pilotSchema = z.object({ agent_id: z.uuid(), after: z.uuid().nullable() }).strict();

export async function sendAssistantPilot(db: SupabaseClient, owner: AccessContext, input: z.infer<typeof pilotSchema>) {
  const current = await readAssistantPilot(db, owner);
  if (current.agent_id !== input.agent_id) throw forbidden('Your assistant changed. Refresh setup.');
  if (current.message_id !== input.after || !['available', 'failed', 'expired', 'unverified'].includes(current.state)) return current;
  const { sendAppMessage } = await import('@/lib/chat/app');
  const sent = await sendAppMessage(db, { id: owner.member_id, access: owner, channel: 'app' },
    { agent_id: input.agent_id, text: PROMPT }, { after: input.after });
  return { ...current, message_id: sent.message.id, state: 'waiting' as const };
}
