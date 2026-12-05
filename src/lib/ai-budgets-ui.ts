import type { PillTone } from '@/components/ui/Pill';
import { AI_BUDGET_ROLE_LABELS, type AiBudgetRole, type AiBudgetState, type AiBudgetUsage } from '@/lib/ai-budgets';

/**
 * What the AI budget screens say (AI > Budgets, the Your assistant card).
 * Pure and client-safe, so scripts/verify-ai-budgets.ts checks the words.
 * Amounts are always "about": tokens with no reported cost are priced in
 * code. Used amounts round down, so "about $50 of $50" means used up.
 */

/** A dollar amount: whole dollars from $10 ("$1,250"), cents below ("$0.40"), rounded down. */
export function usd(value: number): string {
  const amount = Math.max(0, Number.isFinite(value) ? value : 0);
  const cents = Math.floor(amount * 100 + 1e-6) / 100;
  if (cents >= 10 || Number.isInteger(cents)) return `$${Math.floor(cents).toLocaleString('en-US')}`;
  return `$${cents.toFixed(2)}`;
}

/** "about $41 of $50". */
export function aboutUsed(usedUsd: number, limitUsd: number): string {
  return `about ${usd(usedUsd)} of ${usd(limitUsd)}`;
}

/** The day a month's budget starts again, from its period end (UTC): "Jan 1". */
export function budgetResetDay(periodEnd: string): string {
  return new Date(periodEnd).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

/** Your assistant's budget line: "About $41 of $50 used this month. It starts again on Jan 1." */
export function myBudgetLine(budget: Pick<AiBudgetUsage, 'used_usd' | 'limit_usd' | 'period_end'>): string {
  const about = aboutUsed(budget.used_usd, budget.limit_usd);
  return `${about.charAt(0).toUpperCase()}${about.slice(1)} used this month. It starts again on ${budgetResetDay(budget.period_end)}.`;
}

export interface BudgetPill { label: string; tone: PillTone }

/** Your assistant's pill: "80% used" (waiting) from 80%, "Budget used up" (problem) at 100%, none below. */
export function myBudgetPill(budget: { state: AiBudgetState; percent: number }): BudgetPill | null {
  if (budget.state === 'used_up') return { label: 'Budget used up', tone: 'problem' };
  if (budget.state === 'near') return { label: `${Math.floor(budget.percent * 100 + 1e-9)}% used`, tone: 'waiting' };
  return null;
}

/** A This month row's pill: used up, near the limit, extended this month, else none. */
export function usagePill(row: { state: AiBudgetState; extended_usd: number }): BudgetPill | null {
  if (row.state === 'used_up') return { label: 'Used up', tone: 'problem' };
  if (row.state === 'near') return { label: 'Near the limit', tone: 'waiting' };
  if (row.extended_usd > 0) return { label: 'Extended', tone: 'info' };
  return null;
}

const ROLE_ONE: Record<AiBudgetRole, string> = { owner: 'Owner', admin: 'Admin', member: 'Member', guest: 'Guest' };

/** The budget that applies to a row: "Role: Member", or "Own budget" (a person's or an agent's own). */
export function bindingLabel(row: { binding: AiBudgetUsage['binding']; subject: { role: string } }): string {
  if (row.binding === 'role') return `Role: ${ROLE_ONE[row.subject.role as AiBudgetRole] ?? row.subject.role}`;
  return 'Own budget';
}

/** A role's row: "Members: $50 a month each", or "No budget". */
export function roleBudgetLine(role: AiBudgetRole, monthlyUsd: number | null): string {
  return monthlyUsd == null ? 'No budget' : `${AI_BUDGET_ROLE_LABELS[role]}: ${usd(monthlyUsd)} a month each`;
}

/** Who a budget covers, never "family": "Dana, with Aria", "Dana, with 2 assistants", or the agent's name. */
export function budgetTargetName(target: { name: string; kind: string; assistants: readonly { name: string }[] }): string {
  if (target.kind !== 'person' || target.assistants.length === 0) return target.name;
  if (target.assistants.length === 1) return `${target.name}, with ${target.assistants[0].name}`;
  return `${target.name}, with ${target.assistants.length} assistants`;
}

/** "$40 a month" (an agent's own budget may be per day or week, set on its Rules). */
export function budgetAmount(amountUsd: number, period: 'day' | 'week' | 'month'): string {
  return `${usd(amountUsd)} a ${period}`;
}

/** How many are near the limit (not yet used up), and how many are used up. */
export function usageCounts(rows: readonly { state: AiBudgetState }[]): { near: number; usedUp: number } {
  return { near: rows.filter((r) => r.state === 'near').length, usedUp: rows.filter((r) => r.state === 'used_up').length };
}

/**
 * Used this month under a budget (about): an assistant with its own budget is
 * also inside its person's pool, so it is counted once, with the person.
 */
export function usedThisMonth(rows: readonly { used_usd: number; subject: { id: string; kind: string; delegate_of: string | null } }[]): number {
  const people = new Set(rows.filter((r) => r.subject.kind === 'person').map((r) => r.subject.id));
  return rows.reduce((sum, r) => (r.subject.delegate_of && people.has(r.subject.delegate_of) ? sum : sum + Math.max(0, r.used_usd)), 0);
}
