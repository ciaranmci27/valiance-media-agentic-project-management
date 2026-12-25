/**
 * What is wrong with an agent that is connected but not getting its work
 * done, in one set of words. The server decides it (lib/api/agent-trouble.ts);
 * the status, the banner, My Tasks, Setup, chat and the notices all read it here, so
 * they never disagree.
 *
 * - usage_limit, no_credit, signed_out: the AI account cannot be used. No
 *   agent on it can answer, so an Online agent reads Offline.
 * - failing: the agent runs, but its last few jobs all failed. Its status
 *   stays; the reason is a sentence on its Overview.
 *
 * The first three are the runtime's (runtime/agent_runtime/trouble.py).
 */
import type { AgentState } from './agent-state';
import { COMPANY_AI_SETUP_PATH } from './setup/gate';
import type { TimeInput } from './time-format';
import { formatDateTime } from './time-format';

export const ACCOUNT_TROUBLES = ['usage_limit', 'no_credit', 'signed_out'] as const;
export type AccountTroubleKind = (typeof ACCOUNT_TROUBLES)[number];
export type AgentTroubleKind = AccountTroubleKind | 'failing';

export interface AgentTrouble {
  kind: AgentTroubleKind;
  since: string;
  /** When the usage limit resets, when the provider said. */
  resets_at: string | null;
  /** The newest failure as the provider or runtime worded it, for people who manage agents. */
  detail: string | null;
  /** The AI provider the server signs in to (codex, openai, anthropic), for where to fix it. */
  provider?: string | null;
}

/** This many jobs in a row before an agent counts as failing. */
export const FAILING_AFTER = 3;

export function isAccountTrouble(trouble: Pick<AgentTrouble, 'kind'> | null | undefined): boolean {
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
};

/** A few words beside a status. */
export const troubleShort = (trouble: Pick<AgentTrouble, 'kind'>): string => SHORT[trouble.kind];

/** What is wrong, in one sentence. */
export function troubleLine(trouble: Pick<AgentTrouble, 'kind' | 'resets_at'>, now?: Date, timeZone?: string): string {
  switch (trouble.kind) {
    case 'usage_limit': return trouble.resets_at
      ? `The AI account is out of usage until ${formatDateTime(trouble.resets_at as TimeInput, now, timeZone)}.`
      : 'The AI account is out of usage.';
    case 'no_credit': return 'The AI account is out of credit.';
    case 'signed_out': return 'The AI account needs to be signed in again.';
    case 'failing': return `Its last ${FAILING_AFTER} jobs failed.`;
  }
}

/** What to do about it, for an Owner (who can) or anyone else (who asks one). */
export function troubleFix(trouble: Pick<AgentTrouble, 'kind' | 'resets_at'>, owner: boolean): string {
  switch (trouble.kind) {
    case 'usage_limit':
      if (!owner) return trouble.resets_at ? 'It can answer again after that.' : 'It can answer again once the usage resets.';
      return trouble.resets_at ? 'Wait until then, or add usage with your AI provider.' : 'Wait for it to reset, or add usage with your AI provider.';
    case 'no_credit': return owner ? 'Add credit with your AI provider.' : 'Ask an Owner to add credit.';
    case 'signed_out': return owner ? 'Sign in again on the AI server.' : 'Ask an Owner to sign it in again.';
    case 'failing': return owner ? 'Check its latest runs below.' : 'Ask its manager to check it.';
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
  if (trouble.kind === 'failing') return null;
  if (trouble.kind === 'signed_out') return { label: 'Sign in again', href: COMPANY_AI_SETUP_PATH, external: false };
  const href = Object.hasOwn(TOP_UP, trouble.provider ?? '') ? TOP_UP[trouble.provider!] : null;
  return href ? { label: trouble.kind === 'no_credit' ? 'Add credit' : 'Add usage', href, external: true } : null;
}

/** The status every screen shows: nothing answers on an account that cannot be used. A held or stopped agent keeps its own reason. */
export function stateWithTrouble(state: AgentState, trouble: Pick<AgentTrouble, 'kind' | 'resets_at'> | null | undefined): AgentState {
  return trouble && isAccountTrouble(trouble) && troubleHolds(trouble) && (state === 'online' || state === 'working') ? 'offline' : state;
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
