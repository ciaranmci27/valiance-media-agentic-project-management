/**
 * A discount line on a split retainer comes out of the company's share in
 * Finances and the Dashboard, the same way the database pays splits on it.
 *
 * Personal earnings must stay scoped when payroll includes team rows.
 *
 * Run: npm run test:finance-discounts
 */
import { companyReportIssue } from '@/lib/finance/finance-views';
import { clearReads, invalidateAccessReads, invalidateTables, loadRead, peekRead } from '@/lib/query-cache';
import { earningsSource, memberEarnings, payrollRead } from '@/lib/finance/payroll-read';
import type { AccessContext } from '@/lib/access-control';
import type { EmployeeEarningsData } from '@/lib/types';
import { computeMemberEarningsSummary, computeFinanceAttribution, computeFinanceData, lineShareKey } from '@/lib/finance/summary';
import { spreadLineItem } from '@/lib/invoice-utils';

let failures = 0;
let passes = 0;
function check(label: string, actual: number, expected: number) {
  if (Math.abs(actual - expected) < 0.005) {
    passes += 1;
  } else {
    failures += 1;
    console.error(`FAIL ${label}: expected ${expected}, got ${actual}`);
  }
}

const retainer = {
  id: 'r1', position: 0, item_type: 'recurring' as const, amount: 2000, description: 'Monthly retainer',
  service_start_date: '2026-11-01', service_end_date: '2026-11-30', recurrence_frequency: 'monthly' as const,
};
const discount = { ...retainer, id: 'd1', position: 1, amount: -1000, description: 'Discount' };

function invoice(lineItems: unknown[]) {
  return {
    id: 'inv1', project_id: 'p1', invoice_number: 'INV-1', amount: 1000, status: 'sent',
    invoice_type: 'recurring', date: '2026-11-01', due_date: '2026-11-15', paid_date: null,
    line_items: lineItems, deleted_at: null,
  };
}

const base = {
  projects: [{ id: 'p1', name: 'Client' }] as never,
  timeEntries: [],
  team: [],
  rateByProject: new Map<string, number>(),
  now: Date.parse('2026-12-05T12:00:00Z'),
  timezone: 'UTC',
  range: { startKey: '2026-11-01', endKey: '2026-11-30' },
  // Drew's 50% sits on the retainer line only.
  lineSharePercent: new Map([[lineShareKey('inv1', 'r1'), 50]]),
};

const spread = [...spreadLineItem(discount, '2026-11-01').values()].reduce((sum, value) => sum + value, 0);
check('a discount spreads across its service days', spread, -1000);

const without = computeFinanceData({ ...base, invoices: [invoice([retainer])] as never });
check('earned without the discount is the company half', without.earned, 1000);

const withDiscount = computeFinanceData({ ...base, invoices: [invoice([retainer, discount])] as never });
check('earned with the discount is the company half less the discount', withDiscount.earned, 0);

// Even a split saved on the discount line is ignored, as in the database.
const strayShare = computeFinanceData({
  ...base,
  lineSharePercent: new Map([[lineShareKey('inv1', 'r1'), 50], [lineShareKey('inv1', 'd1'), 50]]),
  invoices: [invoice([retainer, discount])] as never,
});
check('a split on a discount line is ignored', strayShare.earned, 0);

const attribution = computeFinanceAttribution({ ...base, invoices: [invoice([retainer, discount])] as never });
const business = attribution.rows.find((row) => row.id === 'business');
check('business revenue is the discounted charge', business?.grossRevenue ?? NaN, 1000);
check('split members keep their full share', business?.recordedCost ?? NaN, 1000);
check('business margin is zero', business?.contribution ?? NaN, 0);

// A time approver's payroll response contains teammates' work. Pay managers
// can also have the team's financial rows in the same cache.
const reviewer: AccessContext = {
  member_id: 'sam', role: 'member', status: 'active', project_ids: ['p1'], api_permissions: [],
  app_permissions: ['earnings.own.read', 'time.approve'],
};
const mixed: AccessContext = { ...reviewer, app_permissions: [...reviewer.app_permissions, 'finance.company.read'] };
const day = '2026-11-10';
const created_at = day + 'T12:00:00Z';
const record = { created_at, updated_at: created_at, created_by: null };
const active = { ...record, voided_at: null, voided_by: null };
const members = ['sam', 'drew'];
const payroll: EmployeeEarningsData = {
  entries: members.map(member_id => ({
    ...record, id: member_id, member_id, project_id: 'p1', description: 'Review',
    start_time: day + 'T10:00:00Z', end_time: created_at, segments: [], compensation_rate: 30, approval_status: 'approved',
  })),
  rates: members.map(member_id => ({ ...record, member_id, id: member_id, hourly_rate: 30, effective_at: day })),
  adjustments: members.map(member_id => ({
    ...active, member_id, id: member_id, project_id: null, description: 'Bonus', amount: 10, adjustment_type: 'bonus', effective_date: day,
  })),
  shareEarnings: members.map(member_id => ({
    ...active, member_id, id: member_id, project_id: 'p1', retainer_id: null, invoice_id: 'inv1', line_item_id: 'r1',
    invoice_number: 'INV-1', description: 'Share', percent: 10, basis_amount: 200, amount: 20, earned_date: day, reversed_at: null,
  })),
  payouts: members.map(member_id => ({
    ...active, member_id, id: 'pay-' + member_id, amount: 25, payment_date: day, payment_method: 'ach', reference: '', notes: '',
  })),
  allocations: members.map(member_id => ({
    created_at, id: member_id, payout_id: 'pay-' + member_id, time_entry_id: member_id, adjustment_id: null, allocated_amount: 25,
  })),
};
const personal = memberEarnings(payroll, reviewer.member_id);
const summary = computeMemberEarningsSummary(personal, base.range);
check('personal earnings include only two own hours plus bonus and revenue share', summary.earned, 90);
check('only own allocations reduce the balance', summary.owed, 65);
check('own rate history', personal.rates.length, 1);
check('own payment history', personal.payouts.length, 1);
check('team review still has both entries', payroll.entries.length, 2);
check('other members have no hours on a personal chart', personal.entries.filter(row => row.member_id !== 'sam').length, 0);
check('reviewer dashboard loads own earnings', Number(earningsSource(reviewer) === 'dashboard'), 1);
check('company reader loads own earnings on demand', Number(earningsSource(mixed) === 'tab'), 1);
check('company pay manager has no personal read', Number(earningsSource({ ...mixed, app_permissions: ['*'] }) === null), 1);
check('disabled team pay never reads earnings', Number(earningsSource({ ...mixed, modules: ['billing'] }) === null), 1);

const withInvoices: AccessContext = { ...mixed, app_permissions: [...mixed.app_permissions, 'invoices.read', 'projects.read', 'time.manage_own'] };
const complete: AccessContext = { ...withInvoices, app_permissions: [...withInvoices.app_permissions, 'time.read_all'] };
check('company permission alone cannot turn missing invoices into zero', Number(companyReportIssue(mixed, []) === 'invoices'), 1);
check('unavailable projects block per-project balances', Number(companyReportIssue({ ...mixed, app_permissions: ['finance.company.read', 'invoices.read'] }, []) === 'projects'), 1);
check('personal hours cannot stand in for team time', Number(companyReportIssue(withInvoices, []) === 'time'), 1);
check('a billing-only workspace needs no time access', Number(companyReportIssue({ ...withInvoices, modules: ['billing'] }, []) === null), 1);
check('a failed company input blocks totals', Number(companyReportIssue(complete, ['timeEntries']) === 'failed'), 1);
check('unrelated failures do not block reports', Number(companyReportIssue(complete, ['tasks']) === null), 1);

async function checkPayrollRefresh() {
  let calls = 0;
  const read = { ...payrollRead, load: async () => {
    calls++;
    return calls === 1 ? { ...payroll, entries: [] } : payroll;
  } };
  await loadRead(read);
  invalidateTables(['project_time_entries']);
  const [updated] = await Promise.all([loadRead(read), loadRead(read)]);
  check('an approval refreshes personal pay once across views', calls, 2);
  check('newly approved hours count only for the viewer', computeMemberEarningsSummary(memberEarnings(updated, reviewer.member_id), base.range).earned, 90);
  invalidateTables(['team_member_payouts']);
  await loadRead(read);
  check('a payout invalidates personal balances', calls, 3);
  invalidateAccessReads();
  check('changed access withdraws the cached team answer', Number(!peekRead(read)), 1);
  clearReads();
}

checkPayrollRefresh().then(() => {
  console.log(`${passes} passed, ${failures} failed`);
  if (failures > 0) process.exit(1);
});
