'use client';

import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { invalidateTables, peekRead, setReadData } from '@/lib/query-cache';
import { AI_BUDGET_TABLES, aiBudgetUsageRead, aiBudgetUsedUpRead, myAiBudgetRead } from '@/lib/reads';
import { withExtension } from '@/lib/ai-budgets-ui';
import type { AiBudgetUsage, SetAiBudget } from '@/lib/ai-budgets';
import type { AiBudgetEntry } from '@/lib/api/ai-budgets';

/** Sets (monthly_usd) or removes (null) one budget, then refreshes every budget read (the list, This month, your own). */
export async function saveAiBudget(body: SetAiBudget): Promise<AiBudgetEntry> {
  const entry = await workspaceApi<AiBudgetEntry>('/api/workspace/ai-budgets', { method: 'PUT', body });
  invalidateTables([...AI_BUDGET_TABLES, 'agent_spend_facts']);
  return entry;
}

/** Every cached read that shows this month's standing, patched for one subject. */
function patchStanding(isDemo: boolean, subjectId: string, patch: (row: AiBudgetUsage) => AiBudgetUsage) {
  const one = (row: AiBudgetUsage) => (row.subject.id === subjectId ? patch(row) : row);
  setReadData(aiBudgetUsageRead(isDemo), (now) => (now ? { ...now, rows: now.rows.map(one) } : now!));
  // Needs you lists only what is still used up: an extended budget leaves it at once.
  setReadData(aiBudgetUsedUpRead(isDemo), (now) => (now ?? []).map(one).filter((row) => row.state === 'used_up'));
  setReadData(myAiBudgetRead(isDemo), (now) => (now ? { ...now, budget: now.budget ? one(now.budget) : null, budgets: now.budgets.map(one) } : now!));
}

/**
 * Adds `amountUsd` to a subject's budget for this month (negative takes it
 * back: Undo). Optimistic: every list shows the new standing at once (a
 * budget no longer used up leaves Needs you), and goes back if the server
 * refuses. The server then sends what it held and tells the person. The demo
 * changes nothing on the server.
 */
export async function extendAiBudget(subjectId: string, amountUsd: number, isDemo = false): Promise<void> {
  const reads = [aiBudgetUsageRead(isDemo), aiBudgetUsedUpRead(isDemo), myAiBudgetRead(isDemo)] as const;
  const before = reads.map((read) => peekRead<unknown>(read));
  // Before the server answers: the same arithmetic it does (lib/ai-budgets-ui withExtension).
  patchStanding(isDemo, subjectId, (row) => withExtension(row, amountUsd));
  if (isDemo) return;
  try {
    const row = await workspaceApi<AiBudgetUsage>('/api/workspace/ai-budgets/extend', { method: 'POST', body: { subject_id: subjectId, amount_usd: amountUsd } });
    if (row?.subject?.id === subjectId) patchStanding(false, subjectId, (now) => ({ ...now, ...row, subject: now.subject }));
  } catch (error) {
    // Refused: every list goes back to what it showed.
    reads.forEach((read, i) => { if (before[i] !== undefined) setReadData<unknown>(read, () => before[i]); });
    throw error;
  } finally {
    // Held chat goes out and the assistant's state moves: every budget and chat read refreshes.
    invalidateTables([...AI_BUDGET_TABLES, 'agent_spend_facts']);
  }
}

/** What went wrong, in words: a database without the update says so plainly. */
export function budgetErrorText(error: unknown, fallback: string): string {
  if (error instanceof WorkspaceApiError && error.status === 503) return 'AI budgets need a database update first. An Owner applies it in Settings > Updates.';
  if (error instanceof WorkspaceApiError && error.status === 422 && (error.details as { reason?: string } | undefined)?.reason === 'below_zero') return 'That would take the budget below what was set for the month.';
  return error instanceof Error && error.message ? error.message : fallback;
}
