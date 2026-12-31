/**
 * What is wrong with an agent that is connected but not getting its work
 * done, in one set of words. The server decides it (lib/api/agent-trouble.ts);
 * the status, the banner, My Tasks, Setup, chat and the notices all read it here, so
 * they never disagree.
 *
 * - usage_limit, no_credit, signed_out: the AI account cannot be used. No
 *   agent on it can answer, so an Online agent reads Offline.
 * - failing: the agent runs, but its last job or jobs failed. Its status
 *   stays; the reason is a sentence on its Overview.
 * - key_refused: it was turned away with a key that ended, and nothing else of
 *   it gets in. It cannot connect, so an Online agent reads Offline.
 *
 * The first three are the runtime's (runtime/agent_runtime/trouble.py).
 */
import type { AgentState } from './agent-state';
import { COMPANY_AI_SETUP_PATH } from './setup/gate';
import type { TimeInput } from './time-format';
import { formatDateTime } from './time-format';

export const ACCOUNT_TROUBLES = ['usage_limit', 'no_credit', 'signed_out'] as const;
export type AccountTroubleKind = (typeof ACCOUNT_TROUBLES)[number];
export type AgentTroubleKind = AccountTroubleKind | 'failing' | 'key_refused';

export interface AgentTrouble {
  kind: AgentTroubleKind;
  since: string;
  /** When the usage limit resets, when the provider said. */
  resets_at: string | null;
  /** The newest failure as the provider or runtime worded it, for people who manage agents. */
  detail: string | null;
  /** The AI provider the server signs in to (codex, openai, anthropic), for where to fix it. */
  provider?: string | null;
  /** failing: how many jobs in a row. */
  jobs?: number;
  /** key_refused: why its key stopped. replaced: a newer one is already there to use. */
  key_reason?: 'expired' | 'revoked' | 'replaced';
}

/** This many jobs in a row before an agent counts as failing, when it tries again soon. */
export const FAILING_AFTER = 3;
/** A job this long after the one before it: the next try is far off, so its first failure counts. */
export const FAR_APART_MS = 6 * 3_600_000;

/**
 * How many jobs failed in a row, newest first, or 0 while they do not count
 * yet: the third in a row, or the first when the job before it was long ago
 * (pm.tell_of_failed_runs has the same rule for runs). first: the newest is
 * the one that made it count, so it is the one to tell about.
 */
export function failingStreak(jobs: readonly { ok: boolean; at: string }[]): { count: number; first: boolean } {
  const worked = jobs.findIndex((job) => job.ok);
  const count = worked < 0 ? jobs.length : worked;
  if (count === 0) return { count: 0, first: false };
  const before = jobs[count];
  const farApart = !before || Date.parse(jobs[count - 1].at) - Date.parse(before.at) >= FAR_APART_MS;
  if (!farApart && count < FAILING_AFTER) return { count: 0, first: false };
  return { count, first: count === (farApart ? 1 : FAILING_AFTER) };
}

export function isAccountTrouble(trouble: Pick<AgentTrouble, 'kind'> | null | undefined): boolean {
  return !!trouble && (ACCOUNT_TROUBLES as readonly string[]).includes(trouble.kind);
}

/** Whether it keeps the agent from answering at all; a failing agent still runs. */
export function stopsAgent(trouble: Pick<AgentTrouble, 'kind'> | null | undefined): boolean {
  return !!trouble && trouble.kind !== 'failing';
}

/** Whether it still holds: a usage limit is over once its reset time passes. */
export function troubleHolds(trouble: Pick<AgentTrouble, 'resets_at'>, now: number = Date.now()): boolean {
  return !trouble.resets_at || Date.parse(trouble.resets_at) > now;
}

const SHORT: Record<AgentTroubleKind, string> = {
  usage_limit: 'Out of AI usage',
  no_credit: 'Out of AI credit',
  signed_out: 'AI account signed out',
  failing: 'Jobs are failing',
  key_refused: 'Its key stopped working',
};

/** A few words beside a status. */
export const troubleShort = (trouble: Pick<AgentTrouble, 'kind'>): string => SHORT[trouble.kind];

/** What is wrong, in one sentence. */
export function troubleLine(trouble: Pick<AgentTrouble, 'kind' | 'resets_at' | 'jobs' | 'key_reason'>, now?: Date, timeZone?: string): string {
  switch (trouble.kind) {
    case 'usage_limit': return trouble.resets_at
      ? `The AI account is out of usage until ${formatDateTime(trouble.resets_at as TimeInput, now, timeZone)}.`
      : 'The AI account is out of usage.';
    case 'no_credit': return 'The AI account is out of credit.';
    case 'signed_out': return 'The AI account needs to be signed in again.';
    case 'failing': return trouble.jobs === 1 ? 'Its last job failed.' : `Its last ${trouble.jobs ?? FAILING_AFTER} jobs failed.`;
    case 'key_refused': return trouble.key_reason === 'replaced' ? 'It still uses its old key.' : `Its key ${trouble.key_reason === 'expired' ? 'expired' : 'was revoked'}.`;
  }
}

/** What to do about it, for an Owner (who can) or anyone else (who asks one). */
export function troubleFix(trouble: Pick<AgentTrouble, 'kind' | 'resets_at' | 'key_reason'>, owner: boolean): string {
  switch (trouble.kind) {
    case 'usage_limit':
      if (!owner) return trouble.resets_at ? 'It can answer again after that.' : 'It can answer again once the usage resets.';
      return trouble.resets_at ? 'Wait until then, or add usage with your AI provider.' : 'Wait for it to reset, or add usage with your AI provider.';
    case 'no_credit': return owner ? 'Add credit with your AI provider.' : 'Ask an Owner to add credit.';
    case 'signed_out': return owner ? 'Sign in again on the AI server.' : 'Ask an Owner to sign it in again.';
    case 'failing': return owner ? 'Check its latest runs below.' : 'Ask its manager to check it.';
    case 'key_refused':
      if (!owner) return 'Ask its manager to check it.';
      return trouble.key_reason === 'replaced' ? 'Put the new key where it runs.' : 'Make a new key and put it where it runs.';
  }
}

/** Where each provider sells more usage. A ChatGPT login buys Codex credits. */
const TOP_UP: Record<string, string> = {
  codex: 'https://chatgpt.com/codex/settings/usage',
  openai: 'https://platform.openai.com/settings/organization/billing/overview',
  anthropic: 'https://platform.claude.com/settings/billing',
};

/** An Owner's one button for the AI account's trouble: straight to where it is fixed. Null when there is none to press. */
export function troubleAction(trouble: Pick<AgentTrouble, 'kind' | 'provider'>): { label: string; href: string; external: boolean } | null {
  if (!isAccountTrouble(trouble)) return null;
  if (trouble.kind === 'signed_out') return { label: 'Sign in again', href: COMPANY_AI_SETUP_PATH, external: false };
  const href = Object.hasOwn(TOP_UP, trouble.provider ?? '') ? TOP_UP[trouble.provider!] : null;
  return href ? { label: trouble.kind === 'no_credit' ? 'Add credit' : 'Add usage', href, external: true } : null;
}

/** The status every screen shows: nothing answers on an account that cannot be used, or with a key that stopped. A held or stopped agent keeps its own reason. */
export function stateWithTrouble(state: AgentState, trouble: Pick<AgentTrouble, 'kind' | 'resets_at'> | null | undefined): AgentState {
  return trouble && stopsAgent(trouble) && troubleHolds(trouble) && (state === 'online' || state === 'working') ? 'offline' : state;
}

const WORDS: readonly (readonly [AccountTroubleKind, RegExp])[] = [
  ['usage_limit', /usage[ _]limit[ _](?:has been )?reached|usage_limit_exceeded|hit your usage limit/i],
  ['no_credit', /insufficient_quota|insufficient (?:credit|balance|funds)|credit balance is too low|exceeded your current quota|\b402\b.{0,40}payment required|billing_hard_limit/i],
  ['signed_out', /invalid_api_key|incorrect api key|invalid x-api-key|authentication_error|token_expired|refresh_token|invalid_grant|token_invalidated|\b401\b.{0,40}unauthorized/i],
];

/** The account trouble a failed job's own error names, or null: the same words the runtime reads (for one too old to say). */
export function classifyFailure(error: unknown): AccountTroubleKind | null {
  const text = typeof error === 'string' ? error : '';
  return WORDS.find(([, words]) => words.test(text))?.[0] ?? null;
}

// ── Chat bots ─────────────────────────────────────────────────────────────

/**
 * Why a connected chat bot stopped receiving messages. The agent itself is
 * fine, so none of these changes its status: the chat app's row in Setup, the
 * pages of the agents it reaches, the banner and one notice say it.
 * lib/chat/health.ts finds them; a bot nobody writes to has none.
 */
export const CHAT_PROBLEMS = [
  'token_refused', 'webhook_gone', 'webhook_elsewhere', 'delivery_failing', 'requests_refused', 'relay_silent', 'unreadable',
] as const;
export type ChatProblem = (typeof CHAT_PROBLEMS)[number];

export const isChatProblem = (value: unknown): value is ChatProblem => (CHAT_PROBLEMS as readonly unknown[]).includes(value);

/** One bot's trouble, as GET /api/workspace/agents/chat-troubles answers it. */
export interface ChatTrouble {
  connection_id: string;
  provider: string;
  provider_label: string;
  display_name: string;
  bot_handle: string | null;
  problem: ChatProblem;
  since: string;
  /** The agents it reaches, of those this person sees. */
  agent_ids: string[];
  /** Whether this person was told: they manage the bot, or it is their way to their own assistant. */
  mine: boolean;
}

type ChatBot = Pick<ChatTrouble, 'provider' | 'provider_label' | 'display_name' | 'bot_handle'>;

/** The bot by name: "Telegram bot @nova_bot", "Slack app Acme". */
export const chatBotName = (bot: ChatBot): string => (bot.provider === 'slack'
  ? `${bot.provider_label} app ${bot.display_name}` : `${bot.provider_label} bot ${bot.bot_handle || bot.display_name}`);

/** What is wrong with it, in one sentence. */
export function chatProblemLine(problem: ChatProblem, provider: string, label: string): string {
  switch (problem) {
    case 'token_refused': return `${label} no longer accepts its token.`;
    case 'webhook_gone': return `${label} no longer sends its messages here.`;
    case 'webhook_elsewhere': return `${label} now sends its messages somewhere else.`;
    case 'delivery_failing': return `${label} can't deliver its messages to this app.`;
    case 'requests_refused': return provider === 'discord' ? "The relay's requests fail the check." : `${label}'s requests fail the signing check.`;
    case 'relay_silent': return 'The relay stopped checking in.';
    case 'unreadable': return "Its saved token can't be read: the encryption key changed.";
  }
}

/** What to do about it, for an Owner (who can) or anyone else (who asks one). */
export function chatProblemFix(problem: ChatProblem, provider: string, owner: boolean): string {
  if (!owner) return 'Ask an Owner to fix it.';
  switch (problem) {
    case 'token_refused':
      if (provider === 'slack') return 'Copy the bot token from your Slack app again, then choose Replace token or secret in its menu.';
      if (provider === 'discord') return 'Reset the token in the Discord Developer Portal, choose Replace token in its menu, then give the relay the new one too.';
      return 'Copy its token from BotFather, then choose Replace token in its menu.';
    case 'webhook_gone': return 'Choose Replace token in its menu and paste its token again to connect it back.';
    case 'webhook_elsewhere': return 'Another app is using this bot. Get a new token from BotFather, then choose Replace token in its menu.';
    case 'delivery_failing': return "Check that this app opens at its public address. If it does, choose Replace token in its menu and paste its token again.";
    case 'requests_refused':
      if (provider === 'slack') return 'The signing secret is wrong. Choose Replace token or secret in its menu.';
      if (provider === 'discord') return 'Give it the current relay secret (PM_RELAY_SECRET), or make a new one from its menu.';
      return 'Choose Replace token in its menu to set its webhook again.';
    case 'relay_silent': return 'Start it again on its host, or check its log.';
    case 'unreadable': return 'Put the old key back, or disconnect the bot and connect it again.';
  }
}
