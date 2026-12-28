/** Browser-only stand-ins for the session, the store and the payroll API. Never imported by the app. */
import { MODULE_IDS } from '@/lib/modules/registry';
import type { EmployeeEarningsData, Project, TeamMember, TeamMemberPayoutAllocation, TimeEntry } from '@/lib/types';

export const projects = [{ id: 'sample', name: 'Harbor website' }] as Project[];
export const team = [['boss', 'Mara Quill', 'owner'], ['nadia', 'Nadia Brook', 'member'], ['owen', 'Owen Pike', 'member']]
  .map(([id, name, role]) => ({ id, name, role, status: 'active', email: id + '@example.test', avatar: '' })) as TeamMember[];

/** Time at $50 an hour. */
const time = (id: string, member_id: string, day: string, hours: number, approval_status = 'approved') => {
  const start = `2026-12-${day}T09:00:00Z`;
  const end = `2026-12-${day}T${9 + hours}:00:00Z`;
  return { id, member_id, project_id: 'sample', start_time: start, end_time: end, segments: [{ start, end }], compensation_rate: 50, approval_status, updated_at: start } as TimeEntry;
};
const adjustment = (id: string, member_id: string, adjustment_type: string, amount: number, effective_date: string) => ({ id, member_id, adjustment_type, amount, effective_date, voided_at: null });
const allocation = (id: string, claim: Partial<TeamMemberPayoutAllocation>) => ({ id, payout_id: 'earlier', ...claim }) as TeamMemberPayoutAllocation;

// Out of date order on purpose: the panel has to sort the claims.
const data = {
  rates: ['nadia', 'owen'].map((member_id) => ({ id: 'rate-' + member_id, member_id, hourly_rate: 50, effective_at: '2026-01-01T00:00:00Z' })),
  payouts: [],
  // Nadia is owed $200: $100 left on her time, an $80 bonus and a $60 share, less a $40 deduction. Pending time is not owed.
  entries: [time('waiting', 'nadia', '02', 4, 'pending'), time('time', 'nadia', '03', 3), time('owen-time', 'owen', '01', 2)],
  adjustments: [
    adjustment('bonus', 'nadia', 'bonus', 80, '2026-12-08'), adjustment('laptop', 'nadia', 'deduction', 40, '2026-12-15'),
    adjustment('owen-laptop', 'owen', 'deduction', 30, '2026-12-05'),
  ],
  shareEarnings: [{ id: 'share', member_id: 'nadia', project_id: 'sample', amount: 60, percent: 10, earned_date: '2026-12-05', invoice_number: 'INV-101', description: 'Care plan', voided_at: null }],
  allocations: [
    allocation('a1', { time_entry_id: 'time', allocated_amount: 50 }),
    // Owen's $30 deduction was taken twice, so he is owed $130, but only $100 of it is an earning a payment can go to.
    allocation('a2', { adjustment_id: 'owen-laptop', allocated_amount: -30 }), allocation('a3', { adjustment_id: 'owen-laptop', allocated_amount: -30 }),
  ],
} as unknown as EmployeeEarningsData;

/** Every write, in order, for the scenario to read. */
const writes: unknown[] = [];
Object.assign(window, { writes });
let refusals = new URLSearchParams(location.search).has('refuse') ? 1 : 0;

window.fetch = async (url, init) => {
  if (url !== '/api/workspace/payroll') throw new Error('Unexpected request ' + String(url));
  if (init?.method !== 'POST') return Response.json({ data: structuredClone(data) });
  const body = JSON.parse(String(init.body));
  writes.push(body);
  await new Promise((resolve) => setTimeout(resolve, 150));
  if (refusals-- > 0) return Response.json({ error: 'These earnings were just paid' }, { status: 409 });
  data.allocations.push(...body.allocations.map((row: Partial<TeamMemberPayoutAllocation>, i: number) => allocation('new' + i, row)));
  return Response.json({ data: { id: 'payout' } });
};

const access = { member_id: 'boss', role: 'owner', status: 'active', project_ids: ['sample'], app_permissions: ['*'], api_permissions: ['*'], modules: [...MODULE_IDS] };
export const useAuth = () => ({ user: { id: 'u' }, teamMemberId: 'boss', access });
export const useDemo = () => ({ isDemoMode: false });
export const useApp = () => ({ tasks: [], projects });
