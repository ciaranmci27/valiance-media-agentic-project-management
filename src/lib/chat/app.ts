import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { accessAllows, accessAllowsEntity, resolveMemberAccess } from '@/lib/api/access';
import { afterResponse } from '@/lib/api/after-response';
import { gateAgentWork, loadAgentAccess, memberMayUseAgent, missingHierarchy } from '@/lib/api/agent-access';
import { findPersonalAgent, missingAssistantSchema, readAssistantSettings, readPreferences, statesOf } from '@/lib/api/assistant';
import { ApiError, forbidden, notFound } from '@/lib/api/errors';
import { enabledModuleSet } from '@/lib/modules/server';
import { assertPersonCaller } from '@/lib/api/people-only';
import { companyQuietWords, deliver, deliverHeldChat, quietWords } from './inbound';
import { chatAdapter } from './providers';
import { notRespondingAgents } from './unanswered';
import { chatProviderLabel, type ChatConnectionKind } from './types';
import {
  APP_CHAT_AWAY_HOURLY_LIMIT, APP_CHAT_AWAY_MS, APP_CHAT_DEFAULT_EXAMPLES, APP_CHAT_PAGE, APP_CHAT_PROVIDER, APP_CHAT_WORDS, APP_TYPING_LASTS_SECONDS,
  type AppChatAgent, type AppChatContext, type AppChatMessageView, type AppChatSearchHit, type AppChatSendInput, type AppChatSettingsView,
  type AppChatSummary, type AppChatThread, noticeParts,
} from './app-chat';

/**
 * In-app chat, the server side (vocabulary in app-chat.ts). The app is one
 * more chat channel: a message a person writes here is an ordinary
 * pm.chat_messages row on the app's own connection (provider 'app', one per
 * kind, made on first use), so the agent hears it exactly as one from
 * Telegram, Slack or Discord: chat.message on the event feed and its
 * webhook, claim, typing and the reply route. Nothing about it needs a
 * change on the agent's side.
 *
 * - Who a person may write to: their own assistant (personal kind), and
 *   every company agent that may act for people (agents.act_for) and that
 *   this person may use by the same rule as every other door
 *   (gateAgentWork: its audience, only through its orchestrator, ask
 *   first). Suspended and retired agents are left out. An agent's key is
 *   never a person (403 people_only): an agent never writes as one.
 * - A company agent answers for the person (X-Act-For): it mints the pass
 *   with act_for { provider: 'app', external_id: <person id> }, as for any
 *   chat account, and only within 30 minutes of the person's message.
 * - The timeline: a person's messages with one agent across every channel
 *   (the app, and their DMs on Telegram, Slack and Discord), each with its
 *   channel. Channel conversations stay out: others read those.
 * - Read state and typing live on pm.chat_timelines (one row per person and
 *   agent), which every message change touches: the person's screens refresh
 *   through live sync on it, and read the text here.
 * - Away: when the person asked for it (away_forward) and has not had the
 *   conversation on screen for APP_CHAT_AWAY_MS, an answer to their in-app
 *   message also goes to their linked chat app, through the app's own notice
 *   path (sendSystemChatNotice: their verified account, the hourly per-person
 *   limit). Only the agent's answer goes: never what the person typed.
 *
 * Message text never reaches a log. Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

export interface AppChatPerson {
  id: string;
  access: AccessContext;
  /** 'app' for a signed-in session, 'api' for a person's own key: the channel their access is checked on. */
  channel: 'app' | 'api';
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missingColumn = (error: { code?: string } | null | undefined) => !!error && (error.code === '42703' || error.code === 'PGRST204');
const missingTable = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === '42P01' || error.code === 'PGRST205' || /chat_timelines|app_chat_settings/.test(error.message ?? ''));

const pending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'In-app chat works once the database update 20261204950000_in_app_chat.sql is applied', {
  reason: 'migration_pending', migration: '20261204950000_in_app_chat.sql',
});

function fail(error: { code?: string; message?: string } | null | undefined): never {
  if (missingTable(error) || missingColumn(error) || missingAssistantSchema(error)) throw pending();
  throw error;
}

/** Each conversation on the app connection: one per person (their assistant) or per person and company agent. */
export const appConversationId = (kind: ChatConnectionKind, personId: string, agentId: string) =>
  (kind === 'personal' ? personId : `${personId}:${agentId}`);

/** The marker on a line the app itself says in a conversation (a refusal, a quiet notice): never an agent's answer. */
const APP_NOTICE_PREFIX = 'app:notice:';
/** The ask-first line's marker: its message waits on the agent's managers. */
const ASK_NOTICE = `${APP_NOTICE_PREFIX}ask:`;

// ── The app's connections ────────────────────────────────────────────────

/** The app connection of one kind, made on first use (two requests at once make one: a unique index). */
export async function appConnection(service: SupabaseClient, kind: ChatConnectionKind): Promise<Row> {
  const find = () => service.from('chat_connections').select('id, provider, kind, enabled').eq('provider', APP_CHAT_PROVIDER).eq('kind', kind).maybeSingle();
  const { data, error } = await find();
  if (error) fail(error);
  if (data) return data as Row;
  const { error: insertError } = await service.from('chat_connections').insert({
    provider: APP_CHAT_PROVIDER, kind, display_name: kind === 'personal' ? 'In the app (assistants)' : 'In the app (company AI)', credentials: '', enabled: true,
  });
  if (insertError && insertError.code !== '23505') fail(insertError);
  const again = await find();
  if (again.error) fail(again.error);
  if (!again.data) throw pending();
  return again.data as Row;
}

/** The ids of the app's connections that exist (none before the first message). */
async function appConnectionIds(service: SupabaseClient): Promise<string[]> {
  const { data, error } = await service.from('chat_connections').select('id').eq('provider', APP_CHAT_PROVIDER);
  if (error) fail(error);
  return ((data ?? []) as Row[]).map((row) => row.id as string);
}

/** Every connection's provider and kind (a small table), to tell a DM from a channel. */
async function allConnections(service: SupabaseClient): Promise<Map<string, { provider: string; kind: ChatConnectionKind }>> {
  const { data, error } = await service.from('chat_connections').select('id, provider, kind');
  if (error) fail(error);
  return new Map(((data ?? []) as Row[]).map((row) => [row.id as string, { provider: row.provider as string, kind: row.kind === 'company' ? 'company' : 'personal' }]));
}

// ── Who a person may write to ────────────────────────────────────────────

const AGENT_COLUMNS = 'id, name, avatar, role, status, suspended_by, suspended_at, delegate_of, created_at, agent_role, agent_template_key';

/** A person: an active member who is not an agent. An agent's key is refused (403 people_only). */
export function assertAppPerson(person: AppChatPerson): void {
  assertPersonCaller(person.access);
  if (person.access.status !== 'active') throw forbidden('This account is not active', { reason: 'inactive' });
}

/** May this company agent act for people (it answers for the person who wrote)? */
async function canActFor(service: SupabaseClient, agentId: string): Promise<boolean> {
  const access = await resolveMemberAccess(service, agentId).catch(() => null);
  return !!access && accessAllows(access, 'agents.act_for', 'api');
}

/** Whether this person may use this company agent at all (its audience, its orchestrator); ask-first agents count as reachable. */
async function personMayReach(service: SupabaseClient, agentId: string, personId: string): Promise<boolean> {
  try {
    await gateAgentWork(service, { agentId, personId, byAgentId: null, entry: 'chat', target: '', ask: false });
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.statusCode === 403) return false;
    throw error;
  }
}

/**
 * Which company agents may act for people (agents.act_for on the API
 * channel), all in two reads: the agent role's grants, then each agent's
 * allow and deny overrides (a deny wins), as resolveMemberAccess decides it.
 */
async function actForAgents(service: SupabaseClient, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [roleResult, overrideResult] = await Promise.all([
    service.from('role_permissions').select('permission_key').eq('role', 'agent').eq('access_channel', 'api').eq('permission_key', 'agents.act_for'),
    service.from('team_member_permissions').select('member_id, effect').in('member_id', ids).eq('access_channel', 'api').eq('permission_key', 'agents.act_for'),
  ]);
  if (roleResult.error) fail(roleResult.error);
  if (overrideResult.error) fail(overrideResult.error);
  const byRole = (roleResult.data ?? []).length > 0;
  const overrides = (overrideResult.data ?? []) as Row[];
  return new Set(ids.filter((id) => {
    const mine = overrides.filter((row) => row.member_id === id);
    if (mine.some((row) => row.effect !== 'allow')) return false;
    return byRole || mine.some((row) => row.effect === 'allow');
  }));
}

/**
 * Of these company agents, the ones this person may reach, in a fixed number
 * of reads: not only through an orchestrator (loadAgentAccess), and in their
 * audience and every orchestrator's above (pm.agents_member_may_use, one
 * call). Ask-first agents count as reachable: writing asks their managers.
 */
async function reachableCompany(service: SupabaseClient, personId: string, rows: Row[]): Promise<Row[]> {
  const ids = rows.map((row) => row.id as string);
  if (ids.length === 0) return [];
  const [actFor, access, mayUse] = await Promise.all([actForAgents(service, ids), loadAgentAccess(service, ids), mayUseAgents(service, personId, ids)]);
  return rows.filter((row) => {
    const at = access.get(row.id);
    return actFor.has(row.id) && mayUse.has(row.id) && !(at?.orchestrator_id && !at.reachable_directly);
  });
}

async function mayUseAgents(service: SupabaseClient, personId: string, ids: string[]): Promise<Set<string>> {
  const { data, error } = await service.rpc('agents_member_may_use', { p_member: personId, p_agents: ids });
  if (!error) return new Set((data ?? []) as string[]);
  // Before this update's function: one check per agent, as before.
  if (!missingHierarchy(error) && !/agents_member_may_use/.test(error.message ?? '') && error.code !== 'PGRST202') throw error;
  const each = await Promise.all(ids.map((id) => memberMayUseAgent(service, id, personId)));
  return new Set(ids.filter((_, index) => each[index]));
}

/** The agents this person may write to, with their rows: their own assistant first, then company agents by name. */
async function reachableRows(service: SupabaseClient, personId: string): Promise<{ assistant: Row | null; company: Row[] }> {
  const [assistantRow, { data, error }] = await Promise.all([
    findPersonalAgent(service, personId),
    service.from('team_members').select(AGENT_COLUMNS).eq('role', 'agent').is('delegate_of', null).neq('status', 'suspended').order('name').limit(200),
  ]);
  if (error) fail(error);
  // Retired agents are suspended, so they are already left out here.
  const company = await reachableCompany(service, personId, (data ?? []) as Row[]);
  let assistant: Row | null = null;
  if (assistantRow && assistantRow.status !== 'suspended') {
    const { data: full } = await service.from('team_members').select(AGENT_COLUMNS).eq('id', assistantRow.id).maybeSingle();
    assistant = (full as Row | null) ?? assistantRow;
  } else if (assistantRow) {
    // Paused by an admin (suspended): still theirs, still listed, on hold.
    assistant = assistantRow;
  }
  return { assistant, company };
}

/** The agent's state in the app's words, from the one state every screen uses (statesOf). */
function appState(status: { state: string; reason?: string | null; hostDown?: boolean } | undefined): Pick<AppChatAgent, 'state' | 'state_words'> {
  if (!status) return { state: 'ready', state_words: null };
  switch (status.state) {
    case 'working': return { state: 'ready', state_words: null };
    case 'paused': return { state: 'paused', state_words: 'Paused' };
    case 'on_hold': return { state: 'on_hold', state_words: status.hostDown ? "Can't answer right now" : 'On hold' };
    case 'getting_ready': return { state: 'offline', state_words: 'Getting ready' };
    default: return { state: 'offline', state_words: "Can't answer right now" };
  }
}

async function presentAgents(service: SupabaseClient, rows: { row: Row; kind: 'assistant' | 'company' }[], working: Map<string, string | null>): Promise<AppChatAgent[]> {
  const [states, quiet] = rows.length
    ? await Promise.all([statesOf(service, rows.map((entry) => entry.row)), notRespondingAgents(service, rows.map((entry) => entry.row.id as string))])
    : [new Map(), new Set<string>()];
  const tones = new Map<string, number | null>();
  for (const entry of rows.filter((item) => item.kind === 'assistant')) {
    tones.set(entry.row.id, (await readPreferences(service, entry.row.id).catch(() => null))?.avatar_tone ?? null);
  }
  return rows.map(({ row, kind }) => {
    const state = appState(states.get(row.id));
    const until = working.get(row.id);
    const busy = state.state === 'ready' && !!until && Date.parse(until) > Date.now();
    return {
      id: row.id,
      name: row.name ?? 'Agent',
      avatar: typeof row.avatar === 'string' && row.avatar ? row.avatar : null,
      avatar_tone: tones.get(row.id) ?? null,
      kind,
      role: kind === 'assistant' ? 'Your assistant' : roleWords(row.agent_role),
      ...(busy ? { state: 'working' as const, state_words: 'Working' }
        : state.state === 'ready' && quiet.has(row.id) ? { state: 'not_responding' as const, state_words: 'Not responding' }
          : state),
    };
  });
}

const roleWords = (role: unknown): string | null => {
  if (typeof role !== 'string' || !role) return null;
  const words = role.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The agent row a person writes to, checked: their own assistant, or a company agent they may reach. 404 otherwise. */
async function agentFor(service: SupabaseClient, personId: string, agentId: string): Promise<{ row: Row; kind: 'assistant' | 'company' }> {
  if (!UUID.test(agentId)) throw notFound('Agent');
  const { data, error } = await service.from('team_members').select(AGENT_COLUMNS).eq('id', agentId).maybeSingle();
  if (error) fail(error);
  const row = data as Row | null;
  if (!row || row.role !== 'agent') throw notFound('Agent');
  if (row.delegate_of) {
    // Someone else's assistant is never theirs to write to, and reads as missing.
    if (row.delegate_of !== personId) throw notFound('Agent');
    return { row, kind: 'assistant' };
  }
  // A retired agent is suspended too.
  if (row.status === 'suspended') {
    throw forbidden(`${row.name} can't take messages right now`, { reason: 'agent_suspended' });
  }
  if (!(await canActFor(service, row.id))) {
    throw forbidden(`${row.name} can't answer people yet: an Owner grants it Act for a person first`, { reason: 'agent_cannot_act_for', needs: 'agents.act_for' });
  }
  return { row, kind: 'company' };
}

// ── Timelines ────────────────────────────────────────────────────────────

async function timelinesOf(service: SupabaseClient, personId: string): Promise<Map<string, Row>> {
  const { data, error } = await service.from('chat_timelines').select('agent_id, last_message_at, read_at, typing_until').eq('member_id', personId);
  if (error) fail(error);
  return new Map(((data ?? []) as Row[]).map((row) => [row.agent_id as string, row]));
}

const OPEN = ['pending', 'notified'];

/**
 * Until when each agent shows it is working on one of this person's in-app
 * messages: a live lease on an open request (the message, or its whole
 * conversation), or its typing call. Null when it is not.
 */
async function workingUntil(service: SupabaseClient, personId: string, agentIds: string[], appIds: string[], timelines: Map<string, Row>): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const now = Date.now();
  const later = (a: string | null | undefined, b: string | null | undefined) => {
    const ta = a ? Date.parse(a) : NaN;
    const tb = b ? Date.parse(b) : NaN;
    if (!(ta > now) && !(tb > now)) return null;
    return (ta > now ? ta : 0) >= (tb > now ? tb : 0) ? a! : b!;
  };
  for (const id of agentIds) out.set(id, later(timelines.get(id)?.typing_until, null));
  if (appIds.length === 0 || agentIds.length === 0) return out;
  const { data, error } = await service.from('chat_messages').select('agent_id, claim_expires_at, chat_conversation_id')
    .eq('member_id', personId).eq('direction', 'inbound').in('connection_id', appIds).in('agent_id', agentIds).in('status', OPEN)
    .order('created_at', { ascending: false }).limit(100);
  if (error) fail(error);
  const open = (data ?? []) as Row[];
  for (const row of open) out.set(row.agent_id, later(out.get(row.agent_id), row.claim_expires_at));
  const conversations = [...new Set(open.map((row) => row.chat_conversation_id).filter(Boolean))] as string[];
  if (conversations.length) {
    const { data: leases } = await service.from('chat_conversations').select('id, holder_agent_id, claim_expires_at').in('id', conversations);
    for (const lease of (leases ?? []) as Row[]) {
      if (!lease.holder_agent_id || !agentIds.includes(lease.holder_agent_id)) continue;
      out.set(lease.holder_agent_id, later(out.get(lease.holder_agent_id), lease.claim_expires_at));
    }
  }
  return out;
}

/**
 * A row is part of a person's timeline with an agent: the app, a personal
 * bot, or a DM with a company bot. Never a channel. A company agent's reply
 * is recorded without is_direct: it belongs when the request it answers was
 * a DM (directAnswered, from directRequestsOf).
 */
function inTimeline(row: Row, connections: Map<string, { provider: string; kind: ChatConnectionKind }>, directAnswered: Set<string>): boolean {
  const connection = connections.get(row.connection_id);
  if (!connection) return false;
  if (row.is_request === false) return false;
  if (connection.provider === APP_CHAT_PROVIDER || connection.kind === 'personal') return true;
  if (row.is_direct === true) return true;
  return row.direction === 'outbound' && row.is_direct == null && !!row.reply_to_id && directAnswered.has(row.reply_to_id);
}

/** Of the requests these company replies answer, the ones sent in a DM: one read per 200 replies. */
async function directRequestsOf(service: SupabaseClient, rows: Row[], connections: Map<string, { provider: string; kind: ChatConnectionKind }>): Promise<Set<string>> {
  const ids = [...new Set(rows.filter((row) => row.direction === 'outbound' && row.is_direct == null && row.reply_to_id
    && connections.get(row.connection_id)?.kind === 'company' && connections.get(row.connection_id)?.provider !== APP_CHAT_PROVIDER)
    .map((row) => row.reply_to_id as string))];
  const out = new Set<string>();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await service.from('chat_messages').select('id').in('id', ids.slice(i, i + 200)).eq('is_direct', true);
    if (error) fail(error);
    for (const row of (data ?? []) as Row[]) out.add(row.id as string);
  }
  return out;
}

function readContext(value: unknown): AppChatContext | null {
  if (!value || typeof value !== 'object') return null;
  const v = value as Row;
  if ((v.kind !== 'task' && v.kind !== 'project') || typeof v.id !== 'string') return null;
  return { kind: v.kind, id: v.id, name: typeof v.name === 'string' ? v.name : '', path: typeof v.path === 'string' ? v.path : '' };
}

/** The messages among these rows whose managers were asked first: the app's ask-first line answers them. */
const askedIn = (rows: Row[]) => new Set(rows.map((row) => (typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith(ASK_NOTICE) ? row.reply_to_id : null)).filter(Boolean) as string[]);

function presentMessage(row: Row, connections: Map<string, { provider: string; kind: ChatConnectionKind }>, asked: Set<string> = new Set()): AppChatMessageView {
  const notice = typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith(APP_NOTICE_PREFIX);
  const mine = row.direction === 'inbound';
  const status: AppChatMessageView['status'] = !mine ? null
    : row.status === 'replied' ? 'answered'
      : row.status === 'handled' ? 'handled'
        : row.status === 'unrouted' && row.handled_at ? 'not_sent'
          : row.status === 'unanswered' ? 'unanswered'
            : 'waiting';
  const clientId = mine && typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith('app:c:') ? row.dedupe_key.split(':').slice(3).join(':') : null;
  const stored = Array.isArray(row.attachments) ? row.attachments as Row[] : [];
  return {
    id: row.id,
    from: notice ? 'app' : mine ? 'me' : 'agent',
    // The text as stored (the contract); a line the app said also carries where it points as link, which the app shows instead of the path.
    text: row.text ?? '',
    ...(notice ? { link: noticeParts(row.text ?? '').link } : {}),
    at: row.created_at,
    provider: connections.get(row.connection_id)?.provider ?? 'unknown',
    status,
    hold: !mine || row.status !== 'unrouted' ? null : !row.handled_at ? 'held' : asked.has(row.id) ? 'approval' : null,
    context: readContext(row.app_context),
    reply_to: !mine ? row.reply_to_id ?? null : null,
    client_id: clientId,
    attachments: stored.map((item) => ({ kind: typeof item?.kind === 'string' ? item.kind : 'document', name: typeof item?.name === 'string' ? item.name : null })),
  };
}

const ROW_COLUMNS = 'id, connection_id, direction, status, text, created_at, member_id, agent_id, is_request, is_direct, reply_to_id, handled_at, dedupe_key, attachments, app_context';

// ── Reads ────────────────────────────────────────────────────────────────

/** The person's chats: every agent they may write to (their assistant first), the last message with each, and how many answers are unread. */
export async function listAppChats(service: SupabaseClient, person: AppChatPerson): Promise<{ chats: AppChatSummary[] }> {
  assertAppPerson(person);
  const [{ assistant, company }, timelines, appIds, connections] = await Promise.all([
    reachableRows(service, person.id), timelinesOf(service, person.id), appConnectionIds(service), allConnections(service),
  ]);
  const entries = [...(assistant ? [{ row: assistant, kind: 'assistant' as const }] : []), ...company.map((row) => ({ row, kind: 'company' as const }))];
  const ids = entries.map((entry) => entry.row.id as string);
  const working = await workingUntil(service, person.id, ids, appIds, timelines);
  const agents = await presentAgents(service, entries, working);

  // The newest messages with these agents, to find each one's last message.
  const last = new Map<string, AppChatMessageView>();
  if (ids.length) {
    const { data, error } = await service.from('chat_messages').select(ROW_COLUMNS).eq('member_id', person.id).in('agent_id', ids)
      .order('created_at', { ascending: false }).limit(Math.min(40 * ids.length, 1000));
    if (error) fail(error);
    const direct = await directRequestsOf(service, (data ?? []) as Row[], connections);
    for (const row of (data ?? []) as Row[]) {
      if (last.has(row.agent_id) || !inTimeline(row, connections, direct)) continue;
      last.set(row.agent_id, presentMessage(row, connections));
    }
  }
  const unread = await unreadCounts(service, person.id, ids, appIds, timelines);
  const chats: AppChatSummary[] = agents.map((agent) => {
    const message = last.get(agent.id);
    return {
      agent,
      last_message: message ? { text: message.text.slice(0, 200), from: message.from === 'me' ? 'me' : 'agent', at: message.at, provider: message.provider, status: message.status } : null,
      unread: unread.get(agent.id) ?? 0,
      read_at: timelines.get(agent.id)?.read_at ?? null,
    };
  });
  // Your assistant first, then whoever you talked to last, then by name.
  chats.sort((a, b) => Number(b.agent.kind === 'assistant') - Number(a.agent.kind === 'assistant')
    || (b.last_message?.at ?? '').localeCompare(a.last_message?.at ?? '')
    || a.agent.name.localeCompare(b.agent.name));
  return { chats };
}

/** Answers in the app (and app notices) after the person last read each conversation. */
async function unreadCounts(service: SupabaseClient, personId: string, agentIds: string[], appIds: string[], timelines: Map<string, Row>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (agentIds.length === 0 || appIds.length === 0) return out;
  const reads = agentIds.map((id) => timelines.get(id)?.read_at ?? null);
  const since = reads.some((at) => at === null) ? null : reads.reduce((min, at) => (at! < min! ? at : min), reads[0]);
  let query = service.from('chat_messages').select('agent_id, created_at').eq('member_id', personId).eq('direction', 'outbound')
    .in('connection_id', appIds).in('agent_id', agentIds);
  if (since) query = query.gt('created_at', since);
  const { data, error } = await query.order('created_at', { ascending: false }).limit(1000);
  if (error) fail(error);
  for (const row of (data ?? []) as Row[]) {
    const read = timelines.get(row.agent_id)?.read_at;
    if (read && row.created_at <= read) continue;
    out.set(row.agent_id, (out.get(row.agent_id) ?? 0) + 1);
  }
  return out;
}

/** How many answers wait unread in the app, over every agent: the dot on the Ask button. */
export async function appChatUnread(service: SupabaseClient, person: AppChatPerson): Promise<{ unread: number; agents: string[]; working: string[]; working_until: string | null; available: boolean }> {
  assertAppPerson(person);
  const [timelines, appIds] = await Promise.all([timelinesOf(service, person.id), appConnectionIds(service)]);
  const ids = [...timelines.keys()];
  const [counts, busy] = await Promise.all([unreadCounts(service, person.id, ids, appIds, timelines), workingUntil(service, person.id, ids, appIds, timelines)]);
  const agents = [...counts.entries()].filter(([, n]) => n > 0).map(([id]) => id);
  // Who is working on one of yours right now (a lease or typing): the Ask button shows the typing dots.
  const working = [...busy.entries()].filter(([, until]) => !!until).map(([id]) => id);
  const workingUntilAt = [...busy.values()].filter((until): until is string => !!until).sort().pop() ?? null;
  return { unread: [...counts.values()].reduce((sum, n) => sum + n, 0), agents, working, working_until: workingUntilAt, available: ids.length > 0 || await anyAgentToAsk(service, person.id) };
}

/** Whether this person has anyone to write to: their own assistant, or the first company agent they may reach. */
async function anyAgentToAsk(service: SupabaseClient, personId: string): Promise<boolean> {
  if (await findPersonalAgent(service, personId)) return true;
  const { data, error } = await service.from('team_members').select('id').eq('role', 'agent').is('delegate_of', null).neq('status', 'suspended').limit(200);
  if (error) fail(error);
  return (await reachableCompany(service, personId, (data ?? []) as Row[])).length > 0;
}

/** Example prompts for an agent: its template's role, else by kind. */
const ROLE_EXAMPLES: Record<string, string[]> = {
  orchestrator: ['What is everyone working on?', 'Hand this to the right agent: tidy up the overdue tasks', 'What is blocked right now?'],
  builder: ['What are you building right now?', 'Pick up the next task assigned to you', 'What did you finish today?'],
  reporter: ['Give me this week\'s summary', 'Which projects are behind?', 'What changed since Monday?'],
  'weekly-reporter': ['Give me this week\'s summary', 'Which projects are behind?', 'What changed since Monday?'],
  watcher: ['Is anything failing right now?', 'What did your last check find?', 'Which findings are still open?'],
  triage: ['What came into the Inbox today?', 'Anything urgent waiting on me?', 'Which emails still need a reply?'],
};

function examplesFor(row: Row, kind: 'assistant' | 'company'): string[] {
  if (kind === 'assistant') return APP_CHAT_DEFAULT_EXAMPLES.assistant;
  return ROLE_EXAMPLES[row.agent_role as string] ?? ROLE_EXAMPLES[row.agent_template_key as string] ?? APP_CHAT_DEFAULT_EXAMPLES.company;
}

/** One timeline: the person's messages with an agent across channels, newest page first (before: a message id to page back from). */
export async function getAppThread(service: SupabaseClient, person: AppChatPerson, agentId: string, options: { before?: string | null; limit?: number } = {}): Promise<AppChatThread> {
  assertAppPerson(person);
  const [target, reachable, timelines, appIds, connections] = await Promise.all([
    agentFor(service, person.id, agentId).catch(async (error) => {
      // A company agent no longer reachable keeps its history readable.
      if (!(error instanceof ApiError) || error.statusCode !== 403) throw error;
      const { data } = await service.from('team_members').select(AGENT_COLUMNS).eq('id', agentId).maybeSingle();
      return { row: data as Row, kind: 'company' as const };
    }),
    UUID.test(agentId) ? personMayReach(service, agentId, person.id) : Promise.resolve(false),
    timelinesOf(service, person.id), appConnectionIds(service), allConnections(service),
  ]);
  if (target.kind === 'company' && !reachable) {
    const { data: any } = await service.from('chat_messages').select('id').eq('member_id', person.id).eq('agent_id', agentId).limit(1);
    if (!(any ?? []).length) throw notFound('Agent');
  }
  const limit = Math.min(Math.max(options.limit ?? APP_CHAT_PAGE, 1), 100);
  let query = service.from('chat_messages').select(ROW_COLUMNS).eq('member_id', person.id).eq('agent_id', agentId);
  if (options.before) {
    if (!UUID.test(options.before)) throw notFound('Message');
    const { data: anchor } = await service.from('chat_messages').select('created_at, member_id').eq('id', options.before).maybeSingle();
    if (!anchor || (anchor as Row).member_id !== person.id) throw notFound('Message');
    query = query.lt('created_at', (anchor as Row).created_at);
  }
  // Read a little past the page: channel messages are left out after.
  const { data, error } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit * 2 + 1);
  if (error) fail(error);
  const direct = await directRequestsOf(service, (data ?? []) as Row[], connections);
  const rows = ((data ?? []) as Row[]).filter((row) => inTimeline(row, connections, direct));
  const page = rows.slice(0, limit);
  const asked = askedIn(rows);
  const working = await workingUntil(service, person.id, [agentId], appIds, timelines);
  const [agent] = await presentAgents(service, [target], working);
  return {
    agent,
    messages: page.reverse().map((row) => presentMessage(row, connections, asked)),
    has_more: rows.length > limit || (data ?? []).length > limit * 2,
    read_at: timelines.get(agentId)?.read_at ?? null,
    working_until: working.get(agentId) ?? null,
    examples: examplesFor(target.row, target.kind),
  };
}

/** Searches the person's own messages and the answers to them, across agents and channels, newest first. */
export async function searchAppChat(service: SupabaseClient, person: AppChatPerson, q: string): Promise<{ results: AppChatSearchHit[] }> {
  assertAppPerson(person);
  const term = q.trim().slice(0, 100);
  if (term.length < 2) return { results: [] };
  const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const connections = await allConnections(service);
  const { data, error } = await service.from('chat_messages').select(ROW_COLUMNS).eq('member_id', person.id).not('agent_id', 'is', null)
    .ilike('text', pattern).order('created_at', { ascending: false }).limit(60);
  if (error) fail(error);
  const direct = await directRequestsOf(service, (data ?? []) as Row[], connections);
  const rows = ((data ?? []) as Row[]).filter((row) => inTimeline(row, connections, direct)).slice(0, 30);
  const agentIds = [...new Set(rows.map((row) => row.agent_id as string))];
  const { data: agents } = agentIds.length ? await service.from('team_members').select('id, name, avatar, delegate_of').in('id', agentIds) : { data: [] };
  const byId = new Map(((agents ?? []) as Row[]).map((row) => [row.id as string, row]));
  return {
    results: rows.filter((row) => byId.has(row.agent_id)).map((row) => {
      const agent = byId.get(row.agent_id)!;
      const message = presentMessage(row, connections);
      return {
        agent: { id: agent.id, name: agent.name, avatar: agent.avatar || null, avatar_tone: null, kind: agent.delegate_of ? 'assistant' : 'company' },
        message: { id: message.id, from: message.from, text: message.text, at: message.at, provider: message.provider },
      };
    }),
  };
}

// ── Writes ───────────────────────────────────────────────────────────────

/**
 * The person has this conversation on screen now (a heartbeat, kept out of
 * live sync), and unless seen_only, has read everything in it up to now.
 */
export async function markAppChatRead(service: SupabaseClient, person: AppChatPerson, agentId: string, seenOnly = false): Promise<{ agent_id: string; read_at: string | null; seen_at: string }> {
  assertAppPerson(person);
  if (!UUID.test(agentId)) throw notFound('Agent');
  const { data: agent } = await service.from('team_members').select('id, role').eq('id', agentId).maybeSingle();
  if (!agent || (agent as Row).role !== 'agent') throw notFound('Agent');
  const now = new Date().toISOString();
  const { error: seenError } = await service.from('app_chat_settings').upsert({ member_id: person.id, seen_agent_id: agentId, seen_at: now, updated_at: now }, { onConflict: 'member_id' });
  if (seenError) fail(seenError);
  let readAt: string | null = null;
  if (seenOnly) {
    const { data: existing, error: readError } = await service.from('chat_timelines').select('read_at').eq('member_id', person.id).eq('agent_id', agentId).maybeSingle();
    if (readError) fail(readError);
    readAt = (existing as Row | null)?.read_at ?? null;
  } else {
    const { error } = await service.from('chat_timelines').upsert({ member_id: person.id, agent_id: agentId, read_at: now, updated_at: now }, { onConflict: 'member_id,agent_id' });
    if (error) fail(error);
    readAt = now;
  }
  return { agent_id: agentId, read_at: readAt, seen_at: now };
}

/** Resolves what a message is about, only when the person may open it; 404 otherwise (nobody learns what exists). */
async function resolveContext(service: SupabaseClient, person: AppChatPerson, input: AppChatSendInput['context']): Promise<AppChatContext | null> {
  if (!input) return null;
  if ('task_id' in input) {
    const ok = await accessAllowsEntity(service, person.access, person.id, 'task', input.task_id, person.channel);
    if (!ok) throw notFound('Task');
    const { data } = await service.from('tasks').select('id, title, project_id').eq('id', input.task_id).is('deleted_at', null).maybeSingle();
    const task = data as Row | null;
    if (!task) throw notFound('Task');
    return { kind: 'task', id: task.id, name: String(task.title ?? '').slice(0, 200), path: `/projects/${task.project_id}/tasks/${task.id}` };
  }
  const ok = await accessAllowsEntity(service, person.access, person.id, 'project', input.project_id, person.channel);
  if (!ok) throw notFound('Project');
  const { data } = await service.from('projects').select('id, name').eq('id', input.project_id).is('deleted_at', null).maybeSingle();
  const project = data as Row | null;
  if (!project) throw notFound('Project');
  return { kind: 'project', id: project.id, name: String(project.name ?? '').slice(0, 200), path: `/projects/${project.id}` };
}

async function personName(service: SupabaseClient, id: string): Promise<string> {
  const { data } = await service.from('team_members').select('name').eq('id', id).maybeSingle();
  return String((data as Row | null)?.name ?? '').trim() || 'Someone';
}

/** A line the app says in a conversation (never an agent's answer). With a marker, at most once per marker (a spell, a refusal). */
async function appNotice(service: SupabaseClient, at: { connectionId: string; conversationId: string; personId: string; agentId: string; replyToId: string }, text: string, marker: string): Promise<void> {
  const { error } = await service.from('chat_messages').insert({
    connection_id: at.connectionId, direction: 'outbound', status: 'sent', conversation_id: at.conversationId, is_direct: true,
    member_id: at.personId, agent_id: at.agentId, reply_to_id: at.replyToId, text, dedupe_key: `${APP_NOTICE_PREFIX}${marker}`.slice(0, 255),
  });
  if (error && error.code !== '23505') console.error('[chat] app notice could not be recorded', error.code);
}

export interface AppChatSendResult {
  message: AppChatMessageView;
  /** sent: on its way to the agent. held: kept for the assistant until it is resumed. awaiting_approval: its managers were asked first. not_sent: the agent can't take it. */
  delivery: 'sent' | 'held' | 'awaiting_approval' | 'not_sent';
  /** A line the app added to the conversation (why it was held or not sent), or null. */
  notice: string | null;
}

/**
 * A person writes to an agent from the app. Recorded on the app connection
 * of the agent's kind and delivered as any chat message: the event feed's
 * chat.message (a trigger) and the agent's webhook. A retry with the same
 * client_id is the same message.
 */
export async function sendAppMessage(service: SupabaseClient, person: AppChatPerson, input: AppChatSendInput): Promise<AppChatSendResult> {
  assertAppPerson(person);
  const target = await agentFor(service, person.id, input.agent_id);
  const kind: ChatConnectionKind = target.kind === 'assistant' ? 'personal' : 'company';
  const [connection, context, modules] = await Promise.all([appConnection(service, kind), resolveContext(service, person, input.context), enabledModuleSet(service)]);
  const conversationId = appConversationId(kind, person.id, target.row.id);
  const connections = await allConnections(service);
  const dedupe = input.client_id ? `app:c:${person.id}:${input.client_id}` : null;

  if (dedupe) {
    const { data: seen } = await service.from('chat_messages').select(ROW_COLUMNS).eq('connection_id', connection.id).eq('dedupe_key', dedupe).maybeSingle();
    if (seen) {
      const again = seen as Row;
      const { data: notice } = again.status === 'unrouted' && again.handled_at
        ? await service.from('chat_messages').select('id').eq('connection_id', connection.id).eq('dedupe_key', `${ASK_NOTICE}${again.id}`).maybeSingle()
        : { data: null };
      const asked = notice ? new Set([again.id as string]) : new Set<string>();
      return { message: presentMessage(again, connections, asked), delivery: asked.size ? 'awaiting_approval' : again.status === 'unrouted' ? (again.handled_at ? 'not_sent' : 'held') : 'sent', notice: null };
    }
  }

  const base: Row = {
    connection_id: connection.id, direction: 'inbound', conversation_id: conversationId, thread_id: null,
    external_user_id: person.id, member_id: person.id, agent_id: target.row.id, is_direct: true, is_request: true,
    route: kind === 'company' ? 'direct' : null, text: input.text, dedupe_key: dedupe, ...(context ? { app_context: context } : {}),
  };
  const record = async (fields: Row): Promise<Row> => {
    const { data, error } = await service.from('chat_messages').insert({ ...base, ...fields }).select(ROW_COLUMNS).single();
    if (error?.code === '23505' && dedupe) {
      const { data: raced } = await service.from('chat_messages').select(ROW_COLUMNS).eq('connection_id', connection.id).eq('dedupe_key', dedupe).single();
      return raced as Row;
    }
    if (error) fail(error);
    return data as Row;
  };
  const at = (row: Row) => ({ connectionId: connection.id, conversationId, personId: person.id, agentId: target.row.id, replyToId: row.id as string });

  // A company agent: the same check as every other door (403 agent_not_available), with ask first.
  if (kind === 'company') {
    const asked = await gateAgentWork(service, {
      agentId: target.row.id, personId: person.id, byAgentId: null, entry: 'chat',
      target: `chat:${connection.id}:${conversationId}`,
      ask: { summary: `${await personName(service, person.id)} wants to use ${target.row.name} in the app's chat` },
    });
    if (asked) {
      const row = await record({ status: 'unrouted', handled_at: new Date().toISOString() });
      const words = APP_CHAT_WORDS.askFirst(target.row.name);
      await appNotice(service, at(row), words, `ask:${row.id}`);
      return { message: presentMessage(row, connections, new Set([row.id as string])), delivery: 'awaiting_approval', notice: words };
    }
  }

  const status = (await statesOf(service, [target.row])).get(target.row.id)!;
  const spell = `${status.state}:${status.reason ?? ''}:${status.since ?? ''}`;
  let quiet: string | null;
  if (kind === 'personal') {
    const settings = await readAssistantSettings(service);
    quiet = quietWords(status, target.row.name, settings.label, '/assistant', 'admin');
    // Paused by its person or an admin: held for it, sent when it works again.
    if (status.state === 'paused' || (status.state === 'on_hold' && status.reason === 'paused_by_admin')) {
      const row = await record({ status: 'unrouted' });
      if (quiet) await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
      return { message: presentMessage(row, connections), delivery: 'held', notice: quiet };
    }
    await deliverHeldChat(service, target.row.id);
  } else {
    quiet = companyQuietWords(status, target.row.name);
    if (target.row.status === 'suspended') {
      const row = await record({ status: 'unrouted', handled_at: new Date().toISOString() });
      if (quiet) await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
      return { message: presentMessage(row, connections), delivery: 'not_sent', notice: quiet };
    }
  }

  const row = await record({ status: 'pending' });
  await deliver(service, row.id, target.row.id, modules.has('webhooks'), { legacy: kind === 'personal', request: true });
  if (quiet) await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
  const { data: fresh } = await service.from('chat_messages').select(ROW_COLUMNS).eq('id', row.id).maybeSingle();
  return { message: presentMessage((fresh as Row | null) ?? row, connections), delivery: 'sent', notice: quiet };
}

// ── Settings and away ────────────────────────────────────────────────────

/** The chat app an answer would also go to: a verified linked account on a switched-on connection the app can send through. */
async function awayChannel(service: SupabaseClient, personId: string): Promise<AppChatSettingsView['away_channel']> {
  const { data: identities } = await service.from('member_identities').select('provider').eq('member_id', personId).not('verified_at', 'is', null);
  const providers = new Set(((identities ?? []) as Row[]).map((row) => row.provider as string));
  if (providers.size === 0) return null;
  const { data: connections } = await service.from('chat_connections').select('provider').eq('enabled', true).neq('provider', APP_CHAT_PROVIDER);
  for (const connection of (connections ?? []) as Row[]) {
    const adapter = chatAdapter(connection.provider);
    if (adapter && providers.has(adapter.identityProvider)) return { provider: connection.provider, label: chatProviderLabel(connection.provider) };
  }
  return null;
}

export async function readAppChatSettings(service: SupabaseClient, person: AppChatPerson): Promise<AppChatSettingsView> {
  assertAppPerson(person);
  const [{ data, error }, channel] = await Promise.all([
    service.from('app_chat_settings').select('away_forward').eq('member_id', person.id).maybeSingle(),
    awayChannel(service, person.id),
  ]);
  if (error) fail(error);
  return { away_forward: (data as Row | null)?.away_forward === true, away_channel: channel };
}

export async function updateAppChatSettings(service: SupabaseClient, person: AppChatPerson, input: { away_forward: boolean }): Promise<{ before: AppChatSettingsView; after: AppChatSettingsView }> {
  const before = await readAppChatSettings(service, person);
  if (input.away_forward && !before.away_channel) {
    throw new ApiError(409, 'CONFLICT', 'Link a chat app first (Your AI > Chat accounts), so answers have somewhere to go', { reason: 'chat_not_linked' });
  }
  const { error } = await service.from('app_chat_settings').upsert({ member_id: person.id, away_forward: input.away_forward, updated_at: new Date().toISOString() }, { onConflict: 'member_id' });
  if (error) fail(error);
  return { before, after: { ...before, away_forward: input.away_forward } };
}

/**
 * After an agent answers an in-app message: when the person asked for it
 * and has not had the conversation on screen for APP_CHAT_AWAY_MS, the
 * answer also goes to their linked chat app (the app's notice path: their
 * own verified account, the hourly per-person limit), under the agent's
 * name, with a link back. Best effort, after the reply's answer is sent.
 */
export function forwardAnswerIfAway(service: SupabaseClient, answer: { personId: string; agentId: string; agentName: string; agentAvatar: string | null; text: string }): void {
  afterResponse('app chat away', async () => {
    const { data } = await service.from('app_chat_settings').select('away_forward, seen_agent_id, seen_at').eq('member_id', answer.personId).maybeSingle();
    const settings = data as Row | null;
    if (settings?.away_forward !== true) return;
    // On screen: this conversation was in front of them within the last minute.
    const seen = settings.seen_agent_id === answer.agentId && settings.seen_at ? Date.parse(settings.seen_at) : 0;
    if (Date.now() - seen < APP_CHAT_AWAY_MS) return;
    const base = (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/+$/, '');
    const { sendSystemChatNotice } = await import('./outbound');
    const sent = await sendSystemChatNotice(service, answer.personId, {
      text: answer.text.slice(0, 3500),
      link: /^https:\/\//.test(base) ? { url: `${base}/ai/chat?agent=${answer.agentId}`, label: 'Open in the app' } : null,
      as: { username: answer.agentName, iconUrl: answer.agentAvatar && /^https:\/\/\S+$/.test(answer.agentAvatar) ? answer.agentAvatar : null },
      // Their own hourly budget: forwarded answers never use up what questions and approvals need.
      budget: { subject: `out:away:member:${answer.personId}`, limit: APP_CHAT_AWAY_HOURLY_LIMIT },
    });
    if (sent.status === 'skipped') console.info(`[chat] away answer not sent: ${sent.reason}`);
  });
}

/** The agent shows it is working in an app conversation (its typing call): until APP_TYPING_LASTS_SECONDS from now. */
export async function appTyping(service: SupabaseClient, personId: string, agentId: string): Promise<void> {
  const until = new Date(Date.now() + APP_TYPING_LASTS_SECONDS * 1000).toISOString();
  const { error } = await service.from('chat_timelines').upsert({ member_id: personId, agent_id: agentId, typing_until: until, updated_at: new Date().toISOString() }, { onConflict: 'member_id,agent_id' });
  if (error && !missingTable(error)) throw error;
}

/** An answer landed: the typing indicator stops at once. */
export async function appTypingDone(service: SupabaseClient, personId: string, agentId: string): Promise<void> {
  await service.from('chat_timelines').update({ typing_until: null }).eq('member_id', personId).eq('agent_id', agentId).then(() => undefined, () => undefined);
}

/** Whether a message reached this agent from this person in the app lately: proof for act_for on the app channel. */
export async function appWroteLately(service: SupabaseClient, agentId: string, personId: string, sinceIso: string): Promise<boolean> {
  const ids = await appConnectionIds(service).catch(() => [] as string[]);
  if (ids.length === 0) return false;
  // Only a message that reached the agent: one held for a paused assistant or waiting on its managers' approval (unrouted) is no proof.
  const { data, error } = await service.from('chat_messages').select('id').eq('direction', 'inbound').eq('agent_id', agentId).eq('member_id', personId)
    .in('connection_id', ids).neq('status', 'unrouted').gte('created_at', sinceIso).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}
