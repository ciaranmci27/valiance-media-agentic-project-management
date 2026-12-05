'use client';

import { workspaceApi, WorkspaceApiError } from '@/lib/agent-workspace';
import { invalidateTables } from '@/lib/query-cache';
import { AI_BUDGET_TABLES } from '@/lib/reads';
import type { SetAiBudget } from '@/lib/ai-budgets';
import type { AiBudgetEntry } from '@/lib/api/ai-budgets';

/** Sets (monthly_usd) or removes (null) one budget, then refreshes every budget read (the list, This month, your own). */
export async function saveAiBudget(body: SetAiBudget): Promise<AiBudgetEntry> {
  const entry = await workspaceApi<AiBudgetEntry>('/api/workspace/ai-budgets', { method: 'PUT', body });
  invalidateTables([...AI_BUDGET_TABLES, 'agent_spend_facts']);
  return entry;
}

/** What went wrong, in words: a database without the update says so plainly. */
export function budgetErrorText(error: unknown, fallback: string): string {
  if (error instanceof WorkspaceApiError && error.status === 503) return 'AI budgets need a database update first. An Owner applies it in Settings > Updates.';
  return error instanceof Error && error.message ? error.message : fallback;
}
