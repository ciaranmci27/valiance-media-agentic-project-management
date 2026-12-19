import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { z } from 'zod';
import { APP_PILOT_PREFIX } from '@/lib/chat/types';
import { forbidden, notFound } from './errors';

const minute = 60_000;
const day = 24 * 60 * minute;

// Resolve both ends from PM. The correlation header identifies a request,
// never the person, connection, workspace or permission to use it.
async function directMessage(db: SupabaseClient, agent: string, person: string, id: string, mode: 'current' | 'recent' | 'receipt') {
  if (!z.uuid().safeParse(id).success) throw forbidden('A private chat request is required.');
  const { data, error } = await db.from('chat_messages')
    .select('id,agent_id,member_id,identity_id,connection_id,conversation_id,thread_id,chat_conversation_id,external_user_id,created_at,status,is_direct,dedupe_key,attachments')
    .eq('id', id).eq('agent_id', agent).eq('member_id', person).eq('direction', 'inbound')
    .eq('is_request', true).is('stop_requested_at', null).maybeSingle();
  if (error) throw error;
  const denied = () => notFound('Private request');
  if (!data || data.is_direct === false || data.dedupe_key?.startsWith(APP_PILOT_PREFIX)) throw denied();
  const age = Date.now() - Date.parse(data.created_at);
  const current = mode === 'current';
  const statuses = current ? ['notified', 'pending'] : ['notified', 'pending', 'handled', 'replied'];
  if (!statuses.includes(data.status) || !(age >= -minute && (mode === 'receipt' || age < (current ? 30 * minute : day)))) throw denied();
  const connection = await db.from('chat_connections').select('provider,external_workspace_id')
    .eq('id', data.connection_id).eq('enabled', true).eq('kind', 'personal').maybeSingle();
  if (connection.error) throw connection.error;
  if (!connection.data) throw denied();
  const { provider, external_workspace_id } = connection.data;
  if (provider === 'app') {
    if (!data.is_direct || data.conversation_id !== person || data.external_user_id !== person) throw denied();
  } else {
    // Telegram, Slack and Discord record personal DMs with a nullable direct flag.
    if (!['telegram', 'slack', 'discord'].includes(provider) || !data.identity_id
      || (provider === 'telegram' && data.conversation_id !== data.external_user_id)) throw denied();
    const identity = await db.from('member_identities').select('verified_at,workspace_id')
      .eq('id', data.identity_id).eq('member_id', person).eq('provider', provider)
      .eq('external_id', data.external_user_id).maybeSingle();
    if (identity.error) throw identity.error;
    if (!identity.data || !(Date.parse(identity.data.verified_at) <= Date.parse(data.created_at))
      || identity.data.workspace_id !== (provider === 'slack' ? external_workspace_id : null)) throw denied();
  }
  return { ...data, provider };
}

export function requirePrivateRequest(db: SupabaseClient, agent: string, person: string, id: string) {
  return directMessage(db, agent, person, id, 'current');
}

// Completed work has an enduring receipt. This check grants no file read.
export async function requireReceiptRequest(db: SupabaseClient, agent: string, person: string, id: string) {
  return directMessage(db, agent, person, id, 'receipt');
}

// Keep file access on the same side of a topic reset as the owner's request.
// The five most recent inbound messages are counted before looking for files.
export async function requirePrivateSource(db: SupabaseClient, agent: string, person: string,
  requestId: string, messageId: string, mode: 'current' | 'recent' | 'receipt' = 'current') {
  const request = await directMessage(db, agent, person, requestId, mode);
  if (requestId === messageId) return { request, source: request };
  const { threadBefore } = await import('@/lib/chat/messages');
  const messages = await threadBefore(db, request, 'personal');
  if (!messages.filter(row => row.direction === 'inbound').slice(-5).some(row => row.id === messageId)) {
    throw notFound('Recent attachment');
  }
  const source = await directMessage(db, agent, person, messageId, mode === 'receipt' ? 'receipt' : 'recent');
  if (source.connection_id !== request.connection_id || source.conversation_id !== request.conversation_id
    || source.chat_conversation_id !== request.chat_conversation_id || source.thread_id !== request.thread_id
    || source.external_user_id !== request.external_user_id || source.identity_id !== request.identity_id
    || Date.parse(source.created_at) > Date.parse(request.created_at)) throw notFound('Recent attachment');
  return { request, source };
}
