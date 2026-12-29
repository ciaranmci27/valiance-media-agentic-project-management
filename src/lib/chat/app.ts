import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { hasPermission, type AccessContext } from '@/lib/access-control';
import { accessAllows, accessAllowsEntity, accessAllowsProject, resolveMemberAccess } from '@/lib/api/access';
import { autonomyStatus } from '@/lib/api/autonomy';
import { afterResponse } from '@/lib/api/after-response';
import { gateAgentWork, loadAgentAccess, mayGiveAgentWork, memberManagesAgent, memberMayUseAgent, missingHierarchy } from '@/lib/api/agent-access';
import { agentColors } from '@/lib/api/agent-colors';
import { alertOf, assistantFixer, findPersonalAgent, missingAssistantSchema, notifyAssistantBroken, readAssistantSettings, statesOf } from '@/lib/api/assistant';
import { assistantCapabilities } from '@/lib/api/assistant-access';
import { accountTroubleByAgent } from '@/lib/api/agent-trouble';
import { AGENT_STATE } from '@/lib/agent-state';
import { troubleShort, type AgentTrouble } from '@/lib/agent-trouble';
import { assistantExamples } from '@/lib/assistant-setup';
import { ASSISTANT_SERVICE_HREF, type AssistantStatus } from '@/lib/assistant';
import type { AiBudgetStop } from '@/lib/api/ai-budgets';
import { extendStep } from '@/lib/ai-budgets';
import { ApiError, forbidden, notFound } from '@/lib/api/errors';
import { enabledModuleSet } from '@/lib/modules/server';
import { assertPersonCaller } from '@/lib/api/people-only';
import { budgetHoldWords, budgetSpell, companyQuietWords, deliver, deliverHeldChat, heldChatOf, quietWords } from './inbound';
import { checkInterrupt } from './messages';
import { chatAdapter } from './providers';
import { notRespondingAgents } from './unanswered';
import { appChatFileViews, claimAppChatFiles, reuseAppChatFiles, signAppChatFiles } from './app-files';
import { filesPreview } from './app-files-shared';
import { APP_PILOT_PREFIX, chatProviderLabel, QUIET_WORDS, type ChatConnectionKind } from './types';
import type { ChatStep } from './steps';
import { guestPeerIds, isGuestReader } from '@/lib/team/guest-reach';
import { taskPath } from '@/lib/task-path';
import {
  APP_CHAT_AWAY_HOURLY_LIMIT, APP_CHAT_AWAY_MS, APP_CHAT_DEFAULT_EXAMPLES, APP_CHAT_PAGE, APP_CHAT_PROVIDER, APP_CHAT_REF_KINDS, APP_CHAT_REF_NAME_MAX, APP_CHAT_WORDS, APP_TYPING_LASTS_SECONDS,
  type AppChatAgent, type AppChatBudgetWait, type AppChatInboxQuote, type AppChatQuote, type AppChatAroundPage, type AppChatContext, type AppChatRef, type AppChatRefInput, type AppChatRefItem, type AppChatRefKind, type AppChatMessageView, type AppChatSearchResult, type AppChatSendInput, type AppChatSettingsView,
  type AppChatSummary, type AppChatThread, type AppChatThreadSince, type AppChatTopic, type AppChatTopics, type AppChatTopicStart, type AppChatUnavailable, type AppChatUnavailableReason, noticeParts, unavailableReason,
} from './app-chat';
import { isTopicDivider, readContextResetAt, startTopic, APP_TOPIC_MARK } from './topics';
import { openForAgent, resolveInboxContext, resolveInboxQuote } from './inbox-context';
import { receiptsForChatMessages } from '@/lib/communications/plan-changes';
import { chatPlainText, excerptInMessageWords, previewWords, quoteExcerpt, readStoredQuotes, refIdsIn, type StoredChatQuote } from './plain-text';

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
  /** Through the API: their key's scopes, for what the key itself must also carry (reading an email). */
  scopes?: string[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const missingColumn = (error: { code?: string } | null | undefined) => !!error && (error.code === '42703' || error.code === 'PGRST204');
const missingTable = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === '42P01' || error.code === 'PGRST205' || /chat_timelines|app_chat_settings/.test(error.message ?? ''));

const pending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'In-app chat works once the database update 20261204950000_in_app_chat.sql is applied', {
  reason: 'migration_pending', migration: '20261204950000_in_app_chat.sql',
});

const quotesPending = () => new ApiError(503, 'SERVICE_UNAVAILABLE', 'Quotes work once the database update 20261206500000_chat_quotes.sql is applied', {
  reason: 'migration_pending', migration: '20261206500000_chat_quotes.sql',
});

/** Whether chat_messages has quotes (20261206500000): a database not updated yet answers without them. Checked once, then again a minute later while missing. */
let quotesColumn: { ok: boolean; at: number } | null = null;
async function hasQuotes(service: SupabaseClient): Promise<boolean> {
  if (quotesColumn && (quotesColumn.ok || Date.now() - quotesColumn.at < 60_000)) return quotesColumn.ok;
  const { error } = await service.from('chat_messages').select('quotes').limit(1);
  if (error && !missingColumn(error)) fail(error);
  quotesColumn = { ok: !error, at: Date.now() };
  return quotesColumn.ok;
}

/** Whether chat_messages has steps and worked_ms (20261211000000, live chat): checked as quotes are. */
let liveColumns: { ok: boolean; at: number } | null = null;
async function hasLiveColumns(service: SupabaseClient): Promise<boolean> {
  if (liveColumns && (liveColumns.ok || Date.now() - liveColumns.at < 60_000)) return liveColumns.ok;
  const { error } = await service.from('chat_messages').select('steps, worked_ms, stop_requested_at').limit(1);
  if (error && !missingColumn(error)) fail(error);
  liveColumns = { ok: !error, at: Date.now() };
  return liveColumns.ok;
}

/** Whether chat_messages has transcript (20261212600000, voice note transcripts): checked as quotes are. */
let transcriptColumn: { ok: boolean; at: number } | null = null;
async function hasTranscript(service: SupabaseClient): Promise<boolean> {
  if (transcriptColumn && (transcriptColumn.ok || Date.now() - transcriptColumn.at < 60_000)) return transcriptColumn.ok;
  const { error } = await service.from('chat_messages').select('transcript').limit(1);
  if (error && !missingColumn(error)) fail(error);
  transcriptColumn = { ok: !error, at: Date.now() };
  return transcriptColumn.ok;
}

let turnColumn: { ok: boolean; at: number } | null = null;
async function hasTurnGuard(service: SupabaseClient): Promise<boolean> {
  if (turnColumn && (turnColumn.ok || Date.now() - turnColumn.at < 60_000)) return turnColumn.ok;
  const { error } = await service.from('chat_messages').select('turn_guard').limit(1);
  if (error && !missingColumn(error)) fail(error);
  turnColumn = { ok: !error, at: Date.now() };
  return turnColumn.ok;
}

/** For tests: check the database's chat columns again on the next read. */
export function resetAppChatColumnChecks(): void {
  quotesColumn = null;
  liveColumns = null;
  transcriptColumn = null;
  turnColumn = null;
}

/** The columns a message is read with: with quotes, steps, worked_ms, stop_requested_at and transcript once the database has them. */
const rowColumns = async (service: SupabaseClient) => {
  const [quotes, live, transcript, turns] = await Promise.all([hasQuotes(service), hasLiveColumns(service), hasTranscript(service), hasTurnGuard(service)]);
  return `${ROW_COLUMNS}${quotes ? ', quotes' : ''}${live ? ', steps, worked_ms, stop_requested_at' : ''}${transcript ? ', transcript' : ''}${turns ? ', turn_guard' : ''}`;
};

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
    case 'on_hold': return { state: 'on_hold', state_words: status.hostDown ? "Can't answer right now" : status.reason === 'budget_used_up' ? 'AI budget used up' : AGENT_STATE.paused.label };
    case 'getting_ready': return { state: 'offline', state_words: AGENT_STATE.starting.label };
    default: return { state: 'offline', state_words: "Can't answer right now" };
  }
}

/**
 * Why chat with it is held by a used-up AI budget, for the reader: the line
 * (who was told, left out when it is the reader), and whether they may
 * extend it (agents.budgets) and by how much in one tap.
 */
export function budgetWaitOf(stop: AiBudgetStop, agent: { name: string; kind: 'assistant' | 'company' }, reader: AppChatPerson): AppChatBudgetWait {
  const told = stop.told && stop.told.id !== reader.id ? stop.told.name : null;
  return {
    line: agent.kind === 'company' ? QUIET_WORDS.companyBudgetUsedUp(agent.name, told) : QUIET_WORDS.budgetUsedUp(told),
    told: stop.told,
    can_extend: hasPermission(reader.access, 'agents.budgets'),
    extend_step_usd: extendStep(stop.base_usd),
    subject_id: stop.subject_id,
    subject_name: stop.subject_name,
  };
}

async function presentAgents(service: SupabaseClient, rows: { row: Row; kind: 'assistant' | 'company' }[], working: Map<string, string | null>, reader: AppChatPerson): Promise<AppChatAgent[]> {
  const ids = rows.map((entry) => entry.row.id as string);
  const [states, quiet, tones, troubles] = rows.length
    ? await Promise.all([statesOf(service, rows.map((entry) => entry.row)), notRespondingAgents(service, ids), agentColors(service, ids),
      // Only the reason beside a status: a failed read never costs the chats.
      accountTroubleByAgent(service, ids).catch(() => new Map<string, AgentTrouble>())])
    : [new Map(), new Set<string>(), new Map<string, number>(), new Map<string, AgentTrouble>()];
  // Only for agents that cannot answer until reconnected (rare): who fixes each, as this reader reads it.
  const unavailable = new Map<string, AppChatUnavailable>();
  await Promise.all(rows.map(async ({ row, kind }) => {
    const status = states.get(row.id);
    const reason = unavailableReason(status);
    if (!reason || !status) return;
    unavailable.set(row.id, await unavailableFor(service, row, kind, reason, status, reader));
  }));
  return rows.map(({ row, kind }) => {
    const status = states.get(row.id);
    const state = appState(status);
    const budget = status?.budget ? budgetWaitOf(status.budget, { name: row.name ?? 'Agent', kind }, reader) : null;
    const until = working.get(row.id);
    const trouble = state.state === 'ready' ? troubles.get(row.id) ?? null : null;
    const busy = state.state === 'ready' && !!until && Date.parse(until) > Date.now();
    return {
      id: row.id,
      name: row.name ?? 'Agent',
      avatar: typeof row.avatar === 'string' && row.avatar ? row.avatar : null,
      avatar_tone: tones.get(row.id) ?? null,
      kind,
      role: kind === 'assistant' ? 'Your assistant' : roleWords(row.agent_role),
      ...(busy ? { state: 'working' as const, state_words: 'Working' }
        : trouble ? { state: 'not_responding' as const, state_words: troubleShort(trouble) }
        : state.state === 'ready' && quiet.has(row.id) ? { state: 'not_responding' as const, state_words: 'Not responding' }
          : state),
      budget,
      unavailable: unavailable.get(row.id) ?? null,
      trouble,
    };
  });
}

/**
 * Who fixes an agent that cannot answer, for this reader. Their own
 * assistant: the same rule as the line in their chat apps (assistantFixer):
 * they fix it in AI > Setup when nobody else could be told, else its admins
 * are told (once a day, after the response) so "Your admin has been told"
 * is true. A company agent: whoever manages it fixes it on its page.
 */
async function unavailableFor(service: SupabaseClient, row: Row, kind: 'assistant' | 'company', reason: AppChatUnavailableReason, status: AssistantStatus, reader: AppChatPerson): Promise<AppChatUnavailable> {
  if (kind === 'assistant') {
    const fixer = await assistantFixer(service, row.id, { id: reader.id, role: reader.access.role });
    const alert = alertOf(status);
    if (fixer === 'admin' && alert) {
      afterResponse('tell admins an assistant cannot answer', async () =>
        notifyAssistantBroken(service, { id: row.id, name: row.name ?? 'Assistant' }, { id: reader.id, name: await personName(service, reader.id) }, alert));
    }
    return fixer === 'settings' ? { reason, fixer: 'you', fix_href: ASSISTANT_SERVICE_HREF } : { reason, fixer: 'admin', fix_href: null };
  }
  const manages = hasPermission(reader.access, 'agents.manage') || await memberManagesAgent(service, row.id, reader.id);
  return manages ? { reason, fixer: 'you', fix_href: `/ai/agents/${row.id}` } : { reason, fixer: 'admin', fix_href: null };
}

const roleWords = (role: unknown): string | null => {
  if (typeof role !== 'string' || !role) return null;
  const words = role.replace(/-/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The agent row a person writes to, checked: their own assistant, or a company agent they may reach. 404 otherwise. */
async function agentFor(service: SupabaseClient, personId: string, agentId: string): Promise<{ row: Row; kind: 'assistant' | 'company' }> {
  const target = await agentRowFor(service, personId, agentId);
  if (target.kind === 'company') await assertCanActFor(service, target.row);
  return target;
}

/** A company agent answers for the person who wrote: it must be able to act for people. */
async function assertCanActFor(service: SupabaseClient, row: Row): Promise<void> {
  if (!(await canActFor(service, row.id))) {
    throw forbidden(`${row.name} can't answer people yet: an Owner grants it Act for a person first`, { reason: 'agent_cannot_act_for', needs: 'agents.act_for' });
  }
}

/** agentFor without the act-for check, so a sender can run that check beside its other reads (assertCanActFor). */
async function agentRowFor(service: SupabaseClient, personId: string, agentId: string): Promise<{ row: Row; kind: 'assistant' | 'company' }> {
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
  return { row, kind: 'company' };
}

// ── Timelines ────────────────────────────────────────────────────────────

async function timelinesOf(service: SupabaseClient, personId: string, agentId?: string): Promise<Map<string, Row>> {
  const query = service.from('chat_timelines').select('agent_id, last_message_at, read_at, typing_until').eq('member_id', personId);
  const { data, error } = await (agentId ? query.eq('agent_id', agentId) : query);
  if (error) fail(error);
  return new Map(((data ?? []) as Row[]).map((row) => [row.agent_id as string, row]));
}

const OPEN = ['pending', 'notified'];

/**
 * Until when each agent shows it is working on one of this person's in-app
 * messages: a live lease on an open request (the message, or its whole
 * conversation), or its typing call. Null when it is not.
 */
async function workingUntil(service: SupabaseClient, personId: string, agentIds: string[], appIds: string[], timelines: Map<string, Row>, since?: Map<string, string>): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  const now = Date.now();
  // since (when asked for): when the agent took the message it is working on now (the newest live
  // lease on one of yours), else its live lease on the conversation.
  const started = (agentId: string, claimedAt: string | null | undefined, expiresAt: string | null | undefined, fallback = false) => {
    if (!since || !claimedAt || !expiresAt || !(Date.parse(expiresAt) > now)) return;
    const known = since.get(agentId);
    if (!known || (!fallback && Date.parse(claimedAt) > Date.parse(known))) since.set(agentId, claimedAt);
  };
  const later = (a: string | null | undefined, b: string | null | undefined) => {
    const ta = a ? Date.parse(a) : NaN;
    const tb = b ? Date.parse(b) : NaN;
    if (!(ta > now) && !(tb > now)) return null;
    return (ta > now ? ta : 0) >= (tb > now ? tb : 0) ? a! : b!;
  };
  for (const id of agentIds) out.set(id, later(timelines.get(id)?.typing_until, null));
  if (appIds.length === 0 || agentIds.length === 0) return out;
  const { data, error } = await service.from('chat_messages').select('agent_id, claimed_at, claim_expires_at, chat_conversation_id')
    .eq('member_id', personId).eq('direction', 'inbound').in('connection_id', appIds).in('agent_id', agentIds).in('status', OPEN)
    .order('created_at', { ascending: false }).limit(100);
  if (error) fail(error);
  const open = (data ?? []) as Row[];
  for (const row of open) {
    out.set(row.agent_id, later(out.get(row.agent_id), row.claim_expires_at));
    started(row.agent_id, row.claimed_at, row.claim_expires_at);
  }
  const conversations = [...new Set(open.map((row) => row.chat_conversation_id).filter(Boolean))] as string[];
  if (conversations.length) {
    const { data: leases } = await service.from('chat_conversations').select('id, holder_agent_id, claimed_at, claim_expires_at').in('id', conversations);
    for (const lease of (leases ?? []) as Row[]) {
      if (!lease.holder_agent_id || !agentIds.includes(lease.holder_agent_id)) continue;
      out.set(lease.holder_agent_id, later(out.get(lease.holder_agent_id), lease.claim_expires_at));
      started(lease.holder_agent_id, lease.claimed_at, lease.claim_expires_at, true);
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
  if ((v.kind !== 'task' && v.kind !== 'project' && v.kind !== 'inbox') || typeof v.id !== 'string') return null;
  return { kind: v.kind, id: v.id, name: typeof v.name === 'string' ? v.name : '', path: typeof v.path === 'string' ? v.path : '', ...(v.kind === 'inbox' && v.meeting === true ? { meeting: true } : {}) };
}

/**
 * What the agent changed on an email's waiting plan because of the messages
 * these rows answer, put on each answer: one read for the page. Changes made
 * for a message the person then interrupted belong to the answer that came.
 */
async function withPlanChanges(service: SupabaseClient, rows: readonly Row[], messages: AppChatMessageView[]): Promise<void> {
  const asked = new Map(rows.map((row) => [row.id as string, [...(row.turn_guard?.prior ?? []), row.id] as string[]]));
  const answers = messages.filter((message) => message.from === 'agent' && message.reply_to);
  const asksOf = (message: AppChatMessageView) => asked.get(message.reply_to!) ?? [message.reply_to!];
  const ids = [...new Set(answers.flatMap(asksOf))];
  if (!ids.length) return;
  const receipts = await receiptsForChatMessages(service, ids);
  for (const message of answers) {
    const changes = asksOf(message).flatMap((id) => receipts.get(id) ?? []);
    if (changes.length) message.plan_changes = changes;
  }
}

/** The messages among these rows whose managers were asked first: the app's ask-first line answers them. */
const askedIn = (rows: Row[]) => new Set(rows.map((row) => (typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith(ASK_NOTICE) ? row.reply_to_id : null)).filter(Boolean) as string[]);

/** Where your own message stands (null for anyone else's), and why the agent does not have it yet. */
function statusOf(row: Row, asked: Set<string>): Pick<AppChatMessageView, 'status' | 'hold'> {
  const mine = row.direction === 'inbound';
  const status: AppChatMessageView['status'] = !mine ? null
    : row.status === 'replied' ? 'answered'
      : row.status === 'handled' ? 'handled'
        : row.status === 'unrouted' && row.handled_at ? 'not_sent'
          : row.status === 'unanswered' ? 'unanswered'
            : 'waiting';
  return { status, hold: !mine || row.status !== 'unrouted' ? null : !row.handled_at ? 'held' : asked.has(row.id) ? 'approval' : null };
}

const isNotice = (row: Row) => typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith(APP_NOTICE_PREFIX);

function presentMessage(row: Row, connections: Map<string, { provider: string; kind: ChatConnectionKind }>, asked: Set<string> = new Set()): AppChatMessageView {
  const notice = isNotice(row);
  const mine = row.direction === 'inbound';
  const { status, hold } = statusOf(row, asked);
  const quotes = readStoredQuotes(row.quotes);
  const clientId = mine && typeof row.dedupe_key === 'string' && row.dedupe_key.startsWith('app:c:') ? row.dedupe_key.split(':').slice(3).join(':') : null;
  return {
    id: row.id,
    from: notice ? 'app' : mine ? 'me' : 'agent',
    // The text as stored (the contract); a line the app said also carries where it points as link, which the app shows instead of the path.
    text: row.text ?? '',
    ...(notice ? { link: noticeParts(row.text ?? '').link } : {}),
    ...(notice && isTopicDivider(row) ? { topic: true } : {}),
    at: row.created_at,
    provider: connections.get(row.connection_id)?.provider ?? 'unknown',
    status,
    hold,
    context: readContext(row.app_context),
    refs: readRefs(row.app_context),
    quote_of: readQuoteOf(row.app_context) ?? quotes[0]?.message_id ?? null,
    quotes,
    reply_to: !mine ? row.reply_to_id ?? null : null,
    client_id: clientId,
    ...(row.turn_guard?.interrupt_of ? { interrupt_of: row.turn_guard.interrupt_of } : {}),
    attachments: appChatFileViews(row).slice(0, row.turn_guard?.own_files),
    // What your voice notes said, as the agent heard them (null when none, or before the update).
    transcript: typeof row.transcript === 'string' ? row.transcript : null,
    // An agent's saved answer: the steps it took, how long it worked and whether the person stopped it part way (live chat), once the database has them.
    ...(!mine && row.steps !== undefined ? { steps: Array.isArray(row.steps) ? row.steps as ChatStep[] : null, worked_ms: typeof row.worked_ms === 'number' ? row.worked_ms : null, stopped: !!row.stop_requested_at } : {}),
  };
}

const SEARCH_COLUMNS = 'id, connection_id, direction, created_at, agent_id, is_request, is_direct, reply_to_id, dedupe_key, text';
const ROW_COLUMNS = 'id, connection_id, direction, status, text, created_at, member_id, agent_id, is_request, is_direct, reply_to_id, handled_at, dedupe_key, attachments, app_context';

// ── What a message points at (@-mentions) ────────────────────────────────

/** app_context stays under this many characters as JSON. */
const APP_CHAT_CONTEXT_MAX = 2000;
const PERSON_COLUMNS = 'id, name, avatar, role, status, title';
const missingProjectSections = (error: { code?: string; message?: string } | null | undefined) =>
  !!error && (error.code === '42P01' || error.code === 'PGRST205' || /initiatives/.test(error.message ?? ''));
const refKey = (kind: string, id: string) => `${kind}:${id}`;
const sentence = (word: string) => (word ? word[0].toUpperCase() + word.slice(1).replace(/_/g, ' ') : word);

/** One record a message may point at, as read for the checks and the cards. */
interface RefRecord {
  kind: AppChatRefKind;
  id: string;
  name: string;
  path: string;
  /** The project it lives in (a task, a section, the project itself); null for a person. */
  projectId: string | null;
  /** It and its project are live (not in Trash); a person: active and not an agent. */
  live: boolean;
  meta: string | null;
  status: string | null;
  dueDate: string | null;
  avatar: string | null;
}

/**
 * Reads these records (tasks, projects, sections, people) in a few batched
 * queries, keyed kind:id. What does not exist is simply missing.
 */
async function loadRefRecords(service: SupabaseClient, wanted: readonly AppChatRefInput[]): Promise<Map<string, RefRecord>> {
  const ids = (kind: AppChatRefKind) => [...new Set(wanted.filter((ref) => ref.kind === kind && UUID.test(ref.id)).map((ref) => ref.id))];
  const taskIds = ids('task');
  const initiativeIds = ids('initiative');
  const personIds = ids('person');
  const [tasks, initiatives, people] = await Promise.all([
    taskIds.length ? service.from('tasks').select('id, title, project_id, status, due_date, deleted_at').in('id', taskIds) : Promise.resolve({ data: [], error: null }),
    initiativeIds.length ? service.from('initiatives').select('id, name, project_id, status, target_date, deleted_at').in('id', initiativeIds) : Promise.resolve({ data: [], error: null }),
    personIds.length ? service.from('team_members').select(PERSON_COLUMNS).in('id', personIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (tasks.error) fail(tasks.error);
  if (initiatives.error && !missingProjectSections(initiatives.error)) fail(initiatives.error);
  if (people.error) fail(people.error);
  const taskRows = (tasks.data ?? []) as Row[];
  const projectSectionRows = (initiatives.error ? [] : initiatives.data ?? []) as Row[];
  const projectIds = [...new Set([...ids('project'), ...taskRows.map((row) => row.project_id), ...projectSectionRows.map((row) => row.project_id)].filter(Boolean))];
  const { data: projects, error } = projectIds.length
    ? await service.from('projects').select('id, name, status, deleted_at').in('id', projectIds)
    : { data: [], error: null };
  if (error) fail(error);
  const projectById = new Map(((projects ?? []) as Row[]).map((row) => [row.id as string, row]));
  const projectLive = (id: string) => { const p = projectById.get(id); return !!p && !p.deleted_at; };
  const out = new Map<string, RefRecord>();
  for (const project of projectById.values()) {
    out.set(refKey('project', project.id), {
      kind: 'project', id: project.id, name: String(project.name ?? ''), path: `/projects/${project.id}`, projectId: project.id,
      live: !project.deleted_at, meta: null, status: project.status ?? null, dueDate: null, avatar: null,
    });
  }
  for (const task of taskRows) {
    out.set(refKey('task', task.id), {
      kind: 'task', id: task.id, name: String(task.title ?? ''), path: taskPath(task.id), projectId: task.project_id,
      live: !task.deleted_at && projectLive(task.project_id), meta: projectById.get(task.project_id)?.name ?? null,
      status: task.status ?? null, dueDate: task.due_date ?? null, avatar: null,
    });
  }
  for (const initiative of projectSectionRows) {
    out.set(refKey('initiative', initiative.id), {
      kind: 'initiative', id: initiative.id, name: String(initiative.name ?? ''), path: `/projects/${initiative.project_id}/initiatives/${initiative.id}`,
      projectId: initiative.project_id, live: !initiative.deleted_at && projectLive(initiative.project_id),
      meta: projectById.get(initiative.project_id)?.name ?? null, status: initiative.status ?? null, dueDate: initiative.target_date ?? null, avatar: null,
    });
  }
  for (const person of (people.data ?? []) as Row[]) {
    out.set(refKey('person', person.id), {
      kind: 'person', id: person.id, name: String(person.name ?? ''), path: `/team/${person.id}`, projectId: null,
      live: person.role !== 'agent' && person.status !== 'suspended',
      meta: (typeof person.title === 'string' && person.title.trim()) || sentence(String(person.role ?? '')) || null,
      status: null, dueDate: null, avatar: person.avatar || null,
    });
  }
  return out;
}

/** Whether this access opens the record: a live task, project or section in a project it reaches; a person, with team.read. */
function opensRef(access: AccessContext | null, channel: 'app' | 'api', record: RefRecord | undefined): boolean {
  if (!access || !record || !record.live) return false;
  if (record.kind === 'person') return accessAllows(access, 'team.read', channel);
  return !!record.projectId && accessAllowsProject(access, record.projectId, channel);
}

/**
 * Which of these tasks and projects each agent may open now, with its own
 * access (keys "agentId:kind:id"). For contexts stored before they carried
 * agent_can_open: they are shown to the agent only when this says so.
 */
export async function agentOpensRecords(service: SupabaseClient, wanted: readonly { agentId: string; kind: 'task' | 'project'; id: string }[]): Promise<Set<string>> {
  const out = new Set<string>();
  if (!wanted.length) return out;
  const agents = [...new Set(wanted.map((item) => item.agentId))];
  const [records, accesses] = await Promise.all([
    loadRefRecords(service, wanted.map((item) => ({ kind: item.kind, id: item.id }))),
    Promise.all(agents.map((id) => resolveMemberAccess(service, id).catch(() => null))),
  ]);
  const accessOf = new Map(agents.map((id, i) => [id, accesses[i]]));
  for (const item of wanted) {
    if (opensRef(accessOf.get(item.agentId) ?? null, 'api', records.get(refKey(item.kind, item.id)))) out.add(`${item.agentId}:${item.kind}:${item.id}`);
  }
  return out;
}

const REF_MISSING: Record<AppChatRefKind, string> = { task: 'Task', project: 'Project', initiative: 'Section', person: 'Person' };

/**
 * What a message points at, checked: the sender must open each one (404 of
 * its kind otherwise, so nobody learns what exists); whether the agent may
 * open it is read with the agent's own access (a personal agent's already
 * meets its person's). Duplicates go; the order stays.
 */
async function resolveRefs(service: SupabaseClient, person: AppChatPerson, refs: readonly AppChatRefInput[] | undefined, agentId: string): Promise<AppChatRef[]> {
  if (!refs?.length) return [];
  const seen = new Set<string>();
  const unique = refs.filter((ref) => { const key = refKey(ref.kind, ref.id); if (seen.has(key)) return false; seen.add(key); return true; });
  const [records, agentAccess] = await Promise.all([loadRefRecords(service, unique), resolveMemberAccess(service, agentId)]);
  // A guest (a client) points only at the people on their projects (lib/team/guest-reach).
  const peers = isGuestReader(person.access) && unique.some((ref) => ref.kind === 'person') ? await guestPeerIds(service, person.access) : null;
  return unique.map((ref) => {
    const record = records.get(refKey(ref.kind, ref.id));
    if (!opensRef(person.access, person.channel, record)) throw notFound(REF_MISSING[ref.kind]);
    if (ref.kind === 'person' && peers && !peers.has(ref.id)) throw notFound(REF_MISSING.person);
    return {
      kind: ref.kind, id: ref.id, name: record!.name.slice(0, APP_CHAT_REF_NAME_MAX), path: record!.path,
      agent_can_open: opensRef(agentAccess, 'api', record),
    };
  });
}

/** What is stored on the message (app_context): the legacy context fields, then refs and quote_of; kept under 2000 characters. */
function appContextValue(context: (AppChatContext & { agent_can_open: boolean }) | null, refs: AppChatRef[], quoteOf: string | null): Row | null {
  if (!context && !refs.length && !quoteOf) return null;
  // The legacy context carries whether the agent may open it, so an agent never reads a name it can't open.
  const legacy = context ?? (() => {
    const first = refs.find((ref) => ref.kind === 'task' || ref.kind === 'project');
    return first ? { kind: first.kind as 'task' | 'project', id: first.id, name: first.name, path: first.path, agent_can_open: first.agent_can_open } : null;
  })();
  let max = APP_CHAT_REF_NAME_MAX;
  for (;;) {
    const value: Row = {
      ...(legacy ? { ...legacy, name: legacy.name.slice(0, Math.max(max, 40)) } : {}),
      ...(refs.length ? { refs: refs.map((ref) => ({ ...ref, name: ref.name.slice(0, max) })) } : {}),
      ...(quoteOf ? { quote_of: quoteOf } : {}),
    };
    if (JSON.stringify(value).length < APP_CHAT_CONTEXT_MAX || max <= 10) return value;
    max = Math.floor(max / 2);
  }
}

function readRefs(value: unknown): AppChatRef[] {
  const list = value && typeof value === 'object' ? (value as Row).refs : null;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item: unknown) => {
    const v = item as Row | null;
    if (!v || typeof v !== 'object' || !(APP_CHAT_REF_KINDS as readonly string[]).includes(v.kind) || typeof v.id !== 'string') return [];
    return [{ kind: v.kind as AppChatRefKind, id: v.id, name: typeof v.name === 'string' ? v.name : '', path: typeof v.path === 'string' ? v.path : '', agent_can_open: v.agent_can_open === true }];
  });
}

const readQuoteOf = (value: unknown): string | null => {
  const quote = value && typeof value === 'object' ? (value as Row).quote_of : null;
  return typeof quote === 'string' && UUID.test(quote) ? quote : null;
};

/** The ids of the projects this access opens, live; null for every project (projects.read_all). */
async function openableProjects(service: SupabaseClient, access: AccessContext, channel: 'app' | 'api'): Promise<string[] | null> {
  if (accessAllows(access, 'projects.read_all', channel)) return null;
  if (!accessAllows(access, 'projects.read', channel) || access.project_ids.length === 0) return [];
  return access.project_ids;
}

const REF_RECENT = { task: 5, project: 5, initiative: 3, person: 0 } as const;
const REF_FOUND = { task: 6, project: 5, initiative: 5, person: 5 } as const;

/**
 * Records a person may point a message at, only ever ones they can open:
 * with q, those whose name matches (tasks, projects, sections, people);
 * without, their recent ones (tasks assigned to them that are not done, their
 * projects, sections in them); with ids, those records (tasks, projects,
 * sections, people). With agentId (an agent they write to), each says whether
 * that agent may open it.
 */
export async function listAppChatRefs(service: SupabaseClient, person: AppChatPerson, options: { q?: string | null; agentId?: string | null; ids?: string | null } = {}): Promise<{ results: AppChatRefItem[] }> {
  assertAppPerson(person);
  let agentAccess: AccessContext | null = null;
  if (options.agentId) {
    await agentFor(service, person.id, options.agentId).catch(async (error) => {
      // An agent no longer reachable, with history: still named.
      if (!(error instanceof ApiError) || error.statusCode !== 403) throw error;
      const { data: any } = await service.from('chat_messages').select('id').eq('member_id', person.id).eq('agent_id', options.agentId!).limit(1);
      if (!(any ?? []).length) throw notFound('Agent');
    });
    agentAccess = await resolveMemberAccess(service, options.agentId);
  }

  // A guest (a client) points only at the people on their projects (lib/team/guest-reach).
  const peers = isGuestReader(person.access) ? await guestPeerIds(service, person.access) : null;
  let wanted: AppChatRefInput[] = [];
  if (options.ids != null && options.ids !== '') {
    const ids = [...new Set(options.ids.split(',').map((id) => id.trim().toLowerCase()).filter((id) => UUID.test(id)))].slice(0, 20);
    wanted = ids.flatMap((id) => APP_CHAT_REF_KINDS.map((kind) => ({ kind, id })));
  } else {
    const projects = await openableProjects(service, person.access, person.channel);
    const term = (options.q ?? '').trim().slice(0, 100);
    const pattern = `%${term.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- one filter over several tables' builders
    const inProjects = (query: any) => (projects ? query.in('project_id', projects) : query);
    const none = Promise.resolve({ data: [] as Row[], error: null });
    const projectQuery = () => {
      let query = service.from('projects').select('id').is('deleted_at', null);
      if (projects) query = query.in('id', projects);
      return query;
    };
    if (projects && projects.length === 0 && !accessAllows(person.access, 'team.read', person.channel)) return { results: [] };
    const canTeam = accessAllows(person.access, 'team.read', person.channel);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- a team_members builder
    const peerFilter = (query: any) => (peers ? query.in('id', [...peers]) : query);
    const [tasks, projectRows, initiatives, people] = term ? await Promise.all([
      projects?.length === 0 ? none : inProjects(service.from('tasks').select('id').is('deleted_at', null).ilike('title', pattern)).order('updated_at', { ascending: false }).limit(REF_FOUND.task * 3),
      projects?.length === 0 ? none : projectQuery().ilike('name', pattern).order('updated_at', { ascending: false }).limit(REF_FOUND.project),
      projects?.length === 0 ? none : inProjects(service.from('initiatives').select('id').is('deleted_at', null).ilike('name', pattern)).order('updated_at', { ascending: false }).limit(REF_FOUND.initiative * 3),
      canTeam ? peerFilter(service.from('team_members').select('id').neq('role', 'agent').eq('status', 'active').ilike('name', pattern)).order('name').limit(REF_FOUND.person) : none,
    ]) : await Promise.all([
      (async () => {
        const { data: assigned, error } = await service.from('task_assignees').select('task_id').eq('member_id', person.id).limit(500);
        if (error) fail(error);
        const ids = ((assigned ?? []) as Row[]).map((row) => row.task_id as string);
        if (!ids.length || projects?.length === 0) return { data: [] as Row[], error: null };
        return inProjects(service.from('tasks').select('id').in('id', ids).is('deleted_at', null).neq('status', 'done')).order('updated_at', { ascending: false }).limit(REF_RECENT.task * 3);
      })(),
      projects?.length === 0 ? none : projectQuery().eq('status', 'active').order('updated_at', { ascending: false }).limit(REF_RECENT.project),
      projects?.length === 0 ? none : inProjects(service.from('initiatives').select('id').is('deleted_at', null)).order('updated_at', { ascending: false }).limit(REF_RECENT.initiative * 3),
      none,
    ]);
    for (const [result, kind] of [[tasks, 'task'], [projectRows, 'project'], [initiatives, 'initiative'], [people, 'person']] as const) {
      if (result.error && !(kind === 'initiative' && missingProjectSections(result.error))) fail(result.error);
      if (result.error) continue;
      for (const row of (result.data ?? []) as Row[]) wanted.push({ kind, id: row.id as string });
    }
  }

  const caps: Record<AppChatRefKind, number> = options.ids ? { task: 20, project: 20, initiative: 20, person: 20 } : (options.q ?? '').trim() ? REF_FOUND : REF_RECENT;
  return { results: await refItems(service, person, wanted, caps, options.agentId ? agentAccess : undefined) };
}

/**
 * These records as the picker and the cards show them, only those the person
 * opens, in order, at most caps of each kind: each task with its first
 * assignee. With agentAccess (undefined: no agent asked), whether that agent
 * opens each one.
 */
async function refItems(service: SupabaseClient, person: AppChatPerson, wanted: readonly AppChatRefInput[], caps: Record<AppChatRefKind, number>, agentAccess?: AccessContext | null): Promise<AppChatRefItem[]> {
  if (wanted.length === 0) return [];
  // A guest (a client) sees only the people on their projects (lib/team/guest-reach).
  const peers = isGuestReader(person.access) ? await guestPeerIds(service, person.access) : null;
  const records = await loadRefRecords(service, wanted);
  const counts: Record<string, number> = {};
  const open = wanted.map((ref) => records.get(refKey(ref.kind, ref.id))).filter((record): record is RefRecord => {
    if (!record || !opensRef(person.access, person.channel, record)) return false;
    if (record.kind === 'person' && peers && !peers.has(record.id)) return false;
    counts[record.kind] = (counts[record.kind] ?? 0) + 1;
    return counts[record.kind] <= caps[record.kind];
  });

  // A task's first assignee, for its card.
  const taskIds = open.filter((record) => record.kind === 'task').map((record) => record.id);
  const assignees = new Map<string, { id: string; name: string; avatar: string | null }>();
  if (taskIds.length) {
    const { data: links, error } = await service.from('task_assignees').select('task_id, member_id').in('task_id', taskIds);
    if (error) fail(error);
    const memberIds = [...new Set(((links ?? []) as Row[]).map((row) => row.member_id as string))];
    const { data: members } = memberIds.length ? await service.from('team_members').select('id, name, avatar').in('id', memberIds) : { data: [] };
    const byId = new Map(((members ?? []) as Row[]).map((row) => [row.id as string, row]));
    for (const link of (links ?? []) as Row[]) {
      const member = byId.get(link.member_id);
      if (member && !assignees.has(link.task_id)) assignees.set(link.task_id, { id: member.id, name: member.name ?? '', avatar: member.avatar || null });
    }
  }

  return open.map((record) => ({
    kind: record.kind, id: record.id, name: record.name, path: record.path,
    // A guest reads a person's name only, never their title or role.
    meta: peers && record.kind === 'person' ? null : record.meta, status: record.status,
    assignee: assignees.get(record.id) ?? null, due_date: record.dueDate, avatar: record.avatar,
    agent_can_open: agentAccess !== undefined ? opensRef(agentAccess, 'api', record) : null,
  }));
}

/** The most records one page's ref_items names. */
const REF_ITEMS_MAX = 100;

/**
 * Every record these messages point at (links and bare ids in their text)
 * that the person opens, by id, for the thread's ref_items: one batched
 * read per kind, never one per message. What they can't open is left out.
 */
async function refItemsFor(service: SupabaseClient, person: AppChatPerson, rows: readonly Row[]): Promise<Record<string, AppChatRefItem>> {
  const ids: string[] = [];
  for (const row of rows) {
    if (isNotice(row)) continue;
    for (const id of refIdsIn(row.text ?? '')) if (!ids.includes(id)) ids.push(id);
    if (ids.length >= REF_ITEMS_MAX) break;
  }
  const wanted = ids.slice(0, REF_ITEMS_MAX).flatMap((id) => APP_CHAT_REF_KINDS.map((kind) => ({ kind, id })));
  const all = { task: REF_ITEMS_MAX, project: REF_ITEMS_MAX, initiative: REF_ITEMS_MAX, person: REF_ITEMS_MAX };
  const items = await refItems(service, person, wanted, all);
  return Object.fromEntries(items.map((item) => [item.id, item]));
}

// ── Reads ────────────────────────────────────────────────────────────────

type Connections = Awaited<ReturnType<typeof allConnections>>;

const appIdsOf = (connections: Connections) =>
  [...connections].filter(([, c]) => c.provider === APP_CHAT_PROVIDER).map(([id]) => id);

// A stable boundary even when an import or batch of replies shares a timestamp.
function pastRow(row: Row, ascending = false) {
  const op = ascending ? 'gt' : 'lt';
  return `created_at.${op}."${row.created_at}",and(created_at.${op}e."${row.created_at}",id.${op}.${row.id})`;
}

/** Read the newest visible messages. For previews, remove each satisfied agent before
 * continuing so one busy conversation never crowds out a quieter one. Resolve
 * legacy replies against their DM parent before the database limits the page. */
async function timelineRows(service: SupabaseClient, personId: string, agentIds: string[], connections: Connections,
  options: { previews: true } | { limit: number; cursor?: Row; ascending?: boolean }) {
  if (!agentIds.length || !connections.size) return [];
  const preview = 'previews' in options;
  const columns = preview ? `${SEARCH_COLUMNS}, status, handled_at, attachments${await hasQuotes(service) ? ', quotes' : ''}` : await rowColumns(service);
  const directIds = [...connections].filter(([, c]) => c.provider === APP_CHAT_PROVIDER || c.kind === 'personal').map(([id]) => id);
  const eligible = ['is_direct.is.true', 'and(direction.eq.outbound,is_direct.is.null,parent.not.is.null)'];
  if (directIds.length) eligible.push(`connection_id.in.(${directIds.join(',')})`);
  const pending = new Set(agentIds);
  const rows: Row[] = [];
  const take = preview ? Math.min(100, Math.max(16, agentIds.length * 2)) : options.limit * 2 + 1;
  let cursor = preview ? undefined : options.cursor;
  const ascending = !preview && !!options.ascending;
  while (pending.size) {
    let query = service.from('chat_messages').select(`${columns},parent:reply_to_id(is_direct)`)
      .eq('parent.is_direct', true).eq('member_id', personId).in('agent_id', [...pending])
      .eq('is_request', true).or(eligible.join(','));
    if (cursor) query = query.or(pastRow(cursor, ascending));
    const { data, error } = await query.order('created_at', { ascending }).order('id', { ascending }).limit(take);
    if (error) fail(error);
    const batch = (data ?? []) as Row[];
    const direct = new Set<string>(batch.filter(row => row.parent?.is_direct === true).map(row => row.reply_to_id));
    for (const row of batch) {
      if (!inTimeline(row, connections, direct) || (preview && !pending.delete(row.agent_id))) continue;
      rows.push(row);
    }
    if (batch.length < take || (!preview && rows.length > options.limit)) break;
    cursor = batch[batch.length - 1];
  }
  return rows;
}

/**
 * The person's chats: every agent they may write to (their assistant first),
 * the last message with each, and how many answers are unread; and
 * open_agent_id, the one to open when nothing names one (the agent they
 * talked to last, on any channel, else their assistant), so a first visit
 * reads that thread without waiting to pick it.
 */
export async function listAppChats(service: SupabaseClient, person: AppChatPerson): Promise<{ chats: AppChatSummary[]; open_agent_id: string | null }> {
  assertAppPerson(person);
  const [{ assistant, company }, timelines, connections] = await Promise.all([
    reachableRows(service, person.id), timelinesOf(service, person.id), allConnections(service),
  ]);
  const entries = [...(assistant ? [{ row: assistant, kind: 'assistant' as const }] : []), ...company.map((row) => ({ row, kind: 'company' as const }))];
  const ids = entries.map((entry) => entry.row.id as string);
  const appIds = appIdsOf(connections);
  const [agents, previews, unread] = await Promise.all([
    workingUntil(service, person.id, ids, appIds, timelines).then((working) => presentAgents(service, entries, working, person)),
    timelineRows(service, person.id, ids, connections, { previews: true }),
    unreadCounts(service, person.id, ids, appIds, timelines),
  ]);
  const last = new Map(previews.map((row) => [row.agent_id, presentMessage(row, connections)]));
  const chats: AppChatSummary[] = agents.map((agent) => {
    const message = last.get(agent.id);
    return {
      agent,
      last_message: message ? { text: (previewWords(message) || filesPreview(message.attachments)).slice(0, 200), from: message.from === 'me' ? 'me' : 'agent', at: message.at, provider: message.provider, status: message.status } : null,
      unread: unread.get(agent.id) ?? 0,
      read_at: timelines.get(agent.id)?.read_at ?? null,
    };
  });
  // Your assistant first, then whoever you talked to last, then by name.
  chats.sort((a, b) => Number(b.agent.kind === 'assistant') - Number(a.agent.kind === 'assistant')
    || (b.last_message?.at ?? '').localeCompare(a.last_message?.at ?? '')
    || a.agent.name.localeCompare(b.agent.name));
  return { chats, open_agent_id: defaultOpenChat(chats) };
}

/** The chat to open when nothing names one: the agent talked to last, else the person's assistant, else none. */
export function defaultOpenChat(chats: readonly Pick<AppChatSummary, 'agent' | 'last_message'>[]): string | null {
  let latest: Pick<AppChatSummary, 'agent' | 'last_message'> | null = null;
  for (const chat of chats) if (chat.last_message && (!latest?.last_message || chat.last_message.at > latest.last_message.at)) latest = chat;
  return latest?.agent.id ?? chats.find((chat) => chat.agent.kind === 'assistant')?.agent.id ?? null;
}

/** Answers in the app (and app notices) after the person last read each conversation. */
async function unreadCounts(service: SupabaseClient, personId: string, agentIds: string[], appIds: string[], timelines: Map<string, Row>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (agentIds.length === 0 || appIds.length === 0) return out;
  // Filter each conversation at its own read mark in SQL. Bound URL length
  // for large teams, and only ask for another page on a genuinely full one.
  for (let start = 0; start < agentIds.length; start += 40) {
    const filters = agentIds.slice(start, start + 40).map((id) => {
      const read = timelines.get(id)?.read_at;
      return read ? `and(agent_id.eq.${id},created_at.gt."${read}")` : `agent_id.eq.${id}`;
    });
    let before: Row | undefined;
    for (;;) {
      let query = service.from('chat_messages').select('id, agent_id, created_at').eq('member_id', personId).eq('direction', 'outbound')
        .in('connection_id', appIds).or(filters.join(','));
      if (before) query = query.or(pastRow(before));
      const { data, error } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1000);
      if (error) fail(error);
      const batch = (data ?? []) as Row[];
      for (const row of batch) out.set(row.agent_id, (out.get(row.agent_id) ?? 0) + 1);
      if (batch.length < 1000) break;
      before = batch[batch.length - 1];
    }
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

async function examplesFor(service: SupabaseClient, person: AppChatPerson, row: Row, kind: 'assistant' | 'company'): Promise<string[]> {
  if (kind === 'assistant') return assistantExamples(await assistantCapabilities(service, row.id, person.access));
  return ROLE_EXAMPLES[row.agent_role as string] ?? ROLE_EXAMPLES[row.agent_template_key as string] ?? APP_CHAT_DEFAULT_EXAMPLES.company;
}

/** One timeline: the person's messages with an agent across channels, newest page first (before: a message id to page back from). */
export async function getAppThread(service: SupabaseClient, person: AppChatPerson, agentId: string, options: { before?: string | null; limit?: number; around?: string | null; since?: string | null } = {}): Promise<AppChatThread | AppChatAroundPage | AppChatThreadSince> {
  assertAppPerson(person);
  const [target, reachable, timelines, connections] = await Promise.all([
    agentFor(service, person.id, agentId).catch(async (error) => {
      // A company agent no longer reachable keeps its history readable.
      if (!(error instanceof ApiError) || error.statusCode !== 403) throw error;
      const { data } = await service.from('team_members').select(AGENT_COLUMNS).eq('id', agentId).maybeSingle();
      return { row: data as Row, kind: 'company' as const };
    }),
    UUID.test(agentId) ? personMayReach(service, agentId, person.id) : Promise.resolve(false),
    timelinesOf(service, person.id, agentId), allConnections(service),
  ]);
  const appIds = appIdsOf(connections);
  if (target.kind === 'company' && !reachable) {
    const { data: any } = await service.from('chat_messages').select('id').eq('member_id', person.id).eq('agent_id', agentId).limit(1);
    if (!(any ?? []).length) throw notFound('Agent');
  }
  if (options.around) return aroundPage(service, person, agentId, options.around, { target, timelines, appIds, connections });
  if (options.since) return sinceChanges(service, person, agentId, options.since, { target, timelines, appIds, connections });
  const limit = Math.min(Math.max(options.limit ?? APP_CHAT_PAGE, 1), 100);
  let before: Row | undefined;
  if (options.before) {
    if (!UUID.test(options.before)) throw notFound('Message');
    const { data: anchor, error } = await service.from('chat_messages').select('id, created_at').eq('id', options.before)
      .eq('member_id', person.id).eq('agent_id', agentId).maybeSingle();
    if (error) fail(error);
    if (!anchor) throw notFound('Message');
    before = anchor;
  }
  const rows = await timelineRows(service, person.id, [agentId], connections, { limit, cursor: before });
  const page = rows.slice(0, limit);
  const asked = askedIn(rows);
  // On every thread path, read leases after messages. A reply can finish the lease while the page loads.
  const leaseSince = new Map<string, string>();
  const working = await workingUntil(service, person.id, [agentId], appIds, timelines, leaseSince);
  const messages = page.reverse().map((row) => presentMessage(row, connections, asked));
  const [[agent], refs, examples] = await Promise.all([
    presentAgents(service, [target], working, person),
    refItemsFor(service, person, page),
    examplesFor(service, person, target.row, target.kind),
    signAppChatFiles(service, person, page, messages),
    withPlanChanges(service, page, messages),
  ]);
  return {
    agent,
    messages,
    has_more: rows.length > limit,
    read_at: timelines.get(agentId)?.read_at ?? null,
    working_until: working.get(agentId) ?? null,
    working_since: working.get(agentId) ? leaseSince.get(agentId) ?? null : null,
    examples,
    ref_items: refs,
  };
}

/** How far back your own messages' statuses go on a since= read. */
const SINCE_STATUS_MS = 24 * 3600_000;

/**
 * What changed since the newest message the client has (since=, its at):
 * the messages at or after it (merged by id; more than a page answers
 * has_gap instead), your own messages of the last day with their status and
 * hold now, the agent, read_at and working_until. Cheap on purpose: an
 * agent's typing changes only the timeline row, and live sync refreshes an
 * open conversation with this, never the whole page.
 */
async function sinceChanges(service: SupabaseClient, person: AppChatPerson, agentId: string, since: string, at: {
  target: { row: Row; kind: 'assistant' | 'company' }; timelines: Map<string, Row>; appIds: string[]; connections: Map<string, { provider: string; kind: ChatConnectionKind }>;
}): Promise<AppChatThreadSince> {
  const sinceMs = Date.parse(since);
  if (!Number.isFinite(sinceMs)) throw new ApiError(422, 'VALIDATION_ERROR', 'since is a time (ISO 8601), the newest message you have', { reason: 'invalid_since' });
  const sinceIso = new Date(sinceMs).toISOString();
  const dayAgo = new Date(Math.min(Date.now(), sinceMs) - SINCE_STATUS_MS).toISOString();
  const columns = await rowColumns(service);
  const [newer, mine] = await Promise.all([
    service.from('chat_messages').select(columns).eq('member_id', person.id).eq('agent_id', agentId).gte('created_at', sinceIso)
      .order('created_at', { ascending: true }).order('id', { ascending: true }).limit(APP_CHAT_PAGE * 2 + 1),
    // Your own messages of the last day (their status can still change), and the app's ask-first lines that say why one waits.
    service.from('chat_messages').select('id, connection_id, direction, status, created_at, member_id, agent_id, is_request, is_direct, reply_to_id, handled_at, dedupe_key')
      .eq('member_id', person.id).eq('agent_id', agentId).gte('created_at', dayAgo)
      .or(`direction.eq.inbound,dedupe_key.like."${ASK_NOTICE}*"`)
      .order('created_at', { ascending: false }).limit(APP_CHAT_PAGE * 2),
  ]);
  if (newer.error) fail(newer.error);
  if (mine.error) fail(mine.error);
  const direct = await directRequestsOf(service, (newer.data ?? []) as Row[], at.connections);
  const rows = ((newer.data ?? []) as Row[]).filter((row) => inTimeline(row, at.connections, direct));
  const hasGap = rows.length > APP_CHAT_PAGE || (newer.data ?? []).length > APP_CHAT_PAGE * 2;
  const page = hasGap ? [] : rows;
  const own = (mine.data ?? []) as Row[];
  const asked = askedIn([...own, ...page]);
  const leaseSince = new Map<string, string>();
  const working = await workingUntil(service, person.id, [agentId], at.appIds, at.timelines, leaseSince);
  const messages = page.map((row) => presentMessage(row, at.connections, asked));
  const [[agent], refs] = await Promise.all([
    presentAgents(service, [at.target], working, person),
    refItemsFor(service, person, page),
    signAppChatFiles(service, person, page, messages),
    withPlanChanges(service, page, messages),
  ]);
  return {
    agent,
    messages,
    has_gap: hasGap,
    statuses: own.filter((row) => row.direction === 'inbound' && inTimeline(row, at.connections, new Set()))
      .map((row) => ({ id: row.id as string, ...statusOf(row, asked) })),
    read_at: at.timelines.get(agentId)?.read_at ?? null,
    working_until: working.get(agentId) ?? null,
    working_since: working.get(agentId) ? leaseSince.get(agentId) ?? null : null,
    ref_items: refs,
  };
}

/** Timeline messages before a message (AROUND_BEFORE) and after it (AROUND_AFTER) on an around= page. */
const AROUND_BEFORE = 10;
const AROUND_AFTER = 100;

/**
 * The timeline around one of this person's messages with the agent (a search
 * hit): a few before it, it, and up to AROUND_AFTER after it, oldest first.
 */
async function aroundPage(service: SupabaseClient, person: AppChatPerson, agentId: string, messageId: string, at: {
  target: { row: Row; kind: 'assistant' | 'company' }; timelines: Map<string, Row>; appIds: string[]; connections: Map<string, { provider: string; kind: ChatConnectionKind }>;
}): Promise<AppChatAroundPage> {
  if (!UUID.test(messageId)) throw notFound('Message');
  const columns = await rowColumns(service);
  const { data: anchorData, error: anchorError } = await service.from('chat_messages').select(columns).eq('id', messageId).maybeSingle();
  if (anchorError) fail(anchorError);
  const anchor = anchorData as Row | null;
  if (!anchor || anchor.member_id !== person.id || anchor.agent_id !== agentId) throw notFound('Message');
  if (!inTimeline(anchor, at.connections, await directRequestsOf(service, [anchor], at.connections))) throw notFound('Message');
  const [before, after] = await Promise.all([
    timelineRows(service, person.id, [agentId], at.connections, { limit: AROUND_BEFORE, cursor: anchor }),
    timelineRows(service, person.id, [agentId], at.connections, { limit: AROUND_AFTER, cursor: anchor, ascending: true }),
  ]);
  const rows = [...before.slice(0, AROUND_BEFORE).reverse(), anchor, ...after.slice(0, AROUND_AFTER)];
  const asked = askedIn([...before, anchor, ...after]);
  const leaseSince = new Map<string, string>();
  const working = await workingUntil(service, person.id, [agentId], at.appIds, at.timelines, leaseSince);
  const messages = rows.map((row) => presentMessage(row, at.connections, asked));
  const [[agent], refs, examples] = await Promise.all([
    presentAgents(service, [at.target], working, person),
    refItemsFor(service, person, rows),
    examplesFor(service, person, at.target.row, at.target.kind),
    signAppChatFiles(service, person, rows, messages),
    withPlanChanges(service, rows, messages),
  ]);
  return {
    agent,
    messages,
    has_more: before.length > AROUND_BEFORE,
    has_newer: after.length > AROUND_AFTER,
    read_at: at.timelines.get(agentId)?.read_at ?? null,
    working_until: working.get(agentId) ?? null,
    working_since: working.get(agentId) ? leaseSince.get(agentId) ?? null : null,
    examples,
    ref_items: refs,
  };
}

/** Search reads at most this many newest candidates that match in SQL, then confirms each on its plain text. */
const SEARCH_CANDIDATES = 2000;
const SEARCH_PAGE = 1000;
/** At most this many matching ids go back (hits); results shows the first SEARCH_RESULTS. */
const SEARCH_HITS = 500;
const SEARCH_RESULTS = 30;

/**
 * Searches the person's own messages and the answers to them, across agents
 * and channels (or with one agent), newest first, on what a person reads:
 * the plain text of each message and the replies under its quotes, never a
 * link's target. SQL narrows (ilike on text and quote_notes, the newest
 * SEARCH_CANDIDATES), then each candidate is confirmed on chatPlainText, so
 * a word only in a URL never matches; total counts the confirmed ones.
 * Case insensitive; accents are matched as typed.
 */
export async function searchAppChat(service: SupabaseClient, person: AppChatPerson, q: string, options: { agentId?: string | null } = {}): Promise<AppChatSearchResult> {
  assertAppPerson(person);
  const empty: AppChatSearchResult = { results: [], hits: [], total: 0 };
  const term = q.replace(/\s+/g, ' ').trim().slice(0, 100);
  if (term.length < 2) return empty;
  if (options.agentId && !UUID.test(options.agentId)) return empty;
  // The SQL pattern only narrows: each word in order, anything between (Markdown marks, other words); characters PostgREST reserves read as anything.
  const words = term.replace(/[,()"\\%_*:]/g, ' ').split(' ').filter(Boolean);
  const pattern = `%${words.join('%')}%`;
  const quotes = await hasQuotes(service);
  const connections = await allConnections(service);
  const page = (from: number) => {
    let query = service.from('chat_messages').select(quotes ? `${SEARCH_COLUMNS}, quotes` : SEARCH_COLUMNS).eq('member_id', person.id);
    query = options.agentId ? query.eq('agent_id', options.agentId) : query.not('agent_id', 'is', null);
    query = quotes ? query.or(`text.ilike.${pattern},quote_notes.ilike.${pattern}`) : query.ilike('text', pattern);
    return query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, from + SEARCH_PAGE - 1);
  };
  // Read in pages of SEARCH_PAGE: PostgREST answers at most 1000 rows a request by default (max-rows).
  const candidates: Row[] = [];
  const seen = new Set<string>();
  for (let from = 0; from < SEARCH_CANDIDATES; from += SEARCH_PAGE) {
    const { data, error } = await page(from);
    if (error) fail(error);
    const rows = (data ?? []) as unknown as Row[];
    // A message written between the two reads shifts the second by one: never count a row twice.
    for (const row of rows) if (!seen.has(row.id)) { seen.add(row.id); candidates.push(row); }
    if (rows.length < SEARCH_PAGE) break;
  }
  const direct = await directRequestsOf(service, candidates, connections);
  const needle = term.toLowerCase();
  const confirmed = candidates.filter((row) => inTimeline(row, connections, direct)
    && `${chatPlainText(row.text)}\n${readStoredQuotes(row.quotes).map((quote) => chatPlainText(quote.note)).join('\n')}`.toLowerCase().includes(needle));
  const shown = confirmed.slice(0, SEARCH_RESULTS);
  const agentIds = [...new Set(shown.map((row) => row.agent_id as string))];
  const { data: agents } = agentIds.length ? await service.from('team_members').select('id, name, avatar, delegate_of').in('id', agentIds) : { data: [] };
  const byId = new Map(((agents ?? []) as Row[]).map((row) => [row.id as string, row]));
  return {
    results: shown.filter((row) => byId.has(row.agent_id)).map((row) => {
      const agent = byId.get(row.agent_id)!;
      return {
        agent: { id: agent.id, name: agent.name, avatar: agent.avatar || null, avatar_tone: null, kind: agent.delegate_of ? 'assistant' : 'company' },
        message: {
          id: row.id, from: isNotice(row) ? 'app' : row.direction === 'inbound' ? 'me' : 'agent', text: previewWords(row),
          at: row.created_at, provider: connections.get(row.connection_id)?.provider ?? 'unknown',
        },
      };
    }),
    hits: confirmed.slice(0, SEARCH_HITS).map((row) => ({ id: row.id as string, at: row.created_at as string, agent_id: row.agent_id as string })),
    total: confirmed.length,
  };
}

// ── Writes ───────────────────────────────────────────────────────────────

/**
 * The person has this conversation on screen now (a heartbeat, kept out of
 * live sync), and unless seen_only, has read everything in it up to now:
 * reading is seeing too, so one call on opening is enough. When it was read
 * past its newest message already, nothing is written (read_at stays).
 */
export async function markAppChatRead(service: SupabaseClient, person: AppChatPerson, agentId: string, seenOnly = false): Promise<{ agent_id: string; read_at: string | null; seen_at: string }> {
  assertAppPerson(person);
  if (!UUID.test(agentId)) throw notFound('Agent');
  const { data: agent } = await service.from('team_members').select('id, role').eq('id', agentId).maybeSingle();
  if (!agent || (agent as Row).role !== 'agent') throw notFound('Agent');
  const now = new Date().toISOString();
  const { error: seenError } = await service.from('app_chat_settings').upsert({ member_id: person.id, seen_agent_id: agentId, seen_at: now, updated_at: now }, { onConflict: 'member_id' });
  if (seenError) fail(seenError);
  const { data: existing, error: readError } = await service.from('chat_timelines').select('read_at, last_message_at').eq('member_id', person.id).eq('agent_id', agentId).maybeSingle();
  if (readError) fail(readError);
  let readAt: string | null = (existing as Row | null)?.read_at ?? null;
  const lastAt: string | null = (existing as Row | null)?.last_message_at ?? null;
  // Read already past the newest message: nothing to write. A write touches the timeline, which live sync echoes to every open screen.
  const upToDate = !!readAt && (!lastAt || Date.parse(readAt) >= Date.parse(lastAt));
  if (!seenOnly && !upToDate) {
    const { error } = await service.from('chat_timelines').upsert({ member_id: person.id, agent_id: agentId, read_at: now, updated_at: now }, { onConflict: 'member_id,agent_id' });
    if (error) fail(error);
    readAt = now;
  }
  return { agent_id: agentId, read_at: readAt, seen_at: now };
}

/** Resolves what a message is about, only when the person may open it; 404 otherwise (nobody learns what exists). */
async function resolveContext(service: SupabaseClient, person: AppChatPerson, input: AppChatSendInput['context']): Promise<AppChatContext | null> {
  if (!input) return null;
  if ('conversation_id' in input) return resolveInboxContext(service, person, input.conversation_id);
  if ('task_id' in input) {
    const ok = await accessAllowsEntity(service, person.access, person.id, 'task', input.task_id, person.channel);
    if (!ok) throw notFound('Task');
    const { data } = await service.from('tasks').select('id, title, project_id').eq('id', input.task_id).is('deleted_at', null).maybeSingle();
    const task = data as Row | null;
    if (!task) throw notFound('Task');
    return { kind: 'task', id: task.id, name: String(task.title ?? '').slice(0, 200), path: taskPath(task.id) };
  }
  const ok = await accessAllowsEntity(service, person.access, person.id, 'project', input.project_id, person.channel);
  if (!ok) throw notFound('Project');
  const { data } = await service.from('projects').select('id, name').eq('id', input.project_id).is('deleted_at', null).maybeSingle();
  const project = data as Row | null;
  if (!project) throw notFound('Project');
  return { kind: 'project', id: project.id, name: String(project.name ?? '').slice(0, 200), path: `/projects/${project.id}` };
}

/** The message a new one quotes: one of this person's conversation with this agent; 404 otherwise. */
async function resolveQuote(service: SupabaseClient, person: AppChatPerson, agentId: string, quoteOf: string | undefined): Promise<string | null> {
  if (!quoteOf) return null;
  if (!UUID.test(quoteOf)) throw notFound('Message');
  const { data, error } = await service.from('chat_messages').select('id, member_id, agent_id').eq('id', quoteOf).maybeSingle();
  if (error) fail(error);
  const row = data as Row | null;
  if (!row || row.member_id !== person.id || row.agent_id !== agentId) throw notFound('Message');
  return row.id as string;
}

const quoteNotHere = (index: number) => new ApiError(422, 'VALIDATION_ERROR', 'That quote is not in this conversation', { reason: 'quote_not_found', index });

/** The most a message's quotes may take as stored text (chat_messages_quotes_check, 20261206500000_chat_quotes.sql). */
const QUOTES_STORED_MAX = 40000;
const quotesTooLong = () => new ApiError(422, 'VALIDATION_ERROR', 'These quotes are too long to send together: shorten the quotes or the replies under them', { reason: 'quotes_too_long' });
const codePoints = (text: string) => [...text].length;
/** How long a value is as Postgres prints jsonb (quotes::text): ", " and ": " between parts, strings escaped as JSON, length in characters. */
function jsonbTextLength(value: unknown): number {
  const joined = (parts: number[]) => 2 + parts.reduce((sum, n) => sum + n, 0) + Math.max(0, parts.length - 1) * 2;
  if (Array.isArray(value)) return joined(value.map(jsonbTextLength));
  if (value && typeof value === 'object') {
    return joined(Object.entries(value).filter(([, v]) => v !== undefined).map(([key, v]) => codePoints(JSON.stringify(key)) + 2 + jsonbTextLength(v)));
  }
  return codePoints(JSON.stringify(value) ?? 'null');
}

/**
 * What a new message quotes, checked: each quoted message is in this
 * person's own conversation with this agent (their timeline: never a
 * channel others read, never a line the app said), and each excerpt is in
 * that message's own words by its match key (its text, or a reply written
 * under one of its quotes: excerptInMessageWords); else 422
 * quote_not_found, the same for a message that does not exist, so nobody
 * learns what exists. Nothing of a message they can't see is ever stored. The quote keeps who wrote it.
 * Words from an email (source inbox) are checked against that email, and
 * refused the same way (inbox-context.ts resolveInboxQuote).
 */
async function resolveQuotes(service: SupabaseClient, person: AppChatPerson, agent: Row, quotes: NonNullable<AppChatSendInput['quotes']>): Promise<StoredChatQuote[]> {
  const isEmail = (quote: AppChatQuote | AppChatInboxQuote): quote is AppChatInboxQuote => 'source' in quote;
  const [ofChat, ofMail] = await Promise.all([
    resolveChatQuotes(service, person, agent, quotes.map((quote) => (isEmail(quote) ? null : quote))),
    Promise.all(quotes.map((quote) => (isEmail(quote) ? resolveInboxQuote(service, person, quote) : null))),
  ]);
  return quotes.map((_, index) => {
    const quote = ofChat[index] ?? ofMail[index];
    if (!quote) throw quoteNotHere(index);
    return quote;
  });
}

/** The quotes of this conversation's own messages, each in its place; null for one that is not here. */
async function resolveChatQuotes(service: SupabaseClient, person: AppChatPerson, agent: Row, quotes: (AppChatQuote | null)[]): Promise<(StoredChatQuote | null)[]> {
  const ids = [...new Set(quotes.flatMap((quote) => (quote ? [quote.message_id.toLowerCase()] : [])))];
  if (!ids.length) return quotes.map(() => null);
  const { data, error } = await service.from('chat_messages').select('id, connection_id, direction, member_id, agent_id, is_request, is_direct, reply_to_id, dedupe_key, text, quotes').in('id', ids);
  if (error) fail(error);
  const rows = (data ?? []) as Row[];
  const connections = await allConnections(service);
  const direct = await directRequestsOf(service, rows, connections);
  const byId = new Map(rows.map((row) => [String(row.id).toLowerCase(), row]));
  const mine = rows.some((row) => row.direction === 'inbound') ? await personName(service, person.id) : '';
  return quotes.map((quote) => {
    if (!quote) return null;
    const source = byId.get(quote.message_id.toLowerCase());
    if (!source || source.member_id !== person.id || source.agent_id !== agent.id || isNotice(source)
      || !inTimeline(source, connections, direct) || !excerptInMessageWords(quote.excerpt, source, source.direction === 'inbound')) return null;
    const from = source.direction === 'inbound' ? 'me' as const : 'agent' as const;
    return { message_id: source.id as string, excerpt: quote.excerpt, note: quote.note, from, author: from === 'me' ? mine : String(agent.name ?? 'Agent') };
  });
}

/**
 * An older client's quote_of, as one quote of the whole message with no
 * reply of its own: its words leave the text (the old client pasted them
 * as "> " lines at the top) so the agent reads them once. Null when the
 * message has no words to quote (blanked, or files only).
 */
async function legacyQuote(service: SupabaseClient, person: AppChatPerson, agent: Row, quoteOf: string, text: string): Promise<{ quote: StoredChatQuote; text: string } | null> {
  const { data, error } = await service.from('chat_messages').select('id, direction, text, dedupe_key').eq('id', quoteOf).maybeSingle();
  if (error) fail(error);
  const source = data as Row | null;
  const excerpt = source && !isNotice(source) ? quoteExcerpt(chatPlainText(source.text)) : '';
  if (!source || !excerpt) return null;
  const from = source.direction === 'inbound' ? 'me' as const : 'agent' as const;
  const pasted = /^(?:\s{0,3}>[^\n]*(?:\n|$))+\s*/.exec(text);
  const rest = pasted ? text.slice(pasted[0].length).trim() : text;
  return {
    quote: { message_id: source.id as string, excerpt, note: '', from, author: from === 'me' ? await personName(service, person.id) : String(agent.name ?? 'Agent') },
    text: rest || text,
  };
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
/** Promise.all that, when several fail, throws the first failure in list order (not the first in time), so a refusal is always the same one. */
async function inOrder<T extends readonly unknown[]>(work: T): Promise<{ -readonly [K in keyof T]: Awaited<T[K]> }> {
  const settled = await Promise.allSettled(work);
  for (const result of settled) if (result.status === 'rejected') throw result.reason;
  return settled.map((result) => (result as PromiseFulfilledResult<unknown>).value) as { -readonly [K in keyof T]: Awaited<T[K]> };
}

export async function sendAppMessage(service: SupabaseClient, person: AppChatPerson, input: AppChatSendInput,
  pilot?: { after: string | null }): Promise<AppChatSendResult> {
  assertAppPerson(person);
  // Reads that need only the request go at once, beside the agent check; the
  // agent's own refusal (404, 403, and a company agent that cannot act for
  // people: 403 agent_cannot_act_for) still answers first, then the others in order.
  const agentChecked = agentRowFor(service, person.id, input.agent_id).then(async (found) => {
    if (found.kind !== 'assistant') await assertCanActFor(service, found.row);
    return found;
  });
  const [target, quotesReady, modules, connections, context, refs, legacyQuoteOf, held, guardReady] = await inOrder([
    agentChecked, hasQuotes(service), enabledModuleSet(service), allConnections(service),
    resolveContext(service, person, input.context), resolveRefs(service, person, input.refs, input.agent_id),
    resolveQuote(service, person, input.agent_id, input.quote_of), heldChatOf(service, input.agent_id), hasTurnGuard(service),
  ] as const);
  const kind: ChatConnectionKind = target.kind === 'assistant' ? 'personal' : 'company';
  if (pilot && (kind !== 'personal' || person.channel !== 'app' || person.access.role !== 'owner')) throw forbidden('Try your own assistant in PM.');
  if (input.quotes?.length && !quotesReady) throw quotesPending();
  const guarded = !!(input.interrupt_of || input.after_reply_to);
  if (guarded && !guardReady) throw new ApiError(503, 'SERVICE_UNAVAILABLE', 'Queued messages need the chat database update.', { reason: 'migration_pending' });
  const columns = `${ROW_COLUMNS}${quotesReady ? ', quotes' : ''}${guardReady ? ', turn_guard' : ''}`;
  // Everything that needs the agent, together. Its state decides below; the
  // assistant's settings only word a quiet line; the context's check is the
  // same as each ref's (a ref of the same record already says).
  const contextRef = context ? refs.find((ref) => ref.kind === context.kind && ref.id === context.id) : undefined;
  const [connection, quoted, legacy, status, settings, contextOpen, asker] = await inOrder([
    appConnection(service, kind),
    input.quotes?.length ? resolveQuotes(service, person, target.row, input.quotes) : Promise.resolve(null),
    // An older client's quote_of becomes one quote once the database has quotes; before, it is stored as it always was.
    legacyQuoteOf && quotesReady ? legacyQuote(service, person, target.row, legacyQuoteOf, input.text) : Promise.resolve(null),
    statesOf(service, [target.row]).then((states) => states.get(target.row.id)!),
    kind === 'personal' ? readAssistantSettings(service) : Promise.resolve(null),
    !context ? Promise.resolve(false) : contextRef ? Promise.resolve(contextRef.agent_can_open)
      : context.kind === 'inbox' ? openForAgent(service, target.row.id, person.id, context.id).then((open) => !!open)
      : agentOpensRecords(service, [{ agentId: target.row.id, kind: context.kind, id: context.id }]).then((open) => open.has(`${target.row.id}:${context.kind}:${context.id}`)),
    kind === 'company' ? personName(service, person.id) : Promise.resolve(''),
  ] as const);
  const quotes = quoted ?? (legacy ? [legacy.quote] : null);
  const text = legacy ? legacy.text : input.text;
  const quoteOf = legacy ? null : legacyQuoteOf;
  // The database holds at most QUOTES_STORED_MAX characters of quotes; escaping (a control character takes six) can take what the API accepts past it.
  if (quotes?.length && jsonbTextLength(quotes) > QUOTES_STORED_MAX) throw quotesTooLong();
  const appContext = appContextValue(context ? { ...context, agent_can_open: contextOpen } : null, refs, quoteOf);
  const conversationId = appConversationId(kind, person.id, target.row.id);
  const dedupe = pilot ? `${APP_PILOT_PREFIX}${person.id}:${target.row.id}:${pilot.after ?? 'first'}`
    : input.client_id ? `app:c:${person.id}:${input.client_id}` : null;

  const digest = guarded ? createHash('sha256').update(JSON.stringify(input)).digest('hex') : null;
  const verifyRetry = (row: Row) => {
    if (row.member_id !== person.id || row.agent_id !== target.row.id || (row.turn_guard?.digest ?? null) !== digest) {
      throw new ApiError(409, 'CONFLICT', 'That message id was already used. Review the conversation before sending again.', { reason: 'client_id_used' });
    }
    return row;
  };

  if (dedupe) {
    const { data: seen, error: readError } = await service.from('chat_messages').select(columns).eq('connection_id', connection.id).eq('dedupe_key', dedupe).maybeSingle();
    if (readError) fail(readError);
    if (seen) {
      const again = verifyRetry(seen as Row);
      const { data: notice } = again.status === 'unrouted' && again.handled_at
        ? await service.from('chat_messages').select('id').eq('connection_id', connection.id).eq('dedupe_key', `${ASK_NOTICE}${again.id}`).maybeSingle()
        : { data: null };
      const asked = notice ? new Set([again.id as string]) : new Set<string>();
      return { message: presentMessage(again, connections, asked), delivery: asked.size ? 'awaiting_approval' : again.status === 'unrouted' ? (again.handled_at ? 'not_sent' : 'held') : 'sent', notice: null };
    }
  }

  if (guarded) {
    const [autonomy, allowed] = await Promise.all([
      // Only an interruption would replace work awaiting approval. A follow-up
      // needs a saved answer and its own reply still goes through approval.
      input.interrupt_of ? autonomyStatus(service, target.row.id) : null,
      kind === 'company' ? mayGiveAgentWork(service, target.row.id, { personId: person.id, byAgentId: null }) : true,
    ]);
    if (!allowed || autonomy?.asks_for.includes(2) || connection.enabled === false || status.budget || status.state === 'paused' || status.state === 'on_hold' || target.row.status === 'suspended') {
      throw new ApiError(409, 'CONFLICT', 'This agent cannot answer now. Your message was not sent.', { reason: 'turn_unavailable' });
    }
  }

  // Files are taken into the app's storage before the message exists, so the agent hears it with them.
  // Try again holds the earlier message's stored files instead.
  const files = input.retry_of ? await reuseAppChatFiles(service, person.id, target.row.id, input.retry_of) : await claimAppChatFiles(service, person.id, input.files);
  if (!text && files.length === 0 && !quotes?.some((quote) => quote.note)) throw new ApiError(422, 'VALIDATION_ERROR', 'Write a message or attach a file', { reason: 'empty' });
  // A company agent: the same check as every other door (403 agent_not_available), with ask
  // first. Only for a message that will be recorded: asking its managers is a side effect.
  const asked = !guarded && kind === 'company'
    ? await gateAgentWork(service, {
      agentId: target.row.id, personId: person.id, byAgentId: null, entry: 'chat',
      target: `chat:${connection.id}:${conversationId}`,
      ask: { summary: `${asker || 'Someone'} wants to use ${target.row.name} in the app's chat` },
    })
    : null;
  const base: Row = {
    ...(guarded ? { turn_guard: { interrupt_of: input.interrupt_of, after_reply_to: input.after_reply_to, digest } } : {}),
    ...(files.length ? { attachments: files } : {}),
    connection_id: connection.id, direction: 'inbound', conversation_id: conversationId, thread_id: null,
    external_user_id: person.id, member_id: person.id, agent_id: target.row.id, is_direct: true, is_request: true,
    route: kind === 'company' ? 'direct' : null, text, dedupe_key: dedupe, ...(appContext ? { app_context: appContext } : {}),
    ...(quotes?.length ? { quotes } : {}),
  };
  if (input.interrupt_of) await checkInterrupt(service, base, input.interrupt_of);
  let replay = false;
  const record = async (fields: Row): Promise<Row> => {
    const { data, error } = await service.from('chat_messages').insert({ ...base, ...fields }).select(columns).single();
    if ((error?.code === '23505' || error?.code === 'PCT03') && dedupe) {
      const { data: raced, error: retryError } = await service.from('chat_messages').select(columns).eq('connection_id', connection.id).eq('dedupe_key', dedupe).maybeSingle();
      if (retryError) fail(retryError);
      if (raced) { replay = true; return verifyRetry(raced as Row); }
    }
    if (error?.code === 'PCT02') throw notFound('Message');
    if (error?.code === 'PCT03') throw new ApiError(409, 'CONFLICT', 'The conversation changed. Check the latest reply before sending your message.', { reason: 'turn_changed' });
    if (error?.code === 'PCT04') throw new ApiError(422, 'VALIDATION_ERROR', 'Send separately after 20 additions or 10 files.', { reason: 'combined_too_long' });
    // Checked before files were claimed; the database's own check answers the same, never a 500.
    if (error?.code === '23514' && /quotes/.test(`${error.message ?? ''} ${(error as { details?: string }).details ?? ''}`)) throw quotesTooLong();
    if (error) fail(error);
    return data as Row;
  };
  const at = (row: Row) => ({ connectionId: connection.id, conversationId, personId: person.id, agentId: target.row.id, replyToId: row.id as string });

  // A company agent whose managers were asked first: recorded, not sent.
  if (asked) {
    const row = await record({ status: 'unrouted', handled_at: new Date().toISOString() });
    const words = APP_CHAT_WORDS.askFirst(target.row.name);
    await appNotice(service, at(row), words, `ask:${row.id}`);
    return { message: presentMessage(row, connections, new Set([row.id as string])), delivery: 'awaiting_approval', notice: words };
  }

  // Held by a used-up AI budget, its own or its person's: one line per budget per month, for either kind.
  const budget = status.budget ?? null;
  const spell = budget ? budgetSpell(budget) : `${status.state}:${status.reason ?? ''}:${status.since ?? ''}`;
  let quiet: string | null;
  if (budget) {
    quiet = await budgetHoldWords(service, budget, { agentName: target.row.name, company: kind === 'company', readerId: person.id });
    const row = await record({ status: 'unrouted' });
    await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
    return { message: presentMessage(row, connections), delivery: 'held', notice: quiet };
  }
  if (kind === 'personal') {
    quiet = quietWords(status, target.row.name, settings!.label, '/assistant', 'admin');
    // Paused by its person or an admin: held for it, sent when it works again.
    if (status.state === 'paused' || (status.state === 'on_hold' && status.reason === 'paused_by_admin')) {
      const row = await record({ status: 'unrouted' });
      if (quiet) await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
      return { message: presentMessage(row, connections), delivery: 'held', notice: quiet };
    }
  } else {
    quiet = companyQuietWords(status, target.row.name);
    if (target.row.status === 'suspended') {
      const row = await record({ status: 'unrouted', handled_at: new Date().toISOString() });
      if (quiet) await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
      return { message: presentMessage(row, connections), delivery: 'not_sent', notice: quiet };
    }
  }
  // Still starting: held for it, and sent when it first asks for its messages. The chat shows Starting meanwhile, so no line joins the history.
  if (status.state === 'getting_ready') {
    const row = await record({ status: 'unrouted' });
    return { message: presentMessage(row, connections), delivery: 'held', notice: null };
  }
  // Anything held for it (paused, or its budget used up) goes first, oldest first. Read above: usually nothing.
  if (held.length) await deliverHeldChat(service, target.row.id, held);

  // Can't connect (agent.unavailable): the conversation already says so in one place, so no line joins the history.
  if (unavailableReason(status)) quiet = null;
  const row = await record({ status: 'pending' });
  if (replay) return { message: presentMessage(row, connections), delivery: 'sent', notice: null };
  if (row.turn_guard?.interrupt_of) {
    const { notifyChatStop } = await import('./stream');
    notifyChatStop(person.id, target.row.id, row.turn_guard.interrupt_of, row.turn_guard.conversation, row.turn_guard.attempt_at, row.turn_guard.stopped_at);
  }
  const delivered = await deliver(service, row.id, target.row.id, modules.has('webhooks'), { legacy: kind === 'personal', request: true });
  if (quiet) await appNotice(service, at(row), quiet, `quiet:${person.id}:${target.row.id}:${spell}`);
  // Sent to its webhook: the request now reads notified (deliver moved it from pending), as a fresh read would say.
  const sentRow = delivered.body.status === 'notified' && row.status === 'pending' ? { ...row, status: 'notified' } : row;
  return { message: presentMessage(sentRow, connections), delivery: 'sent', notice: quiet };
}

// ── Topics ───────────────────────────────────────────────────────────────

/**
 * The person starts a new topic with an agent (lib/chat/topics.ts): the
 * agent starts fresh from here on every channel. Any agent of theirs they
 * may write to, or once wrote to (history stays theirs). Nothing said since
 * the last topic started: nothing changes (started false).
 */
export async function startAppChatTopic(service: SupabaseClient, person: AppChatPerson, agentId: string): Promise<AppChatTopicStart> {
  assertAppPerson(person);
  const target = await agentFor(service, person.id, agentId);
  const result = await startTopic(service, { memberId: person.id, agent: { id: target.row.id, name: target.row.name ?? '' }, kind: target.kind === 'assistant' ? 'personal' : 'company' });
  const connections = result.divider ? await allConnections(service) : null;
  return { started: result.started, started_at: result.at, message: result.divider && connections ? presentMessage(result.divider, connections) : null };
}

/** At most this many topics are listed (the newest). */
const TOPICS_LISTED = 30;

/** The topics of a person's conversation with an agent, newest first, each with the first message after it. */
export async function listAppChatTopics(service: SupabaseClient, person: AppChatPerson, agentId: string): Promise<AppChatTopics> {
  assertAppPerson(person);
  if (!UUID.test(agentId)) throw notFound('Agent');
  const [{ data, error }, connections, current] = await Promise.all([
    service.from('chat_messages').select('id, created_at').eq('member_id', person.id).eq('agent_id', agentId)
      .like('dedupe_key', `${APP_TOPIC_MARK}%`).order('created_at', { ascending: false }).limit(TOPICS_LISTED),
    allConnections(service),
    readContextResetAt(service, person.id, agentId),
  ]);
  if (error) fail(error);
  const dividers = (data ?? []) as Row[];
  const columns = await rowColumns(service);
  const topics: AppChatTopic[] = await Promise.all(dividers.map(async (divider) => {
    // The first message of the timeline after the divider (another divider ends it).
    const { data: next, error: nextError } = await service.from('chat_messages').select(columns).eq('member_id', person.id).eq('agent_id', agentId)
      .gt('created_at', divider.created_at).order('created_at', { ascending: true }).order('id', { ascending: true }).limit(10);
    if (nextError) fail(nextError);
    const rows = (next ?? []) as Row[];
    const direct = await directRequestsOf(service, rows, connections);
    const first = rows.find((row) => inTimeline(row, connections, direct) && !(isNotice(row) && !isTopicDivider(row)));
    const view = first && !isTopicDivider(first) ? presentMessage(first, connections) : null;
    return { id: divider.id as string, at: divider.created_at as string, first: view ? { id: view.id, from: view.from, text: previewWords(view).slice(0, 200), at: view.at } : null };
  }));
  return { topics, current_started_at: current };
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
