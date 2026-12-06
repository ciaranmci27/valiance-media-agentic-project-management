import { z } from 'zod';

/**
 * AI budgets (20261206700000_ai_budgets.sql): a monthly amount of AI spend.
 * Pure rules and shapes, shared by the server (src/lib/api/ai-budgets.ts)
 * and the screens.
 *
 * - role: everyone with a role (owner, admin, member, guest), each person
 *   with their assistants on their own, never one shared pool.
 * - family: one person with their assistants (the screens never say
 *   "family": "Dana, with Aria").
 * - member: one agent's own budget, its pm.agent_limits.budget_usd.
 *
 * The lowest that applies counts. Amounts are about: tokens with no reported
 * cost are priced in code (src/lib/ai-prices.ts). A month is the UTC
 * calendar month; what was added to a budget lasts the month it was added.
 */

export const AI_BUDGET_ROLES = ['owner', 'admin', 'member', 'guest'] as const;
export type AiBudgetRole = (typeof AI_BUDGET_ROLES)[number];

export const AI_BUDGET_SCOPES = ['role', 'family', 'member'] as const;
export type AiBudgetScope = (typeof AI_BUDGET_SCOPES)[number];

export const AI_BUDGET_STATES = ['under', 'near', 'used_up'] as const;
export type AiBudgetState = (typeof AI_BUDGET_STATES)[number];

/** Warn at this share of the limit; used up at 1. */
export const AI_BUDGET_WARN_AT = 0.8;
export const AI_BUDGET_MAX_USD = 1_000_000;

/** The plural a role budget is named by: "Members: $50 a month each". */
export const AI_BUDGET_ROLE_LABELS: Record<AiBudgetRole, string> = {
  owner: 'Owners', admin: 'Admins', member: 'Members', guest: 'Guests',
};

/** PUT /api/v1/ai-budgets: one budget set (monthly_usd) or removed (null). */
export const setAiBudgetSchema = z.object({
  scope: z.enum(AI_BUDGET_SCOPES),
  role: z.enum(AI_BUDGET_ROLES).optional(),
  member_id: z.uuid('member_id must be a uuid').optional(),
  monthly_usd: z.number().positive('monthly_usd must be above 0').max(AI_BUDGET_MAX_USD).multipleOf(0.01, 'monthly_usd has at most 2 decimals').nullable(),
  /** Agent budgets only: the period it runs over (month by default). Undo uses it to restore a day or week budget set on the agent's Rules. */
  budget_period: z.enum(['day', 'week', 'month']).optional(),
}).strict()
  .refine((value) => value.scope !== 'role' || (value.role !== undefined && value.member_id === undefined), { message: 'A role budget names role (owner, admin, member or guest) and no member_id', path: ['role'] })
  .refine((value) => value.scope === 'role' || (value.member_id !== undefined && value.role === undefined), { message: 'A person or agent budget names member_id and no role', path: ['member_id'] })
  .refine((value) => value.budget_period === undefined || value.scope === 'member', { message: 'Only an agent budget (scope member) takes budget_period', path: ['budget_period'] });
export type SetAiBudget = z.infer<typeof setAiBudgetSchema>;

export const AI_BUDGET_EXTEND_MAX_USD = 100_000;

/** POST /api/v1/ai-budgets/extend: an amount added to a budget this month, or taken back (Undo) with a negative one. */
export const extendAiBudgetSchema = z.object({
  subject_id: z.uuid('subject_id must be a uuid'),
  amount_usd: z.number().min(-AI_BUDGET_EXTEND_MAX_USD).max(AI_BUDGET_EXTEND_MAX_USD).multipleOf(0.01, 'amount_usd has at most 2 decimals')
    .refine((value) => value !== 0, 'amount_usd is not 0'),
}).strict();
export type ExtendAiBudget = z.infer<typeof extendAiBudgetSchema>;

/** The UTC calendar month holding `now`: [start, end). */
export function aiBudgetMonth(now: Date = new Date()): { start: Date; end: Date } {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return { start, end };
}

/** Used as a share of the limit (0 for no limit). */
export function aiBudgetPercent(usedUsd: number, limitUsd: number): number {
  if (!(limitUsd > 0)) return 0;
  return Math.max(0, usedUsd) / limitUsd;
}

/** under, near (from 80%) or used_up (from 100%). */
export function budgetState(usedUsd: number, limitUsd: number): AiBudgetState {
  const share = aiBudgetPercent(usedUsd, limitUsd);
  if (limitUsd > 0 && share >= 1) return 'used_up';
  if (limitUsd > 0 && share >= AI_BUDGET_WARN_AT) return 'near';
  return 'under';
}

/** The one-tap extension: 25% of the monthly amount, rounded to $5, never under $5. */
export function extendStep(baseUsd: number): number {
  const quarter = Math.round((Math.max(0, baseUsd) * 0.25) / 5) * 5;
  return Math.max(5, quarter);
}

/** Of several budgets that apply, the one that binds: the least left (limit minus used), ties to the lower limit. */
export function bindingBudget<T extends { limit_usd: number; used_usd: number }>(budgets: readonly T[]): T | null {
  let best: T | null = null;
  for (const budget of budgets) {
    if (!best) { best = budget; continue; }
    const left = budget.limit_usd - budget.used_usd;
    const bestLeft = best.limit_usd - best.used_usd;
    if (left < bestLeft || (left === bestLeft && budget.limit_usd < best.limit_usd)) best = budget;
  }
  return best;
}

/** One budget's standing this month, as the API answers it. Amounts are about. */
export interface AiBudgetUsage {
  subject: {
    id: string;
    kind: 'person' | 'agent';
    name: string;
    avatar_url: string | null;
    /** The person's role, or agent. */
    role: string;
    /** An agent's person (an assistant), else null. */
    delegate_of: string | null;
    /** A person's assistants (they share the person's budget). */
    assistants: { id: string; name: string }[];
  };
  /** Which budget applies: the agent's own (member), the person's (family) or their role's. */
  binding: 'member' | 'family' | 'role';
  base_usd: number;
  extended_usd: number;
  limit_usd: number;
  used_usd: number;
  /** Used as a share of the limit, 0.8 is 80%. */
  percent: number;
  state: AiBudgetState;
  period_start: string;
  period_end: string;
  warned_at: string | null;
  reached_at: string | null;
  /** Who was told it ran out (whoever set it while they still manage budgets, else the earliest Owner). */
  told: { id: string; name: string } | null;
  /** The one-tap extension for it: extendStep(base_usd). */
  extend_step_usd: number;
  about: true;
}

/** Worst first: used up, then near, then the highest share, then by name. */
export function sortUsage<T extends { percent: number; subject: { name: string } }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => b.percent - a.percent || a.subject.name.localeCompare(b.subject.name));
}
