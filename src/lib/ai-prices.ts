/**
 * What AI tokens cost, for AI budgets (src/lib/api/ai-budgets.ts). The agent
 * runtime reports tokens only for a subscription login (codex) or a price it
 * guessed; the app prices those here and labels every amount "about".
 * Analytics is unchanged: it shows reported costs only.
 *
 * Prices are US dollars per million tokens at the providers' standard rates
 * (OpenAI standard tier under 272K context; Anthropic's base input, cache
 * hits and output). cached prices the runtime's cached_tokens (cache reads
 * and writes together) at the cache-read rate, so a heavy cache writer reads
 * a little low. Pro models are priced on their own rows: an id with a -pro
 * part never takes its family's rate, and one not listed takes the dearest
 * pro row. Every other unknown or missing model takes the dearest row.
 *
 * Sources, checked on PRICES_CHECKED_ON:
 * https://developers.openai.com/api/docs/pricing and
 * https://platform.claude.com/docs/en/about-claude/pricing
 */
export const PRICES_CHECKED_ON = '2026-12-05';

export interface AiPrice {
  /** A model id prefix, lowercased with any provider/ stripped. It matches the id itself or the id followed by "-". */
  match: string;
  input: number;
  output: number;
  cached: number;
  /** A pro model: matched only by ids with a -pro part, and left out of HIGHEST_PRICE. */
  pro?: true;
}

export const AI_PRICES: readonly AiPrice[] = [
  // OpenAI (MODEL_PROVIDER codex or openai)
  { match: 'gpt-6.2-astra', input: 8, output: 40, cached: 0.4 },
  { match: 'gpt-6.2-sol', input: 2, output: 10, cached: 0.1 },
  { match: 'gpt-6.1-sol', input: 2, output: 10, cached: 0.1 },
  { match: 'gpt-6.1-terra', input: 1, output: 5, cached: 0.05 },
  { match: 'gpt-6-astra', input: 10, output: 50, cached: 1 },
  { match: 'gpt-6-sol', input: 2, output: 10, cached: 0.2 },
  { match: 'gpt-6-luna', input: 0.1, output: 0.5, cached: 0.01 },
  { match: 'gpt-5.6-sol', input: 5, output: 30, cached: 0.5 },
  { match: 'gpt-5.6-terra', input: 2, output: 12, cached: 0.2 },
  { match: 'gpt-5.6-luna', input: 0.2, output: 1.2, cached: 0.02 },
  // gpt-5.5-codex and gpt-5.4-codex are not priced on their own: they take their family's rate.
  { match: 'gpt-5.5', input: 5, output: 30, cached: 0.5 },
  { match: 'gpt-5.4-mini', input: 0.75, output: 4.5, cached: 0.075 },
  { match: 'gpt-5.4-nano', input: 0.2, output: 1.25, cached: 0.02 },
  { match: 'gpt-5.4', input: 2.5, output: 15, cached: 0.25 },
  { match: 'gpt-5.3-codex', input: 1.75, output: 14, cached: 0.175 },
  { match: 'gpt-5.2', input: 1.75, output: 14, cached: 0.175 },
  { match: 'gpt-5.1', input: 1.25, output: 10, cached: 0.125 },
  { match: 'gpt-5-mini', input: 0.25, output: 2, cached: 0.025 },
  { match: 'gpt-5-nano', input: 0.05, output: 0.4, cached: 0.005 },
  { match: 'gpt-5', input: 1.25, output: 10, cached: 0.125 },
  // Pro models: no cached-input rate is listed, so cached tokens are priced at the input rate.
  { match: 'gpt-5.5-pro', input: 30, output: 180, cached: 30, pro: true },
  { match: 'gpt-5.4-pro', input: 30, output: 180, cached: 30, pro: true },
  { match: 'gpt-5.2-pro', input: 21, output: 168, cached: 21, pro: true },
  { match: 'gpt-5-pro', input: 15, output: 120, cached: 15, pro: true },
  // Anthropic (MODEL_PROVIDER anthropic)
  { match: 'claude-fable-5-2', input: 8, output: 40, cached: 0.2 },
  { match: 'claude-mythos-5-2', input: 8, output: 40, cached: 0.2 },
  { match: 'claude-fable-5-1', input: 10, output: 50, cached: 0.25 },
  { match: 'claude-mythos-5-1', input: 10, output: 50, cached: 0.25 },
  { match: 'claude-fable-5', input: 10, output: 50, cached: 1 },
  { match: 'claude-mythos-5', input: 10, output: 50, cached: 1 },
  { match: 'claude-opus-5-5', input: 4, output: 20, cached: 0.2 },
  { match: 'claude-opus-5', input: 5, output: 25, cached: 0.5 },
  { match: 'claude-opus-4-8', input: 5, output: 25, cached: 0.5 },
  { match: 'claude-opus-4-7', input: 5, output: 25, cached: 0.5 },
  { match: 'claude-opus-4-6', input: 5, output: 25, cached: 0.5 },
  { match: 'claude-opus-4-5', input: 5, output: 25, cached: 0.5 },
  // Retired on the Claude API, still served elsewhere.
  { match: 'claude-opus-4-1', input: 15, output: 75, cached: 1.5 },
  { match: 'claude-opus-4', input: 15, output: 75, cached: 1.5 },
  { match: 'claude-sonnet-5-5', input: 2, output: 10, cached: 0.1 },
  { match: 'claude-sonnet-5', input: 2, output: 10, cached: 0.2 },
  { match: 'claude-sonnet-4-6', input: 3, output: 15, cached: 0.3 },
  { match: 'claude-sonnet-4-5', input: 3, output: 15, cached: 0.3 },
  // Haiku 5.5 at its prompts-up-to-100,000-tokens rate.
  { match: 'claude-haiku-5-5', input: 0.1, output: 0.5, cached: 0.01 },
  { match: 'claude-haiku-4-5', input: 1, output: 5, cached: 0.1 },
];

const dearest = (rows: readonly AiPrice[]): AiPrice => rows.reduce((top, row) => (
  row.output > top.output || (row.output === top.output && row.input > top.input) ? row : top
));

/** The dearest row but pro (by output, then input): what an unknown or unreported model is priced at, so a budget never reads low. */
export const HIGHEST_PRICE: AiPrice = dearest(AI_PRICES.filter((row) => !row.pro));
/** The dearest pro row: what a pro model not listed is priced at. */
export const HIGHEST_PRO_PRICE: AiPrice = dearest(AI_PRICES.filter((row) => row.pro));

/** Whether a model id has a -pro part (gpt-5.5-pro, gpt-5-pro-2025-10-06). */
export const isProModel = (id: string) => /(^|-)pro(-|$)/.test(id);

/** A reported model id as the table matches it: trimmed, lowercased, any "provider/" stripped. */
export function normalizeModel(model: string | null | undefined): string {
  const id = (model ?? '').trim().toLowerCase();
  return id.includes('/') ? id.slice(id.lastIndexOf('/') + 1) : id;
}

/**
 * The price row for a model: the longest matching prefix (a pro id only
 * among pro rows), else the dearest row (the dearest pro row for a pro id).
 */
export function priceFor(model: string | null | undefined): AiPrice & { known: boolean } {
  const id = normalizeModel(model);
  const pro = isProModel(id);
  let best: AiPrice | null = null;
  if (id) {
    for (const row of AI_PRICES) {
      if (!!row.pro !== pro) continue;
      if ((id === row.match || id.startsWith(`${row.match}-`)) && (!best || row.match.length > best.match.length)) best = row;
    }
  }
  if (best) return { ...best, known: true };
  return { ...(pro ? HIGHEST_PRO_PRICE : HIGHEST_PRICE), known: false };
}

/** What tokens cost in US dollars, about. Negative or missing counts read as 0. */
export function priceTokens(model: string | null | undefined, tokensIn: number, tokensOut: number, tokensCached: number): number {
  const price = priceFor(model);
  const n = (value: number) => (Number.isFinite(value) && value > 0 ? value : 0);
  return (n(tokensIn) * price.input + n(tokensOut) * price.output + n(tokensCached) * price.cached) / 1_000_000;
}
