import type { SupabaseClient } from '@supabase/supabase-js';
import type { AccessContext } from '@/lib/access-control';
import { chatBotName, chatProblemFix, chatProblemLine, type ChatProblem, type ChatTrouble } from '@/lib/agent-trouble';
import { aiHomeHref } from '@/lib/ai-home';
import { upsertNotification } from '@/lib/api/notifications';
import { appKeyReady } from '@/lib/crypto/app-key';
import { moduleEnabled } from '@/lib/modules/server';
import { chatOutageNotice, chatOutages, CONNECTION_COLUMNS, connectionKind, openCredentials, settleChatOutage } from './connections';
import { chatAdapter, ChatProviderError, type ChatCredentials } from './providers';
import { chatInboundPath, chatProviderLabel, relaySilent } from './types';

/**
 * Chat bots that stopped receiving messages (20261229202855_chat_bot_health.sql).
 * Every 15 minutes (pg_cron through POST /api/internal/chat/health) each
 * connected bot is checked once: its provider is asked whether its messages
 * still come here (ChatAdapter.checkReceiving), and what the app heard itself
 * is read (refused requests, a silent Discord relay).
 *
 * - A problem is remembered at the first check and told at a later one, at
 *   least CHAT_PROBLEM_HOLD_MS on, that finds the bot still not receiving:
 *   one notice per outage, whatever the reason turns into.
 * - A provider that does not answer says nothing about the bot: an outage
 *   neither starts nor ends on it.
 * - A check that finds nothing wrong ends the outage: the banner and reasons
 *   go, and the notice is done. The next outage is told again.
 * - Told: a company bot's Owners. A personal bot's own people (who reach
 *   their assistant through it) and the Owner who connected it, who can fix it.
 *
 * Nothing a provider said is stored, shown or logged: only our own word for
 * it (ChatProblem) and the provider's error code. Before the migration
 * nothing is checked. Server only.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- rows are read field by field
type Row = Record<string, any>;

/** A problem must still be there this long after it was first seen. Less than the 15 minutes between checks, more than two runs of the same one. */
export const CHAT_PROBLEM_HOLD_MS = 10 * 60_000;
/** The most bots one run checks, the longest unchecked first, and how many at once: a run ends well inside the route's minute. */
export const CHAT_CHECK_LIMIT = 50;
const AT_ONCE = 10;
const CHECK_TIMEOUT_MS = 8_000;

export interface ChatHealthRun {
  checked: number;
  /** Bots with something wrong, told or not yet. */
  failing: number;
  /** Bots whose provider did not answer. */
  unknown: number;
  /** Outages told in this run. */
  told: number;
}

const time = (value: unknown): number | null => (typeof value === 'string' ? Date.parse(value) : null);

/** What the app heard itself: only on a bot that worked before, since one still being connected has not stopped. */
function heardProblem(row: Row, now: number, said: ChatProblem | null = null): ChatProblem | null {
  const heard = time(row.last_inbound_at);
  if (heard === null) return null;
  const refused = time(row.last_refused_at);
  // Telegram says itself whether its messages arrive: one stray refused request never makes an outage of its own.
  if (refused !== null && refused > heard && (row.provider !== 'telegram' || said === 'delivery_failing')) return 'requests_refused';
  return row.provider === 'discord' && relaySilent({ last_inbound_at: row.last_inbound_at, relay_seen_at: row.relay_seen_at }, now) ? 'relay_silent' : null;
}

/** What is wrong with one bot, null when it receives, or unknown when nobody can say. */
async function problemOf(row: Row, now: number, timeoutMs: number): Promise<ChatProblem | null | 'unknown'> {
  let credentials: ChatCredentials;
  try {
    credentials = openCredentials(row as { id: string; credentials: string });
  } catch {
    // No key at all is this server's setup, not the bot's.
    return appKeyReady() ? 'unreadable' : 'unknown';
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const said = await Promise.race([
      chatAdapter(row.provider)!.checkReceiving(credentials, { inboundPath: chatInboundPath(row.id), heardAt: time(row.last_inbound_at), now }),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new ChatProviderError(row.provider, 'timeout', 'No answer in time')), timeoutMs); }),
    ]);
    // Refused here is why Telegram cannot deliver: that names the cause.
    return said === 'delivery_failing' ? heardProblem(row, now, said) ?? said : said ?? heardProblem(row, now);
  } catch (error) {
    console.warn(`[chat] connection ${row.id}: ${row.provider} did not say whether it works`, error instanceof ChatProviderError ? error.code : 'error');
    return heardProblem(row, now) ?? 'unknown';
  } finally {
    clearTimeout(timer);
  }
}

async function activeOwners(service: SupabaseClient): Promise<string[]> {
  const { data, error } = await service.from('team_members').select('id').eq('role', 'owner').eq('status', 'active');
  if (error) throw error;
  return ((data ?? []) as Row[]).map((owner) => owner.id as string);
}

/** Who reaches their assistant through a personal bot, with that assistant. */
async function peopleOn(service: SupabaseClient, connectionId: string): Promise<{ member_id: string; agent_id: string }[]> {
  const { data, error } = await service.rpc('chat_connection_people', { p_connection_id: connectionId });
  if (error) throw error;
  return (data ?? []) as { member_id: string; agent_id: string }[];
}

/** The Owners a bot's trouble goes to: every one for a company bot, the one who connected a personal bot (all of them once that person is no Owner). */
const fixersOf = (row: Row, owners: string[]): string[] =>
  (connectionKind(row) === 'personal' && owners.includes(row.created_by) ? [row.created_by] : owners);

async function tell(service: SupabaseClient, row: Row, problem: ChatProblem): Promise<void> {
  const label = chatProviderLabel(row.provider);
  const name = chatBotName({ provider: row.provider, provider_label: label, display_name: row.display_name, bot_handle: row.bot_handle ?? null });
  const owners = await activeOwners(service);
  const people = connectionKind(row) === 'personal' ? await peopleOn(service, row.id) : [];
  for (const id of new Set([...fixersOf(row, owners), ...people.map((person) => person.member_id)])) {
    const owner = owners.includes(id);
    await upsertNotification(service, {
      userId: id, title: `${name} stopped receiving messages`.slice(0, 200),
      message: `${chatProblemLine(problem, row.provider, label)} ${chatProblemFix(problem, row.provider, owner)}`,
      link: owner ? aiHomeHref('setup', {}, 'chat-connections') : aiHomeHref('assistant'),
      ...chatOutageNotice(row.id), category: 'agent_offline',
    });
  }
}

/** Checks one bot and keeps what it found. */
async function checkOne(service: SupabaseClient, row: Row, known: Row | undefined, now: number, timeoutMs: number, run: ChatHealthRun): Promise<void> {
  const problem = await problemOf(row, now, timeoutMs);
  const at = new Date(now).toISOString();
  const table = () => service.from('chat_connection_health');
  const keep = async (values: Row) => {
    const { error } = await table().upsert({ connection_id: row.id, checked_at: at, ...values }, { onConflict: 'connection_id' });
    if (error) throw error;
  };
  run.checked += 1;
  if (problem === 'unknown') {
    run.unknown += 1;
    return keep({});
  }
  if (problem === null) {
    if (known?.problem) await settleChatOutage(service, row.id);
    return keep({});
  }
  run.failing += 1;
  if (!known?.problem) return keep({ problem, since: at });
  // Still failing. Only the run that marks it told tells it, once it has held long enough.
  const { error } = await table().update({ problem, checked_at: at }).eq('connection_id', row.id).not('problem', 'is', null);
  if (error) throw error;
  if (known.told_at) return;
  const { data: won, error: markError } = await table().update({ told_at: at }).eq('connection_id', row.id).is('told_at', null)
    .lte('since', new Date(now - CHAT_PROBLEM_HOLD_MS).toISOString()).select('connection_id');
  if (markError) throw markError;
  if (!won?.length) return;
  try {
    await tell(service, row, problem);
    run.told += 1;
  } catch (failure) {
    // Not everyone heard: the next check tells it (an unread notice is refreshed, never doubled).
    await table().update({ told_at: null }).eq('connection_id', row.id);
    throw failure;
  }
}

/** Checks the connected bots. One that fails to answer, or to be stored, never holds up another. */
export async function checkChatConnections(service: SupabaseClient, options: { now?: Date; timeoutMs?: number } = {}): Promise<ChatHealthRun> {
  const run: ChatHealthRun = { checked: 0, failing: 0, unknown: 0, told: 0 };
  if (!(await moduleEnabled(service, 'agents'))) return run;
  const { data: found, error: healthError } = await service.from('chat_connection_health').select('*');
  // Before the migration there is nowhere to remember a first sight: nothing is asked.
  if (healthError) return run;
  const { data, error } = await service.from('chat_connections')
    .select(`${CONNECTION_COLUMNS}, last_refused_at, relay_seen_at`).eq('enabled', true).neq('provider', 'app');
  if (error) throw error;
  const known = new Map(((found ?? []) as Row[]).map((row) => [row.connection_id as string, row]));
  const lastCheck = (row: Row) => Date.parse(known.get(row.id)?.checked_at ?? '') || 0;
  const due = ((data ?? []) as unknown as Row[]).filter((row) => chatAdapter(row.provider)).sort((a, b) => lastCheck(a) - lastCheck(b)).slice(0, CHAT_CHECK_LIMIT);
  const now = (options.now ?? new Date()).getTime();
  const next = due[Symbol.iterator]();
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (const row of next) {
      await checkOne(service, row, known.get(row.id), now, options.timeoutMs ?? CHECK_TIMEOUT_MS, run)
        .catch((failure) => console.error(`[chat] connection ${row.id}: health check failed`, (failure as { code?: string })?.code ?? 'error'));
    }
  }));
  return run;
}

/**
 * GET /api/workspace/agents/chat-troubles: the bots that stopped receiving
 * messages, of the agents this person sees. A company bot: everyone but
 * guests, who never see company agents. A personal one: its own people, each
 * with their own assistant alone, and Owners. One small query while none has.
 */
export async function chatTroublesView(service: SupabaseClient, access: AccessContext, memberId: string): Promise<{ bots: ChatTrouble[] }> {
  const outages = await chatOutages(service);
  if (outages.size === 0) return { bots: [] };
  const owner = access.role === 'owner';
  const company = [...outages.values()].filter((outage) => connectionKind(outage.connection) === 'company').map((outage) => outage.connection.id as string);
  const [owners, { data: links, error }] = await Promise.all([
    owner ? activeOwners(service) : [],
    company.length ? service.from('chat_connection_agents').select('connection_id, agent_id').in('connection_id', company) : { data: [], error: null },
  ]);
  if (error) throw error;
  const bots = await Promise.all([...outages.values()].map(async ({ problem, since, connection }): Promise<ChatTrouble | null> => {
    const base = {
      connection_id: connection.id as string, provider: connection.provider as string, provider_label: chatProviderLabel(connection.provider),
      display_name: connection.display_name as string, bot_handle: (connection.bot_handle as string | null) ?? null, problem, since,
    };
    if (connectionKind(connection) === 'company') {
      if (access.role === 'guest') return null;
      return { ...base, mine: owner, agent_ids: ((links ?? []) as Row[]).filter((link) => link.connection_id === connection.id).map((link) => link.agent_id as string) };
    }
    const people = await peopleOn(service, connection.id);
    const mine = people.filter((person) => person.member_id === memberId);
    if (!owner && mine.length === 0) return null;
    return { ...base, mine: mine.length > 0 || fixersOf(connection, owners).includes(memberId), agent_ids: (owner ? people : mine).map((person) => person.agent_id) };
  }));
  return { bots: bots.filter((bot) => !!bot) };
}
