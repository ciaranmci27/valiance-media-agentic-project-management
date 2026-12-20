'use client';

import { hasPermission, type AccessContext } from '@/lib/access-control';
import { projectAccessTables } from '@/lib/agent-read-scope';
import { financeViews } from './finance-views';
import type { Read } from '@/lib/query-cache';
import type { EmployeeEarningsData } from '@/lib/types';

/**
 * Payroll: time entries, rates, adjustments, payouts and allocations, as the
 * person may see them. One cached read for the store's earnings, the payroll
 * panel and the compensation modal, which each fetched it before. Its own
 * module (not reads.ts) because the store imports it.
 */
export const payrollRead: Read<EmployeeEarningsData> = {
  key: 'payroll',
  tables: ['project_time_entries', 'team_member_hourly_rates', 'team_member_earning_adjustments',
    'team_member_payouts', 'team_member_payout_allocations', 'team_member_share_earnings'],
  discardOn: projectAccessTables,
  load: async () => {
    const response = await fetch('/api/workspace/payroll', { cache: 'no-store' });
    const payload = await response.json().catch(() => null) as { data?: EmployeeEarningsData; error?: string } | null;
    if (!response.ok || !payload?.data) throw new Error(payload?.error || 'Failed to load payroll');
    return payload.data;
  },
};

/** Company cards don't need payroll. Read it only if My earnings opens. */
export function earningsSource(access: AccessContext | null) {
  if (!hasPermission(access, 'earnings.own.read')) return null;
  if (!hasPermission(access, 'finance.company.read')) return 'dashboard';
  return financeViews(access).tabs.includes('earnings') ? 'tab' : null;
}

/** Project a personal view without narrowing the shared team payroll cache. */
export function memberEarnings(data: EmployeeEarningsData, memberId: string): EmployeeEarningsData {
  const own = (row: { member_id: string }) => row.member_id === memberId;
  const payouts = data.payouts.filter(own);
  const payoutIds = new Set(payouts.map(row => row.id));
  return {
    entries: data.entries.filter(own),
    rates: data.rates.filter(own),
    adjustments: data.adjustments.filter(own),
    shareEarnings: data.shareEarnings?.filter(own),
    payouts,
    allocations: data.allocations.filter(row => payoutIds.has(row.payout_id)),
  };
}
