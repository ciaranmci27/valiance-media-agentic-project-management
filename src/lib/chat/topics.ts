import type { SupabaseClient } from '@supabase/supabase-js';
import { ApiError } from '@/lib/api/errors';
import { formatTime } from '@/lib/time-format';
import { connectionKind, loadConnection, openCredentials } from './connections';
import { chatAdapter } from './providers';

/**
 * Chat topics: a person starts a new topic with an agent ("New topic" in the
 * app, /new in a personal DM), and the agent starts fresh from there. One
 * conversation per person and agent stays: nothing is hidden or deleted, the
 * divider alone marks where the topic starts.
 *
 * - The cutoff is chat_timelines.context_reset_at (per person and agent), so
 *   it holds on every connection: the app and each DM on Telegram, Slack and
 *   Discord.
 * - topicContext is the one rule for every path that gives an agent its chat
 *   history (the conversation read, the message's thread so far): messages
 *   from the cutoff on, plus earlier ones still open (a request it has not
 *   answered, held, waiting on approval, under a live claim, or a question
 *   the agent started that is not answered yet), plus the messages a reply
 *   or a quote points at. A running summary written before the cutoff is
 *   not handed on, and starting a topic clears it.
 * - startTopic: only a person starts one, never an agent's message. A second
 *   one with nothing said since does nothing. The divider is a line the app
 *   says in the app conversation, and is posted once to each personal chat
 *   the person talks to this agent in.
 *
 * Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

/** The divider in the app conversation (a line the app says). */
export const APP_TOPIC_MARK = 'app:notice:topic:';
/** The divider's copy posted to a chat app. */
export const CHANNEL_TOPIC_MARK = 'topic:';

/** A topic divider (either copy): never part of what the agent reads. */
export const isTopicDivider = (row: { dedupe_key?: unknown }) =>
  typeof row.dedupe_key === 'string' && (row.dedupe_key.startsWith(APP_TOPIC_MARK) || row.dedupe_key.startsWith(CHANNEL_TOPIC_MARK));

export { isNewTopicCommand, isNewTopicMessage } from './compose';

/** The divider's words, the time in the person's zone. */
export function topicWords(agentName: string, at: string | Date, timeZone: string): string {
  let time: string;
  try {
    time = formatTime(at, timeZone);
  } catch {
    time = formatTime(at, 'UTC');
  }
  return `New topic · ${time}. ${agentName.trim() || 'Your agent'} starts fresh from here.`;
}

const missingColumn = (error: { code?: string } | null | undefined) => !!error && (error.code === '42703' || error.code === 'PGRST204');

export const topicsPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'New topics work once the database update 20261210000000_chat_topics.sql is applied', {
  reason: 'migration_pending', migration: '20261210000000_chat_topics.sql',
});

/** Where this person's current topic with the agent starts, or null (never, or a database before the update). */
export async function readContextResetAt(service: SupabaseClient, memberId: string | null | undefined, agentId: string | null | undefined): Promise<string | null> {
  if (!memberId || !agentId) return null;
  const { data, error } = await service.from('chat_timelines').select('context_reset_at').eq('member_id', memberId).eq('agent_id', agentId).maybeSingle();
  if (error) {
    if (missingColumn(error) || error.code === '42P01' || error.code === 'PGRST205') return null;
    throw error;
  }
  return ((data as Row | null)?.context_reset_at as string | null) ?? null;
}

// ── What the agent reads ─────────────────────────────────────────────────

/** Statuses of a request that is not done with. */
const OPEN_STATUSES = ['pending', 'notified', 'unrouted'];
/** At most this many earlier messages are carried over a cutoff. */
const CARRIED_MAX = 20;
/** The app's ask-first line names the message waiting on approval (app.ts). */
const ASK_MARK = 'app:notice:ask:';
const OPEN_COLUMNS = 'id, created_at, direction, status, handled_at, claim_expires_at, initiated, reply_to_id, dedupe_key';

/**
 * An earlier message still open: a request not answered yet (pending,
 * notified), held for the agent (unrouted, not handled), waiting on its
 * managers' approval (unrouted, with the app's ask-first line), under a live
 * claim, or a question the agent started that the person has not answered.
 */
export function stillOpen(row: Row, at: { now: number; asked: ReadonlySet<string>; answered: ReadonlySet<string> }): boolean {
  if (isTopicDivider(row)) return false;
  if (row.claim_expires_at && Date.parse(row.claim_expires_at) > at.now) return true;
  if (row.direction === 'inbound') {
    if (row.status === 'pending' || row.status === 'notified') return true;
    if (row.status === 'unrouted') return !row.handled_at || at.asked.has(row.id);
    return false;
  }
  return row.initiated === true && !at.answered.has(row.id);
}

/** The messages a message points at: the one it answers or replies to, and the ones it quotes. */
export function pointsAt(row: Row): string[] {
  const out: string[] = [];
  if (typeof row.reply_to_id === 'string') out.push(row.reply_to_id);
  if (Array.isArray(row.quotes)) for (const quote of row.quotes) if (quote && typeof quote.message_id === 'string') out.push(quote.message_id);
  const quoteOf = row.app_context && typeof row.app_context === 'object' ? row.app_context.quote_of : null;
  if (typeof quoteOf === 'string') out.push(quoteOf);
  return out;
}

const after = (row: Row, cutoff: string) => Date.parse(row.created_at) >= Date.parse(cutoff);

export interface TopicContext {
  /** The messages from the cutoff on (all of them without one), dividers left out, in the order given. */
  rows: Row[];
  /** Earlier messages carried over the cutoff (still open, or pointed at), newest first. Empty without a cutoff. */
  carried: Row[];
  cutoff: string | null;
}

/**
 * The one rule for what an agent reads of a person's conversation with it
 * (see the top of this file). `rows` are the conversation's newest messages,
 * already narrowed to what this agent may read; `scoped` narrows a
 * chat_messages read the same way (the same connection, conversation and
 * thread, and for a company conversation this agent), so nothing carried
 * comes from anywhere else. `columns` are what the caller reads rows with.
 */
export async function topicContext(service: SupabaseClient, input: {
  memberId: string | null | undefined;
  agentId: string | null | undefined;
  rows: Row[];
  columns: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a supabase-js filter builder, narrowed and handed back
  scoped: (query: any) => any;
  /** The caller's own filter on what it may show (applied to carried rows too). */
  keep?: (row: Row) => boolean;
  /** The message being answered, when there is one: one from before the cutoff keeps its old topic as context, and what it points at is carried too. */
  answering?: { id: string; created_at: string } | null;
  now?: number;
}): Promise<TopicContext> {
  const visible = input.rows.filter((row) => !isTopicDivider(row));
  const cutoff = await readContextResetAt(service, input.memberId, input.agentId);
  if (!cutoff || (input.answering && Date.parse(input.answering.created_at) < Date.parse(cutoff))) return { rows: visible, carried: [], cutoff: null };
  const kept = visible.filter((row) => after(row, cutoff));
  const now = input.now ?? Date.now();
  const nowIso = new Date(now).toISOString();
  const base = () => input.scoped(service.from('chat_messages').select(OPEN_COLUMNS)).lt('created_at', cutoff);

  // Earlier candidates: open statuses, live claims, and questions the agent started (newest first, a few of each).
  const reads = await Promise.all([
    base().eq('direction', 'inbound').in('status', OPEN_STATUSES).order('created_at', { ascending: false }).limit(CARRIED_MAX),
    base().gt('claim_expires_at', nowIso).order('created_at', { ascending: false }).limit(CARRIED_MAX),
    base().eq('direction', 'outbound').eq('initiated', true).order('created_at', { ascending: false }).limit(CARRIED_MAX),
  ]);
  const candidates = new Map<string, Row>();
  for (const read of reads) {
    if (read.error && !missingColumn(read.error)) throw read.error;
    for (const row of (read.data ?? []) as Row[]) candidates.set(row.id, row);
  }
  const unrouted = [...candidates.values()].filter((row) => row.status === 'unrouted' && row.handled_at).map((row) => `${ASK_MARK}${row.id}`);
  const started = [...candidates.values()].filter((row) => row.initiated === true).map((row) => row.id as string);
  const [askRead, answerRead] = await Promise.all([
    unrouted.length ? service.from('chat_messages').select('reply_to_id').in('dedupe_key', unrouted) : Promise.resolve({ data: [], error: null }),
    started.length ? service.from('chat_messages').select('reply_to_id').eq('direction', 'inbound').in('reply_to_id', started) : Promise.resolve({ data: [], error: null }),
  ]);
  if (askRead.error) throw askRead.error;
  if (answerRead.error) throw answerRead.error;
  const asked = new Set(((askRead.data ?? []) as Row[]).map((row) => row.reply_to_id as string));
  const answered = new Set(((answerRead.data ?? []) as Row[]).map((row) => row.reply_to_id as string));
  // An answer the person gave after the cutoff counts too (it is in kept).
  for (const row of kept) if (row.direction === 'inbound' && typeof row.reply_to_id === 'string') answered.add(row.reply_to_id);
  const open = [...candidates.values()].filter((row) => stillOpen(row, { now, asked, answered })).map((row) => row.id as string);

  // What kept messages (and the one being answered) point at: their replies and quotes (read here, so every caller's columns serve).
  const keptIds = kept.map((row) => row.id as string);
  const pointing = input.answering ? [...keptIds, input.answering.id] : keptIds;
  let pointers: Row[] = [];
  if (pointing.length) {
    let read: { data: unknown; error: { code?: string } | null } = await service.from('chat_messages').select('id, reply_to_id, app_context, quotes').in('id', pointing);
    if (missingColumn(read.error)) read = await service.from('chat_messages').select('id, reply_to_id').in('id', pointing);
    if (read.error) throw read.error;
    pointers = (read.data ?? []) as Row[];
  }
  const have = new Set(pointing);
  const wanted = [...new Set([...open, ...pointers.flatMap(pointsAt)])].filter((id) => !have.has(id));
  if (!wanted.length) return { rows: kept, carried: [], cutoff };
  // Read with the caller's columns, inside the caller's scope: a pointer never reaches past this conversation.
  const { data, error } = await input.scoped(service.from('chat_messages').select(input.columns)).in('id', wanted.slice(0, CARRIED_MAX * 3));
  if (error) throw error;
  const carried = ((data ?? []) as Row[])
    .filter((row) => !isTopicDivider(row) && !after(row, cutoff) && (input.keep ? input.keep(row) : true))
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
    .slice(0, CARRIED_MAX);
  return { rows: kept, carried, cutoff };
}

/** A running summary is the topic's: one written before the cutoff is not handed on. */
export function summaryInTopic<T extends { summary?: unknown; summary_updated_at?: unknown }>(conversation: T, cutoff: string | null): boolean {
  if (!cutoff || !conversation.summary) return !!conversation.summary;
  const at = typeof conversation.summary_updated_at === 'string' ? Date.parse(conversation.summary_updated_at) : NaN;
  return Number.isFinite(at) && at >= Date.parse(cutoff);
}

// ── Starting one ─────────────────────────────────────────────────────────

export interface StartedTopic {
  /** false: nothing was said since the last topic started (or ever), so nothing changed. */
  started: boolean;
  /** Where the current topic starts (null: never). */
  at: string | null;
  /** The divider in the app conversation, when one was added now. */
  divider: Row | null;
}

/** Messages of a person's conversation with an agent since a moment: the app, a personal bot, a DM with a company bot; never a channel. */
async function saidSince(service: SupabaseClient, memberId: string, agentId: string, since: string | null): Promise<boolean> {
  let query = service.from('chat_messages').select('id, connection_id, direction, is_direct, is_request, dedupe_key').eq('member_id', memberId).eq('agent_id', agentId);
  if (since) query = query.gt('created_at', since);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(50);
  if (error) throw error;
  const rows = ((data ?? []) as Row[]).filter((row) => row.is_request !== false && !isTopicDivider(row)
    && !(typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith('app:notice:')));
  if (!rows.length) return false;
  const ids = [...new Set(rows.map((row) => row.connection_id as string))];
  const { data: connections } = await service.from('chat_connections').select('id, provider, kind').in('id', ids);
  const byId = new Map(((connections ?? []) as Row[]).map((row) => [row.id as string, row]));
  return rows.some((row) => {
    const connection = byId.get(row.connection_id);
    return !!connection && (connection.provider === 'app' || connection.kind !== 'company' || row.is_direct === true);
  });
}

/** The person's DMs with this agent on chat apps (each connection and conversation once), newest first. */
async function personalChats(service: SupabaseClient, memberId: string, agentId: string): Promise<{ connection: Row; conversationId: string; recent: Row[] }[]> {
  const { data, error } = await service.from('chat_messages').select('connection_id, conversation_id, is_direct, chat_conversation_id')
    .eq('member_id', memberId).eq('agent_id', agentId).eq('direction', 'inbound').order('created_at', { ascending: false }).limit(200);
  if (error) throw error;
  const rows = (data ?? []) as Row[];
  const out: { connection: Row; conversationId: string; recent: Row[] }[] = [];
  const seen = new Map<string, Row[]>();
  for (const row of rows) {
    const key = `${row.connection_id}\n${row.conversation_id}`;
    if (seen.has(key)) { seen.get(key)!.push(row); continue; }
    seen.set(key, [row]);
  }
  for (const [key, list] of seen) {
    const [connectionId, conversationId] = key.split('\n');
    const connection = await loadConnection(service, connectionId);
    if (!connection) continue;
    const company = connectionKind(connection) === 'company';
    // A company channel is never the person's own: only its DMs count.
    if (company && !list.some((row) => row.is_direct === true)) continue;
    out.push({ connection, conversationId, recent: list });
  }
  return out;
}

/**
 * Starts a new topic for this person with this agent. Only a person does,
 * from the app, the API, MCP or /new in their own DM; nothing an agent
 * sends starts one. With nothing said since the current topic started, it
 * does nothing (started false). Else: the divider in the app conversation,
 * context_reset_at at its time, the conversations' running summaries
 * cleared, and the divider posted once to each of the person's DMs with
 * this agent on a chat app (a failed send is recorded, never thrown).
 */
export async function startTopic(service: SupabaseClient, input: {
  memberId: string;
  agent: { id: string; name: string };
  /** The app connection's kind for this agent: personal for the person's own assistant. */
  kind: 'personal' | 'company';
}): Promise<StartedTopic> {
  const { memberId, agent, kind } = input;
  const { data: timeline, error: timelineError } = await service.from('chat_timelines').select('context_reset_at, read_at, last_message_at')
    .eq('member_id', memberId).eq('agent_id', agent.id).maybeSingle();
  if (missingColumn(timelineError)) throw topicsPending();
  if (timelineError) throw timelineError;
  const previous = ((timeline as Row | null)?.context_reset_at as string | null) ?? null;
  if (!(await saidSince(service, memberId, agent.id, previous))) return { started: false, at: previous, divider: null };

  const { data: person } = await service.from('team_members').select('timezone').eq('id', memberId).maybeSingle();
  const timeZone = String((person as Row | null)?.timezone ?? '') || 'UTC';
  const now = new Date();
  const words = topicWords(agent.name, now, timeZone);
  // One divider per topic: two starts at once from the same topic make one (the unique dedupe key).
  const mark = `${memberId}:${agent.id}:${previous ? Date.parse(previous) : 'first'}`;
  const { appConnection, appConversationId } = await import('./app');
  const connection = await appConnection(service, kind);
  const dedupeKey = `${APP_TOPIC_MARK}${mark}`.slice(0, 255);
  const inserted = await service.from('chat_messages').insert({
    connection_id: connection.id, direction: 'outbound', status: 'sent', conversation_id: appConversationId(kind, memberId, agent.id), is_direct: true,
    member_id: memberId, agent_id: agent.id, text: words, dedupe_key: dedupeKey, created_at: now.toISOString(),
  }).select('*').single();
  let divider = inserted.data as Row | null;
  if (inserted.error?.code === '23505') {
    // This topic's divider is already saved. Another start finished it, or one
    // stopped before moving the cutoff: then finish that start from its divider.
    const current = await readContextResetAt(service, memberId, agent.id);
    const { data: existing } = await service.from('chat_messages').select('*')
      .eq('connection_id', connection.id).eq('dedupe_key', dedupeKey).maybeSingle();
    const unfinished = !!existing && (!current || Date.parse(current) < Date.parse((existing as Row).created_at as string));
    if (!unfinished) return { started: false, at: current, divider: null };
    divider = existing as Row;
  } else if (inserted.error) throw inserted.error;
  const at = (divider as Row).created_at as string;

  // The person started it: read up to it, unless an answer before it was still unread.
  const before = timeline as Row | null;
  const allRead = !before?.last_message_at || (!!before.read_at && Date.parse(before.read_at) >= Date.parse(before.last_message_at));
  const { error: resetError } = await service.from('chat_timelines').upsert(
    { member_id: memberId, agent_id: agent.id, context_reset_at: at, updated_at: new Date().toISOString(), ...(allRead ? { read_at: at } : {}) },
    { onConflict: 'member_id,agent_id' },
  );
  if (resetError) throw resetError;

  const chats = await personalChats(service, memberId, agent.id);
  // Each DM's running summary starts again with the topic (the app's own conversation is one of them).
  const conversations = [...new Set(chats.flatMap((chat) => chat.recent.map((row) => row.chat_conversation_id))
    .filter((id): id is string => typeof id === 'string'))];
  if (conversations.length) {
    const { error: summaryError } = await service.from('chat_conversations').update({ summary: null, summary_updated_at: at, summary_by: null }).in('id', conversations);
    if (summaryError && !missingColumn(summaryError) && summaryError.code !== '42P01' && summaryError.code !== 'PGRST205') throw summaryError;
  }

  await Promise.all(chats.map(async ({ connection: chat, conversationId }) => {
    if (chat.enabled === false || chat.provider === 'app') return;
    const adapter = chatAdapter(chat.provider);
    if (!adapter) return;
    // Recorded first (once per topic and chat), then sent; a failed send stays recorded as failed.
    const { data: row, error: recordError } = await service.from('chat_messages').insert({
      connection_id: chat.id, direction: 'outbound', status: 'sent', conversation_id: conversationId, thread_id: null, is_direct: true,
      text: words, dedupe_key: `${CHANNEL_TOPIC_MARK}${mark}`.slice(0, 255),
    }).select('id').single();
    if (recordError) {
      if (recordError.code !== '23505') console.error(`[chat] topic divider on connection ${chat.id} could not be recorded`, recordError.code);
      return;
    }
    try {
      const sent = await adapter.send(openCredentials(chat as { id: string; credentials: string }), { conversationId, threadId: null, replyTo: null, text: words, direct: true });
      await service.from('chat_messages').update({ external_message_id: sent.externalMessageId }).eq('id', (row as Row).id);
    } catch (failure) {
      const reason = failure instanceof Error ? failure.message.slice(0, 500) : 'Send failed';
      console.error(`[chat] topic divider on connection ${chat.id} failed: ${reason}`);
      await service.from('chat_messages').update({ status: 'failed', error: reason }).eq('id', (row as Row).id);
    }
  }));
  return { started: true, at, divider: divider as Row };
}
