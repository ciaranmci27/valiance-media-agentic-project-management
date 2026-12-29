import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { afterResponse } from '@/lib/api/after-response';
import { ApiError, forbidden, notFound } from '@/lib/api/errors';
import { assistantPending, missingAssistantSchema } from '@/lib/api/assistant';
import { connectionKind, loadConnection, openCredentials, storeCredentials } from './connections';
import { chatAdapter, ChatProviderError } from './providers';
import type { ChatAdapter, ChatCredentials, OutboundMessage, SendResult, StreamDraft, StreamEdit } from './providers/adapter';
import { APP_PILOT_PREFIX, CHAT_ATTACHMENT_KINDS, type AssistantChatMessage, type ChatActFor, type ChatAttachmentView, type ChatChannelInfo, type ChatConnectionKind, type ChatReplyInput } from './types';
import { assertChatLease, ensureConversation, messageLease } from './claims';
import { clearWorkingAfter } from './working';
import { APP_CHAT_PROVIDER, APP_CHAT_TEXT_MAX } from './app-chat';
import { composeQuotedText, readStoredQuotes } from './plain-text';
import type { InboxNote } from './inbox-context';
import { topicContext } from './topics';
import type { ChatStep } from './steps';

/**
 * What an agent does with chat: reads the messages routed to it (the poll,
 * when it has no webhook), replies through the provider's adapter, or marks
 * one handled. Only the agent a message was routed to reaches it; anyone
 * else reads it as missing. Chat is private, like a personal inbox: the
 * webhooks carry ids only, and the text is read here with the agent's own
 * key.
 *
 * - A personal message (the personal bot) goes to its person's own
 *   assistant, which already acts for them: no act-for token.
 * - A company message (the company bot) goes to a company agent. A request
 *   from a linked person is answered for that person: the reply needs
 *   X-Act-For naming them (mint it with the message's act_for body), so
 *   what the agent does and says for them is never more than both may.
 *   Context (is_request false) is never answered.
 *
 * The /api/v1/chat routes take both; the deprecated /api/v1/assistant ones
 * take a personal assistant only, as before. Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LEGACY_COLUMNS = 'id, connection_id, direction, status, conversation_id, thread_id, external_message_id, external_user_id, dedupe_key, member_id, identity_id, agent_id, text, created_at';
const COMPANY_COLUMNS = `${LEGACY_COLUMNS}, is_request, is_direct, route`;
const MEDIA_COLUMNS = `${COMPANY_COLUMNS}, attachments, reply_to_id`;
/** With the conversation and the lease (20261127002000). */
const MESSAGE_COLUMNS = `${MEDIA_COLUMNS}, chat_conversation_id, claim_instance, claimed_at, claim_expires_at`;
/** With what an in-app message is about (20261204950000). */
const APP_COLUMNS = `${MESSAGE_COLUMNS}, app_context`;
/** With what an in-app message quotes (20261206500000). */
const QUOTE_COLUMNS = `${APP_COLUMNS}, quotes`;
/** With the streamed reply's draft (20261212300000). */
const STREAM_COLUMNS = `${QUOTE_COLUMNS}, stream_draft`;
/** With what its voice notes said (20261212600000). */
const TRANSCRIPT_COLUMNS = `${STREAM_COLUMNS}, transcript`;
/** Earlier messages in the conversation the webhook and the poll carry. */
export const THREAD_CONTEXT = 10;

/** Who may call: any agent on /api/v1/chat, a personal assistant only on the deprecated /api/v1/assistant routes. */
export type ChatCaller = { memberId: string; access: AccessContext; principalId?: string | null; personalOnly?: boolean };

function fail(error: { code?: string; message?: string } | null | undefined): never {
  if (missingAssistantSchema(error)) throw assistantPending();
  throw error;
}

const missingColumn = (error: { code?: string } | null | undefined) => !!error && (error.code === '42703' || error.code === 'PGRST204');

/**
 * Reads chat_messages with the file and company columns, or without them on
 * a database before 20261125001500 (no files) or 20261125001100 (every
 * message then reads as a request).
 */
async function selectMessages(build: (columns: string) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>): Promise<Row[]> {
  let { data, error } = await build(`${TRANSCRIPT_COLUMNS}, turn_guard`);
  if (missingColumn(error)) ({ data, error } = await build(TRANSCRIPT_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(STREAM_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(QUOTE_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(APP_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(MESSAGE_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(MEDIA_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(COMPANY_COLUMNS));
  if (missingColumn(error)) ({ data, error } = await build(LEGACY_COLUMNS));
  if (error) fail(error);
  if (data === null || data === undefined) return [];
  return Array.isArray(data) ? data as Row[] : [data as Row];
}

async function connectionsOf(service: SupabaseClient, ids: string[]): Promise<Map<string, { provider: string; kind: ChatConnectionKind }>> {
  if (ids.length === 0) return new Map();
  let { data, error }: { data: unknown; error: { code?: string } | null } = await service.from('chat_connections').select('id, provider, kind').in('id', ids);
  if (missingColumn(error)) ({ data, error } = await service.from('chat_connections').select('id, provider').in('id', ids));
  return new Map(((error ? [] : data ?? []) as Row[]).map((row) => [row.id as string, { provider: row.provider as string, kind: connectionKind(row) }]));
}

async function peopleOf(service: SupabaseClient, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const { data } = await service.from('team_members').select('id, name').in('id', ids);
  return new Map(((data ?? []) as Row[]).map((row) => [row.id as string, row.name as string]));
}

/** The channel mappings for these messages' conversations (company connections only). */
async function channelsOf(service: SupabaseClient, rows: Row[], connections: Map<string, { kind: ChatConnectionKind }>): Promise<Map<string, Row>> {
  const company = rows.filter((row) => connections.get(row.connection_id)?.kind === 'company');
  if (company.length === 0) return new Map();
  const { data, error } = await service.from('chat_channel_routes').select('connection_id, channel_id, channel_name, agent_id, listen')
    .in('connection_id', [...new Set(company.map((row) => row.connection_id as string))])
    .in('channel_id', [...new Set(company.map((row) => row.conversation_id as string))]);
  if (error) return new Map();
  return new Map(((data ?? []) as Row[]).map((route) => [`${route.connection_id}\n${route.channel_id}`, route]));
}

async function identitiesOf(service: SupabaseClient, ids: string[]): Promise<Map<string, Row>> {
  if (ids.length === 0) return new Map();
  const { data } = await service.from('member_identities').select('id, provider, external_id, workspace_id').in('id', ids);
  return new Map(((data ?? []) as Row[]).map((row) => [row.id as string, row]));
}

// Read the original words from the retained messages, never from a copy in metadata.
const priorIds = (row: Row): string[] => row.turn_guard?.prior ?? [];

async function interruptedMessages(service: SupabaseClient, rows: Row[]): Promise<Map<string, Row>> {
  const ids = [...new Set(rows.flatMap(priorIds))];
  if (!ids.length) return new Map();
  const found = new Map<string, Row>();
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await service.from('chat_messages')
      .select('id, agent_id, member_id, connection_id, conversation_id, text, quotes, app_context')
      .eq('direction', 'inbound').in('id', ids.slice(i, i + 150));
    if (error) fail(error);
    for (const row of (data ?? []) as Row[]) found.set(row.id, row);
  }
  return found;
}

interface Lookups {
  interrupted: Map<string, Row>;
  connections: Map<string, { provider: string; kind: ChatConnectionKind }>;
  people: Map<string, string>;
  channels: Map<string, Row>;
  identities: Map<string, Row>;
  /** Contexts stored without agent_can_open that the message's agent may open today ("agentId:kind:id"). */
  openContexts: Set<string>;
  /** What each message's agent may be told about the email it is about (inbox-context.ts inboxNoteKey). */
  inbox: InboxNotes | null;
}

/** The Inbox side of the chat, loaded only when a message is about an email. */
interface InboxNotes { of: (row: Row, id: string) => InboxNote | undefined; line: typeof import('./inbox-context').inboxLine }
const isAboutEmail = (row: Row) => row.app_context?.kind === 'inbox' && typeof row.app_context.id === 'string';
async function inboxNotesFor(service: SupabaseClient, rows: Row[]): Promise<InboxNotes | null> {
  if (!rows.some(isAboutEmail)) return null;
  const { inboxLine, inboxNoteKey, inboxNotes } = await import('./inbox-context');
  const notes = await inboxNotes(service, rows);
  return { of: (row, id) => notes.get(inboxNoteKey(row, id)), line: inboxLine };
}

async function lookups(service: SupabaseClient, rows: Row[]): Promise<Lookups> {
  return (await lookupsWithThreads(service, rows, false)).found;
}

/**
 * The lookups, and with threads, each row's thread so far read beside them
 * (a thread needs only the connection's kind), so a read costs one round
 * trip fewer in a row.
 */
async function lookupsWithThreads(service: SupabaseClient, rows: Row[], threads: boolean): Promise<{ found: Lookups; threads: ThreadItem[][] }> {
  const connections = await connectionsOf(service, [...new Set(rows.map((row) => row.connection_id as string))]);
  const actFor = rows.filter((row) => connections.get(row.connection_id)?.kind === 'company' && row.identity_id && row.member_id && row.is_request !== false);
  // Contexts from before they carried agent_can_open: checked with the agent's access now, never assumed.
  const unflagged = rows.flatMap((row) => {
    const value = row.app_context as Row | null | undefined;
    return value && typeof value === 'object' && typeof value.agent_can_open !== 'boolean' && (value.kind === 'task' || value.kind === 'project')
      && typeof value.id === 'string' && typeof row.agent_id === 'string' ? [{ agentId: row.agent_id as string, kind: value.kind as 'task' | 'project', id: value.id as string }] : [];
  });
  const [people, channels, identities, threadList, openContexts, interrupted] = await Promise.all([
    peopleOf(service, [...new Set(rows.map((row) => row.member_id).filter(Boolean) as string[])]),
    channelsOf(service, rows, connections),
    identitiesOf(service, [...new Set(actFor.map((row) => row.identity_id as string))]),
    threads ? Promise.all(rows.map((row) => threadBefore(service, row, connections.get(row.connection_id)?.kind ?? 'personal'))) : Promise.resolve([]),
    unflagged.length ? import('./app').then(({ agentOpensRecords }) => agentOpensRecords(service, unflagged)) : Promise.resolve(new Set<string>()),
    interruptedMessages(service, rows),
  ]);
  const inbox = await inboxNotesFor(service, [...rows, ...interrupted.values()]);
  return { found: { connections, people, channels, identities, openContexts, interrupted, inbox }, threads: threadList };
}

function channelInfo(row: Row, kind: ChatConnectionKind, channels: Map<string, Row>): ChatChannelInfo {
  const route = channels.get(`${row.connection_id}\n${row.conversation_id}`);
  return {
    id: row.conversation_id,
    name: route?.channel_name ?? null,
    // The personal bot only ever hears DMs.
    direct: kind === 'personal' ? true : typeof row.is_direct === 'boolean' ? row.is_direct : null,
    mapped_agent_id: route?.agent_id ?? null,
    listen: route ? (route.listen === 'all' ? 'all' : 'mentions') : null,
  };
}

function actForOf(row: Row, kind: ChatConnectionKind, identities: Map<string, Row>, provider?: string): ChatActFor | null {
  if (kind !== 'company' || row.is_request === false || !row.member_id) return null;
  // In-app chat: the person is signed in to the app itself; their id is the account.
  if (provider === APP_CHAT_PROVIDER) return { method: 'POST', path: '/api/v1/delegations', body: { provider: APP_CHAT_PROVIDER, external_id: row.member_id, workspace_id: null } };
  if (!row.identity_id) return null;
  const identity = identities.get(row.identity_id);
  if (!identity) return null;
  return { method: 'POST', path: '/api/v1/delegations', body: { provider: identity.provider, external_id: identity.external_id, workspace_id: identity.workspace_id ?? null } };
}

/** The stored files of a message, as the agent reads them: never the provider's file id or address. */
export function attachmentViews(row: Row): ChatAttachmentView[] {
  const stored = Array.isArray(row.attachments) ? row.attachments as Row[] : [];
  return stored.map((item, index) => ({
    index,
    kind: (CHAT_ATTACHMENT_KINDS as readonly string[]).includes(item?.kind) ? item.kind : 'document',
    name: typeof item?.name === 'string' ? item.name : null,
    mime_type: typeof item?.mime_type === 'string' ? item.mime_type : null,
    size: typeof item?.size === 'number' ? item.size : null,
    duration_seconds: typeof item?.duration_seconds === 'number' ? item.duration_seconds : null,
    download: { method: 'GET', path: `/api/v1/chat/messages/${row.id}/attachments/${index}` },
  }));
}

function agentWords(row: Row, { openContexts: open, interrupted, inbox }: Pick<Lookups, 'openContexts' | 'interrupted' | 'inbox'>): string {
  const words = (part: Row) => {
    // Only the message to answer says what waits on its email and how to answer: an earlier one would repeat it, or tell what was.
    const line = appContextOf(part, open, inbox, part === row && isOpenRequest(row))?.line;
    const text = composeQuotedText(part);
    return line ? `${text}\n\n[${line}]` : text;
  };
  const prior = priorIds(row);
  if (!prior.length) return words(row);
  const parts = prior.map((id) => {
    const old = interrupted.get(id);
    if (!old || old.member_id !== row.member_id || old.agent_id !== row.agent_id
      || old.connection_id !== row.connection_id || old.conversation_id !== row.conversation_id) return '';
    return words(old);
  });
  return ['Answer these messages together in one reply. The previous turn was interrupted. Check what already happened before repeating any actions.', ...parts, words(row)].join('\n\n');
}

/** Validate the exact combined prompt before the database stops the earlier request. */
export async function checkInterrupt(service: SupabaseClient, row: Row, id: string) {
  const { data, error } = await service.from('chat_messages').select('id, turn_guard')
    .eq('id', id).eq('direction', 'inbound').eq('member_id', row.member_id).eq('agent_id', row.agent_id)
    .eq('connection_id', row.connection_id).eq('conversation_id', row.conversation_id).maybeSingle();
  if (error) fail(error);
  if (!data) throw notFound('Message');
  const next = { ...row, turn_guard: { prior: [...priorIds(data), data.id] } };
  const interrupted = await interruptedMessages(service, [next]);
  if (agentWords(next, { openContexts: new Set(), interrupted, inbox: null }).length > APP_CHAT_TEXT_MAX) {
    throw new ApiError(422, 'VALIDATION_ERROR', 'These messages are too long to combine. Shorten the addition or send it separately.', { reason: 'combined_too_long' });
  }
}

function present(row: Row, found: Lookups): AssistantChatMessage {
  const connection = found.connections.get(row.connection_id);
  const kind = connection?.kind ?? 'personal';
  const context = appContextOf(row, found.openContexts, found.inbox);
  const quotes = readStoredQuotes(row.quotes);
  // What it quotes goes with its words too (composeQuotedText), so a harness that reads only text reads the quotes and the replies to them.
  const words = agentWords(row, found);
  // The first quoted message, for harnesses that read quote_of (deprecated: read quotes).
  const quoteOf = context?.quoteOf ?? quotes[0]?.message_id ?? null;
  return {
    id: row.id,
    ...(connection?.provider === APP_CHAT_PROVIDER && kind === 'personal' && row.direction === 'inbound'
      && row.is_direct && row.is_request && row.dedupe_key?.startsWith(APP_PILOT_PREFIX) ? { assistant_pilot: true as const } : {}),
    status: row.status,
    // What an in-app message is about goes with its words, so a harness that reads only text knows it too.
    text: words,
    created_at: row.created_at,
    provider: connection?.provider ?? 'unknown',
    connection_id: row.connection_id,
    connection_kind: kind,
    conversation_id: row.conversation_id,
    thread_id: row.thread_id ?? null,
    external_message_id: row.external_message_id ?? null,
    external_user_id: row.external_user_id ?? null,
    person: row.member_id ? { id: row.member_id, name: found.people.get(row.member_id) ?? '' } : null,
    agent_id: row.agent_id ?? null,
    is_request: row.is_request !== false,
    route: row.route ?? null,
    channel: channelInfo(row, kind, found.channels),
    act_for: actForOf(row, kind, found.identities, connection?.provider),
    attachments: attachmentViews(row),
    // What its voice notes said, as the agent's runtime heard them (null when none, or before the update).
    transcript: typeof row.transcript === 'string' ? row.transcript : null,
    // On an inbound message, reply_to_id names the started message it answers.
    in_reply_to: row.direction === 'inbound' ? row.reply_to_id ?? null : null,
    chat_conversation_id: row.chat_conversation_id ?? null,
    claim: messageLease(row),
    ...(context?.view ? { context: context.view } : {}),
    ...(context?.refs.length ? { refs: context.refs } : {}),
    ...(quoteOf ? { quote_of: quoteOf } : {}),
    ...(quotes.length ? { quotes: quotes.map((quote) => ({ message_id: quote.message_id, from: quote.from === 'agent' ? 'agent' as const : 'person' as const, author: quote.author, excerpt: quote.excerpt, note: quote.note,
      ...(quote.source ? { source: quote.source, thread_id: quote.thread_id, inbox_message_id: quote.inbox_message_id } : {}) })) } : {}),
  };
}

type RefView = NonNullable<AssistantChatMessage['refs']>[number];
const REF_KINDS = new Set(['task', 'project', 'initiative', 'person']);

/**
 * What an in-app message is about, as the agent reads it: the task or project
 * (context, as before), every record it points at (refs, each saying whether
 * this agent may open it) and the message it quotes. The line at the end of
 * its text: exactly as before for a single context; with refs, every one.
 */
/** What an agent reads for something the person pointed at that it can't open, in place of its name. */
const CANNOT_OPEN = "(an item you can't open)";

/** A request the agent has still to answer. */
const isOpenRequest = (row: Row) => row.direction === 'inbound' && ['pending', 'notified', 'unrouted', 'unanswered'].includes(row.status);

function appContextOf(row: Row, openContexts: Set<string>, inbox: InboxNotes | null, answering = false): { view: NonNullable<AssistantChatMessage['context']> | null; refs: RefView[]; quoteOf: string | null; line: string | null } | null {
  const value = row.app_context as Row | null | undefined;
  if (!value || typeof value !== 'object') return null;
  const quoteOf = typeof value.quote_of === 'string' ? value.quote_of : null;
  const email = isAboutEmail(row) && inbox ? { id: value.id as string, name: String(value.name ?? ''), meeting: value.meeting === true } : null;
  const note = email ? inbox!.of(row, email.id) : undefined;
  const emailView = email && {
    kind: 'inbox' as const, id: email.id, name: note ? email.name : CANNOT_OPEN, path: note ? String(value.path ?? '') : '', ...(email.meeting ? { meeting: true } : {}),
    newest_message_id: note?.newestMessageId ?? null, waiting: note?.waiting ?? [],
  };
  const view = (value.kind === 'task' || value.kind === 'project') && typeof value.id === 'string'
    ? { kind: value.kind as 'task' | 'project', id: value.id as string, name: String(value.name ?? ''), path: String(value.path ?? '') }
    : null;
  const refs: RefView[] = (Array.isArray(value.refs) ? value.refs as Row[] : [])
    .filter((ref) => ref && REF_KINDS.has(ref.kind) && typeof ref.id === 'string')
    // One the agent can't open goes as its kind and id only: never its name or where it opens.
    .map((ref) => (ref.agent_can_open === true
      ? { kind: ref.kind, id: ref.id, name: String(ref.name ?? ''), path: String(ref.path ?? ''), agent_can_open: true }
      : { kind: ref.kind, id: ref.id, name: CANNOT_OPEN, path: '', agent_can_open: false }));
  const closed = new Set(refs.filter((ref) => !ref.agent_can_open).map((ref) => ref.id));
  // The context, the same way: shown only when stored as openable, or (stored before the flag) the agent can open it now.
  const contextOpen = !!view && (typeof value.agent_can_open === 'boolean' ? value.agent_can_open : openContexts.has(`${row.agent_id}:${view.kind}:${view.id}`));
  if (view && !contextOpen) {
    closed.add(view.id);
    Object.assign(view, { name: CANNOT_OPEN, path: '' });
  }
  if (!view && !emailView && !refs.length && !quoteOf) return null;
  const pointed = refs.length
    ? `About: ${refs.map((ref) => (ref.agent_can_open ? `${ref.kind} "${ref.name}" (id ${ref.id})` : `${ref.kind} (id ${ref.id}) ${CANNOT_OPEN}`)).join(', ')}`
    : view ? (closed.has(view.id) ? `About the ${view.kind} (id ${view.id}) ${CANNOT_OPEN}` : `About the ${view.kind} "${view.name}" (id ${view.id})`) : null;
  const line = [email ? inbox!.line(email, note, answering ? row.id : null) : null, pointed].filter(Boolean).join('\n') || null;
  return { view: emailView ?? view, refs, quoteOf, line };
}

/** Rows recorded before the update get their conversation on first read (requests only). */
async function withConversations(service: SupabaseClient, rows: Row[]): Promise<void> {
  for (const row of rows) {
    if (row.chat_conversation_id || row.is_request === false || !('chat_conversation_id' in row)) continue;
    row.chat_conversation_id = await ensureConversation(service, row);
  }
}

type ThreadItem = { id: string; direction: string; text: string; transcript: string | null; created_at: string; is_request?: boolean };

/**
 * The conversation before a message, oldest first, for context. A personal
 * message: this person's messages and the answers to them. A company one:
 * what was recorded for the same agent in that conversation and thread
 * (requests and context) and the agent's answers.
 */
export async function threadBefore(service: SupabaseClient, message: Row, kind: ChatConnectionKind): Promise<ThreadItem[]> {
  const rows = await selectMessages((columns) => {
    let query = service.from('chat_messages').select(columns)
      .eq('connection_id', message.connection_id).eq('conversation_id', message.conversation_id).lt('created_at', message.created_at);
    query = message.thread_id ? query.eq('thread_id', message.thread_id) : query.is('thread_id', null);
    return query.order('created_at', { ascending: false }).limit(THREAD_CONTEXT * (kind === 'company' ? 3 : 2));
  });
  const keep = kind === 'company'
    ? (row: Row) => row.agent_id === message.agent_id
    : (row: Row) => row.direction === 'outbound' || row.member_id === message.member_id;
  // A DM is one person's: their current topic decides what came before (a company channel is everyone's, so it never resets).
  const direct = kind === 'personal' || message.is_direct === true;
  const topic = await topicContext(service, {
    // Earlier messages carried from before a new topic: read with their transcripts once the database has them (the message itself was read so).
    memberId: direct ? message.member_id : null, agentId: message.agent_id, rows: rows.filter(keep), columns: 'transcript' in message ? `${QUOTE_COLUMNS}, transcript` : QUOTE_COLUMNS, keep, answering: { id: message.id, created_at: message.created_at },
    scoped: (query) => {
      let narrowed = query.eq('connection_id', message.connection_id).eq('conversation_id', message.conversation_id);
      narrowed = message.thread_id ? narrowed.eq('thread_id', message.thread_id) : narrowed.is('thread_id', null);
      return kind === 'company' ? narrowed.eq('agent_id', message.agent_id) : narrowed;
    },
  });
  return [...topic.rows.slice(0, THREAD_CONTEXT), ...topic.carried].filter((row) => row.id !== message.id && Date.parse(row.created_at) <= Date.parse(message.created_at))
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at) || String(a.id).localeCompare(String(b.id)))
    .map((row) => ({
      id: row.id, direction: row.direction, text: composeQuotedText(row), transcript: typeof row.transcript === 'string' ? row.transcript : null,
      created_at: row.created_at, ...(kind === 'company' ? { is_request: row.is_request !== false } : {}),
    }));
}

/**
 * The assistant.message webhook's data, exactly as before (deprecated: use
 * chat.message): ids only, never chat text. The message's id and where it
 * came from, its person, the agent, the ids of the thread so far, and where
 * to read and answer it.
 */
export async function assistantMessagePayload(service: SupabaseClient, messageId: string): Promise<Record<string, unknown>> {
  const { data, error } = await service.from('chat_messages').select(LEGACY_COLUMNS).eq('id', messageId).single();
  if (error) throw error;
  const row = data as Row;
  const [connections, people, thread] = await Promise.all([
    connectionsOf(service, [row.connection_id]), peopleOf(service, row.member_id ? [row.member_id] : []), threadBefore(service, row, 'personal'),
  ]);
  return {
    message: {
      id: row.id,
      created_at: row.created_at,
      provider: connections.get(row.connection_id)?.provider ?? 'unknown',
      connection_id: row.connection_id,
      conversation_id: row.conversation_id,
      thread_id: row.thread_id ?? null,
    },
    person: row.member_id ? { id: row.member_id, name: people.get(row.member_id) ?? '' } : null,
    agent_id: row.agent_id,
    thread_ids: thread.map((item) => item.id),
    read: { method: 'GET', path: `/api/v1/assistant/messages/${row.id}` },
    reply: { method: 'POST', path: `/api/v1/assistant/messages/${row.id}/reply` },
  };
}

/**
 * The chat.message webhook's data, for personal and company messages alike:
 * ids only, never chat text. Which connection (and its kind), the channel
 * (DM or not, its mapping and listen mode), the thread, whether it is a
 * request or context, the agent and the sender, the body to mint an act-for
 * pass for a company request, and where to read and answer it (no reply for
 * context).
 */
export async function chatMessagePayload(service: SupabaseClient, messageId: string): Promise<Record<string, unknown>> {
  const [row] = await selectMessages((columns) => service.from('chat_messages').select(columns).eq('id', messageId).single());
  const found = await lookups(service, [row]);
  const message = present(row, found);
  const thread = await threadBefore(service, row, message.connection_kind);
  return {
    message: {
      id: row.id,
      created_at: row.created_at,
      provider: message.provider,
      connection_id: row.connection_id,
      connection_kind: message.connection_kind,
      conversation_id: row.conversation_id,
      thread_id: row.thread_id ?? null,
      external_message_id: row.external_message_id ?? null,
      external_user_id: row.external_user_id ?? null,
    },
    agent_id: row.agent_id,
    connection_kind: message.connection_kind,
    is_request: message.is_request,
    route: message.route,
    channel: message.channel,
    has_attachments: message.attachments.length > 0,
    attachment_count: message.attachments.length,
    // How many quotes it carries (ids only here, as everything else: read the message for their words).
    quote_count: message.quotes?.length ?? 0,
    in_reply_to: message.in_reply_to,
    thread: { id: row.thread_id ?? null, message_ids: thread.map((item) => item.id) },
    person: message.person,
    act_for: message.act_for,
    read: { method: 'GET', path: `/api/v1/chat/messages/${row.id}` },
    reply: message.is_request ? { method: 'POST', path: `/api/v1/chat/messages/${row.id}/reply` } : null,
  };
}

/** The caller must be an agent; on the deprecated routes, a personal one. */
export async function requireCaller(service: SupabaseClient, caller: ChatCaller) {
  const refuse = () => forbidden('Only a person\'s own assistant reads and answers its chat here. Company agents use /api/v1/chat/messages.', { reason: 'not_a_personal_agent' });
  if (caller.access.role !== 'agent') {
    if (caller.personalOnly) throw refuse();
    throw forbidden('Only an agent reads and answers chat', { reason: 'not_an_agent' });
  }
  if (!caller.personalOnly) return;
  if (!caller.access.principal_id) throw refuse();
  const { data } = await service.from('team_members').select('delegate_of').eq('id', caller.memberId).maybeSingle();
  if (!(data as Row | null)?.delegate_of) throw refuse();
}

/**
 * Messages routed to this agent, oldest first: pending (the default:
 * waiting, nothing was sent to a webhook), notified, replied, handled,
 * unrouted, context, or all. Each with the thread so far.
 */
export async function listAssistantMessages(
  service: SupabaseClient,
  caller: ChatCaller,
  filters: { status: string; limit: number },
): Promise<{ messages: (AssistantChatMessage & { thread: ThreadItem[] })[] }> {
  await requireCaller(service, caller);
  // A personal assistant back from a pause polls: what was held for it meanwhile is pending now.
  if (filters.status === 'pending' || filters.status === 'all') {
    const { deliverHeldChat } = await import('./inbound');
    await deliverHeldChat(service, caller.memberId).catch((error) => console.error('[chat] could not deliver held chat', (error as { code?: string })?.code ?? error));
  }
  const rows = await selectMessages((columns) => {
    let query = service.from('chat_messages').select(columns).eq('agent_id', caller.memberId).eq('direction', 'inbound');
    // The default list keeps a request marked unanswered in the last day: a busy agent that gets to it late still sees it.
    if (filters.status === 'pending') query = query.or(`status.eq.pending,and(status.eq.unanswered,created_at.gt.${new Date(Date.now() - 24 * 3600_000).toISOString()})`);
    else if (filters.status !== 'all') query = query.eq('status', filters.status);
    return query.order('created_at').order('id').limit(filters.limit);
  });
  if (rows.length === 0) return { messages: [] };
  await withConversations(service, rows);
  const { found, threads } = await lookupsWithThreads(service, rows, true);
  const presented = rows.map((row) => present(row, found));
  return { messages: presented.map((message, index) => ({ ...message, thread: threads[index] })) };
}

/**
 * A feed wake may arrive twice or out of order. Use only the row loaded by
 * loadOwn, the same safe projection as the inbox, and its oldest-first
 * order. The conversation lease in chat_start still arbitrates races.
 */
export async function dispatchRequest(service: SupabaseClient, row: Row): Promise<AssistantChatMessage> {
  const cutoff = new Date(Date.now() - 24 * 3600_000).toISOString();
  if (!(row.status === 'pending' || row.status === 'notified'
      || (row.status === 'unanswered' && Date.parse(row.created_at) > Date.parse(cutoff)))) {
    throw new ApiError(409, 'CONFLICT', 'This request is no longer pending.', { reason: 'message_done' });
  }
  await withConversations(service, [row]);
  const checkOrder = async () => {
    if (!row.chat_conversation_id) return;
    const { data, error } = await service.from('chat_messages').select('id')
      .eq('chat_conversation_id', row.chat_conversation_id).eq('agent_id', row.agent_id)
      .eq('direction', 'inbound').eq('is_request', true)
      .or(`status.eq.pending,status.eq.notified,and(status.eq.unanswered,created_at.gt.${cutoff})`)
      .order('created_at').order('id').limit(1);
    if (error) fail(error);
    if (data?.[0]?.id !== row.id) {
      throw new ApiError(409, 'CONFLICT', 'Read pending requests in order for this conversation.', { reason: 'earlier_request' });
    }
  };
  const [found] = await Promise.all([lookups(service, [row]), checkOrder()]);
  return present(row, found);
}

/** One message routed to this agent, with its text and the thread so far. Anyone else's reads as missing. */
export async function getAssistantMessage(
  service: SupabaseClient,
  caller: ChatCaller,
  messageId: string,
): Promise<AssistantChatMessage & { thread: ThreadItem[] }> {
  await requireCaller(service, caller);
  const row = await loadOwn(service, caller.memberId, messageId);
  await withConversations(service, [row]);
  const { found, threads } = await lookupsWithThreads(service, [row], true);
  return { ...present(row, found), thread: threads[0] };
}

export async function loadOwn(service: SupabaseClient, agentId: string, messageId: string): Promise<Row> {
  if (!UUID.test(messageId)) throw notFound('Chat message');
  const [row] = await selectMessages((columns) => service.from('chat_messages').select(columns).eq('id', messageId).maybeSingle());
  if (!row || row.direction !== 'inbound' || row.agent_id !== agentId) throw notFound('Chat message');
  return row;
}

const superseded = () => new ApiError(409, 'CONFLICT', 'This request has already been handled.', { reason: 'message_done' });
const notARequest = () => new ApiError(409, 'CONFLICT', 'This message is context from a channel you listen to, not a request: it is never answered', { reason: 'not_a_request' });

/** An https image the provider can fetch, or null. */
const iconUrl = (avatar: unknown): string | null => (typeof avatar === 'string' && /^https:\/\/\S+$/.test(avatar) && avatar.length <= 2000 ? avatar : null);

/**
 * Replies to a message through the provider, under the agent's own name and
 * avatar where the provider allows (Slack). Where it goes:
 * - private: to the sender by DM (Slack opens it; Telegram's is the user).
 * - otherwise where it was said: in its thread unless in_thread is false; a
 *   company answer to a top-level channel message starts a thread on it,
 *   and also_send_to_channel shows it in the channel too (Slack).
 * A company request from a person needs X-Act-For naming them. The reply is
 * recorded either way; a provider refusal answers 502 with its reason.
 */
export async function replyToMessage(
  service: SupabaseClient,
  caller: ChatCaller,
  messageId: string,
  input: ChatReplyInput,
): Promise<ChatReplySent> {
  return (await recordChatReply(service, caller, messageId, input)).sent;
}

export type ChatReplySent = { id: string; status: 'sent'; external_message_id: string | null; reply_to: string; conversation_id: string; private: boolean };

/** What finish adds to a reply (lib/chat/stream.ts): the steps it took and how long it worked, stored on the reply row, and its lease let go. */
export interface ChatReplyExtras {
  steps?: ChatStep[] | null;
  workedMs?: number | null;
  /** Let go of the worker's lease on the request and its conversation, with the reply. */
  release?: boolean;
  /**
   * The streamed draft is not edited: it goes and the reply is sent as a
   * new message (an edit failed or timed out on this server, so a late
   * partial edit could still land over the final text).
   */
  dropDraft?: boolean;
}

/**
 * replyToMessage, also answering the request row and its connection's
 * provider (for finish), and taking what finish adds (extras). The rules,
 * gates and refusals are exactly /reply's.
 */
export async function recordChatReply(
  service: SupabaseClient,
  caller: ChatCaller,
  messageId: string,
  input: ChatReplyInput,
  extras: ChatReplyExtras = {},
): Promise<{ sent: ChatReplySent; message: Row; provider: string; direct: boolean }> {
  await requireCaller(service, caller);
  const message = await loadOwn(service, caller.memberId, messageId);
  if (message.is_request === false) throw notARequest();
  if (message.turn_guard?.superseded_by || (message.turn_guard?.interrupt_of && ['replied', 'handled'].includes(message.status))) throw superseded();
  // Leased by someone else (another agent, or another worker of this one): theirs to answer.
  // The lease, the connection and the agent's name are read together; the lease answers first.
  const [lease, loaded, named] = await Promise.allSettled([
    assertChatLease(service, message, caller.memberId, input.instance_id ?? null),
    loadConnection(service, message.connection_id),
    service.from('team_members').select('name, avatar').eq('id', caller.memberId).maybeSingle(),
  ]);
  if (lease.status === 'rejected') throw lease.reason;
  if (loaded.status === 'rejected') throw loaded.reason;
  const connection = loaded.value;
  const me = named.status === 'fulfilled' ? named.value.data as Row | null : null;
  if (!connection || connection.enabled === false) throw new ApiError(409, 'CONFLICT', 'This chat connection is switched off or was removed', { reason: 'connection_off' });
  const kind = connectionKind(connection);
  if (kind === 'company' && message.member_id) {
    if (!caller.principalId) {
      throw forbidden('Answer a company chat request for the person who wrote it: send X-Act-For with a pass minted for them', {
        reason: 'act_for_required',
        hint: 'POST /api/v1/delegations with the message\'s act_for body, then send its token as X-Act-For with this same key.',
      });
    }
    if (caller.principalId !== message.member_id) {
      throw forbidden('X-Act-For names someone other than the person who wrote this message', { reason: 'act_for_mismatch' });
    }
  }
  const direct = kind === 'personal' || message.is_direct === true;
  // In-app chat: the answer is the record; the person's screen shows it live (lib/chat/app.ts).
  if (connection.provider === APP_CHAT_PROVIDER) {
    const sent = await replyInApp(service, caller.memberId, message, input.text, me, input.instance_id ?? null, extras);
    return { sent, message, provider: APP_CHAT_PROVIDER, direct: true };
  }
  const adapter = chatAdapter(connection.provider);
  if (!adapter) throw new ApiError(501, 'NOT_IMPLEMENTED', `${connection.provider} has no adapter yet`, { reason: 'no_adapter' });
  const credentials = openCredentials(connection as { id: string; credentials: string });
  const goesPrivate = input.private === true && !direct;
  if (goesPrivate && !message.external_user_id) throw new ApiError(409, 'CONFLICT', 'This message has no sender to answer privately', { reason: 'no_sender' });
  // A streamed answer's draft (lib/chat/stream.ts): the reply edits it to the final text.
  const draft = adapter.streamEdit ? streamDraftOf(message.stream_draft) : null;

  // Where it is recorded when the provider refuses before the placement is known (opening a DM).
  let conversationId = message.conversation_id as string;
  let threadId: string | null = input.in_thread === false ? null : message.thread_id ?? null;
  let replyTo: string | null = null;
  let externalId: string | null = null;
  let failure: ChatProviderError | null = null;
  try {
    const { outbound } = await replyPlacement(adapter, credentials, message, input, direct, me);
    ({ conversationId, threadId } = outbound);
    replyTo = outbound.replyTo ?? null;
    const sent = draft && adapter.streamEdit && !extras.dropDraft && sameSpot(draft, outbound)
      ? await finishStreamDraft(adapter, adapter.streamEdit, credentials, draft, outbound, input.text)
      : await sendInsteadOfDraft(adapter, credentials, draft, { ...outbound, text: input.text });
    externalId = sent.externalMessageId;
    // Discord made or dropped a channel webhook: kept sealed for the next reply.
    if (sent.credentials) await storeCredentials(service, connection.id, credentials, sent.credentials);
  } catch (error) {
    if (!(error instanceof ChatProviderError)) throw error;
    failure = error;
  }
  const reply: Row = {
    connection_id: message.connection_id, direction: 'outbound', status: failure ? 'failed' : 'sent',
    conversation_id: conversationId, thread_id: threadId ?? replyTo, external_message_id: externalId,
    member_id: message.member_id, agent_id: caller.memberId, reply_to_id: message.id, text: input.text, error: failure ? failure.message.slice(0, 500) : null,
  };
  let { data, error } = await service.from('chat_messages').insert({ ...reply, ...replyExtras(extras) }).select('id').single();
  // Before 20261211000000_live_chat.sql there are no steps to keep: the reply is kept without them.
  if (error && (error.code === '42703' || error.code === 'PGRST204') && Object.keys(replyExtras(extras)).length) {
    ({ data, error } = await service.from('chat_messages').insert(reply).select('id').single());
  }
  if (error) fail(error);
  if (failure) {
    throw new ApiError(502, 'BAD_GATEWAY', failure.message, { reason: 'provider_refused', provider: failure.provider, code: failure.code });
  }
  const answered = await answerRequest(service, message.id, 'replied');
  // A draft recorded after this reply read the request (another server's slow first send): not the reply, so it goes, after the answer.
  if (answered.draft && answered.draft.messageId !== draft?.messageId) {
    const late = { ...message, stream_draft: draftRow(answered.draft) };
    afterResponse('late stream draft removal', () => dropStreamDraft(service, late));
  }
  // Slack's "working" reaction on the request becomes a tick, best effort, after the answer.
  clearWorkingAfter(service, message, 'replied');
  const sent: ChatReplySent = { id: (data as Row).id, status: 'sent', external_message_id: externalId, reply_to: message.id, conversation_id: conversationId, private: goesPrivate };
  return { sent, message, provider: String(connection.provider), direct };
}

// ── Where a reply goes, and a streamed reply's draft ──────────────────────

/** Who a reply appears from, where the provider lets a bot say (Slack, a Discord channel webhook). */
const senderOf = (me: Row | null): OutboundMessage['as'] => (me ? { username: String(me.name ?? 'Agent'), iconUrl: iconUrl(me.avatar) } : null);

/** Where a reply goes and how send posts it, without the text. */
export interface ReplyPlacement {
  outbound: Omit<OutboundMessage, 'text'>;
  goesPrivate: boolean;
}

/**
 * Where a reply to this request goes (recordChatReply's rules), for a reply
 * and for a streamed answer's draft alike:
 * - private: to the sender by DM (Slack opens it; Telegram's is the user).
 * - otherwise where it was said: in its thread unless in_thread is false; a
 *   company answer to a top-level channel message starts a thread on it,
 *   and also_send_to_channel shows it in the channel too (Slack).
 * Only a private answer calls the provider (to open the DM).
 */
export async function replyPlacement(
  adapter: ChatAdapter,
  credentials: ChatCredentials,
  message: Row,
  input: Pick<ChatReplyInput, 'in_thread' | 'private' | 'also_send_to_channel'>,
  direct: boolean,
  me: Row | null,
): Promise<ReplyPlacement> {
  const goesPrivate = input.private === true && !direct;
  if (goesPrivate && !message.external_user_id) throw new ApiError(409, 'CONFLICT', 'This message has no sender to answer privately', { reason: 'no_sender' });
  let conversationId = message.conversation_id as string;
  let threadId: string | null = input.in_thread === false ? null : message.thread_id ?? null;
  let replyTo: string | null = null;
  if (goesPrivate) {
    conversationId = await adapter.openDirect(credentials, message.external_user_id);
    threadId = null;
  } else if (!direct && input.in_thread !== false && !threadId) {
    // A channel answer starts a thread on the message it answers.
    replyTo = message.external_message_id ?? null;
  }
  return {
    goesPrivate,
    outbound: {
      conversationId, threadId, replyTo, as: senderOf(me),
      broadcast: !goesPrivate && !direct && input.also_send_to_channel === true,
      direct: direct || goesPrivate,
      replyToUser: replyTo ? message.external_user_id ?? null : null,
    },
  };
}

/** A request's stored draft (chat_messages.stream_draft), or null. */
export function streamDraftOf(value: unknown): StreamDraft | null {
  if (!value || typeof value !== 'object') return null;
  const stored = value as Row;
  if (typeof stored.message_id !== 'string' || !stored.message_id || typeof stored.conversation_id !== 'string') return null;
  return {
    conversationId: stored.conversation_id, threadId: typeof stored.thread_id === 'string' ? stored.thread_id : null,
    messageId: stored.message_id, via: stored.via === 'webhook' ? 'webhook' : 'bot',
    replyTo: typeof stored.reply_to === 'string' ? stored.reply_to : null,
  };
}

const draftRow = (draft: StreamDraft) => ({
  message_id: draft.messageId, conversation_id: draft.conversationId, thread_id: draft.threadId, via: draft.via, reply_to: draft.replyTo ?? null,
});

/**
 * Whether a reply goes where the draft is: the same conversation, thread
 * and message it answers under. A private answer, a Slack broadcast or a
 * reply with in_thread false (no longer under the request, where the draft
 * is) does not: the draft goes and the reply is sent.
 */
const sameSpot = (draft: StreamDraft, outbound: Omit<OutboundMessage, 'text'>) => !outbound.broadcast
  && draft.conversationId === outbound.conversationId && (draft.threadId ?? null) === (outbound.threadId ?? null)
  && (draft.replyTo ?? null) === (outbound.replyTo ?? null);

/**
 * Text cut for one edited message: all of it when it fits, else up to the
 * last line break or space before max (a hard cut when there is none near),
 * never inside a character. The rest goes as new messages.
 */
export function splitForEdit(text: string, max: number): [string, string] {
  if (text.length <= max) return [text, ''];
  let cut = text.lastIndexOf('\n', max);
  if (cut < max * 0.6) cut = text.lastIndexOf(' ', max);
  if (cut < max * 0.6) cut = max;
  const code = text.charCodeAt(cut - 1);
  if (code >= 0xd800 && code <= 0xdbff) cut -= 1;
  return [text.slice(0, cut).trimEnd(), text.slice(cut).trimStart()];
}

/** The longest wait for a rate limit the final edit takes before it falls back to a new message. */
export const FINAL_EDIT_WAIT_MAX_MS = 2_000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Removes a draft; a failure is logged, never thrown (the draft is a preview). */
async function removeDraftQuietly(edit: StreamEdit, credentials: ChatCredentials, draft: StreamDraft): Promise<void> {
  try {
    await edit.remove(credentials, draft);
  } catch (error) {
    console.error('[chat] stream draft could not be removed', (error as { code?: string })?.code ?? 'error');
  }
}

/** A reply where no draft can take it: the draft (if any) goes first, then the reply is sent as before. */
async function sendInsteadOfDraft(adapter: ChatAdapter, credentials: ChatCredentials, draft: StreamDraft | null, message: OutboundMessage): Promise<SendResult> {
  if (draft && adapter.streamEdit) await removeDraftQuietly(adapter.streamEdit, credentials, draft);
  return adapter.send(credentials, message);
}

/**
 * The reply into its streamed draft: the draft is edited to the final text
 * (at once, never held for the edit gap). Text over one message's limit:
 * the first part in the draft, the rest sent as new messages. A rate limit
 * of FINAL_EDIT_WAIT_MAX_MS or less is waited out once; any other failure
 * removes the draft (best effort) and sends the whole reply as one new
 * message. Answers the draft's id when it carries the reply.
 */
async function finishStreamDraft(
  adapter: ChatAdapter, edit: StreamEdit, credentials: ChatCredentials, draft: StreamDraft, outbound: Omit<OutboundMessage, 'text'>, text: string,
): Promise<SendResult> {
  const [head, rest] = splitForEdit(text, edit.maxChars);
  let edited = false;
  for (let attempt = 0; attempt < 2 && !edited; attempt++) {
    try {
      await edit.edit(credentials, draft, { ...outbound, text: head });
      edited = true;
    } catch (error) {
      const wait = error instanceof ChatProviderError && error.code === 'rate_limited' ? error.retryAfterMs : null;
      if (attempt === 0 && wait !== null && wait <= FINAL_EDIT_WAIT_MAX_MS) {
        await sleep(wait);
        continue;
      }
      console.error('[chat] final stream edit failed: sending the reply as a new message', (error as { code?: string })?.code ?? 'error');
      break;
    }
  }
  if (!edited) return sendInsteadOfDraft(adapter, credentials, draft, { ...outbound, text });
  if (!rest) return { externalMessageId: draft.messageId };
  const more = await adapter.send(credentials, { ...outbound, text: rest });
  return { externalMessageId: draft.messageId, ...(more.credentials ? { credentials: more.credentials } : {}) };
}

/** What a streamed answer edits with: the adapter, the opened credentials and where its draft goes. */
export interface StreamTarget {
  provider: string;
  connectionId: string;
  adapter: ChatAdapter;
  edit: StreamEdit;
  credentials: ChatCredentials;
  outbound: Omit<OutboundMessage, 'text'>;
  /** A one-to-one chat (the edit gap is shorter there on Telegram). */
  direct: boolean;
}

/**
 * The stream target for a request in a chat app whose adapter edits, from
 * its row, its connection (with sealed credentials) and the agent's name
 * and avatar: where a default reply goes (no private, in its thread). Null
 * when the provider cannot edit or the credentials cannot be read. Calls no
 * provider.
 */
export async function streamTarget(connection: Row, message: Row, me: Row | null): Promise<StreamTarget | null> {
  const adapter = chatAdapter(String(connection.provider ?? ''));
  if (!adapter?.streamEdit || typeof connection.credentials !== 'string') return null;
  let credentials: ChatCredentials;
  try {
    credentials = openCredentials(connection as { id: string; credentials: string });
  } catch {
    return null;
  }
  const direct = connectionKind(connection) === 'personal' || message.is_direct === true;
  const { outbound } = await replyPlacement(adapter, credentials, message, {}, direct, me);
  return { provider: adapter.provider, connectionId: String(connection.id), adapter, edit: adapter.streamEdit, credentials, outbound, direct };
}

/**
 * Marks a request replied or handled and answers the draft on its row as
 * that write found it. A draft's guarded write (recordStreamDraft) needs the
 * request unanswered, so it either commits before this one (and is
 * answered here) or is refused after it: never left beside the reply. A
 * database before 20261212300000 has no draft column: the plain write.
 */
async function answerRequest(service: SupabaseClient, id: string, status: 'replied' | 'handled'): Promise<{ error: { code?: string } | null; draft: StreamDraft | null }> {
  const update = { status, handled_at: new Date().toISOString() };
  const { data, error } = await service.from('chat_messages').update(update).eq('id', id).select('stream_draft');
  if (error && (error.code === '42703' || error.code === 'PGRST204')) {
    const { error: plainError } = await service.from('chat_messages').update(update).eq('id', id);
    return { error: plainError, draft: null };
  }
  return { error, draft: streamDraftOf(((data ?? []) as Row[])[0]?.stream_draft) };
}

/** A request still waiting for its answer: only then may a draft be recorded on it. */
const UNANSWERED = ['pending', 'notified'];

/**
 * Sends a streamed answer's first text where the reply goes (the provider
 * call only: recordStreamDraft keeps it). Throws a ChatProviderError when
 * the provider refuses.
 */
export async function sendStreamDraft(service: SupabaseClient, target: StreamTarget, text: string): Promise<StreamDraft> {
  const sent = await target.adapter.send(target.credentials, { ...target.outbound, text: splitForEdit(text, target.edit.maxChars)[0] });
  if (sent.credentials) {
    // Discord made or dropped a channel webhook: kept sealed for the next reply.
    await storeCredentials(service, target.connectionId, target.credentials, sent.credentials);
    target.credentials = sent.credentials;
  }
  if (!sent.externalMessageId) throw new ChatProviderError(target.provider, 'no_message_id', `${target.provider} did not say which message it sent`);
  return {
    conversationId: target.outbound.conversationId, threadId: target.outbound.threadId, messageId: sent.externalMessageId, via: sent.via ?? 'bot',
    replyTo: target.outbound.replyTo ?? null,
  };
}

/**
 * Records a sent draft on its request in one guarded write: only while the
 * request has none and is still unanswered. When another server's draft got
 * there first, ours is removed and theirs answered. When the request was
 * answered meanwhile (a finish on another server sent the reply as a new
 * message), ours is removed and the answer is null: there is nothing left
 * to stream.
 */
export async function recordStreamDraft(service: SupabaseClient, target: StreamTarget, messageId: string, draft: StreamDraft): Promise<StreamDraft | null> {
  const { data, error } = await service.from('chat_messages').update({ stream_draft: draftRow(draft) })
    .eq('id', messageId).is('stream_draft', null).in('status', UNANSWERED).select('id');
  if (!error && ((data ?? []) as Row[]).length === 1) return draft;
  // Not recorded: another server's draft is the one, the request is answered (or the database cannot keep one). Ours goes.
  await removeDraftQuietly(target.edit, target.credentials, draft);
  if (error) throw error;
  const { data: row, error: readError } = await service.from('chat_messages').select('status, stream_draft').eq('id', messageId).maybeSingle();
  if (readError) throw readError;
  if (!UNANSWERED.includes(String((row as Row | null)?.status ?? ''))) return null;
  const theirs = streamDraftOf((row as Row | null)?.stream_draft);
  if (!theirs) throw new ChatProviderError(target.provider, 'no_draft', 'The streamed message could not be recorded');
  return theirs;
}

/** Removes a draft this server sent and never recorded (its answer finished meanwhile). Best effort; never throws. */
export async function removeStreamDraft(target: StreamTarget, draft: StreamDraft): Promise<void> {
  await removeDraftQuietly(target.edit, target.credentials, draft);
}

/** Edits a streamed answer's draft to the text so far (cut to one message). Throws a ChatProviderError when refused or rate limited. */
export async function editStreamDraft(target: StreamTarget, draft: StreamDraft, text: string): Promise<void> {
  await target.edit.edit(target.credentials, draft, { ...target.outbound, text: splitForEdit(text, target.edit.maxChars)[0] });
}

/**
 * Removes a request's streamed draft, if it has one, and forgets it: for an
 * answer that will not come there (a failed turn with no text, a reply an
 * approval holds). Best effort; never throws.
 */
export async function dropStreamDraft(service: SupabaseClient, message: Row): Promise<void> {
  const draft = streamDraftOf(message.stream_draft);
  if (!draft) return;
  try {
    const connection = await loadConnection(service, message.connection_id);
    const adapter = connection ? chatAdapter(String(connection.provider)) : null;
    if (connection && adapter?.streamEdit) {
      await removeDraftQuietly(adapter.streamEdit, openCredentials(connection as { id: string; credentials: string }), draft);
    }
    await service.from('chat_messages').update({ stream_draft: null }).eq('id', message.id);
  } catch (error) {
    console.error('[chat] stream draft could not be dropped', (error as { code?: string })?.code ?? 'error');
  }
}

/** dropStreamDraft for a request routed to this agent, by id (after an approval held its reply). */
export async function dropStreamDraftFor(service: SupabaseClient, agentId: string, messageId: string): Promise<void> {
  let message: Row;
  try {
    message = await loadOwn(service, agentId, messageId);
  } catch {
    return;
  }
  await dropStreamDraft(service, message);
}

/** The live chat columns a reply carries, when finish sends them (absent before 20261211000000_live_chat.sql: the insert retries without). */
function replyExtras(extras: ChatReplyExtras): Row {
  return {
    ...(extras.steps ? { steps: extras.steps } : {}),
    ...(typeof extras.workedMs === 'number' ? { worked_ms: extras.workedMs } : {}),
  };
}

/**
 * An answer to a message sent from the app: recorded in the person's app
 * conversation, the request marked replied and the typing indicator
 * stopped, in one transaction that touches the person's timeline once
 * (pm.chat_record_app_reply; with extras.release, the worker's lease goes
 * too). A database before 20261211000000_live_chat.sql takes the earlier
 * three writes. When the person asked for it and is away from the app, the
 * answer also goes to their linked chat (forwardAnswerIfAway).
 */
async function replyInApp(service: SupabaseClient, agentId: string, message: Row, text: string, me: Row | null, instance: string | null, extras: ChatReplyExtras) {
  const { data: replyId, error: rpcError } = await service.rpc('chat_record_app_reply', {
    p_message: message.id, p_agent: agentId, p_instance: instance, p_text: text,
    p_steps: extras.steps ?? null, p_worked_ms: typeof extras.workedMs === 'number' ? extras.workedMs : null, p_release: extras.release === true,
  });
  let id = replyId as string | null;
  if (rpcError) {
    if (rpcError.code === 'PCT01') throw superseded();
    if (!['PGRST202', '42883'].includes(rpcError.code ?? '')) fail(rpcError);
    const { data, error } = await service.from('chat_messages').insert({
      connection_id: message.connection_id, direction: 'outbound', status: 'sent', conversation_id: message.conversation_id, thread_id: null, is_direct: true,
      member_id: message.member_id, agent_id: agentId, reply_to_id: message.id, text,
    }).select('id').single();
    if (error?.code === 'PCT01') throw superseded();
    if (error) fail(error);
    id = (data as Row).id as string;
    const { appTypingDone } = await import('./app');
    // The request reads replied and the typing stops together.
    await Promise.all([
      service.from('chat_messages').update({ status: 'replied', handled_at: new Date().toISOString() }).eq('id', message.id),
      message.member_id ? appTypingDone(service, message.member_id, agentId) : null,
    ]);
  }
  if (message.member_id && !message.dedupe_key?.startsWith(APP_PILOT_PREFIX)) {
    const { forwardAnswerIfAway } = await import('./app');
    forwardAnswerIfAway(service, { personId: message.member_id, agentId, agentName: String((me as Row | null)?.name ?? 'Agent'), agentAvatar: (me as Row | null)?.avatar ?? null, text });
  }
  return { id: id as string, status: 'sent' as const, external_message_id: null, reply_to: message.id as string, conversation_id: message.conversation_id as string, private: false };
}

/** Marks a message handled without a reply, so the poll stops listing it. Context is never a request, so never handled. */
export async function markMessageHandled(service: SupabaseClient, caller: ChatCaller, messageId: string, instanceId: string | null = null): Promise<{ id: string; status: string }> {
  await requireCaller(service, caller);
  const message = await loadOwn(service, caller.memberId, messageId);
  if (message.is_request === false) throw notARequest();
  if (message.status === 'replied' || message.status === 'handled') return { id: message.id, status: message.status };
  await assertChatLease(service, message, caller.memberId, instanceId);
  const { error, draft } = await answerRequest(service, message.id, 'handled');
  if (error) fail(error);
  // Nothing is posted for a request handled without a reply; Slack's "working" reaction just comes off.
  clearWorkingAfter(service, message, 'handled');
  // A streamed answer that ends without one: its draft goes, after the answer. The one on the row as it was
  // marked, so a draft recorded after this read the request (another server's slow first send) goes too.
  const showing = draft ? { ...message, stream_draft: draftRow(draft) } : message;
  if (showing.stream_draft) afterResponse('stream draft removal', () => dropStreamDraft(service, showing));
  return { id: message.id, status: 'handled' };
}
